import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdir, readFile, copyFile, writeFile, rm, readdir, access } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import assert from 'node:assert/strict'
export const modules = [
  '__init__',
  'adapters',
  'control',
  'desktop_sony',
  'shared',
  'joystick',
  'link',
  'network',
  'presets',
  'transitions',
  'sony_control',
  'zoom_stop',
  'stick',
  'recall_bench',
  'recall_motion',
  'recall_tracking',
  'raveneye',
  'visca',
  'axis_report',
  'axis_run',
  'session_report',
  'recall',
  'recall_report',
  'return_evidence',
  'lenses',
  'snapshots',
  'framing',
  'zoom_run',
  'visual_recall',
  'live_recall',
  'frame_check',
  'win_focus',
  'image_control',
]
  .map((x) => 'bigptz/' + x + '.py')
  .concat(['__main__.py', 'worker.py', 'lab.py', 'bridge.py', 'multi.py', 'rehearsal.py'])
const version = '3.14.11'
const macSha = 'ce89b7aaf6567e80fb08ff2e99626c5779ebf40cba81bcae477060a4b7eefbf9'
const winSha = '52b9775fe08eb7344068fb2ea161482cd78fdccbbe921603271cd60aaaec5964'
const run = (exe, args) => execFileSync(exe, args, { stdio: 'inherit' })
export async function prepare(platform) {
  const mac = platform === 'darwin'
  assert(mac ? process.platform === 'darwin' : platform === 'win32')
  const cache = resolve('.cache/python'),
    dir = resolve('.tmp/runtime-' + platform)
  await mkdir(cache, { recursive: true })
  const filename = mac ? 'macos11.pkg' : 'embed-amd64.zip',
    file = join(cache, filename)
  const valid = async () =>
    createHash('sha256')
      .update(await readFile(file).catch(() => Buffer.alloc(0)))
      .digest('hex') === (mac ? macSha : winSha)
  if (!(await valid())) {
    run('curl', [
      '-fsSL',
      '--retry',
      '3',
      '--proto',
      '=https',
      '--proto-redir',
      '=https',
      'https://www.python.org/ftp/python/' + version + '/python-' + version + '-' + filename,
      '-o',
      file,
    ])
  }
  assert(await valid(), 'CPython checksum mismatch')
  await rm(dir, { recursive: true, force: true })
  await mkdir(join(dir, 'engine/bigptz'), { recursive: true })
  const copy = (from, to) => copyFile(from, join(dir, to))
  if (mac) {
    const extracted = join(cache, 'expanded')
    const root = join(extracted, 'Python_Framework.pkg/Payload/Versions/3.14')
    const source = join(root, 'lib/python3.14')
    if (
      !(await access(join(source, 'os.py')).then(
        () => true,
        () => false,
      ))
    )
      run('/usr/sbin/pkgutil', ['--expand-full', file, extracted])
    await copy(join(root, 'Resources/Python.app/Contents/MacOS/Python'), 'ptz-worker')
    await copy(join(root, 'Python'), 'Python')
    run('/usr/bin/codesign', ['--force', '--sign', '-', '--timestamp=none', join(dir, 'Python')])
    const worker = join(dir, 'ptz-worker')
    run('/usr/bin/install_name_tool', [
      '-change',
      '/Library/Frameworks/Python.framework/Versions/3.14/Python',
      '@executable_path/Python',
      worker,
    ])
    run('/usr/bin/codesign', ['--force', '--sign', '-', '--timestamp=none', worker])
    await copy(join(source, 'LICENSE.txt'), 'LICENSE.txt')
    await mkdir(join(dir, 'lib/python3.14/lib-dynload'), { recursive: true })
    const extensions =
      '_bisect _blake2 _heapq _json _md5 _posixsubprocess _queue _random _sha1 _sha2 _sha3 _socket _struct array binascii fcntl math select zlib'.split(
        ' ',
      )
    for (const ext of extensions) {
      const name = 'lib-dynload/' + ext + '.cpython-314-darwin.so'
      await copy(join(source, name), 'lib/python3.14/' + name)
    }
    for (const sub of [
      '',
      'collections',
      'logging',
      'string',
      'encodings',
      'importlib',
      're',
      'json',
      'concurrent',
      'concurrent/futures',
      'pathlib',
      'compression',
      'compression/_common',
    ]) {
      const path = join(source, sub)
      if (
        !(await access(path).then(
          () => true,
          () => false,
        ))
      )
        continue
      await mkdir(join(dir, 'lib/python3.14', sub), { recursive: true })
      for (const name of await readdir(path)) {
        if (!name.endsWith('.py') || name.startsWith('_sysconfigdata')) continue
        await copy(join(path, name), join('lib/python3.14', sub, name))
      }
    }
    await writeFile(join(dir, 'ptz-worker._pth'), 'lib/python3.14\nlib/python3.14/lib-dynload\nengine\n')
  } else {
    const files =
      'python.exe python314.dll python3.dll vcruntime140.dll vcruntime140_1.dll LICENSE.txt _ctypes.pyd libffi-8.dll _queue.pyd _socket.pyd select.pyd python314.zip'.split(
        ' ',
      )
    if (process.platform === 'win32') run('tar', ['-xf', file, '-C', dir, ...files])
    else run('/usr/bin/unzip', ['-qo', file, ...files, '-d', dir])
    await writeFile(join(dir, 'python314._pth'), 'python314.zip\n.\nengine\n')
  }
  if (mac) run('/bin/sh', ['native/build.sh', dir])
  for (const file of ['BMDSwitcherAPI.h', 'BMDSwitcherAPIDispatch.cpp', 'BMDSwitcherAPI.idl'])
    await copy(join('native/sdk', file), file)
  for (const file of modules) await copy(join('engine', file), 'engine/' + file)
  return dir
}
