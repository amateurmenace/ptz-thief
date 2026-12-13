// Launch only the packaged offline preview, isolated from the operator profile.
import { execFileSync } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { mkdir, mkdtemp, rm, readFile, readdir, open } from 'node:fs/promises'
import assert from 'node:assert/strict'
const win = process.platform === 'win32'
const arch = win ? 'x64' : 'universal'
assert(!win || process.arch === 'x64')
const { version } = JSON.parse(await readFile('package.json', 'utf8'))
await mkdir('.tmp', { recursive: true })
const temp = await mkdtemp(resolve('.tmp/check-'))
const mount = join(temp, 'disk')
const run = (binary, args) => execFileSync(binary, args, { timeout: 150000, stdio: 'inherit' })
let mounted = false
try {
  let exe
  if (win) {
    exe = process.argv[2] || resolve('dist/PTZ Thief-win32-x64/PTZ Thief.exe')
  } else {
    const image = resolve('dist', 'PTZ-Thief-' + version + '-macOS-' + arch + '.dmg')
    await mkdir(mount)
    run('/usr/bin/hdiutil', [
      'attach',
      image,
      '-readonly',
      '-mountpoint',
      mount,
      '-nobrowse',
      '-noautoopen',
      '-quiet',
    ])
    mounted = true
    const app = join(temp, 'PTZ Thief.app')
    run('/usr/bin/ditto', [join(mount, 'PTZ Thief.app'), app])
    run('/usr/bin/codesign', ['--verify', '--deep', '--strict', app])
    exe = join(app, 'Contents/MacOS/PTZ Thief')
    let count = 0
    for (const entry of await readdir(app, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile()) continue
      const path = join(entry.parentPath, entry.name)
      const handle = await open(path, 'r')
      const buf = Buffer.alloc(4)
      try {
        await handle.read(buf)
      } finally {
        await handle.close()
      }
      if (!['cffaedfe', 'feedfacf', 'cafebabe', 'cafebabf', 'cefaedfe'].includes(buf.toString('hex')))
        continue
      run('/usr/bin/lipo', [path, '-verify_arch', 'arm64', 'x86_64'])
      count++
    }
    assert(count >= 6)
    console.log(count, 'native binaries and libraries include arm64 and x86_64')
  }
  const resources = win ? join(dirname(exe), 'resources') : join(dirname(exe), '../Resources')
  assert(
    (await readFile(join(resources, 'ptz-thief-relay.tgz'))).equals(
      await readFile('.tmp/ptz-thief-relay.tgz'),
    ),
    'Unexpected Companion archive',
  )
  const home = join(temp, 'user')
  await mkdir(home)
  const args = ['--self-check', '--user-data-dir=' + home]
  if (win) run(exe, args)
  else run('/usr/bin/arch', [process.arch === 'arm64' ? '-arm64' : '-x86_64', exe, ...args])
  console.log('Packaged offline launch passed', arch)
} finally {
  if (mounted) run('/usr/bin/hdiutil', ['detach', mount, '-quiet'])
  await rm(temp, { recursive: true, force: true, maxRetries: 7, retryDelay: 300 })
}
