import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, mkdir, mkdtemp, readdir, rm, statfs } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { Installer, InstallStatus } from '../core/drivers.ts'

const execute = promisify(execFile)
const setupHash = 'e3a2ec59a648c6b0d7feba08feda8a5205d431262a9e56530d94e9d33a8a1e63'
export class SetupError extends Error {}
export function checkFiles(p: Installer, names: string[]) {
  if (
    names.length !== p.files.length ||
    new Set(names).size !== names.length ||
    names.some((n) => !p.files.includes(n))
  )
    throw new SetupError('The archive contents changed. Use Blackmagic Support to review the installer.')
}
export function checkTeam(output: string) {
  if (!/^\s*1\.\s+Developer ID Installer: Blackmagic Design Inc\.? \(9ZGFBWLSYP\)\s*$/m.test(output))
    throw new SetupError('The Mac installer publisher could not be verified.')
}
export function selectPkg(names: string[], p: Installer) {
  const exact = p.component === 'atem' ? 'Install ATEM 10.4.pkg' : 'Install Desktop Video 16.6.pkg'
  const install = names.filter((n) => /\.pkg$/i.test(n) && !/uninstall/i.test(n))
  if (install.length !== 1 || install[0] !== exact || p.platform !== 'Mac OS X')
    throw new SetupError('The expected Blackmagic installer was not found.')
  return exact
}
const run = async (exe: string, args: string[], signal?: AbortSignal, ms = 120000) => {
  const { stdout } = await execute(exe, args, {
    signal,
    timeout: ms,
    maxBuffer: 131072,
    windowsHide: true,
    encoding: 'utf8',
  })
  return stdout
}
async function regular(path: string) {
  const s = await lstat(path)
  if (!s.isFile() || s.nlink !== 1 || !s.size) throw new SetupError('Unexpected installer file.')
  return s.size
}
export type Progress = (state: InstallStatus) => void
export type Download = (p: Installer, path: string, signal: AbortSignal, update: Progress) => Promise<void>

export async function install(
  p: Installer,
  signal: AbortSignal,
  update: Progress,
  download: Download,
  ready: () => Promise<boolean>,
) {
  const mac = process.platform === 'darwin'
  if (
    mac !== (p.platform === 'Mac OS X') ||
    (!mac && (process.platform !== 'win32' || process.arch !== 'x64'))
  )
    throw new SetupError('Unsupported platform.')
  signal.throwIfAborted()
  const root = await mkdtemp(join(tmpdir(), 'ptz-setup-'))
  const archive = join(root, p.archive),
    payload = join(root, 'package'),
    mount = join(root, 'volume')
  const sys = join(process.env.SystemRoot || 'C:\\Windows', 'System32')
  const tar = mac ? '/usr/bin/tar' : join(sys, 'tar.exe')
  let attached = false
  const launch = async () => {
    signal.throwIfAborted()
    if (!(await ready()))
      throw new SetupError('The component or session changed. Check again before installing.')
    signal.throwIfAborted()
    update({ component: p.component, phase: 'installing' })
  }
  try {
    const disk = await statfs(root)
    if (disk.bavail * disk.bsize < p.bytes * 2.3 + 4e9)
      throw new SetupError(
        'Free at least ' + Math.ceil((p.bytes * 2.3) / 1e9 + 4) + ' GB on the system disk, then retry.',
      )
    await download(p, archive, signal, update)
    signal.throwIfAborted()
    update({ component: p.component, phase: 'checking' })
    if ((await regular(archive)) !== p.bytes)
      throw new SetupError('Incomplete download. No installer opened.')
    const names = (await run(tar, ['-tf', archive], signal)).trimEnd().split(/\r?\n/)
    checkFiles(p, names)
    await mkdir(payload, { mode: 0o700 })
    await run(tar, ['-xf', archive, '-C', payload, '--', ...p.files], signal, 900000)
    checkFiles(p, await readdir(payload))
    for (const f of p.files) await regular(join(payload, f))
    await rm(archive)
    const file = join(payload, p.unpack)
    if (mac) {
      await mkdir(mount, { mode: 0o700 })
      await run(
        '/usr/bin/hdiutil',
        ['attach', '-readonly', '-nobrowse', '-noautoopen', '-mountpoint', mount, file],
        undefined,
        240000,
      )
      attached = true
      signal.throwIfAborted()
      const pkg = join(mount, selectPkg(await readdir(mount), p))
      await regular(pkg)
      checkTeam(await run('/usr/sbin/pkgutil', ['--check-signature', pkg], signal))
      await run('/usr/sbin/spctl', ['--assess', '--type', 'install', pkg], signal)
      await launch()
      // Native Installer owns license, authorization, extension and reboot prompts.
      await run('/usr/bin/open', ['-n', '-W', '-b', 'com.apple.installer', pkg], undefined, 0)
    } else {
      const sha = createHash('sha256')
      for await (const bytes of createReadStream(file, { signal })) sha.update(bytes)
      if (sha.digest('hex') !== setupHash)
        throw new SetupError('ATEM Setup does not match the verified Windows build.')
      const powershell = join(sys, 'WindowsPowerShell', 'v1.0', 'powershell.exe')
      const auth = `$ErrorActionPreference='Stop'
  $file=$env:PTZ_INSTALLER
  $sig=Get-AuthenticodeSignature -LiteralPath $file
  if($sig.Status -ne 'Valid' -or $sig.SignerCertificate.GetNameInfo('SimpleName',$false) -notmatch '^Blackmagic Design (Pty\\.? Ltd\\.?|Inc\\.?)$'){exit 1}
  if((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne '${setupHash}'){exit 2}`
      const ps = (code: string, timeout: number) =>
        execute(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', code], {
          env: { ...process.env, PTZ_INSTALLER: file },
          windowsHide: true,
          timeout,
        })
      await ps(auth, 120000)
      await launch()
      await ps(
        auth +
          '\n$p=Start-Process -FilePath $file -WorkingDirectory (Split-Path -LiteralPath $file) -Wait -PassThru\nif($p.ExitCode -notin @(0,3010,1641)){exit 3}',
        0,
      )
    }
  } finally {
    // Avoid recursively touching the mounted volume if macOS still has it open.
    if (attached) await run('/usr/bin/hdiutil', ['detach', mount])
    await rm(root, { force: true, recursive: true, maxRetries: 4 })
  }
}
