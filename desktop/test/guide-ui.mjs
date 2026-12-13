import { _electron } from 'playwright-core'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import assert from 'node:assert/strict'
const home = await mkdtemp(resolve('.tmp/guide-'))
let app
try {
  app = await _electron.launch({
    args: ['.'],
    env: { ...process.env, PTZ_TEST_HOME: home, PTZ_TEST_PORT: '1' },
  })
  const page = await app.firstWindow()
  page.setDefaultTimeout(4500)
  const errors = []
  page.on('pageerror', (err) => errors.push(String(err)))
  const btn = (name) => page.getByRole('button', { name, exact: true })
  const guide = page.getByRole('dialog', { name: 'Guided setup' })
  const next = () => guide.locator('.walk-foot button.primary').click()
  const checkSize = async () =>
    assert.equal(
      await guide.evaluate(
        (d) =>
          d.scrollWidth <= d.clientWidth &&
          d.scrollHeight <= d.clientHeight &&
          d.querySelector('.walk-body').scrollWidth <= d.querySelector('.walk-body').clientWidth,
      ),
      true,
    )
  const shot = async (name) => {
    await checkSize()
    await guide.screenshot({ path: '.tmp/guide-' + name + '.png', scale: 'css' })
  }
  await btn('Guided setup').waitFor()
  assert.equal((await page.evaluate(() => window.ptz.inspect('atem', {}))).ok, false)
  await app.evaluate(({ ipcMain }) => {
    for (const name of ['adapters', 'drivers', 'inspect']) ipcMain.removeHandler(name)
    ipcMain.handle('adapters', () =>
      ['Studio LAN', 'Gimbal Wi-Fi', 'Camera control'].map((label, i) => ({
        device: 'en' + i,
        label,
        address: ['192.0.2.2', '198.51.100.2', '203.0.113.2'][i],
        prefix: '24',
      })),
    )
    ipcMain.handle('drivers', () => ({ sdk: true, atem: true, video: true, mac: true, preview: true }))
    let allow = false
    ipcMain.handle('inspect', (_e, k, p) => {
      if (!allow) {
        allow = true
        return { ok: false, message: 'macOS blocked Local Network access. Allow PTZ Thief.' }
      }
      return {
        ok: true,
        message: k === 'atem' ? 'Simulated HDMI 6 focus available.' : 'Simulated route matched.',
      }
    })
  })
  await btn('Guided setup').click()
  await shot('start')
  await guide.getByLabel('Rig name').fill('Studio A')
  await guide.getByLabel('Mounted lens').fill('18–135mm STM')
  await next()
  await btn('Check software & drivers').click()
  await page
    .getByRole('dialog', { name: 'Setup check' })
    .getByRole('button', { name: 'Close', exact: true })
    .click()
  await shot('software')
  await next()
  const route = async (ip, src, label) => {
    await guide.locator('input:not([type="checkbox"])').fill(ip)
    await guide.locator('select').selectOption(src)
    await btn(label).click()
  }
  await route('192.0.2.10', '192.0.2.2', 'Check Sony route')
  await btn('Open Local Network settings').waitFor()
  await btn('Show this copy in Finder').waitFor()
  await shot('blocked')
  await btn('Check Sony route').click()
  await guide.getByText('Simulated route matched.').waitFor()
  await guide.getByRole('checkbox').check()
  await shot('sony')
  await next()
  await route('198.51.100.1', '198.51.100.2', 'Check network route')
  await guide.getByRole('checkbox').check()
  await next()
  for (const [index, value] of ['400', '3600', '500', '3400'].entries())
    await guide.getByRole('spinbutton').nth(index).fill(value)
  await guide.getByRole('checkbox').check()
  await next()
  await route('203.0.113.8', '203.0.113.2', 'Check HDMI 6')
  await guide.getByRole('checkbox').check()
  await shot('atem')
  await next()
  await guide.getByRole('checkbox').check()
  await next()
  await shot('review')
  await btn('Save rig').click()
  await guide.waitFor({ state: 'hidden' })
  const file = join(home, 'rigs-v2.json')
  const saved = await readFile(file, 'utf8')
  const rig = JSON.parse(saved).rigs[0]
  assert.equal(rig.plan.sony_slot, 5)
  assert.equal(rig.plan.atem_input, 6)
  assert.equal(rig.plan.visca_bind_ip, '192.0.2.2')
  assert.equal(rig.marks.wide, 500)
  await btn('Guided setup').click()
  await btn('Check saved connections').click()
  await guide.getByText(/All three routes matched/).waitFor()
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(980, 670))
  await guide.locator('aside button').nth(5).click()
  await shot('compact')
  await guide.locator('input:not([type="checkbox"])').fill('203.0.113.19')
  await page.keyboard.press('Escape')
  await btn('Discard edits').click()
  assert.equal(await readFile(file, 'utf8'), saved)
  assert.deepEqual(errors, [])
  console.log(
    'Guided setup passed. Clean start, drivers, blocked permission, route recheck, separate zoom and ATEM, review, save, compact layout, preserve original.',
  )
} finally {
  await app?.close()
  await rm(home, { recursive: true, force: true })
}
