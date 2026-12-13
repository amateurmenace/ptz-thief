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
let notices = ''
for (const [key, [suffix, path]] of Object.entries(packages)) {
  if (key !== target && target !== 'all') continue
  const base = join('dist', path)
  const asar = join(base, 'app.asar')
  const entries = listPackage(asar)
    .map((e) => e.replaceAll('\\', '/').slice(1))
    .sort()
  assert.deepEqual(entries, allowed, 'Review packaged file list')
  for (const entry of allowed) {
    if (entry === 'web') continue
    const data = extractFile(asar, entry)
    check(entry, data)
    if (entry === 'package.json') assert.equal(JSON.parse(data.toString()).version, version)
    else assert.equal(hash(data), hash(await plain(join('.build', entry))), 'Stale build: ' + entry)
  }
  const notice = (await plain(join(base, 'THIRD-PARTY-NOTICES.txt'))).toString()
  assert(notice.includes('lucide-react') && notice.includes('electron ') && notice.includes('zod '))
  if (key === 'windows') assert(notice.includes('NSIS 3.12'))
  if (notice.length > notices.length) notices = notice
  const name = prefix + suffix
  const buf = await plain(join('dist', name))
  assert(
    buf.length > 50_000_000 &&
      (key === 'windows'
        ? buf.toString('ascii', 0, 2) === 'MZ'
        : buf.toString('ascii', buf.length - 512, buf.length - 508) === 'koly'),
  )
  await add(name, buf)
  console.log('Checked package', name)
}
await add('THIRD-PARTY-NOTICES.txt', Buffer.from(notices))
for (const doc of ['INSTALL.md', 'RELEASE-NOTES.md']) {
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
// Public source is a standalone allowlist, with no dependency on a parent Git checkout.
if (target === 'all') {
  const files = [
    '.gitignore',
    'README.md',
    'package-lock.json',
    'package.json',
    'tsconfig.json',
    'assets/mark.svg',
    'src/core/api.ts',
    'src/core/demo.ts',
    'src/core/status.ts',
    'src/core/handoff.ts',
    'src/core/profile.ts',
    'src/host/main.ts',
    'src/host/preload.ts',
    'src/host/service.ts',
    'src/host/storage.ts',
    'src/ui/app.css',
    'src/ui/app.tsx',
    'src/ui/index.html',
    'src/ui/types.d.ts',
    'src/ui/common.tsx',
    'src/ui/feed.ts',
    'src/ui/Diagnostics.tsx',
    'src/ui/Lens.tsx',
    'src/ui/Monitor.tsx',
    'src/ui/Setup.tsx',
    'scripts/build.mjs',
    'scripts/stage.mjs',
    'scripts/smoke.mjs',
    'scripts/compat.mjs',
    'scripts/package.mjs',
    'scripts/rig-art.mjs',
    'scripts/icons.mjs',
    'scripts/installer.nsi',
    'test/core.test.ts',
    'test/http.test.ts',
    'test/e2e.mjs',
    'test/engine-compat.py',
    'docs/monitor.png',
    'docs/INSTALL.md',
    'docs/RELEASE-NOTES.md',
    'docs/RELEASING.md',
  ]
  const source = 'release/source'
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
  await writeFile(
    join(source, 'README.md'),
    '# PTZ Thief\n\nA desktop setup and monitoring app for camera operators. See the [installation guide](desktop/docs/INSTALL.md) and [project documentation](desktop/README.md).\n',
  )
  console.log(
    'Standalone source prepared:',
    (await readdir(source, { recursive: true })).length,
    'entries',
  )
}
