// Fake text files and isolated Electron windows. No Studio, bridge or camera.
import { _electron } from 'playwright-core'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { once } from 'node:events'
import { createServer } from 'node:http'
import assert from 'node:assert/strict'
const home = await mkdtemp(resolve('.tmp/outputs-'))
const hits = [],
  errors = []
const server = createServer((req, res) => {
  hits.push(req.url)
  res.destroy()
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const app = await _electron.launch({
  args: ['.'],
  env: { ...process.env, PTZ_TEST_HOME: home, PTZ_TEST_PORT: String(server.address().port) },
  timeout: 18000,
})
const page = await app.firstWindow()
const listen = (window) => {
  window.setDefaultTimeout(5000)
  window.on('pageerror', (e) => errors.push(e.message))
  window.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text())
  })
}
listen(page)
app.on('window', listen)
const btn = (name) => page.getByRole('button', { name, exact: true })
const view = async (name) => {
  const tools = name === 'Prompter' || name === 'Clock'
  await page
    .locator('nav')
    .getByText(tools ? 'Tool Suite' : name, { exact: true })
    .click()
  if (tools) {
    await page.locator('.tool-list').waitFor()
    await btn(name).click()
  }
}
const capture = async (name, w = page) => {
  await w.evaluate(() => document.fonts.ready)
  await w.waitForTimeout(170)
  assert(await w.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await w.screenshot({ path: '.tmp/' + name + '.png', scale: 'css' })
}
const open = async () => {
  const pending = app.waitForEvent('window', { timeout: 6000 })
  await btn('Open display').click()
  const output = await pending
  await output.locator('.present-screen.external').waitFor()
  assert(await output.evaluate(() => !window.ptz && !window.require && !document.querySelector('nav')))
  return output
}
const resize = (width, height) =>
  app.evaluate(
    ({ BrowserWindow }, [width, height]) =>
      BrowserWindow.getAllWindows()
        .find((w) => !w.webContents.getURL().includes('#'))
        .setSize(width, height),
    [width, height],
  )
// Playback continues throughout the independent clock and cue checks. Supply
// enough copy to stay on air on slower Windows runners before pressing Pause.
const script =
  'On tonight’s show, we meet the people behind the camera.\n\nLet’s hear from the studio audience first.\n\nThis is a rehearsal. Welcome to the control room.' +
  '\n\nWhile the clock runs, the presenter continues reading the next segment of the rehearsal.'.repeat(40)
try {
  await btn('Preset times').click()
  await page.getByLabel('Destination preset').selectOption('2')
  await page.getByLabel('Transition seconds').fill('5.5')
  await btn('Save time').click()
  await btn('Done').click()
  await btn('Preset times').click()
  await page.getByLabel('Destination preset').selectOption('2')
  assert.equal(await page.getByLabel('Transition seconds').inputValue(), '5.5')
  const profile = join(home, 'preset-transitions.json')
  await app.evaluate(({ dialog }, path) => {
    dialog.showSaveDialog = async () => ({ filePath: path, canceled: false })
  }, profile)
  await btn('Export JSON').click()
  await page.getByText('Exported saved times.').waitFor()
  assert.deepEqual(JSON.parse(await readFile(profile, 'utf8')), {
    schema: 1,
    camera: 'Demo',
    seconds: { 2: 5.5 },
  })
  await btn('Auto').click()
  await page.getByLabel('Import preset times').setInputFiles(profile)
  await btn('Replace draft').click()
  await page.getByLabel('Destination preset').selectOption('2')
  assert.equal(await page.getByLabel('Transition seconds').inputValue(), '5.5')
  await capture('preset-times')
  await btn('Done').click()
  await view('Prompter')
  await capture('prompter')
  await btn('Clear sample').click()
  assert(await btn('Play').isDisabled())
  await page.getByLabel('Script', { exact: true }).fill(script)
  await btn('Play').click()
  await page.waitForFunction(() => document.querySelector('.reading-copy').style.transform.includes('-'))
  await btn('Faster').click()
  await page.getByText('135 wpm', { exact: true }).waitFor()
  await btn('Pause').click()
  await btn('Next paragraph').click()
  const pos = () => page.getByLabel('Script position').evaluate((el) => el.valueAsNumber)
  assert((await pos()) > 0)
  await btn('Restart script').click()
  assert.equal(await pos(), 0)
  const display = await open()
  await display.getByText(/On tonight/).waitFor()
  await page.getByLabel('Mirror text for glass').check()
  await display.waitForFunction(() =>
    getComputedStyle(document.querySelector('.read-face')).transform.startsWith('matrix(-1'),
  )
  await page.getByLabel('Mirror text for glass').uncheck()
  await btn('Play').click()
  await view('Clock')
  await capture('clock')
  const clock = await open()
  await clock.getByText('05:00', { exact: true }).waitFor()
  await btn('Open display').click()
  assert.equal(app.windows().length, 3)
  await page.getByLabel('Minutes', { exact: true }).fill('0')
  await page.getByLabel('Seconds', { exact: true }).fill('1')
  await btn('Set time').click()
  await clock.locator('[data-tone="warn"]').waitFor()
  await btn('Start').click()
  await clock.locator('[data-tone="over"]').waitFor()
  await btn('+1 min').click()
  await clock.locator('[data-tone="normal"]').waitFor()
  await btn('Wrap up').click()
  for (const w of [display, clock])
    await w
      .locator('.present-cue')
      .getByText('Wrap up', { exact: true })
      .or(w.locator('.present-cue'))
      .first()
      .waitFor()
  await capture('presenter-display', display)
  await btn('Clear cue').click()
  for (const w of [display, clock]) await w.locator('.present-cue').waitFor({ state: 'detached' })
  await btn('Stopwatch').click()
  await btn('Start').click()
  await clock.getByText('00:01', { exact: true }).waitFor()
  await btn('Pause').click()
  await btn('Time of day').click()
  await page.getByLabel('24-hour time').check()
  await clock.getByText('Local time', { exact: true }).waitFor()
  await btn('Countdown').click()
  await btn('5m').click()
  await resize(960, 700)
  await capture('clock-small')
  await view('Prompter')
  assert((await pos()) > 0)
  await btn('Pause').click()
  await capture('prompter-small')
  const target = join(home, 'saved.txt')
  await app.evaluate(({ dialog }, path) => {
    dialog.showSaveDialog = async () => ({ filePath: path, canceled: false })
  }, target)
  await btn('Save .txt').click()
  await page.waitForTimeout(250)
  assert.equal(await readFile(target, 'utf8'), script)
  const imported = 'Just a text file. <script>neverRun()</script>'
  await page
    .locator('input[type=file]')
    .setInputFiles({ name: 'draft.txt', mimeType: 'text/plain', buffer: Buffer.from(imported) })
  await btn('Replace script').click()
  await display.getByText(imported, { exact: true }).waitFor()
  await btn('Play').click()
  await page.reload()
  await view('Prompter')
  assert.equal(await page.getByLabel('Script', { exact: true }).inputValue(), imported)
  assert(await btn('Play').isEnabled())
  assert.equal(await pos(), 0)
  await display.close()
  await clock.close()
  assert.deepEqual(hits, [])
  assert.deepEqual(errors, [])
  console.log(
    'Presenter UI passed. Two independent displays, script playback and files, mirror, cues, clock, overtime, layout, paused reload and zero bridge traffic.',
  )
} catch (e) {
  console.error(e, errors, hits)
  await page.screenshot({ path: '.tmp/presenter-error.png', scale: 'css' }).catch(() => {})
  throw e
} finally {
  await app.close()
  server.closeAllConnections()
  server.close()
  await rm(home, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 })
}
