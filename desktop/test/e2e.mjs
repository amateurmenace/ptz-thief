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
  await text('No bridge on this computer').waitFor()
  await shot('offline')
  assert.equal(await page.evaluate(() => typeof window.require), 'undefined')
  await button('Explore demo').click()
  await text('Demo · No output').waitFor()
  await page.locator('svg[data-ruler]').waitFor()
  await page.waitForTimeout(1200)
  const n = hits.length
  await shot('monitor')
  await nav('Diagnostics')
  await shot('diagnostics')
  assert.equal(hits.length, n)
  await button('Demo').click()
  await page.locator('dialog button.choice').first().click()
  state = 'normal'
  await text('Route verified').first().waitFor()
  await nav('Monitor')
  await text('Disarmed').waitFor()
  await shot('fixture')
  status.armed = true
  status.sony_control.seconds_left = 132
  status.channels.focus.available = false
  status.channels.focus.reason = 'Focus adapter unavailable'
  status.active.zoom = { command: [-0.5] }
  status.channels.zoom.available = false
  await text('Armed').waitFor()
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
  await text('Disarmed').waitFor()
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
  assert.equal(JSON.parse(await readFile(join(home, 'rigs-v1.json'), 'utf8')).rigs[0].marks, null)
  await fakeDialog(path)
  await button('Import').click()
  await page.getByText(/Review the imported/).waitFor()
  await button('Save profile').click()
  await page.getByText(/different rig name/).waitFor()
  await field('site').fill('Studio C')
  await nav('Monitor')
  await button('Keep editing').click()
  await button('Save profile').click()
  await text('Saved').waitFor()
  assert.equal(await page.locator('select[aria-label="Saved profiles"] option').count(), 3)
  await button('Delete profile').click()
  await button('Continue').click()
  await text('Profile deleted.').waitFor()
  assert.equal(await field('site').inputValue(), 'Studio B')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(960, 700))
  await nav('Monitor')
  await shot('compact')
  await button('Operator guide').click()
  await shot('guide')
  await button('Close').click()
  await app.close()
  await writeFile(join(home, 'rigs-v1.json'), 'broken')
  await start()
  await page.getByText(/Could not read saved rigs/).waitFor()
  await nav('Rig setup')
  assert(await button('Save profile').isDisabled())
  assert.equal(await readFile(join(home, 'rigs-v1.json'), 'utf8'), 'broken')
  assert(hits.length > 0 && hits.every((v) => v === 'GET /status'))
  assert.deepEqual(errors, [])
  console.log(
    'Native UI passed: offline, demo, read-only telemetry, invalid/reconnect, editor, revision gate, restart, handoff, import, deletion, compact layout and corrupt library.',
  )
} finally {
  if (app) {
    await app.evaluate(({ app }) => app.exit()).catch(() => {})
    await app.close().catch(() => {})
  }
  server.closeAllConnections()
  server.close()
  await rm(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 })
}
