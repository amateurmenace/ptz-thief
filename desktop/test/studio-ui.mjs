// Only generated color bars and a disposable loopback server. No camera access.
import { _electron } from 'playwright-core'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { once } from 'node:events'
import { createServer } from 'node:http'
import assert from 'node:assert/strict'
import { fixture } from './studio-fixture.ts'
const home = await mkdtemp(resolve('.tmp/bridge-ui-'))
const s = fixture(),
  original = s.pictures
const hits = [],
  errors = []
let app,
  page,
  jpegs = [],
  video = true
const server = createServer(async (req, res) => {
  const path = req.url
  assert.equal(req.headers.origin, 'http://' + req.headers.host)
  if (req.method === 'GET' && path.endsWith('.jpg')) {
    const live = path.endsWith('live.jpg')
    if (live && !video) {
      res.writeHead(503)
      res.end()
      return
    }
    if (live) res.setHeader('X-Frame-Time', String(Date.now() / 1000))
    res.setHeader('Content-Type', 'image/jpeg')
    res.end(jpegs[live ? 0 : Number(path.match(/(\d+)\.jpg/)[1]) % 4])
    return
  }
  res.setHeader('Content-Type', 'application/json')
  if (req.method === 'GET') {
    assert.equal(path, '/status')
    res.end(JSON.stringify(s))
    return
  }
  let buf = ''
  for await (const b of req) buf += b
  const data = JSON.parse(buf)
  hits.push({ path, data })
  if (path === '/presets/2/recall') {
    assert(s.armed)
    s.presets.moving_to = 2
    s.presets.phase = 'tele'
    s.presets.store_ready = false
    res.end(JSON.stringify(s.presets))
    return
  }
  if (path === '/sony/pictures/close') s.pictures = null
  else if (path === '/sony/pictures/open') s.pictures = original
  else if (path === '/sony/tuning') s.sony_control.tuning = data
  else if (path === '/presets/2/transition') {
    assert.equal(s.armed, false)
    s.presets.transition_seconds['2'] = data.seconds
    res.end(JSON.stringify(s.presets))
    return
  } else if (path === '/lens/limits') Object.assign(s.zoom_profile, data, { confirmed_at: 'v2' })
  else if (path === '/presets/2/guide')
    s.presets.guide = {
      number: 2,
      target: s.presets.position,
      delta: { pan_raw: 1, tilt_raw: 2, zoom_raw: -5 },
      within_tolerance: false,
    }
  else if (path === '/sony/start') {
    s.armed = true
    s.sony_control.seconds_left = 290
    s.presets.store_ready = true
    s.reason = 'Sony controls enabled'
  } else if (path === '/presets/5/store') {
    s.presets.saved.push(5)
    s.snapshot_slots.push(5)
    s.snapshot_versions['5'] = '55'
    s.presets.last_event = 'Saved preset 5'
  } else if (path === '/self-test/verify-pair') {
    s.armed = true
    s.visual_run = null
    s.sony_control.seconds_left = 475
    s.axis_test.run = {
      running: true,
      state: 'moving',
      checking_pair: true,
      leg: 3,
      legs: 8,
      direction: 'down',
    }
    s.pictures.prepare = null
    res.end(JSON.stringify({ key: 'b'.repeat(48) }))
    return
  } else if (path === '/self-test/visual') {
    s.armed = true
    s.sony_control.seconds_left = 295
    s.visual_run = { state: 'waiting', running: true, train: data.training, steps: 0, stops: [] }
    res.end(JSON.stringify({ key: 'a'.repeat(48) }))
    return
  } else if (path === '/self-test/pulse') {
    res.end('{"active":true}')
    return
  } else if (path === '/stop') {
    s.armed = false
    s.presets.store_ready = false
    s.stop_generation++
    s.reason = 'Operator stop'
    if (s.axis_test.run?.running)
      Object.assign(s.axis_test.run, { running: false, passed: false, reason: 'Operator stop' })
    if (s.visual_run) Object.assign(s.visual_run, { running: false, reason: 'Operator stop' })
  } else errors.push('Unknown action ' + path)
  res.end(JSON.stringify(s))
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const port = server.address().port
assert.notEqual(port, 8765)
const button = (name) => page.getByRole('button', { name, exact: true })
const text = (value) => page.getByText(value, { exact: true })
const shot = async (name) => {
  await page.waitForTimeout(200)
  assert(await page.evaluate(() => document.body.scrollWidth <= innerWidth))
  await page.screenshot({ path: '.tmp/' + name + '.png', scale: 'css' })
}
try {
  app = await _electron.launch({
    args: ['.'],
    env: { ...process.env, PTZ_TEST_HOME: home, PTZ_TEST_PORT: String(port) },
    timeout: 18000,
  })
  page = await app.firstWindow()
  page.setDefaultTimeout(6000)
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })
  await button('Connect').waitFor()
  jpegs = (
    await page.evaluate(() =>
      [0, 1, 2, 3].map((i) => {
        const canvas = document.createElement('canvas')
        canvas.width = 960
        canvas.height = 540
        const ctx = canvas.getContext('2d')
        const bars = ['#e2e3e6', '#eada3e', '#45dedd', '#56d471', '#df54cd', '#ee514d', '#4154eb']
        for (let j = 0; j < 7; j++) {
          ctx.fillStyle = bars[(j + i) % 7]
          ctx.fillRect(j * 138, 0, 138, 370)
          ctx.fillStyle = j % 2 ? '#172130' : bars[(6 - j + i) % 7]
          ctx.fillRect(j * 138, 370, 138, 45)
        }
        ctx.fillStyle = '#0e1118'
        ctx.fillRect(0, 415, 960, 126)
        ctx.fillStyle = '#f3f6f3'
        ctx.font = 'bold 28px monospace'
        ctx.fillText('PTZ THIEF    /    TEST SIGNAL    ' + String(i).padStart(2, '0'), 36, 492)
        return canvas.toDataURL('image/jpeg', 0.9).split(',')[1]
      }),
    )
  ).map((s) => Buffer.from(s, 'base64'))
  await button('Connect').click()
  await text('Live').waitFor()
  // Thumbnail requests are intentionally lazy. Bring each shot into the
  // scrolling panel on smaller displays before asserting successful decode.
  const verifyPictures = async (ids) => {
    for (const id of ids) {
      const photo = page.getByAltText('Snapshot for preset ' + id, { exact: true })
      await photo.scrollIntoViewIfNeeded()
      await page
        .locator('.shot-photo img[alt="Snapshot for preset ' + id + '"][data-ready=true]')
        .waitFor({ state: 'attached' })
      assert(await photo.evaluate((el) => el.complete && el.naturalWidth === 960))
    }
  }
  await verifyPictures([1, 2, 3])
  await shot('studio')
  assert.equal(hits.length, 0)
  await button('Preset 2').click()
  assert.equal(hits.length, 0)
  const time = page.getByLabel('Transition seconds')
  await page.getByText(/Timed motion pending verification/).waitFor()
  assert.equal(await time.inputValue(), '5.0')
  await time.fill('3.25')
  assert(await button('Save time').isDisabled())
  await time.fill('4.3')
  await button('Save time').click()
  await page.locator('.shot-time output').getByText('4.3 s').waitFor()
  await button('Auto').click()
  await page.locator('.shot-time output').getByText('Auto').waitFor()
  assert.deepEqual(
    hits,
    [4.3, null].map((seconds) => ({ path: '/presets/2/transition', data: { seconds } })),
  )
  await button('Guide').click()
  await page.getByText(/Move manually/).waitFor()
  video = false
  await text('Waiting for a fresh frame').waitFor()
  video = true
  await text('Live').waitFor()
  delete s.snapshot_versions['2']
  s.snapshot_slots = [1, 3]
  await page
    .locator('.shot-photo img[alt="Snapshot for preset 2"][data-ready=true]')
    .waitFor({ state: 'detached' })
  await verifyPictures([1, 3])
  await button('Disconnect picture').click()
  await button('Confirm').click()
  await button('Connect picture').click()
  await text('Live').waitFor()
  await button('Response').click()
  await button('Firm stop on all three').click()
  await button('Save response to bridge').click()
  await page.waitForTimeout(480)
  const tune = hits.find((h) => h.path === '/sony/tuning')
  assert.deepEqual(tune.data, {
    pan_curve: 'firm_stop',
    tilt_curve: 'firm_stop',
    focus_response: 'firm_stop',
    rise_ms: 40,
    fall_ms: 15,
  })
  await shot('response')
  await button('Arm controls').click()
  await button('Rig clear · Arm').click()
  await text('Armed · 4:50').waitFor()
  const stopsBefore = hits.filter((x) => x.path === '/stop').length
  s.snapshot_slots = [1, 2, 3]
  const trial = { id: 6, number: 2, origin: [216, 66, 0, 1345], target: [5, -1, 0, 2959] }
  s.presets.last_recall = trial
  s.presets.moving_to = 2
  await page
    .locator('.bridge-status')
    .getByText(/Moving to shot 02/)
    .waitFor()
  s.presets.moving_to = null
  s.presets.last_recall = { ...trial, measured: [4, -1, 0, 2959], glide_seconds: 9.04, seconds: 11.71 }
  await page
    .locator('.shot-evidence')
    .getByText(/Last recall/)
    .waitFor()
  assert.match(await page.locator('.shot-evidence').innerText(), /-1\/0\/0\/0 counts/)
  await page.locator('.shot-evidence span').waitFor()
  assert.doesNotMatch(await page.locator('.shot-evidence span').innerText(), /unavailable/)
  s.snapshot_slots = [1, 3]
  s.presets.last_recall = {
    id: 7,
    number: 2,
    origin: [216, 66, 0, 1345],
    target: [5, -1, 0, 2959],
    error: 'Rejected 192.0.2.42 token=private-test-value',
  }
  await page.waitForTimeout(550)
  delete s.presets.last_recall
  await button('Bridge settings').click()
  await page.getByRole('heading', { name: 'Diagnostics' }).waitFor()
  await button('Issues only').click()
  await page
    .locator('.journal-list')
    .getByText(/Preset 2 .*216\/66\/0\/1345/)
    .waitFor()
  await button('Pause view').click()
  await button('Export log').click()
  await page.getByText(/Exported \d+ events/).waitFor()
  const log = await readFile(resolve(home, 'test-diagnostics.txt'), 'utf8')
  assert.match(log, /WARN \| Recall .*Preset 2 .*Rejected \[address\] \[private\]/)
  assert.match(log, /Reached 1 · interrupted or refused 1/)
  assert.match(log, /glide 9.04 s · verified in 11.71 s/)
  assert.match(log, /Thunderbolt .*Preset 2/)
  assert.match(log, /INFO \| Bridge .*Armed/)
  assert.doesNotMatch(log, /192\.0\.2\.42|private-test-value|data:image|127\.0\.0\.1/)
  await button('Resume').click()
  await button('Tool Suite').click()
  await button('Clock').click()
  await button('About').click()
  await page.getByText('Stephen Walter', { exact: true }).waitFor()
  await page.locator('nav').getByRole('button', { name: 'Control', exact: true }).click()
  await text('Armed · 4:50').waitFor()
  assert.equal(hits.filter((x) => x.path === '/stop').length, stopsBefore)
  await button('Presets').click()
  assert(await time.isDisabled())
  await page.getByLabel('Preset number').fill('5')
  await button('Store').click()
  await button('Preset 5').waitFor()
  await page.keyboard.press('Escape')
  await button('Arm controls').waitFor()
  assert.equal(hits.at(-1).path, '/stop')
  await button('Start Sony recall').click()
  await button('Rig clear · Start').click()
  await page.getByText(/Ready for Sony RECALL/).waitFor()
  await page.waitForTimeout(500)
  assert(hits.filter((h) => h.path === '/self-test/pulse').length >= 2)
  s.visual_run.stops = [
    {
      number: 1,
      matched: true,
      reference: false,
      error: [1, -1, 0],
      samples: [{ score: 0.96 }, { score: 0.92 }, { score: 0.97 }],
    },
  ]
  await page.getByText(/Picture matched.*92% correlation/).waitFor()
  await shot('visual')
  await button('Stop & disarm Esc').click()
  await button('Arm controls').waitFor()
  const train = button('Check presets 1 and 2')
  const prepare = { ...s.pictures.plan, origin: [805, 129, 160, 2600] }
  const plan = s.pictures.plan
  const startPair = async () => {
    await train.click()
    await button('Rig clear · Start').click()
    await button('Cancel check').waitFor()
  }
  const verifyStopped = async () => {
    await button('Arm controls').waitFor()
    assert.equal(hits.at(-1).path, '/stop')
    const total = hits.length
    await page.waitForTimeout(540)
    assert.equal(hits.length, total)
  }
  const before = hits.length
  Object.assign(s.pictures, { measured: false, plan: null, prepare, slots: [], train: false })
  await page.getByText(/8 short steps, then/).waitFor()
  assert(await button('Start Sony recall').isDisabled())
  await train.click()
  await page.getByText(/eight short pan and tilt steps/).waitFor()
  await button('Cancel').click()
  assert.equal(hits.length, before)
  await train.click()
  s.stop_generation++
  await page.getByText(/Session changed/).waitFor()
  assert(await button('Rig clear · Start').isDisabled())
  await button('Cancel').click()
  assert.equal(hits.length, before)
  const generation = s.stop_generation
  await startPair()
  await page.getByText(/Short step 3 of 8/).waitFor()
  assert.equal(await page.getByText(/Move manually/).count(), 0)
  assert.equal(await page.locator('.pair-steps i').count(), 8)
  assert.equal(await page.locator('.shot-grid button').count(), 2)
  assert.deepEqual(hits[before], { path: '/self-test/verify-pair', data: { ...prepare, generation } })
  await shot('pair-steps')
  const handoff = hits.length
  Object.assign(s.axis_test.run, { running: false, state: 'complete', passed: true, leg: 8 })
  Object.assign(s.pictures, { measured: true, plan })
  s.visual_run = { running: true, train: true, stops: [], state: 'settling' }
  await page.getByText(/Visit 1 of 4 · Capture reference 1/).waitFor()
  for (const number of [1, 2, 1]) {
    const reference = s.visual_run.stops.length < 2
    s.visual_run.stops.push({ number, matched: true, reference })
    await text(number + (reference ? ' · Saved' : ' · Matched')).waitFor()
  }
  await page.getByText(/Visit 4 of 4 · Verify return to 2/).waitFor()
  await shot('pair-returns')
  assert(hits.length > handoff && handoff > before + 1)
  assert(hits.slice(before + 1).every((h) => h.path === '/self-test/pulse' && h.data.key === 'b'.repeat(48)))
  s.visual_run.stops.push({ number: 2, matched: false, reference: false })
  Object.assign(s.visual_run, {
    running: false,
    state: 'stopped',
    passed: false,
    reason: 'Picture mismatch',
  })
  s.armed = false
  s.pictures.train = true
  s.snapshot_slots = [1, 2, 3, 5]
  await text('2 · Failed').waitFor()
  assert(await button('Start Sony recall').isDisabled())
  const measured = hits.length
  await startPair()
  assert.deepEqual(hits[measured], {
    path: '/self-test/visual',
    data: { ...plan, training: true, generation: s.stop_generation },
  })
  await button('Checks').click()
  await verifyStopped()
  await button('Presets').click()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(960, 700))
  await startPair()
  await shot('pair-compact')
  const hidden = (value) =>
    page.evaluate((value) => {
      Object.defineProperty(document, 'hidden', { configurable: true, value })
      document.dispatchEvent(new Event('visibilitychange'))
    }, value)
  await hidden(true)
  await button('Arm controls').waitFor()
  await hidden(false)
  await verifyStopped()
  await startPair()
  await button('Cancel check').click()
  await verifyStopped()
  await startPair()
  Object.assign(s.visual_run, {
    running: false,
    state: 'complete',
    passed: true,
    reason: 'Both returns matched Camera 6',
    stops: [1, 2, 1, 2].map((number, i) => ({ number, reference: i < 2, matched: true })),
  })
  s.armed = false
  s.pictures.slots = [1, 2]
  await text('2 · Matched').waitFor()
  assert(await button('Start Sony recall').isEnabled())
  await page.waitForTimeout(500)
  assert(hits.at(-1).path !== '/stop')
  // An attached observer has no heartbeat key. Only an explicit global Stop
  // may interrupt another operator, including during the short steps.
  const observed = hits.length
  s.armed = true
  s.visual_run = null
  s.axis_test.run = { running: true, checking_pair: true, state: 'moving', leg: 5, legs: 8 }
  await page.getByText(/Watching another operator/).waitFor()
  assert.equal(await button('Cancel check').count(), 0)
  await page.keyboard.press('Escape')
  await hidden(true)
  await hidden(false)
  await button('Zoom').click()
  await page.waitForTimeout(450)
  assert.equal(hits.length, observed)
  assert(s.armed)
  s.armed = false
  s.axis_test.run = null
  await button('Arm controls').waitFor()
  await button('Zoom').click()
  await page.getByLabel('Load range').selectOption('@Stage')
  await button('Save bridge limits').click()
  await button('Confirm').click()
  await page.waitForTimeout(420)
  assert.equal(hits.at(-1).data.range_name, 'Stage')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(960, 700))
  await shot('studio-compact')
  await button('Presets').click()
  s.presets.direct_supported = true
  s.sony.activity.power_polls = 8
  s.sony.activity.idle_polls = 2
  await page.getByText(/Arm controls to recall/).waitFor()
  const beforeRecall = hits.length
  await button('Preset 2').click()
  assert.equal(hits.length, beforeRecall)
  assert.equal(await page.locator('.trace svg').count(), 4)
  await page.evaluate(() => window.scrollTo(0, 0))
  await verifyPictures([1, 2, 3])
  await page.evaluate(() => window.scrollTo(0, 0))
  await shot('new-home')
  await button('Arm controls').click()
  await button('Rig clear · Arm').click()
  await text('Armed · 4:50').waitFor()
  await button('Preset 2').click()
  await page.getByText(/Moving to shot 02/).waitFor()
  assert.equal(hits.at(-1).path, '/presets/2/recall')
  assert(await button('Preset 2').isDisabled())
  await button('Stop & disarm Esc').click()
  await button('Arm controls').waitFor()
  s.presets.moving_to = null
  await page.evaluate(() => window.scrollTo(0, 0))
  await shot('new-studio')
  // A synthetic webcam never opens the computer's physical inputs.
  await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 480
    canvas.height = 270
    const g = canvas.getContext('2d')
    const stream = canvas.captureStream(15)
    window.fakeStream = stream
    window.fakeTick = setInterval(() => {
      g.fillStyle = 'green'
      g.fillRect(0, 0, 480, 270)
    }, 60)
    const media = new EventTarget()
    media.enumerateDevices = async () => [
      { kind: 'videoinput', deviceId: 'test-webcam', label: 'ATEM USB Test' },
    ]
    media.getUserMedia = async (constraints) => {
      if (constraints.audio !== false || constraints.video.deviceId.exact !== 'test-webcam') throw Error()
      return stream
    }
    Object.defineProperty(navigator, 'mediaDevices', { value: media })
  })
  s.shot_keys = { 4: 'local-test-a' }
  await page.getByLabel('Picture source').selectOption('webcam')
  await page.locator('.view-screen video').waitFor()
  await text('Live').waitFor()
  await page.waitForTimeout(360)
  s.shot_keys = { 4: 'local-test-b' }
  await page.getByAltText('Webcam snapshot for preset 4').waitFor()
  await page.getByLabel('Picture source').selectOption('thunderbolt')
  await text('Live').waitFor()
  assert.equal(
    await page.evaluate(() => {
      clearInterval(window.fakeTick)
      return window.fakeStream.getVideoTracks()[0].readyState
    }),
    'ended',
  )
  await button('Disconnect').click()
  await button('Connect').waitFor()
  assert.deepEqual(errors, [])
  assert(!(await page.evaluate(() => document.querySelector('.view-screen'))))
  console.log(
    'Studio UI passed, ' +
      hits.length +
      ' simulated POSTs. Camera 6, fresh frames, revoked thumbnails, picture lifecycle, guide, store, tuning, marks, pair handoff, results, tab, visibility, cancellation, stop and disconnect.',
  )
} catch (e) {
  if (page)
    console.error(
      await page
        .evaluate(() => ({
          viewport: [innerWidth, innerHeight],
          hidden: document.hidden,
          shots: Array.from(document.querySelectorAll('.shot-photo img'), (img) => [
            img.alt,
            img.dataset.ready,
            img.getBoundingClientRect().top,
          ]),
        }))
        .catch(() => null),
    )
  console.error(
    e,
    errors,
    hits.map((m) => m.path),
  )
  if (page) await page.screenshot({ path: '.tmp/studio-error.png', scale: 'css' }).catch(() => {})
  throw e
} finally {
  if (app) {
    if (page) await page.evaluate(() => window.ptz.detach()).catch(() => {})
    await app.close().catch(() => {})
  }
  server.closeAllConnections()
  server.close()
  await rm(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 })
}
