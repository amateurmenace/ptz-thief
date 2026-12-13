import assert from 'node:assert/strict'
import test from 'node:test'
import { writeFile, access } from 'node:fs/promises'
import {
  downloadPage,
  missing,
  matchesDownload,
  packages,
  sizeGB,
  type Check,
} from '../src/core/drivers.ts'
import { checkFiles, selectPkg, checkTeam, install, SetupError } from '../src/host/packages.ts'
const mac: Check = { mac: true, sdk: true, atem: false, video: false, preview: true }
const win = { ...mac, mac: false, preview: false }
const a = missing(mac, 'atem')!
const v = missing(mac, 'video')!
const w = missing(win, 'atem')!
test('only offers missing supported components, respecting the installed runtime', () => {
  assert.equal(a.platform, 'Mac OS X')
  assert.equal(w.platform, 'Windows')
  assert.equal(v.component, 'video')
  assert.equal(sizeGB(a), '5.19 GB')
  assert.equal(sizeGB(w), '4.96 GB')
  assert.equal(sizeGB(v), '1.05 GB')
  assert.equal(missing(win, 'video'), undefined)
  assert.equal(missing({ ...mac, preview: false }, 'video'), undefined)
  for (const p of packages) {
    const check = p.platform === 'Windows' ? win : mac
    assert.equal(missing({ ...check, [p.component]: true }, p.component), undefined)
    assert.equal(missing({ ...check, sdk: false }, p.component), undefined)
  }
  for (const input of [null, {}, ['video'], 'firmware', '__proto__', 'https://example.invalid'])
    assert.equal(missing(mac, input), undefined)
})
test('pins exact public vendor download, hostname, platform, size and single URL', () => {
  for (const p of packages) {
    const url = 'https://sw.blackmagicdesign.com/release/' + p.archive + '?token=temporary'
    const valid = (...chain: string[]) => matchesDownload(p, p.archive, p.bytes, chain)
    assert.equal(new URL(downloadPage(p)).host, 'www.blackmagicdesign.com')
    assert.equal(
      decodeURI(new URL(downloadPage(p)).pathname),
      '/support/download/' + p.release + '/' + p.platform,
    )
    assert.ok(valid(url))
    assert.ok(!valid() && !valid(url, url))
    for (const attack of [
      'invalid',
      url.replace('https', 'http'),
      url.replace('.com/', '.com.evil.invalid/'),
      url.replace('sw.', 'user@sw.'),
      url.replace('.com/', '.com:8888/'),
      url.replace('.zip', '.exe'),
    ])
      assert.ok(!valid(attack))
    assert.ok(!matchesDownload(p, p.archive, p.bytes - 1, [url]))
    assert.ok(!matchesDownload(p, 'wrong.zip', p.bytes, [url]))
  }
})
test('refuses unexpected members before extracting any installer', () => {
  for (const p of packages) {
    checkFiles(p, p.files.toReversed())
    for (const names of [
      [],
      [...p.files, 'other'],
      ['../' + p.unpack],
      p.files.map((n) => (n === p.unpack ? '../' + n : n)),
      [...p.files, p.unpack],
    ])
      assert.throws(() => checkFiles(p, names), SetupError)
  }
  assert.throws(
    () =>
      checkFiles(
        w,
        w.files.map(() => w.unpack),
      ),
    SetupError,
  )
})
test('checks the exact Mac package for each component and the signing leaf', () => {
  const atem = 'Install ATEM 10.4.pkg',
    video = 'Install Desktop Video 16.6.pkg'
  assert.equal(selectPkg([atem, 'Uninstall ATEM.pkg', 'Read Me.pdf'], a), atem)
  assert.equal(selectPkg([video], v), video)
  for (const names of [
    [video],
    [atem, video],
    ['Uninstall ATEM 10.4.pkg'],
    ['Install ATEM 99.pkg'],
    ['../' + atem],
  ])
    assert.throws(() => selectPkg(names, a), SetupError)
  const real = '    1. Developer ID Installer: Blackmagic Design Inc (9ZGFBWLSYP)'
  checkTeam('Certificate Chain:\n' + real + '\n    2. Developer ID Certification Authority')
  for (const invalid of [
    real.replace('1.', '2.'),
    real.replace('9ZG', 'ABC'),
    real.replace('Inc', 'Other'),
    real + ' Extra',
    real.replace('Installer', 'Application'),
  ])
    assert.throws(() => checkTeam(invalid), SetupError)
})
test('pre-cancelled setup never fetches or launches', async () => {
  if (!['darwin', 'win32'].includes(process.platform)) return
  const cancelled = new AbortController()
  cancelled.abort()
  await assert.rejects(
    install(
      process.platform === 'darwin' ? a : w,
      cancelled.signal,
      () => assert.fail(),
      async () => assert.fail(),
      async () => assert.fail(),
    ),
    { name: 'AbortError' },
  )
})
test('truncated archive cannot reach launch and is removed', async () => {
  if (!['darwin', 'win32'].includes(process.platform)) return
  let file = ''
  const p = process.platform === 'darwin' ? a : w
  await assert.rejects(
    install(
      { ...p, bytes: 512 },
      new AbortController().signal,
      (s) => assert.equal(s.phase, 'checking'),
      async (_, path) => {
        file = path
        await writeFile(path, 'incomplete')
      },
      async () => assert.fail(),
    ),
    /Incomplete download|Free at least/,
  )
  if (file) await assert.rejects(access(file), { code: 'ENOENT' })
})
