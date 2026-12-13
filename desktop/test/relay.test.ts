import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { once } from 'node:events'
import { fork, spawn, execFileSync } from 'node:child_process'
import { createInterface } from 'node:readline'
import { setTimeout as wait } from 'node:timers/promises'
import { registration, type Relay } from '../src/host/relay.ts'
import { fromStatus } from '../src/core/status.ts'
import { demo } from '../src/core/demo.ts'
const require = createRequire(import.meta.url)
const { serve, Filter } = require('../relay/transport.cjs')
const { SharedUdpSocketImpl } = require('@companion-module/base/dist/module-api/shared-udp-socket')
const plan = fromStatus(demo(3)),
  peer = plan.sony_controller_ip,
  port = plan.visca_udp_port
const source = { address: peer, port: 62304 }
const socket = () => {
  throw Error('Socket should not open')
}
test('matching registrations only, duplicate prevention and recovery', async () => {
  const home = await mkdtemp(resolve('.tmp/module-'))
  const config = { home, peer, port, shared: socket, update: () => {} }
  try {
    assert.equal(await registration(home, plan), null)
    const server = await serve(config)
    try {
      const relay = await registration(home, plan)
      assert.equal(relay?.peer, peer)
      assert.equal(await registration(home, { ...plan, visca_udp_port: port + 1 }), null)
      await assert.rejects(serve(config), { code: 'EEXIST' })
      assert.deepEqual(await registration(home, plan), relay)
    } finally {
      await server.close()
    }
    assert.equal(await registration(home, plan), null)
    const file = join(home, '.ptz-thief', peer + '-' + port + '.json')
    await writeFile(file, '{}', { mode: 0o600 })
    await assert.rejects(registration(home, plan), /Check/)
    assert.equal(await readFile(file, 'utf8'), '{}')
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
test('rejects unrelated cameras, malformed data, wrong ports, replayed and late replies', () => {
  const filter = new Filter(peer),
    input = Buffer.from('01000006000000018101040721ff', 'hex')
  for (const from of [
    { ...source, address: '192.0.2.51' },
    { ...source, port: 0 },
  ])
    assert.equal(filter.input(input, from, 1000), undefined)
  assert.equal(filter.input(input.subarray(0, 7), source, 1000), undefined)
  const reply = { p: source.port, d: '01110003000000019041ff' }
  assert.equal(filter.output(reply, 1000), undefined)
  assert(filter.input(input, source, 1000))
  assert.equal(filter.output({ ...reply, p: 2222 }, 1001), undefined)
  assert.equal(filter.output(reply, 1001)[2], peer)
  assert.equal(filter.output(reply, 1002), undefined)
  assert.equal(filter.output({ ...reply, d: '01110003000000019051ff' }, 1501), undefined)
})
async function exercise(relay: Relay, drop: boolean, reject: boolean, line: (s: string) => void) {
  const app = resolve(
    '.tmp/runtime-' + process.platform,
    process.platform === 'win32' ? 'python.exe' : 'ptz-worker',
  )
  const proc = spawn(app, ['-I', '-B', '-S', '-X', 'utf8', resolve('test/shared.py')], {
    timeout: 10000,
  })
  const lines: string[] = []
  let err = ''
  proc.stderr.on('data', (b) => (err += b.toString()))
  createInterface({ input: proc.stdout }).on('line', (value) => {
    lines.push(value)
    line(value)
  })
  proc.stdin.end(JSON.stringify({ plan, relay, drop, reject }) + '\n')
  const code = await new Promise((resolve, reject) => {
    proc.on('error', reject)
    proc.on('close', resolve)
  })
  assert.equal(code, 0, err)
  assert.deepEqual(
    lines,
    reject ? ['rejected'] : ['connected', 'armed', 'moving', ...(drop ? [] : ['stopped']), 'closed'],
  )
}
for (const drop of [false, true])
  test(
    drop
      ? 'shared link loss disarms with neutral and no fallback'
      : 'Companion SDK shares the selected port, filters traffic and stops a Sony gesture',
    async () => {
      const home = await mkdtemp(resolve('.tmp/module-'))
      let udp: any,
        joins = 0,
        leaves = 0,
        replies = 0,
        shutdown: Promise<void> | undefined
      const status: string[] = []
      const host = {
        async sendWithCb(action: string, args: any) {
          if (action === 'sharedUdpSocketJoin') {
            assert.equal(args.portNumber, port)
            joins++
            return 'test'
          }
          if (action === 'sharedUdpSocketLeave') {
            leaves++
            return
          }
          assert.equal(action, 'sharedUdpSocketSend')
          assert.equal(args.address, peer)
          assert.equal(args.port, source.port)
          replies++
          if (drop && replies === 4) shutdown = server.close()
        },
      }
      const shared = (listener: any) => {
        udp = new SharedUdpSocketImpl(host, new Map(), { type: 'udp4' })
        udp.on('message', listener)
        return udp
      }
      const server = await serve({ home, peer, port, shared, update: (s: string) => status.push(s) })
      const send = (hex: string, address = peer) =>
        udp.receiveSocketMessage({ source: { ...source, address }, message: Buffer.from(hex, 'hex') })
      try {
        const info = (await registration(home, plan))!
        await exercise({ ...info, key: '0'.repeat(64) }, drop, true, () => {})
        assert.equal(joins, 0)
        await exercise(info, drop, false, (step) => {
          if (step === 'connected') {
            send('010000080000000181017e010a0002ff', '192.0.2.51')
            send('010000080000000181017e010a0002ff')
          } else if (step === 'armed') {
            setTimeout(() => send('01000009000000028101060102020203ff'), 350)
          } else if (step === 'moving') {
            if (!drop) setTimeout(() => server.stop(), 30)
          } else if (step === 'stopped') shutdown = server.close()
        })
        await shutdown
        await wait(40)
        assert.equal(joins, 1)
        assert.equal(leaves, 1)
        assert.equal(replies, 4)
        assert(status.includes('linked'))
        assert(status.includes('armed'))
      } finally {
        if (!shutdown) await server.close()
        await rm(home, { recursive: true, force: true })
      }
    },
  )

test('the import archive boots in a mock Companion host with no installed dependencies', async () => {
  const dir = await mkdtemp(resolve('.tmp/import-'))
  try {
    execFileSync('tar', ['-xzf', resolve('.tmp/ptz-thief-relay.tgz'), '-C', dir])
    const manifest = join(dir, 'pkg/companion/manifest.json')
    const entry = JSON.parse(await readFile(manifest, 'utf8'))
    assert.equal(entry.id, 'ptz-thief-relay')
    const child = fork(resolve(dir, 'pkg/companion', entry.runtime.entrypoint), [], {
      cwd: dir,
      silent: true,
      execArgv: [],
      env: {
        HOME: dir,
        USERPROFILE: dir,
        MODULE_MANIFEST: manifest,
        CONNECTION_ID: 'ptz-test',
        VERIFICATION_TOKEN: 'test',
      },
    })
    const ended = once(child, 'close')
    try {
      const next = (matches: (packet: any) => boolean) =>
        new Promise<any>((ok, fail) => {
          const receive = (msg: any) => {
            if (matches(msg)) {
              child.off('message', receive)
              clearTimeout(timer)
              ok(msg)
            }
          }
          const timer = setTimeout(() => fail(Error('No module response')), 4500)
          child.on('message', receive)
        })
      let id = 100
      const call = async (name: string, data: any) => {
        const callbackId = ++id
        const response = next((m) => m.direction === 'response' && m.callbackId === callbackId)
        child.send({ direction: 'call', name, callbackId, payload: JSON.stringify(data) })
        const reply = await response
        assert(reply.success)
        return reply.payload && JSON.parse(reply.payload)
      }
      const packet = await next((m) => m.name === 'register')
      assert.equal(packet?.name, 'register')
      assert.deepEqual(JSON.parse(packet.payload), {
        connectionId: 'ptz-test',
        apiVersion: '1.15.1',
        verificationToken: 'test',
      })
      child.send({
        direction: 'response',
        callbackId: packet.callbackId,
        success: true,
        payload: 'null',
      })
      const label = 'test relay'
      const init = await call('init', { label, isFirstInit: true, config: {}, secrets: {} })
      assert.equal(init.updatedConfig.enabled, false)
      assert.equal(await registration(dir, plan), null)
      await call('updateConfigAndLabel', {
        label,
        config: { controller: peer, port, enabled: true },
        secrets: {},
      })
      assert.equal((await registration(dir, plan))?.pid, child.pid)
      await call('destroy', {})
      assert.equal(await registration(dir, plan), null)
    } finally {
      child.kill()
      await ended
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
