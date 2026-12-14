import { _electron } from 'playwright-core'
import { mkdir, mkdtemp, rm, readFile, readdir, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { demo } from '../src/core/demo.ts'
import { fromStatus } from '../src/core/status.ts'
const status = demo(4)
status.mode = 'hardware'
status.active = {}
status.reason = 'Test bridge at rest'
status.zoom_mark_ready = true
status.session.zoom_report_stable = true
let state = 'offline'
const hits = []
const server = createServer((req, res) => {
  hits.push(req.method + ' ' + req.url)
  if (state === 'offline') return req.socket.destroy()
  res.writeHead(200, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(state === 'invalid' ? {} : status))
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
await mkdir('.tmp', { recursive: true })
const home = await mkdtemp(resolve('.tmp/ui-'))
const env = { ...process.env, PTZ_TEST_HOME: home, PTZ_TEST_PORT: String(server.address().port) }
const errors = []
let app, page
async function start() {
  app = await _electron.launch({ args: ['.'], env, timeout: 18000 })
  page = await app.firstWindow()
  page.setDefaultTimeout(6500)
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })
  await page.locator('nav').waitFor()
  await page.evaluate(() => document.fonts.ready)
}
const button = (name) => page.getByRole('button', { name, exact: true })
const nav = (name) => page.locator('nav').getByText(name, { exact: true }).click()
const text = (s) => page.getByText(s, { exact: true })
const field = (name) => page.locator('input[name="' + name + '"]')
const shot = async (name) => {
  const logo = page.locator('header.top .brand img[alt="PTZ Thief"]')
  await logo.evaluate((img) => img.decode())
  assert(
    await logo.evaluate((img) => {
      const rect = img.getBoundingClientRect()
      const nav = document.querySelector('header.top nav').getBoundingClientRect()
      return (
        img.src.endsWith('/ptz-thief.svg') &&
        rect.width >= 100 &&
        rect.width <= 153 &&
        Math.abs(rect.height - (35 * rect.width) / 152) < 1 &&
        rect.right <= nav.left
      )
    }),
    name + ' has an incorrect or overlapping wordmark',
  )
  assert(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    name + ' wider than window',
  )
  await page.screenshot({ path: '.tmp/' + name + '.png', scale: 'css' })
}
const fakeDialog = async (path) =>
  app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ filePaths: [path], canceled: false })
  }, path)
