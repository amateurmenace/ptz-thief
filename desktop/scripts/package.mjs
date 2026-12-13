import { identifyLauncher } from './build-id.mjs'
import { prepare } from './runtime.mjs'
import { cp } from 'node:fs/promises'
import { packager } from '@electron/packager'
import { flipFuses, FuseVersion, FuseV1Options as F, getCurrentFuseWire, FuseState } from '@electron/fuses'
import { join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'
import { mkdir, readFile, rm, symlink, copyFile, readdir, writeFile, appendFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
const [platform, arch] = process.argv.slice(2)
const mac = platform === 'darwin'
assert(
  (mac && arch === 'universal' && process.platform === 'darwin') ||
    (platform === 'win32' && arch === 'x64'),
)
const { version, devDependencies, productName: name } = JSON.parse(await readFile('package.json', 'utf8'))
const filename = 'PTZ-Thief-' + version + '-' + (mac ? 'macOS-' + arch : 'Windows-x64')
const run = (bin, args, opts = {}) => execFileSync(bin, args, { stdio: 'inherit', ...opts })
await mkdir('dist', { recursive: true })
await mkdir('.cache', { recursive: true })
const notices = resolve('.tmp/THIRD-PARTY-NOTICES.txt')
async function nsis() {
  // Matched against the NSIS 1.2.1 toolset digest published in app-builder-lib 26.18.0.
  const archive = '.cache/nsis.tar.gz'
  const digest = '56997fdefe25e7928a1a68b4583d08b240b66cf660234053b20131a74cc082f4'
  const valid = async () =>
    createHash('sha256')
      .update(await readFile(archive).catch(() => Buffer.alloc(0)))
      .digest('hex') === digest
  if (!(await valid())) {
    run('curl', [
      '-fLsS',
      '--retry',
      '3',
      '--proto',
      '=https',
      '--proto-redir',
      '=https',
      'https://github.com/electron-userland/electron-builder-binaries/releases/download/nsis%401.2.1/nsis-bundle-3.12.tar.gz',
      '-o',
      archive,
    ])
  }
  assert(await valid(), 'Unexpected NSIS binary digest')
  await rm('.cache/nsis-bundle', { force: true, recursive: true })
  run('tar', ['-xzf', archive, '-C', '.cache'])
  const license = await readFile('.cache/nsis-bundle/LICENSE', 'utf8')
  await appendFile(notices, '\n\n----- NSIS 3.12 (zlib compression) -----\n\n' + license)
}
const runtime = await prepare(platform)
await appendFile(
  notices,
  '\n\n----- CPython 3.14.11 -----\n\nPTZ Thief bundles a subset of CPython with a private module search path and a relocated macOS executable. The standard library sources are unchanged.\n\n' +
    (await readFile(join(runtime, 'LICENSE.txt'), 'utf8')),
)
for (const file of ['BMDSwitcherAPI.h', 'BMDSwitcherAPIDispatch.cpp', 'BMDSwitcherAPI.idl']) {
  const data = await readFile(join(runtime, file), 'utf8')
  assert(data.includes('-LICENSE-END-'))
  await appendFile(
    notices,
    '\n----- Blackmagic ATEM Switchers SDK · ' +
      file +
      ' -----\n' +
      data.slice(0, data.indexOf('*/') + 2) +
      '\n',
  )
}
if (!mac) await nsis()
const [dir] = await packager({
  dir: resolve('.build'),
  out: resolve('dist'),
  platform,
  arch,
  overwrite: true,
  electronVersion: devDependencies.electron,
  appVersion: version,
  name,
  appBundleId: 'studio.ptzthief.desktop',
  appCategoryType: 'public.app-category.video',
  icon: resolve('assets/lookout/PTZ Thief.' + (mac ? 'icns' : 'ico')),
  prune: false,
  asar: true,
  extraResource: [notices, resolve('.tmp/ptz-thief-relay.tgz')],
  win32metadata: { CompanyName: 'PTZ Thief contributors' },
  extendInfo: {
    NSHighResolutionCapable: true,
    NSCameraUsageDescription:
      'Preview the selected ATEM Thunderbolt or webcam feed and save local preset thumbnails.',

    NSLocalNetworkUsageDescription:
      'Connect to the camera equipment you select for a supervised control session.',
  },
})
const file = join(dir, name + (mac ? '.app' : '.exe'))
if (mac)
  await copyFile(
    join(dir, 'LICENSES.chromium.html'),
    join(file, 'Contents/Resources/LICENSES.chromium.html'),
  )
await cp(runtime, mac ? join(file, 'Contents/Resources/runtime') : join(dir, 'resources/runtime'), {
  recursive: true,
})
const flags = {
  [F.RunAsNode]: false,
  [F.EnableNodeOptionsEnvironmentVariable]: false,
  [F.EnableNodeCliInspectArguments]: false,
  [F.EnableEmbeddedAsarIntegrityValidation]: true,
  [F.OnlyLoadAppFromAsar]: true,
  [F.GrantFileProtocolExtraPrivileges]: false,
}
const slices = await flipFuses(file, { version: FuseVersion.V1, ...flags })
assert.equal(slices, mac ? 2 : 1)
const actual = await getCurrentFuseWire(file)
for (const [k, v] of Object.entries(flags))
  assert.equal(actual[k], v ? FuseState.ENABLE : FuseState.DISABLE)
if (mac) {
  const verifyLauncher = await identifyLauncher(file, name, 'studio.ptzthief.desktop', version)
  // Local ad-hoc integrity seal only. No signing identity, keychain lookup, or upload.
  run('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', '--timestamp=none', file])
  run('/usr/bin/codesign', ['--verify', '--deep', '--strict', file])
  await verifyLauncher()
  const folder = resolve('.tmp/disk-' + arch)
  await rm(folder, { recursive: true, force: true })
  await mkdir(folder)
  run('/usr/bin/ditto', ['--noextattr', '--noqtn', file, join(folder, name + '.app')])
  await symlink('/Applications', join(folder, 'Applications'))
  run('/usr/bin/hdiutil', [
    'create',
    '-quiet',
    '-ov',
    '-fs',
    'HFS+',
    '-volname',
    name,
    '-srcfolder',
    folder,
    '-format',
    'UDZO',
    resolve('dist', filename + '.dmg'),
  ])
  run('/usr/bin/hdiutil', ['verify', '-quiet', resolve('dist', filename + '.dmg')])
  await rm(folder, { recursive: true, force: true })
} else {
  // Never recursively delete a user-controlled directory. Remove only packaged names.
  const paths = (await readdir(dir, { recursive: true, withFileTypes: true }))
    .map((d) => {
      const name = join(d.parentPath, d.name)
        .slice(dir.length + 1)
        .replaceAll('/', '\\')
      assert(!/[$"*?]/.test(name))
      return { name, folder: d.isDirectory() }
    })
    .sort((a, b) => Number(a.folder) - Number(b.folder) || b.name.length - a.name.length)
  const remove = paths
    .map((d) => (d.folder ? 'RMDir' : 'Delete') + ' "$INSTDIR\\' + d.name + '"')
    .join('\n')
  await writeFile('.tmp/uninstall.nsh', remove)
  const isWin = process.platform === 'win32'
  const tool = isWin ? 'windows/Bin/makensis.exe' : 'mac/' + process.arch + '/makensis'
  run(
    resolve('.cache/nsis-bundle', tool),
    ['V2', 'DVERSION=' + version, 'DOUTPUT=' + filename + '-Setup.exe']
      .map((s) => (isWin ? '/' : '-') + s)
      .concat('scripts/installer.nsi'),
    { env: { ...process.env, NSISDIR: resolve('.cache/nsis-bundle/windows') } },
  )
}
console.log('Packaged', filename)
