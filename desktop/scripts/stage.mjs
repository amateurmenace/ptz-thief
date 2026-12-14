import { modules } from './runtime.mjs'
import { checkWindowsIcons } from './icons.mjs'
import { listPackage, extractFile } from '@electron/asar'
import { mkdir, rm, readFile, copyFile, writeFile, readdir, lstat, rename } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const { version } = JSON.parse(await readFile('package.json', 'utf8'))
assert(/^\d+\.\d+\.\d+$/.test(version))
const target = process.argv[2] || 'all'
assert(['all', 'windows', 'mac'].includes(target))
const out = 'release/v' + version
const temp = out + '.new'
const prefix = 'PTZ-Thief-' + version + '-'
const packages = {
  mac: ['macOS-universal.dmg', 'PTZ Thief-darwin-universal/PTZ Thief.app/Contents/Resources'],
  windows: ['Windows-x64-Setup.exe', 'PTZ Thief-win32-x64/resources'],
}
const allowed = [
  'main.cjs',
  'preload.cjs',
  'package.json',
  'web',
  'web/app.js',
  'web/app.css',
  'web/mark.svg',
  'web/ptz-thief.svg',
  'web/rig.svg',
  'web/index.html',
  'web/inter-latin-wght-normal.woff2',
  'web/space-grotesk-latin-wght-normal.woff2',
  'web/ibm-plex-mono-latin-500-normal.woff2',
].sort()
function check(name, buffer) {
  if (/\.woff2$/.test(name)) return
  const text = buffer.toString('utf8')
  assert(
    !/(?:\b(?:10\.\d{1,3}\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)\d{1,3}\.\d{1,3}\b|\/(?:Users|home)\/[\w.-]+\/|[A-Z]:\\Users\\|-----BEGIN [A-Z ]*PRIVATE KEY-----)/i.test(
      text,
    ),
    'Review possible private content in ' + name,
  )
}
const hash = (buf) => createHash('sha256').update(buf).digest('hex')
async function plain(file) {
  const stat = await lstat(file)
  assert(stat.isFile() && !stat.isSymbolicLink(), file)
  return readFile(file)
}
await rm(temp, { recursive: true, force: true })
await mkdir(temp, { recursive: true })
const sums = []
async function add(name, buffer) {
  await writeFile(join(temp, name), buffer)
  sums.push(hash(buffer) + '  ' + name)
}
const moduleFile = 'ptz-thief-relay.tgz'
const companion = await plain(join('.tmp', moduleFile))
for (const file of [
  'main.js',
  'package.json',
  'companion/manifest.json',
  'companion/HELP.md',
  'companion/THIRD-PARTY.txt',
]) {
  check(file, await plain(join('.tmp/companion/pkg', file)))
}
let notices = ''
for (const [key, [suffix, path]] of Object.entries(packages)) {
  if (key !== target && target !== 'all') continue
  const base = join('dist', path)
  assert.equal(hash(await plain(join(base, moduleFile))), hash(companion), 'Stale Companion package')
  const asar = join(base, 'app.asar')
  const entries = listPackage(asar)
    .map((e) => e.replaceAll('\\', '/').slice(1))
    .sort()
  assert.deepEqual(entries, allowed, 'Review packaged file list')
  for (const entry of allowed) {
    if (entry === 'web') continue
    const data = extractFile(asar, entry)
    check(entry, data)
    if (entry === 'web/ptz-thief.svg')
      assert(data.equals(await plain('assets/lookout/ptz-thief.svg')), 'Unexpected desktop logo')
    if (entry === 'web/app.js') {
      for (const label of [
        'connect-bridge',
        'Arm controls',
        'Webcam / ATEM USB',
        'Sony signal',
        'direct_supported',
        'Setup check',
        'Recall lab',
        'Teleprompter',
        'Studio clock',
        'Open display',
        'Transition seconds',
      ])
        assert(data.includes(label), key + ' app is missing ' + label)
    }
    if (entry === 'package.json') assert.equal(JSON.parse(data.toString()).version, version)
    else assert.equal(hash(data), hash(await plain(join('.build', entry))), 'Stale build: ' + entry)
  }
  const runtime = join(base, 'runtime')
  const prepared = join('.tmp', 'runtime-' + (key === 'mac' ? 'darwin' : 'win32'))
  const contents = async (folder) =>
    (await readdir(folder, { recursive: true, withFileTypes: true }))
      .flatMap((d) => {
        assert(!d.isSymbolicLink(), 'Runtime symlink')
        return d.isFile()
          ? [
              join(d.parentPath, d.name)
                .slice(folder.length + 1)
                .replaceAll('\\', '/'),
            ]
          : []
      })
      .sort()
  const files = await contents(runtime)
  assert.deepEqual(files, await contents(prepared), 'Runtime files changed since packaging')
  assert.deepEqual(
    files.filter((name) => name.startsWith('engine/')),
    modules.map((name) => 'engine/' + name).sort(),
  )
  for (const file of files) {
    const data = await plain(join(runtime, file))
    assert.equal(hash(data), hash(await plain(join(prepared, file))), 'Runtime mismatch ' + file)
    if (file.startsWith('engine/')) {
      assert.equal(hash(data), hash(await plain(file)), 'Stale engine module ' + file)
      check(file, data)
    }
  }
  console.log('Verified embedded runtime', key, files.length, 'files')
  const notice = (await plain(join(base, 'THIRD-PARTY-NOTICES.txt'))).toString()
  assert(notice.includes('lucide-react') && notice.includes('electron ') && notice.includes('zod '))
  for (const file of ['BMDSwitcherAPI.h', 'BMDSwitcherAPIDispatch.cpp', 'BMDSwitcherAPI.idl']) {
    assert(notice.includes('Blackmagic ATEM Switchers SDK · ' + file))
    assert((await plain(join(runtime, file))).equals(await plain('native/sdk/' + file)))
  }
  assert(files.includes(key === 'windows' ? '_ctypes.pyd' : 'atem-focus'))
  assert(
    files.includes(
      key === 'windows' ? 'libffi-8.dll' : 'PTZ Thief Frame Check.app/Contents/MacOS/FrameCheck',
    ),
  )
  assert(notice.includes('CPython 3.14.11') && notice.includes('Python Software Foundation'))
  if (key === 'windows')
    assert(notice.includes('NSIS 3.12') && notice.includes('Microsoft Distributable Code'))
  if (notice.length > notices.length) notices = notice
  const name = prefix + suffix
  const buf = await plain(join('dist', name))
  if (key === 'mac') {
    const icon = await plain('assets/lookout/PTZ Thief.icns')
    assert(icon.equals(await plain(join(base, 'electron.icns'))), 'Unexpected Mac icon')
  } else {
    const icon = await plain('assets/lookout/PTZ Thief.ico')
    checkWindowsIcons(icon, await plain(join(base, '..', 'PTZ Thief.exe')), 'PTZ Thief.exe')
    checkWindowsIcons(icon, buf, name)
  }
  assert(
    buf.length > 50_000_000 &&
      (key === 'windows'
        ? buf.toString('ascii', 0, 2) === 'MZ'
        : buf.toString('ascii', buf.length - 512, buf.length - 508) === 'koly'),
  )
  await add(name, buf)
  console.log('Checked package', name)
}
const terms = await plain('LICENSE')
assert(terms.equals(await plain('../LICENSE')), 'Mismatched project licenses')
assert(notices.includes(terms.toString()), 'Missing project license')
await add('LICENSE.txt', terms)
await add('THIRD-PARTY-NOTICES.txt', Buffer.from(notices))
await add(moduleFile, companion)
for (const doc of [
  'INSTALL.md',
  'RELEASE-NOTES.md',
  'COMPANION.md',
  'BRIDGE.md',
  'MULTI-RIG.md',
  'CONTROLLER-ATEM.md',
]) {
  const buf = await plain(join('docs', doc))
  check(doc, buf)
  await add(doc, buf)
}
await writeFile(join(temp, 'SHA256SUMS.txt'), sums.join('\n') + '\n')
await rm(out, { recursive: true, force: true })
await rename(temp, out)
for (const line of sums) {
  const [expected, name] = line.split('  ')
  assert.equal(hash(await readFile(join(out, name))), expected)
}
console.log('Verified', sums.length, 'checksums in', out)
// Explicitly allowlist distributable code. Never traverse local profile or capture data.
if (target === 'all') {
  const files = [
    '.gitignore',
    '.gitattributes',
    'README.md',
    'LICENSE',
    'package-lock.json',
    'package.json',
    'tsconfig.json',
    'assets/mark.svg',
    'assets/lookout/ptz-thief.svg',
    'assets/lookout/PTZ Thief.icns',
    'assets/lookout/PTZ Thief.ico',
    ...modules.map((file) => 'engine/' + file),
    'engine-snapshot.sha256',
    'scripts/snapshot.py',
    'scripts/runtime.mjs',
    'scripts/prepare.mjs',
    'test/worker.py',
    'test/legacy.py',
    'native/bridge.cpp',
    'native/build.sh',
    'native/framing.mm',
    'native/picture.hpp',
    'native/sdk/BMDSwitcherAPI.h',
    'native/sdk/BMDSwitcherAPIDispatch.cpp',
    'native/sdk/BMDSwitcherAPI.idl',
    'src/host/embedded.ts',
    'src/core/drivers.ts',
    'src/host/packages.ts',
    'src/host/vendor.ts',
    'test/drivers.test.ts',
    'docs/CONTROLLER-ATEM.md',
    'src/ui/Tools.tsx',
    'docs/recall-lab.png',
    'docs/setup-check.png',
    'docs/guide-sony.png',
    'test/runtime.test.ts',
    'src/core/engine.ts',
    'src/host/engine.ts',
    'src/ui/Control.tsx',
    'src/ui/Studio.tsx',
    'src/ui/PreviewDrive.tsx',
    'src/ui/Presenter.tsx',
    'src/ui/presenter.css',
    'src/core/presenter.ts',
    'src/ui/Transitions.tsx',
    'src/core/transitions.ts',
    'test/presenter-ui.mjs',
    'test/presenter.test.ts',
    'test/transition-contract.py',
    'docs/prompter.png',
    'docs/clock.png',
    'src/ui/studio.css',
    'src/host/studio.ts',
    'src/core/studio.ts',
    'test/studio-fixture.ts',
    'test/studio.test.ts',
    'test/studio-ui.mjs',
    'test/overlay-ui.mjs',
    'docs/BRIDGE.md',
    'docs/studio.png',
    'docs/preset-check.png',
    'docs/rehearsal.png',
    'docs/ENGINE.md',
    'docs/COMPANION.md',
    'docs/control.png',
    'docs/companion.png',
    'relay/main.cjs',
    'relay/manifest.json',
    'relay/transport.cjs',
    'relay/HELP.md',
    'scripts/relay.mjs',
    'src/host/relay.ts',
    'test/shared.py',
    'test/relay.test.ts',
    'src/core/api.ts',
    'src/core/demo.ts',
    'src/core/status.ts',
    'src/core/handoff.ts',
    'src/core/profile.ts',
    'src/host/main.ts',
    'src/host/inspect.ts',
    'src/host/preload.ts',
    'src/host/service.ts',
    'src/host/storage.ts',
    'src/ui/app.css',
    'src/ui/guide.css',
    'src/ui/Guide.tsx',
    'src/ui/Preview.tsx',
    'src/ui/app.tsx',
    'src/ui/index.html',
    'src/ui/types.d.ts',
    'src/ui/common.tsx',
    'src/ui/feed.ts',
    'src/ui/Diagnostics.tsx',
    'src/ui/Lens.tsx',
    'src/ui/Telemetry.tsx',
    'src/ui/FocusWheel.tsx',
    'src/ui/FocusAssist.tsx',
    'src/ui/Journal.tsx',
    'src/core/shift.ts',
    'src/ui/ShotCheck.tsx',
    'test/shift.test.ts',
    'src/ui/ImagePanel.tsx',
    'src/ui/Scene.ts',
    'src/ui/Workspace.tsx',
    'src/ui/workspace.css',
    'src/ui/Multi.tsx',
    'src/ui/multi.css',
    'src/core/multi.ts',
    'src/host/multi.ts',
    'test/desk.py',
    'test/peers.py',
    'test/multi.test.ts',
    'test/multi-ui.mjs',
    'native/image.hpp',
    'docs/MULTI-RIG.md',
    'docs/multi-rig.png',
    'src/ui/Setup.tsx',
    'scripts/build.mjs',
    'scripts/stage.mjs',
    'scripts/smoke.mjs',
    'scripts/compat.mjs',
    'scripts/package.mjs',
    'scripts/build-id.mjs',
    'scripts/transfer/Sign.command',
    'scripts/transfer/Windows.ps1',
    'scripts/transfer/prepare.py',
    'scripts/transfer/Mac.txt',
    'scripts/transfer/Windows.txt',
    'scripts/rig-art.mjs',
    'scripts/icons.mjs',
    'scripts/installer.nsi',
    'test/core.test.ts',
    'test/http.test.ts',
    'test/e2e.mjs',
    'test/guide-ui.mjs',
    'test/identity.test.mjs',
    'test/engine-compat.py',
    'docs/monitor.png',
    'docs/INSTALL.md',
    'docs/RELEASE-NOTES.md',
    'docs/RELEASING.md',
  ]
  const source = 'release/local-source-v' + version
  await rm(source, { recursive: true, force: true })
  for (const file of files) {
    check(file, await plain(file))
    const dest = join(source, 'desktop', file)
    await mkdir(join(dest, '..'), { recursive: true })
    await copyFile(file, dest)
  }
  const workflow = '.github/workflows/ptz-thief-desktop.yml'
  await mkdir(join(source, '.github/workflows'), { recursive: true })
  check(workflow, await plain('../' + workflow))
  await copyFile('../' + workflow, join(source, workflow))
  await copyFile('LICENSE', join(source, 'LICENSE'))
  await writeFile(
    join(source, 'README.md'),
    '# PTZ Thief\n\nDesigned and developed by [Stephen Walter](https://weirdmachine.org/) with AI in 2026 at [Brookline Interactive Group](https://brooklineinteractive.org/). [License](LICENSE) requires credit and public hosted repositories.\n\nIntegrated desktop camera control for macOS and Windows. See the [installation guide](desktop/docs/INSTALL.md) and [project documentation](desktop/README.md).\n',
  )
  console.log('Standalone source prepared:', (await readdir(source, { recursive: true })).length, 'entries')
}
