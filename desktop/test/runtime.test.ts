import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { resolve, join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { setTimeout as wait } from 'node:timers/promises'
import { Engine, paths } from '../src/host/engine.ts'
import { requestSchema, startSchema, type Action } from '../src/core/engine.ts'
import { lab, Embedded } from '../src/host/embedded.ts'
import { compatible } from '../src/core/studio.ts'
import { statusSchema, fromStatus } from '../src/core/status.ts'
import { demo } from '../src/core/demo.ts'

const runtime = resolve('.tmp/runtime-' + process.platform)
const plan = fromStatus(demo(2))
const rig = { id: randomUUID(), plan, marks: null }
test('no unsupported actions or implicit hardware approvals', async () => {
  const input = { mode: 'manual', rig, zoomChecked: false }
  assert(!startSchema.safeParse(input).success)
  assert(!startSchema.safeParse({ mode: 'bench', rig }).success)
  assert(!requestSchema.safeParse({ action: 'hold', generation: 0, at: 0 }).success)
  const result = await new Engine(runtime, false).open({ ...input, mode: 'manual', handoff: true })
  assert.match(result.error!, /test mode/)
})
test('independent, directly attached routes with no device probes', async () => {
  const info = [
    { address: '198.51.100.2', prefix: '24', device: 'WLAN', label: plan.wifi_label },
    { address: plan.visca_bind_ip, prefix: '24', device: 'LAN', label: plan.lan_connection_label },
  ]
  const lookup = async (peer: string) =>
    peer === plan.sony_controller_ip ? plan.visca_bind_ip : info[0].address
  assert.deepEqual(Object.keys(await paths(plan, false, info, lookup)), ['raveneye'])
  assert.deepEqual(Object.keys(await paths(plan, true, info, lookup)), ['raveneye', 'sony'])
  await assert.rejects(paths(plan, true, info.slice(0, 1), lookup), /source address/)
  for (const peer of ['198.51.100.255', '198.51.100.0', '203.0.113.20'])
    await assert.rejects(paths({ ...plan, raveneye_peer: peer }, false, info, lookup), /subnet/)
})
test('embedded process refuses stale commands, expires steps and stops on missed polls', async () => {
  const e = new Engine(runtime, false)
  const send = (action: Action, generation = 0, at = Date.now()) => e.request({ action, generation, at })
  try {
    const opened = await e.open({ mode: 'bench' })
    assert.equal(opened.status?.armed, false)
    assert.equal(opened.status?.channels.focus.available, false)
    assert.match((await send('tele')).error!, /Disarmed/)
    assert.match((await send('arm', 0, Date.now() - 1000)).error!, /Expired/)
    assert.equal((await send('arm')).status?.armed, true)
    assert.deepEqual((await send('right')).status?.active.pan_tilt?.command, [0.5, 0])
    await wait(190)
    assert.deepEqual((await send('poll')).status?.active, {})
    assert.equal((await send('stop')).status?.armed, false)
    assert.match((await send('arm')).error!, /Expired/)
    assert.equal((await send('arm', 2)).status?.armed, true)
    await wait(1600)
    assert.match((await send('poll')).error!, /responding/)
  } finally {
    await e.close()
  }
})
test('isolated protocol integration against synthetic devices', () => {
  const messages = execFileSync(
    join(runtime, process.platform === 'win32' ? 'python.exe' : 'ptz-worker'),
    ['-I', '-B', '-S', '-X', 'utf8', resolve('test/worker.py')],
    { encoding: 'utf8', timeout: 90000 },
  )
  assert.match(messages,/8 simulated hours/)
  const raw = messages.split('STUDIO ')[1].split('\n')[0]
  const status = statusSchema.parse(JSON.parse(raw))
  assert.ok(compatible(status))
  assert.equal(status.armed, false)
  assert.equal(status.atem_input, 6)
  assert.equal(status.sony.listener, 'built-in-direct')
})

test('built-in Studio refuses invalid handoffs and exits without a device', async () => {
  const pipe = new Embedded(runtime)
  try {
    await assert.rejects(pipe.start({ plan: {}, input: 'direct', handoff: false }), /handoff/)
  } finally {
    await pipe.close()
  }
})
test('recall lab is isolated and exercises both planners', async () => {
  const args = { delta: [48, 92, 550], seconds: 2.5, overlap: true, profile: 'Gentle' }
  const result: any = await lab(runtime, args)
  assert.equal(result.tests.tracked.count, 500)
  assert.equal(result.tests.fixed.count, 500)
  assert.equal(result.curve.length, 121)
  assert.ok(result.minimum > 0)
  await assert.rejects(lab(runtime, { ...args, delta: [96, 98, 0] }))
  await assert.rejects(lab(runtime, { ...args, seconds: 0 }))
})
test(
  'local Mac relay compatibility handoff services the link while waiting',
  { skip: process.platform !== 'darwin' },
  () => {
    execFileSync(join(runtime, 'ptz-worker'), ['-I', '-B', '-S', resolve('test/legacy.py')], {
      timeout: 8000,
    })
  },
)
