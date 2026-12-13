import { _electron } from 'playwright-core'
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import assert from 'node:assert/strict'
import { examples } from '../src/core/multi.ts'
const home = await mkdtemp(resolve('.tmp/desk-ui-'))
const env = { ...process.env, PTZ_TEST_HOME: home }
const errors = []
let app, page
const button = (name) => page.getByRole('button', { name, exact: true })
const row = (n) => page.locator('[data-slot="01-0' + n + '"]')
const capture = async (name) => {
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await page.screenshot({ path: '.tmp/' + name + '.png', scale: 'css' })
}
const open = async () => {
  app = await _electron.launch({ args: ['.'], env, timeout: 20000 })
  page = await app.firstWindow()
  page.setDefaultTimeout(6500)
  page.on('pageerror', (e) => errors.push(e.message))
  await button('Multi-rig').click()
  await page.locator('.multi .rig-list').waitFor()
  await page.evaluate(() => document.fonts.ready)
}
try {
  await open()
  await capture('multi-setup')
  await button('Try two virtual rigs').click()
  await button('Arm simulation').click()
  assert(await button('Control').isEnabled())
  await button('Diagnostics').click()
  await page
    .getByText(/Multi-rig simulation/)
    .first()
    .waitFor()
  await page.waitForTimeout(1500)
  await button('Multi-rig').click()
  await page
    .getByText(/Sony 01-05 · Armed/)
    .first()
    .waitFor()
  await button('Pan · 0').click()
  await button('Pan · 1').waitFor()
  await button('Zoom · 0').click()
  await button('Zoom · 1').waitFor()
  await button('Focus · 0').click()
  await button('Focus · 1').waitFor()
  await button('Store').click()
  await row(5)
    .getByText(/1 saved/)
    .waitFor()
  await capture('multi-desk')
  await button('Sony 01-06').click()
  await row(6)
    .getByText(/Selected/)
    .first()
    .waitFor()
  await button('Arm simulation').click()
  assert(await button('Focus · 0').isDisabled())
  assert(await button('Guide').isDisabled())
  await button('Stop & select').click()
  assert(await button('Arm simulation').isDisabled())
  await button('Sony 01-05').click()
  await button('Arm simulation').click()
  await button('Guide').click()
  await page.getByText(/Guide to preset 1/).waitFor()
  await page.keyboard.press('Escape')
  await button('Arm simulation').waitFor()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(960, 680))
  await page.waitForTimeout(250)
  await capture('multi-small')
  await button('Disconnect all').click()
  await button('Try two virtual rigs').waitFor()
  assert(await button('Control').isEnabled())
  await app.close()
  app = undefined
  const library = JSON.stringify({ version: 2, rigs: examples, selected: examples[1].id })
  const file = join(home, 'rigs-v2.json')
  await writeFile(file, library)
  await open()
  await page.getByRole('checkbox', { name: /Pocket 6K/ }).check()
  await button('Connect hardware').click()
  await page.getByText('Hardware disabled in tests.').waitFor()
  await button('Rehearse selected').click()
  await button('Arm simulation').click()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].emit('blur'))
  await button('Arm simulation').waitFor()
  await button('Arm simulation').click()
  await page.getByRole('button', { name: /Stop all/ }).click()
  await button('Arm simulation').waitFor()
  await button('Disconnect all').click()
  await button('Rehearse selected').waitFor()
  assert.equal(await readFile(file, 'utf8'), library)
  assert.deepEqual(errors, [])
  console.log(
    'PASS · Multi-rig window, isolated examples, saved set, hardware refusal, switching, presets, Escape, blur, stop and disconnect',
  )
} finally {
  await app?.close()
  await rm(home, { recursive: true, force: true, maxRetries: 5 })
}