try {
  await start()
  await text('Control room').waitFor()
  assert.equal(hits.length, 0)
  await fakeDialog(home)
  await button('Set up Companion').click()
  await button('Save Companion module').click()
  await page.getByText(/Saved ptz-thief-relay/).waitFor()
  assert.deepEqual(
    await readFile(join(home, 'ptz-thief-relay.tgz')),
    await readFile('.tmp/ptz-thief-relay.tgz'),
  )
  await shot('relay-guide')
  await button('Close').click()
  await page.waitForTimeout(200)
  await shot('control')
  await button('Setup check').click()
  await page.getByText('Built-in engine and ATEM SDK', { exact: true }).waitFor()
  assert.match(await page.locator('.component-row').first().innerText(), /Detected/)
  await shot('setup-check')
  assert.equal(await page.evaluate(() => window.ptz.installState()), null)
  assert.match(await page.evaluate(() => window.ptz.install('atem')), /disconnect all sessions/)
  await page.getByText('Sony controller & ATEM setup', { exact: true }).click()
  await page.getByText('Check camera 5.', { exact: true }).waitFor()
  assert.equal(await page.locator('dialog').evaluate((d) => d.scrollWidth <= d.clientWidth), true)
  await page.getByText('Sony controller & ATEM setup', { exact: true }).click()
  await button('Close').click()
  // Exercise both missing component actions with simulated IPC only.
  await app.evaluate(({ ipcMain }) => {
    const check = { mac: true, sdk: true, atem: false, video: false, preview: true }
    let finish
    for (const name of ['drivers', 'install', 'installState', 'cancelInstall']) ipcMain.removeHandler(name)
    ipcMain.handle('drivers', () => check)
    ipcMain.handle('install', (_event, id) => {
      if (id === 'atem')
        return new Promise((resolve) => {
          finish = resolve
        })
      if (id !== 'video') throw Error('Unknown component')
      check.video = true
      return 'Component detected in test.'
    })
    ipcMain.handle('installState', () => ({ component: 'atem', phase: 'downloading', percent: 34 }))
    ipcMain.handle('cancelInstall', () => finish('Test cancelled before installation.'))
  })
  await button('Setup check').click()
  await text('Desktop Video 16.6 · 1.05 GB').waitFor()
  assert.equal(await button('Download & install').count(), 2)
  await shot('setup-missing')
  await button('Download & install').first().click()
  await text('Downloading · 34%').waitFor()
  await page.keyboard.press('Escape')
  assert.equal(await button('Close').isDisabled(), true)
  await button('Cancel setup').click()
  await text('Test cancelled before installation.').waitFor()
  await button('Download & install').last().click()
  await text('Component detected in test.').waitFor()
  assert.equal(await button('Download & install').count(), 1)
  assert.match(await page.locator('.component-row').last().innerText(), /Detected/)
  await button('Close').click()
  await app.close()
  await start()
  await page.locator('.advanced-tools summary').click()
  await button('Recall lab').click()
  await button('Run simulation').click()
  await page.locator('.lab-output').waitFor({ timeout: 45000 })
  assert.match(await page.locator('.lab-output').innerText(), /Tracked .*500/)
  await shot('recall-lab')
  await button('Close').click()
  assert.match(await page.evaluate(() => window.ptz.integrate()), /port is busy/)
  await new Promise((resolve) => server.close(resolve))
  hits.length = 0
  await button('Start rehearsal').click()
  await text('Disarmed').first().waitFor()
  assert(await button('Pan left').isDisabled())
  assert(await button('Rig setup').isEnabled())
  await button('Arm rehearsal').click()
  await button('Pan right').click()
  await text('Jog expired').first().waitFor()
  await button('Tele').click()
  await page.waitForTimeout(280)
  await shot('rehearsal')
  await page.keyboard.press('Escape')
  await text('Disarmed').first().waitFor()
  assert(await button('Pan right').isDisabled())
  await button('Arm rehearsal').click()
  await button('Stop & disarm Esc').click()
  await text('Disarmed').first().waitFor()
  await button('Disconnect').click()
  if (!(await page.locator('.advanced-tools[open]').count()))
    await page.locator('.advanced-tools summary').click()
  await button('Start rehearsal').waitFor()
  assert.equal(hits.length, 0)
  await nav('Diagnostics')
  await text('No bridge on this computer').waitFor()
  await shot('offline')
  await text('Sony input').waitFor()
  assert.equal(await page.evaluate(() => typeof window.require), 'undefined')
  await button('Explore demo').click()
  await text('Demo · No output').waitFor()
  await page.locator('svg[data-ruler]').waitFor()
  await page.waitForTimeout(1200)
  const n = hits.length
  await shot('monitor')
  await nav('About')
  assert.deepEqual(await page.locator('.about a').evaluateAll((rows) => rows.map((a) => a.href)), [
    'https://weirdmachine.org/',
    'https://brooklineinteractive.org/',
    'https://communityai.studio/',
  ])
  await page.getByRole('heading', { name: /A PTZ camera with a cinema-level sensor/ }).waitFor()
  assert.match(await page.locator('.byline').innerText(), /with AI in 2026 at/)
  await shot('about')
  await nav('Diagnostics')
  await page.locator('.telemetry').waitFor()
  await shot('diagnostics')
  assert.equal(hits.length, n)
  await button('Demo').click()
  await page.locator('dialog button.choice').first().click()
  server.listen(Number(env.PTZ_TEST_PORT), '127.0.0.1')
  await once(server, 'listening')
  state = 'normal'
  await text('Route verified').first().waitFor()
  await nav('Diagnostics')
  await page.locator('.signal-title').getByText('Disarmed').waitFor()
  await shot('fixture')
  const footer = page.locator('footer')
  await footer.getByText('Companion', { exact: true }).waitFor()
  const original = status.sony
  for (const [listener, label] of [
    ['direct', 'Direct VISCA'],
    ['loopback', 'Sony loopback'],
    ['off', 'Sony off'],
  ]) {
    status.sony = { ...original, listener, activity: null }
    await footer.getByText(label, { exact: true }).waitFor()
    assert.equal(await footer.getByText('Companion').count(), 0)
  }
  status.sony = original
  await footer.getByText('Companion', { exact: true }).waitFor()
  status.armed = true
  status.sony_control.seconds_left = 132
  status.channels.focus.available = false
  status.channels.focus.reason = 'Focus adapter unavailable'
  status.active.zoom = { command: [-0.5] }
  status.channels.zoom.available = false
  await page.locator('.signal-title').getByText('Armed').waitFor()
  await text('Disabled').waitFor()
  await text('Wide').waitFor()
  await shot('armed')
  state = 'invalid'
  await text('Unexpected bridge response').waitFor()
  await page.getByText(/Bridge signal lost while armed/).waitFor()
  assert.equal(await page.locator('svg[data-ruler]').count(), 0)
  state = 'normal'
  status.armed = false
  status.active = {}
  status.channels.zoom.available = true
  status.channels.focus = { target: 'atem', available: true }
  await page.locator('.signal-title').getByText('Disarmed').waitFor()
  await nav('Rig setup')
  await button('Save profile').click()
  await page.locator('[aria-invalid="true"]').first().waitFor()
  await button('Read from bridge').click()
  assert.equal(await field('sony_controller_ip').inputValue(), status.routes.sony.peer)
  await field('site').fill('Studio B')
  await button('Save profile').click()
  await text('Saved').waitFor()
  await shot('setup')
  await nav('Lens marks')
  await button('Copy bridge range and marks').click()
  await page.getByRole('button', { name: 'Use reading for wide mark' }).first().click()
  status.zoom_profile.confirmed_at = 'changed'
  await page.getByText(/lens revision changed/).waitFor()
  assert(await button('Save local marks').isDisabled())
  await button('Copy bridge range and marks').click()
  await button('Save local marks').click()
  await text('Saved locally. Bridge limits are unchanged.').waitFor()
  await shot('lens')
  await app.close()
  await start()
  await nav('Lens marks')
  assert.equal(
    await page.getByLabel('Measured wide').inputValue(),
    String(status.zoom_profile.mount_range[0]),
  )
  await nav('Rig setup')
  await button('Export').click()
  await fakeDialog(home)
  await button('Technician handoff').click()
  await page.getByText(/Saved PTZ-Thief/).waitFor()
  const dir = (await readdir(home)).find((v) => v.startsWith('PTZ-Thief-'))
  const path = join(home, dir, 'rig.bigptz.json')
  const saved = JSON.parse(await readFile(path, 'utf8'))
  assert.deepEqual(saved, { ...fromStatus(status), site: 'Studio B' })
  await button('Close').click()
  await field('lens').fill('New mount')
  await button('Save profile').click()
  await button('Continue').click()
  await text('Saved').waitFor()
  assert.equal(JSON.parse(await readFile(join(home, 'rigs-v2.json'), 'utf8')).rigs[0].marks, null)
  await fakeDialog(path)
  await button('Import').click()
  await page.getByText(/Review the imported/).waitFor()
  await button('Save profile').click()
  await page.getByText(/different rig name/).waitFor()
  await field('site').fill('Studio C')
  await nav('Diagnostics')
  await button('Keep editing').click()
  await button('Save profile').click()
  await text('Saved').waitFor()
  assert.equal(await page.locator('select[aria-label="Saved profiles"] option').count(), 3)
  await button('Delete profile').click()
  await button('Continue').click()
  await text('Profile deleted.').waitFor()
  assert.equal(await field('site').inputValue(), 'Studio B')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(960, 700))
  await nav('Diagnostics')
  await shot('compact')
  await nav('Control')
  if (!(await page.locator('.advanced-tools[open]').count()))
    await page.locator('.advanced-tools summary').click()
  await page.locator('button[aria-pressed]').nth(1).click()
  await page.getByText(/external bridge is running/).waitFor()
  assert(await button('Connect disarmed').isDisabled())
  await page.waitForTimeout(220)
  await shot('busy')
  if (!(await page.locator('.advanced-tools[open]').count()))
    await page.locator('.advanced-tools summary').click()
  await page.locator('button[aria-pressed]').nth(2).click()
  await text('Direct VISCA').waitFor()
  state = 'offline'
  await new Promise((resolve) => server.close(resolve))
  await page.getByRole('checkbox').first().check()
  await mkdir(join(home, '.ptz-thief'), { mode: 0o700 })
  const peer = status.routes.sony.peer
  await writeFile(
    join(home, '.ptz-thief', peer + '-' + status.sony.port + '.json'),
    JSON.stringify({
      version: 'PTZT1',
      peer,
      port: status.sony.port,
      local: 1,
      pid: process.pid,
      key: 'a'.repeat(64),
    }),
    { mode: 0o600 },
  )
  await text('Companion relay detected').waitFor()
  assert(await button('Connect disarmed').isDisabled())
  await page.waitForTimeout(180)
  await shot('shared')
  await nav('Rig setup')
  await button('New rig').click()
  await field('site').fill('Standalone')
  await field('lens').fill('Test lens')
  await field('raveneye_peer').fill('198.51.100.3')
  await button('Save profile').click()
  await text('Saved').waitFor()
  assert(await button('Export').isDisabled())
  state = 'offline'
  await nav('Control')
  if (!(await page.locator('.advanced-tools[open]').count()))
    await page.locator('.advanced-tools summary').click()
  await page.locator('button[aria-pressed]').nth(2).click()
  await page.getByText(/Enter the Sony controller/).waitFor()
  assert(await button('Connect disarmed').isDisabled())
  await page.locator('button[aria-pressed]').nth(1).click()
  await page.getByRole('checkbox').check()
  await button('Connect disarmed').click()
  await page.getByText(/Hardware requires the active control window/).waitFor()
  await page.locator('button[aria-pressed]').first().click()
  await button('Start rehearsal').click()
  await text('Disarmed').first().waitFor()
  await shot('compact-controls')
  await button('Disconnect').click()
  if (!(await page.locator('.advanced-tools[open]').count()))
    await page.locator('.advanced-tools summary').click()
  await button('Start rehearsal').waitFor()
  await nav('Diagnostics')
  await button('Operator guide').click()
  await shot('guide')
  await button('Close').click()
  await app.close()
  await writeFile(join(home, 'rigs-v2.json'), 'broken')
  await start()
  await page.getByText(/Could not read saved rigs/).waitFor()
  await nav('Rig setup')
  assert(await button('Save profile').isDisabled())
  assert.equal(await readFile(join(home, 'rigs-v2.json'), 'utf8'), 'broken')
  assert(hits.length > 0 && hits.every((v) => v === 'GET /status'))
  assert.deepEqual(errors, [])
  console.log(
    'Native UI passed: module export, direct and shared route selection, monitor input labels, rehearsal, Escape, stop, bridge exclusion, standalone rig, hardware disabled in tests, offline, demo, read-only telemetry, invalid/reconnect, editor, revision gate, restart, handoff, import, deletion, compact layout and corrupt library.',
  )
} finally {
  if (app) {
    await app.close().catch(() => {})
  }
  server.closeAllConnections()
  server.close()
  await rm(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 })
}
