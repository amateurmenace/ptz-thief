import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm, readFile, writeFile, stat, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { fromStatus, differences, report, sample, statusSchema } from '../src/core/status.ts'
import { demo } from '../src/core/demo.ts'
import {
  emptyLibrary,
  ipv4,
  matchRoute,
  planSchema,
  marksSchema,
  saveRig,
  type Adapter,
} from '../src/core/profile.ts'
import { handoff, parsePlan, toJSON } from '../src/core/handoff.ts'
import { readLibrary, saveLibrary, exportFiles, readPlan } from '../src/host/storage.ts'
const plan = fromStatus(demo(2))
const pair = { start: 4050, end: 0, wide: 3800, tele: 15 }
const id = randomUUID()
test('strict portable format survives JSON round trip', () => {
  assert.deepEqual(parsePlan(Buffer.from(toJSON(plan))), plan)
  for (const bad of [
    { site: '\u202E' },
    { lens: 'one\ntwo' },
    { lens: 'x'.repeat(97) },
    { sony_reverse_tilt: 0 },
    { atem_input: 0 },
    { sony_group: 11 },
    { sony_slot: 1.1 },
    { raveneye_port: 65536 },
    { visca_udp_port: '1' },
    { sony_controller_ip: plan.atem_ip },
    { dji_motor_role: 'focus' },
    { lens_focus_transport: 'dji' },
    { raveneye_verified: ['zoom'] },
    { password: 'extra' },
  ])
    assert.equal(planSchema.safeParse({ ...plan, ...bad }).success, false, JSON.stringify(bad))
  assert.throws(() => parsePlan(Buffer.alloc(16385, 32)))
  assert.throws(() => parsePlan(Buffer.from([0xff, 0xee])))
})
test('IPv4 syntax and unicast rules', () => {
  for (const bad of [
    '0.1.2.3',
    '1.2.3.4\n',
    '192.0.02.20',
    '127.1.0.0',
    '224.0.0.5',
    '244.3.4.5',
    '256.1.2.3',
    '1.1.1.1:9',
    '::1',
    'example.org',
    '192.0.2',
  ])
    assert.equal(ipv4.safeParse(bad).success, false, bad)
  assert(ipv4.safeParse('169.254.1.1').success)
})
test('measured direction, bounds, raw zero and narrow marks', () => {
  for (const bad of [
    { start: 0 },
    { end: 4090 },
    { tele: 3800 },
    { wide: 4051 },
    { wide: -1 },
    { tele: 1.5 },
    { wide: 65536 },
    { end: null },
  ])
    assert.equal(marksSchema.safeParse({ ...pair, ...bad }).success, false)
  assert.deepEqual(marksSchema.parse(pair), pair)
  assert(marksSchema.safeParse({ start: 0, end: 65535, wide: 0, tele: 1 }).success)
})
test('new rig and changed mounting cannot inherit measurements', () => {
  const first = saveRig(emptyLibrary, id, plan, pair)
  assert.equal(first.rigs[0].marks, null)
  const next = saveRig(first, id, plan, pair)
  assert.deepEqual(next.rigs[0].marks, pair)
  assert.throws(() => saveRig(next, randomUUID(), { ...plan, site: plan.site.toUpperCase() }, null))
  for (const update of [
    { lens: 'new' },
    { raveneye_peer: '198.51.100.80' },
    { wifi_label: 'other' },
    { raveneye_port: 42 },
  ]) {
    assert.equal(saveRig(next, id, { ...plan, ...update }, pair).rigs[0].marks, null)
  }
  assert.equal(saveRig(next, randomUUID(), { ...plan, site: 'Other' }, pair).rigs[1].marks, null)
})
test('route selection checks adapter, source, duplicate ownership and peer', () => {
  const a: Adapter = {
    label: plan.lan_connection_label,
    device: 'Ethernet 2',
    prefix: '24',
    address: plan.visca_bind_ip,
  }
  assert(matchRoute(plan, 'sony', [a], a.address).ok)
  assert(!matchRoute(plan, 'sony', [a], null).ok)
  assert(!matchRoute(plan, 'sony', [a, a], a.address).ok)
  assert(!matchRoute(plan, 'raveneye', [a], a.address).ok)
  assert(!matchRoute({ ...plan, visca_bind_ip: '192.0.2.99' }, 'sony', [a], a.address).ok)
  assert(!matchRoute(plan, 'sony', [a, { ...a, address: plan.sony_controller_ip }], a.address).ok)
})
test('hand-off round trip keeps hardware approvals and calibration out', () => {
  const files = handoff({ ...plan, lens: 'Lens "3" \\ mount' })
  assert.match(files['defaults.toml'], /atem_baseline_verified = false/)
  assert.equal(files['defaults.toml'].includes('mount_range'), false)
  const config = JSON.parse(files['config.json'])
  assert.deepEqual(config.raveneye_verified, [])
  assert.equal(config.atem_baseline_verified, false)
  assert.equal(parsePlan(Buffer.from(files['rig.bigptz.json'])).lens, 'Lens "3" \\ mount')
  assert.throws(() => handoff({ ...plan, lens: 'x\ny' }))
})
test('storage, permissions, rejected corruption and isolated exports', async (t) => {
  await mkdir('.tmp', { recursive: true })
  const root = await mkdtemp('.tmp/test-')
  t.after(() => rm(root, { force: true, recursive: true }))
  const file = join(root, 'library.json')
  const lib = saveRig(emptyLibrary, id, plan, null)
  assert.deepEqual(await readLibrary(file), emptyLibrary)
  await saveLibrary(file, lib)
  await saveLibrary(file, lib)
  assert.deepEqual(await readLibrary(file), lib)
  assert.deepEqual(await readdir(root), ['library.json'])
  if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600)
  await assert.rejects(saveLibrary(file, { ...lib, selected: randomUUID() }))
  assert.deepEqual(await readLibrary(file), lib)
  await writeFile(file, 'broken')
  await assert.rejects(readLibrary(file))
  assert.equal(await readFile(file, 'utf8'), 'broken')
  const first = await exportFiles(root, plan, 'plan')
  assert.deepEqual(await readPlan(join(root, first)), plan)
  const second = await exportFiles(root, plan, 'handoff')
  assert.deepEqual(await readPlan(join(root, second, 'rig.bigptz.json')), plan)
  assert.deepEqual((await readdir(join(root, second))).sort(), Object.keys(handoff(plan)).sort())
  await writeFile(file, Buffer.alloc(17000))
  await assert.rejects(readPlan(file))
})
test('unknown status fields are dropped and key types validated', () => {
  const s = demo(1)
  assert.deepEqual(statusSchema.parse({ ...s, trace: 'do not keep' }), s)
  assert(!statusSchema.safeParse({ ...s, armed: 'false' }).success)
  assert.deepEqual(differences(plan, s), [])
  assert.deepEqual(differences({ ...plan, lens: 'New', atem_input: 4 }, s), [
    'Mounted lens',
    'HDMI input',
  ])
})
test('idle, disabled and missing samples remain distinct', () => {
  const s = demo(2)
  s.active = {}
  s.tilt_available = false
  s.channels.zoom.available = false
  assert.deepEqual(sample(s), [0, null, null, 0])
  s.active.zoom = { command: [-0.25] }
  assert.equal(sample(s)[2], -0.25)
  assert.deepEqual(sample(null), [null, null, null, null])
})
test('stale values disappear and mark capture requires fully released controls', () => {
  const s = demo(1)
  s.session!.zoom_report_stable = true
  s.session!.zoom_raw = 0
  s.zoom_mark_ready = true
  s.active = {}
  assert(!report(s).canMark)
  s.mode = 'hardware'
  assert.deepEqual(report(s), { reading: 0, stable: true, canMark: true })
  s.waiting_for_sony_release = ['zoom']
  assert(!report(s).canMark)
  s.waiting_for_sony_release = []
  s.sony_control!.held = ['focus']
  assert(!report(s).canMark)
  s.sony_control!.held = []
  s.session!.feedback_age = 2
  assert.equal(report(s).reading, null)
  s.session!.feedback_age = 0.1
  s.route_fault = 'lost'
  assert.equal(report(s).reading, null)
  s.route_fault = null
  s.raveneye_client_connected = false
  assert.equal(report(s).reading, null)
})
test('local plans can omit whole routes and preserve a previous library', async () => {
  const local = {
    ...plan,
    atem_ip: '',
    atem_connection_label: '',
    sony_controller_ip: '',
    visca_bind_ip: '',
    lan_connection_label: '',
  }
  const saved = saveRig(emptyLibrary, id, local, null)
  assert.equal(saved.rigs[0].plan.lens, plan.lens)
  assert.throws(() => handoff(local))
  for (const partial of [
    { atem_ip: plan.atem_ip },
    { lan_connection_label: 'Cable' },
    { sony_controller_ip: plan.sony_controller_ip },
    { raveneye_peer: '' },
  ])
    assert.throws(() => saveRig(emptyLibrary, id, { ...local, ...partial }, null))
  const dir = await mkdtemp(join('.tmp', 'migration-'))
  try {
    const old = { ...saveRig(emptyLibrary, id, plan, null), version: 1 }
    const prev = join(dir, 'rigs-v1.json'),
      next = join(dir, 'rigs-v2.json')
    await writeFile(prev, JSON.stringify(old))
    assert.deepEqual((await readLibrary(next)).rigs, old.rigs)
    await saveLibrary(next, saved)
    assert.deepEqual(await readLibrary(next), saved)
    assert.deepEqual(JSON.parse(await readFile(prev, 'utf8')), old)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
