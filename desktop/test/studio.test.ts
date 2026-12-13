import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { setTimeout as wait } from 'node:timers/promises'
import { Studio } from '../src/host/studio.ts'
import { fixture } from './studio-fixture.ts'
import { type Command, validLimits, blocked } from '../src/core/studio.ts'
import { statusSchema } from '../src/core/status.ts'
async function harness(t: TestContext, persistent = false) {
  const s = fixture()
  const sent: { path: string; data: any }[] = []
  const opts = { visible: true, focus: true, media: 'ok', slow: 0, retired: false, missing: false }
  const jpeg = Buffer.from('ffd8ff00112233445566ffd9', 'hex')
  const server = createServer(async (req, res) => {
    assert.equal(req.headers.origin, 'http://' + req.headers.host)
    assert.equal(req.headers['cache-control'], 'no-store')
    const path = req.url!
    if (path.endsWith('.jpg')) {
      assert.equal(req.method, 'GET')
      res.setHeader('Content-Type', 'image/jpeg')
      if (opts.media === 'redirect') {
        res.writeHead(302, { Location: '/forbidden' })
        res.end()
        return
      }
      if (opts.media === 'stale') res.setHeader('X-Frame-Time', '0')
      if (opts.media === 'missing') {
        res.writeHead(404)
        res.end()
        return
      }
      res.end(
        opts.media === 'oversize'
          ? Buffer.alloc(3 * 1024 * 1024)
          : opts.media === 'broken'
            ? Buffer.alloc(23)
            : jpeg,
      )
      return
    }
    res.setHeader('Content-Type', 'application/json')
    if (req.method === 'GET') {
      assert.equal(path, '/status')
      if (opts.missing) {
        res.destroy()
        return
      }
      res.end(JSON.stringify(s))
      return
    }
    assert.equal(req.headers['content-type'], 'application/json')
    let buf = ''
    for await (const b of req) buf += b
    const data = JSON.parse(buf)
    sent.push({ path, data })
    if (path === '/presets/1/transition') {
      s.presets!.transition_seconds![1] = data.seconds
      res.end(JSON.stringify(s.presets))
      return
    }
    if (path === '/stop') {
      s.armed = false
      s.stop_generation!++
    }
    if (path === '/sony/start') {
      await wait(opts.slow)
      s.armed = true
    }
    if (path === '/self-test/pulse' && opts.retired) {
      s.armed = false
      res.writeHead(409)
      res.end('{"error":"Complete"}')
      return
    }
    if (path === '/self-test/pulse') {
      assert.equal(data.key, 'a'.repeat(48))
      res.end('{"active":true}')
      return
    }
    if (path.startsWith('/self-test/')) {
      s.armed = true
      res.end(JSON.stringify({ key: 'a'.repeat(48) }))
      return
    }
    res.end(JSON.stringify({ armed: s.armed }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const link = new Studio(
    (server.address() as AddressInfo).port,
    () => opts.focus,
    undefined,
    persistent ? () => opts.visible : undefined,
  )
  t.after(async () => {
    await link.close()
    server.closeAllConnections()
    server.close()
  })
  async function act(command: Command) {
    const { stamp } = await link.status()
    return link.act({ command, stamp, at: Date.now() })
  }
  return { s, sent, opts, link, act, jpeg }
}
test('Sony preset events are valid without axis values. Keep snapshots distinct from session references', () => {
  const s = statusSchema.parse(fixture())
  assert.deepEqual(s.pictures?.slots, [1, 2])
  assert.deepEqual(s.snapshot_slots, [1, 2, 3])
  assert.equal(s.sony.activity?.last_control?.number, 2)
  assert.equal(blocked(s), '')
  const m = { revision: 'demo', lens: s.zoom_profile.lens, wide: 980, tele: 3230, range_name: 'Stage' }
  assert(validLimits(s, m))
  for (const value of [{ revision: 'changed' }, { wide: 0 }, { wide: 2900 }, { tele: 850 }])
    assert(!validLimits(s, { ...m, ...value }))
  s.zoom_profile.mount_range = [4100, 450]
  assert(validLimits(s, { ...m, wide: 3230, tele: 980 }))
})
test('only fresh local JPEGs for available slots, no redirects, oversize, stale or malformed frames', async (t) => {
  const { link, opts, sent, jpeg } = await harness(t)
  assert.equal(await link.picture('live'), null)
  await link.status()
  for (const id of [1, 'live']) assert.deepEqual(Buffer.from((await link.picture(id))!), jpeg)
  assert.equal(await link.picture(4), null)
  for (const id of [-1, 101, 2.5, '1', '../api']) await assert.rejects(link.picture(id))
  for (opts.media of ['redirect', 'stale', 'oversize', 'broken', 'missing'])
    assert.equal(await link.picture('live'), null)
  assert.deepEqual(sent, [])
})
test('visible Sony operation survives window blur but stops on hide', async (t) => {
  const { s, link, sent, opts, act } = await harness(t, true)
  assert.deepEqual(await act({ kind: 'arm' }), {})
  opts.focus = false
  await link.blur()
  for (let i = 0; i < 6; i++) {
    await link.beat()
    await link.status()
    await wait(120)
  }
  assert(s.armed)
  opts.visible = false
  await link.blur()
  assert(!s.armed)
  assert.deepEqual(
    sent.map((v) => v.path),
    ['/sony/start', '/stop'],
  )
})
test('attaching to an armed operator never stops, arms or writes on focus loss or close', async (t) => {
  const { s, link, sent, opts, act } = await harness(t)
  s.armed = true
  assert((await act({ kind: 'arm' })).error)
  assert((await act({ kind: 'guide', number: 2 })).error)
  opts.focus = false
  await link.interrupt()
  await link.close()
  assert.deepEqual(sent, [])
})
test('reject stale approvals, invalid commands, unsupported rigs and stale plans before POST', async (t) => {
  const { s, link, sent, act } = await harness(t)
  const { stamp } = await link.status()
  for (const [command, at] of [
    [{ kind: 'arm' }, 0],
    [{ kind: 'arm', extra: 1 }, Date.now()],
    [{ kind: 'guide', number: 200 }, Date.now()],
    [{ kind: '../../stop' }, Date.now()],
  ]) {
    assert((await link.act({ command, at, stamp })).error)
  }
  s.stop_generation!++
  await link.status()
  assert((await link.act({ command: { kind: 'arm' }, at: Date.now(), stamp })).error)
  s.sony.activity!.virtual_tally = false
  assert((await act({ kind: 'arm' })).error)
  s.sony.activity!.virtual_tally = true
  s.pictures!.slots = []
  assert((await act({ kind: 'test', check: 'visual' })).error)
  s.mode = 'simulation'
  assert((await act({ kind: 'arm' })).error)
  assert.deepEqual(sent, [])
})
test('visual verification uses the current pair and private pulse key, focus loss requests stop', async (t) => {
  const { s, link, sent, opts, act } = await harness(t)
  assert.deepEqual(await act({ kind: 'test', check: 'visual' }), {})
  await wait(55)
  const f = await link.status()
  assert.equal(f.owned, true)
  assert(!JSON.stringify(f).includes('a'.repeat(48)))
  assert.deepEqual(sent[0], {
    path: '/self-test/visual',
    data: { ...s.pictures!.plan, training: false, generation: 12 },
  })
  await link.beat()
  assert.equal(sent[1].path, '/self-test/pulse')
  opts.focus = false
  await wait(180)
  assert.equal(sent.at(-1)?.path, '/stop')
  const count = sent.length
  await link.beat()
  await link.close()
  assert.equal(sent.length, count)
})
test('stop preempts a delayed arm and ends a late success. A stalled renderer also loses its lease', async (t) => {
  const { s, link, sent, opts, act } = await harness(t)
  opts.slow = 150
  const delayed = act({ kind: 'arm' })
  while (!sent.length) await wait(5)
  await link.stop()
  assert((await delayed).error)
  assert(!s.armed)
  opts.slow = 0
  assert.deepEqual(await act({ kind: 'arm' }), {})
  await wait(780)
  assert(!s.armed)
  assert.equal(sent.at(-1)?.path, '/stop')
})
test('bridge signal loss requests neutral for an app-started session and never re-arms', async (t) => {
  const { link, opts, act, sent } = await harness(t)
  assert.deepEqual(await act({ kind: 'arm' }), {})
  opts.missing = true
  await link.status()
  await wait(55)
  opts.missing = false
  await link.status()
  assert.deepEqual(
    sent.map((x) => x.path),
    ['/sony/start', '/stop'],
  )
})
test('retired heartbeat key after normal completion preserves verification by avoiding a redundant stop', async (t) => {
  const { link, opts, act, sent } = await harness(t)
  opts.retired = true
  assert.deepEqual(await act({ kind: 'test', check: 'recall' }), {})
  await wait(140)
  assert.equal((await link.status()).owned, false)
  assert.deepEqual(
    sent.map((x) => x.path),
    ['/self-test/recall', '/self-test/pulse'],
  )
})
test('closing the app waits for the final stop after a delayed arm', async (t) => {
  const { link, opts, act, s, sent } = await harness(t)
  opts.slow = 150
  const start = act({ kind: 'arm' })
  while (!sent.length) await wait(5)
  await link.close()
  assert(!s.armed)
  assert((await start).error)
  assert.equal(sent.at(-1)?.path, '/stop')
})
test('all automated checks use bridge-approved plans and the correct confirmation fields', async (t) => {
  const { s, link, act, sent } = await harness(t)
  for (const check of ['short-axes', 'axes', 'zoom', 'train', 'visual', 'recall', 'sony-recall'] as const) {
    const generation = s.stop_generation
    const start = sent.length
    const plan =
      check === 'train' || check === 'visual'
        ? { ...s.pictures!.plan, training: check === 'train' }
        : check === 'zoom'
          ? s.zoom_test!.plan
          : check === 'recall'
            ? { ...s.recall_test!.plan, confirm_current_as_two: true }
            : check === 'sony-recall'
              ? { ...s.recall_test!.plan, both_matched: true }
              : s.axis_test!.plan
    assert.deepEqual(await act({ kind: 'test', check }), {})
    assert.deepEqual(sent[start], {
      path: '/self-test/' + (check === 'train' ? 'visual' : check),
      data: { ...plan, generation },
    })
    await link.stop()
    assert(!s.armed)
  }
})
test('receive recovery blocks arming and offers one explicit retry after cooldown', async (t) => {
  const { s, link, act, sent } = await harness(t)
  s.raveneye_client_connected = false
  s.session!.established = false
  for (const state of [
    { checking: true, connecting: false },
    { checking: false, connecting: false, reopen_in_s: 15 },
    { checking: false, connecting: true, reopen_in_s: 0 },
  ]) {
    s.raveneye_recovery = state
    assert(blocked(s))
    assert((await act({ kind: 'arm' })).error)
    assert((await act({ kind: 'reconnect' })).error)
  }
  assert.equal(sent.length, 0)
  s.raveneye_recovery = { checking: false, connecting: false, reopen_in_s: 0 }
  assert.deepEqual(await act({ kind: 'reconnect' }), {})
  assert.deepEqual(
    sent.map((v) => v.path),
    ['/raveneye/reconnect'],
  )
  assert(!s.armed)
  await link.close()
})
test('reports, recovery and manual zoom stops respect eligibility and stationarity', async (t) => {
  const { s, link, act, sent } = await harness(t)
  assert((await act({ kind: 'reconnect' })).error)
  s.raveneye_recovery = { checking: false, connecting: false, reopen_in_s: 0 }
  assert.deepEqual(await act({ kind: 'reconnect' }), {})
  assert.deepEqual(await act({ kind: 'reports' }), {})
  s.session!.position_report_requested = true
  assert((await act({ kind: 'reports' })).error)
  assert((await act({ kind: 'zoom-stop', number: 1 })).error)
  assert.deepEqual(await act({ kind: 'arm' }), {})
  s.sony_control!.held = ['pan_tilt']
  assert((await act({ kind: 'zoom-stop', number: 1 })).error)
  s.sony_control!.held = []
  assert.deepEqual(await act({ kind: 'zoom-stop', number: 1 }), {})
  await link.close()
  assert.deepEqual(
    sent.map((v) => v.path),
    ['/raveneye/reconnect', '/presets/reports', '/sony/start', '/presets/1/zoom-stop', '/stop'],
  )
})
test('preset check pins the origin, pair, measurement and stop generation to the confirmation', async (t) => {
  const { s, link, sent, act } = await harness(t)
  const p = s.pictures!
  const command = { kind: 'test', check: 'train' } as const
  const plan = p.plan!
  Object.assign(p, { slots: [], measured: false, train: false, plan: null })
  assert((await act(command)).error)
  p.prepare = { ...plan, origin: [-40, 5, 0, 2600] }
  assert(
    !statusSchema.safeParse({ ...s, pictures: { ...p, prepare: { ...p.prepare, origin: [2, 3, 4] } } })
      .success,
  )
  assert(
    !statusSchema.safeParse({
      ...s,
      pictures: { ...p, prepare: { ...p.prepare, origin: [2, 3, 4, 4.4] } },
    }).success,
  )
  const stamp = (await link.status()).stamp
  p.prepare.origin[0] += 2
  assert.equal((await link.status()).stamp, stamp)
  p.prepare.origin[0] += 2
  assert.notEqual((await link.status()).stamp, stamp)
  const denied = async (old: string) => {
    await link.status()
    assert((await link.act({ command, stamp: old, at: Date.now() })).error)
  }
  await denied(stamp)
  for (const patch of [{ pair: 'c'.repeat(64) }, { revision: 'v2' }, { session: 35 }]) {
    const old = (await link.status()).stamp
    Object.assign(p.prepare, patch)
    await denied(old)
  }
  const beforeStop = (await link.status()).stamp
  s.stop_generation!++
  await denied(beforeStop)
  const beforeMeasurement = (await link.status()).stamp
  Object.assign(p, { measured: true, plan, train: true })
  await denied(beforeMeasurement)
  p.train = false
  assert((await act(command)).error)
  p.train = true
  assert((await act({ kind: 'test', check: 'visual' })).error)
  for (const change of [{ closed: true }, { pending: true }, { ready: false }]) {
    Object.assign(p, { ready: true, closed: false, pending: false }, change)
    assert((await act(command)).error)
  }
  assert.deepEqual(sent, [])
})
test('one foreground key spans eight short steps and all four visits with no follow-up start', async (t) => {
  const { s, link, act, sent } = await harness(t)
  const p = s.pictures!
  const prepare = { ...p.plan!, origin: [-65, 47, -7, 2600] }
  Object.assign(p, { prepare, measured: false, train: false, plan: null, slots: [] })
  assert.deepEqual(await act({ kind: 'test', check: 'train' }), {})
  await wait(40)
  assert.deepEqual(sent[0], { path: '/self-test/verify-pair', data: { ...prepare, generation: 12 } })
  p.prepare = null
  for (let leg = 1; leg <= 8; leg++) {
    s.axis_test!.run = { state: 'moving', leg, legs: 8, running: true, checking_pair: true }
    const f = await link.status()
    assert(f.owned && 'status' in f.sample && f.sample.status.axis_test?.run?.checking_pair)
    await link.beat()
  }
  s.axis_test!.run = {
    state: 'complete',
    leg: 8,
    legs: 8,
    running: false,
    checking_pair: true,
    passed: true,
  }
  p.measured = true
  s.visual_run = { state: 'picture', train: true, running: true, stops: [] }
  for (const number of [1, 2, 1, 2]) {
    s.visual_run.number = number
    assert((await link.status()).owned)
    await link.beat()
    s.visual_run.stops!.push({ number, reference: s.visual_run.stops!.length < 2, matched: true })
  }
  assert.equal(sent.length, 14)
  for (const pulse of sent.slice(1))
    assert.deepEqual(pulse, { path: '/self-test/pulse', data: { key: 'a'.repeat(48) } })
  await link.leaveTab()
  assert.equal(sent.at(-1)?.path, '/stop')
  assert(!(await link.status()).owned)
  await link.beat()
  await link.leaveTab()
  assert.equal(sent.length, 15)
})
test('changing panels during manual control leaves the physical Sony enabled', async (t) => {
  const { link, act, sent } = await harness(t)
  assert.deepEqual(await act({ kind: 'arm' }), {})
  await link.leaveTab()
  assert((await link.status()).owned)
  assert.deepEqual(
    sent.map((v) => v.path),
    ['/sony/start'],
  )
  await link.stop()
})
test('time settings save only when idle to an existing preset, without any movement requests', async (t) => {
  const { s, link, act, sent } = await harness(t)
  const action = { kind: 'transition', number: 1, seconds: 5 } as const
  const p = s.presets!
  const draft = (await link.status()).stamp
  p.transition_seconds = { '1': 2.5, '2': null }
  await link.status()
  assert((await link.act({ command: action, at: Date.now(), stamp: draft })).error)
  for (const seconds of [0, -1, 120.1, 2.01, '1', true]) {
    const { stamp } = await link.status()
    assert((await link.act({ command: { ...action, seconds }, stamp, at: Date.now() })).error)
  }
  assert((await act({ ...action, number: 20 })).error)
  for (const problem of [{ transition_editable: false }, { transition_error: 'Problem' }]) {
    Object.assign(p, problem)
    assert((await act(action)).error)
    Object.assign(p, { transition_editable: true, transition_error: null })
  }
  s.pictures!.pending = true
  assert((await act(action)).error)
  s.pictures!.pending = false
  s.sony_control!.held = ['zoom']
  assert((await act(action)).error)
  s.sony_control!.held = []
  s.armed = true
  assert((await act(action)).error)
  s.armed = false
  assert.deepEqual(sent, [])
  for (const seconds of [5, 0.1, 120, null]) {
    assert.deepEqual(await act({ ...action, seconds }), {})
    assert.equal(p.transition_seconds[1], seconds)
  }
  assert.deepEqual(
    sent,
    [5, 0.1, 120, null].map((seconds) => ({ path: '/presets/1/transition', data: { seconds } })),
  )
})

test('preview control is local, armed and current. Blur releases only the captured pointer', async (t) => {
  const s = fixture()
  s.sony.listener = 'built-in-direct'
  s.presets!.direct_supported = true
  const calls: any[] = []
  let active = true
  const fake = {
    async poll() {
      return { status: s, at: Date.now(), ms: 1 }
    },
    async send(path: string, body: any) {
      if (path === '/sony/start') {
        s.armed = true
        assert.equal(body.smooth, true)
      }
      if (path === '/stop') s.armed = false
      if (path === '/preview') calls.push(body)
      return Buffer.from(JSON.stringify({ armed: s.armed, accepted: true }))
    },
    async close() {},
  }
  const link = new Studio(
    8765,
    () => active,
    fake as any,
    () => true,
  )
  t.after(async () => {
    await link.close()
  })
  const send = (stamp: string, phase = 'start', age = 0) =>
    link.previewDrive({
      channel: 'pan_tilt',
      x: 0.4,
      y: 0.3,
      stamp,
      phase,
      id: '0cbeea57-8d75-42f0-ae30-6a59913217da',
      at: Date.now() - age,
    })
  const first = await link.status()
  assert((await send(first.stamp)).error)
  const inspect = (channel: string) =>
    link.previewDrive({
      channel,
      x: 0,
      y: 0,
      stamp: first.stamp,
      phase: 'start',
      id: '0cbeea57-8d75-42f0-ae30-6a59913217da',
      at: Date.now(),
    })
  assert((await inspect('image_set')).error)
  await link.beat()
  assert.deepEqual(await inspect('image_read'), {})
  assert.equal(calls.pop().channel, 'image_read')
  assert.deepEqual(
    await link.act({ stamp: first.stamp, at: Date.now(), command: { kind: 'arm', smooth: true } }),
    {},
  )
  const { stamp } = await link.status()
  assert((await send(stamp, 'start', 360)).error)
  assert((await send('old')).error)
  assert.deepEqual(await send(stamp), {})
  assert.deepEqual(await send(stamp, 'hold'), {})
  active = false
  await link.blur()
  assert.equal(s.armed, true)
  assert((await send(stamp, 'hold')).error)
  assert.deepEqual(
    calls.map((x) => x.phase),
    ['start', 'hold', 'end'],
  )
})
