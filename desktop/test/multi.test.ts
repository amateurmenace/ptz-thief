import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { checkDesk, deskRequest, examples, type DeskAction, type DeskState } from '../src/core/multi.ts'
import { configuration, DeskPipe } from '../src/host/multi.ts'
import type { Adapter, Plan } from '../src/core/profile.ts'

const runtime = resolve('.tmp/runtime-' + process.platform)
const [a, b] = examples
const info: Adapter[] = [
  ['Control LAN', '192.0.2.5', '24', 'en0'],
  ['Control LAN', '192.0.2.6', '24', 'en0'],
  ['Radio A', '198.51.100.11', '25', 'en1'],
  ['Radio B', '198.51.100.139', '25', 'en2'],
  ['Switcher LAN', '203.0.113.2', '24', 'en3'],
].map(([label, address, prefix, device]) => ({ label, address, prefix, device }))
const lookup = async (peer: string) => {
  const index = [
    a.plan.sony_controller_ip,
    '',
    a.plan.raveneye_peer,
    b.plan.raveneye_peer,
    a.plan.atem_ip,
  ].indexOf(peer)
  return info[index]?.address ?? null
}
test('conflicting Sony destinations, default transmitters, adapters, ports and ATEM targets are rejected', () => {
  assert.deepEqual(checkDesk(examples, a.id), [])
  assert.match(checkDesk(examples, b.id).join(' '), /Pocket/)
  assert.match(checkDesk([a], null).join(' '), /two to four/)
  for (const [patch, expected] of [
    [{ sony_slot: 5 }, /Sony slot/],
    [{ visca_bind_ip: a.plan.visca_bind_ip }, /Sony destination/],
    [{ raveneye_peer: a.plan.raveneye_peer }, /RavenEye peer/],
    [{ wifi_label: a.plan.wifi_label }, /RavenEye adapter/],
    [{ visca_udp_port: 9005 }, /9005/],
    [{ raveneye_port: 9006 }, /9005/],
    [{ atem_ip: a.plan.atem_ip, atem_connection_label: 'Switcher LAN' }, /focus target/],
    [{ sony_controller_ip: '' }, /Sony route/],
  ] as [Partial<Plan>, RegExp][])
    assert.match(checkDesk([a, { ...b, plan: { ...b.plan, ...patch } }], a.id).join(' '), expected)
  assert.equal(deskRequest.safeParse({ action: 'arm', rig: a.id }).success, false)
})
test('preflight accepts a bound Sony alias only on the same device and rejects overlapping RavenEye subnets', async () => {
  const setup = (info: Adapter[]) => configuration(resolve('.tmp'), examples, a.id, info, lookup)
  const config = await setup(info)
  assert.deepEqual(Object.keys(config.rigs[1].routes), ['raveneye', 'sony'])
  assert.deepEqual(
    config.rigs.map((r) => r.focus),
    [true, false],
  )
  assert.notEqual(config.rigs[0].storage, config.rigs[1].storage)
  assert.deepEqual(config.rigs[1].routes.sony, {
    source: b.plan.visca_bind_ip,
    route_source: a.plan.visca_bind_ip,
    peer: a.plan.sony_controller_ip,
    device: 'en0',
    verified: true,
    label: 'Control LAN',
    prefix: 24,
  })
  const change = (index: number, patch: Partial<Adapter>) =>
    info.map((v, i) => (i === index ? { ...v, ...patch } : v))
  await assert.rejects(setup(change(1, { device: 'en4' })), /controller adapter/)
  await assert.rejects(setup(change(3, { prefix: '24' })), /Overlapping routes/)
  await assert.rejects(setup(change(3, { device: 'en1' })), /physical adapter/)
  await assert.rejects(setup(change(2, { device: 'en0' })), /Overlapping routes/)
  await assert.rejects(setup(info.slice(0, 4)), /source address/)
})
test('two direct Sony listeners, RavenEye handshakes, held controls, isolated storage, faults and teardown', () => {
  const output = execFileSync(
    join(runtime, process.platform === 'win32' ? 'python.exe' : 'ptz-worker'),
    ['-I', '-B', '-S', '-X', 'utf8', resolve('test/desk.py')],
    { encoding: 'utf8', timeout: 20000 },
  )
  assert.equal(output.match(/PASS ·/g)?.length, 6)
  console.log(output.trim())
})
function request(s: DeskState, action: DeskAction, rig = s.selected) {
  return { action, revision: s.revision, rig, token: s.token, at: Date.now() }
}
test('private process rejects stale ownership, closes cleanly and discards rehearsal records', async () => {
  const dir = await mkdtemp(resolve('.tmp/desk-'))
  const p = new DeskPipe(runtime)
  try {
    const config = await configuration(dir, [a, { ...b, marks: null }], a.id, null, async () => {
      throw Error('Unexpected lookup')
    })
    const start = await p.open(config)
    assert(start.demo && !start.rigs.some((r) => r.armed))
    await wait(260)
    const armed = await p.send(request(start, 'arm'))
    assert(armed.rigs[0].armed)
    const moving = await p.send(request(armed, 'pan_tilt'))
    assert.deepEqual(moving.rigs[0].active, ['pan_tilt'])
    const switched = await p.send(request(moving, 'tally', b.id))
    assert.equal(switched.selected, b.id)
    assert(!switched.rigs.some((r) => r.armed || r.active.length))
    const stale = await p.send(request(armed, 'pan_tilt'))
    assert.match(stale.warning!, /Selection changed/)
    assert(!stale.rigs.some((r) => r.armed))
    await wait(330)
    const second = await p.send(request(switched, 'arm'))
    assert(second.rigs[1].armed && !second.rigs[1].focus && second.rigs[1].zoom === null)
    assert.match((await p.send(request(second, 'zoom'))).warning!, /disabled/)
    assert.deepEqual((await p.send(request(second, 'pan_tilt'))).rigs[1].active, ['pan_tilt'])
    assert(!(await p.send({ action: 'stop' })).rigs.some((r) => r.armed))
  } finally {
    await p.close()
    assert.deepEqual(await readdir(dir), [])
    await rm(dir, { recursive: true })
  }
})
test('multi-rig heartbeat loss terminates the whole process while armed', async () => {
  const p = new DeskPipe(runtime)
  try {
    const state = await p.open(await configuration(resolve('.tmp'), examples, null, null))
    await wait(250)
    assert((await p.send(request(state, 'arm'))).rigs[0].armed)
    await wait(1600)
    await assert.rejects(p.send(request(state, 'poll')), /heartbeat lost/)
  } finally {
    await assert.rejects(p.close(), /unconfirmed/)
  }
})

test('four simultaneous rehearsal sessions retain a single owner through successive selections', async () => {
  const rigs = [
    ...examples,
    ...[7, 8].map((n) => ({
      ...b,
      id: b.id.slice(0, -1) + n,
      plan: {
        ...b.plan,
        site: 'Stage ' + n,
        sony_slot: n,
        visca_bind_ip: '192.0.2.' + n,
        wifi_label: 'Radio ' + n,
        raveneye_peer: '198.51.100.' + (140 + n),
      },
    })),
  ]
  const p = new DeskPipe(runtime)
  try {
    let state = await p.open(await configuration(resolve('.tmp'), rigs, null, null))
    await wait(230)
    for (const rig of rigs) {
      if (state.selected !== rig.id) state = await p.send(request(state, 'tally', rig.id))
      assert(!state.rigs.some((r) => r.armed))
      state = await p.send(request(state, 'arm'))
      assert.deepEqual(
        state.rigs.filter((r) => r.armed).map((r) => r.rig),
        [rig.id],
      )
      assert(state.rigs.every((r) => r.connected && !r.focus))
    }
  } finally {
    await p.close()
  }
})
