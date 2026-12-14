import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { setTimeout as pause } from 'node:timers/promises'
import { join } from 'node:path'
import { adapters, sourceFor } from './service.ts'
import { ipv4, matchRoute, routes, type Plan, type RouteKey, type Adapter } from '../core/profile.ts'
import { drivers } from './embedded.ts'

export const permission =
  'macOS still reports restricted Local Network access. If already allowed, reopen this copy and use Guided setup → Check saved connections. Otherwise enable it in System Settings → Privacy & Security → Local Network for PTZ Thief.'
export function issue(code: number) {
  switch (code) {
    case 3:
      return 'ATEM SDK runtime unavailable. Open Setup check and look for ATEM Switchers.'
    case 4:
      return 'The switcher did not accept a connection. Confirm its IP in ATEM Software Control and check Local Network access for PTZ Thief.'
    case 6:
      return 'The selected switcher is not an ATEM Mini Extreme ISO G2. Check the ATEM address.'
    case 7:
      return 'The ATEM camera control interface is unavailable. Check the installed Switchers version.'
    case 9:
      return 'ATEM responded, but HDMI 6 lens control is unavailable. Check Camera 6 in ATEM Software Control.'
    case 20:
      return permission
    case 21:
      return 'The network path is still unavailable. Check the selected adapter and address, then retry.'
    default:
      return 'Could not verify the ATEM. Check the adapter, switcher address and ATEM Software Control.'
  }
}
export function onSubnet(local: Adapter, peer: string) {
  const bits = Number(local.prefix)
  if (!ipv4.safeParse(peer).success || !Number.isInteger(bits) || bits < 1 || bits > 30) return false
  const group = 2 ** (32 - bits)
  const n = (s: string) => s.split('.').reduce((sum, i) => sum * 256 + Number(i), 0)
  const host = n(peer) % group
  return (
    host !== 0 && host !== group - 1 && Math.floor(n(peer) / group) === Math.floor(n(local.address) / group)
  )
}
const port = { sony: '52381', raveneye: '9005', atem: '9910' }
// Only retry the read-only UDP path check. Never retry an SDK call,
// bridge start, permission change or camera command.
export async function checkMacPath(
  key: RouteKey,
  probe: () => Promise<void>,
  delay: () => Promise<void> = () => pause(900),
) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await probe()
      return
    } catch (e) {
      const code = Number((e as NodeJS.ErrnoException)?.code)
      if (code !== 20 && code !== 21)
        throw Error(routes[key].name + ' · Could not run the local network check. Verify the installed app.')
      if (attempt === 2) throw Error(routes[key].name + ' · ' + issue(code))
      await delay()
    }
  }
}
async function native(root: string, ip: string, op: 'inspect' | 'check-path', target: string) {
  try {
    const { stdout } = await promisify(execFile)(join(root, 'atem-focus'), [ip, op, target], {
      cwd: root,
      env: { LANG: 'en_US.UTF-8' },
      timeout: op === 'inspect' ? 9800 : 5200,
      maxBuffer: 4096,
    })
    return stdout.trim()
  } catch (e) {
    if (op === 'check-path') throw e
    throw Error(issue(Number((e as NodeJS.ErrnoException).code)))
  }
}
export async function macAccess(root: string, key: RouteKey, ip: string) {
  if (process.platform !== 'darwin') return
  const peer = ipv4.parse(ip)
  await checkMacPath(key, async () => {
    await native(root, peer, 'check-path', port[key])
  })
}
export function windowsInspection(root: string, ip: string) {
  return {
    file: join(root, 'python.exe'),
    args: [
      '-I',
      '-B',
      '-S',
      '-X',
      'utf8',
      join(root, 'engine', 'bigptz', 'win_focus.py'),
      ipv4.parse(ip),
      '--inspect',
    ],
  }
}
async function readWindows(root: string, ip: string) {
  const { file, args } = windowsInspection(root, ip)
  try {
    const { stdout } = await promisify(execFile)(file, args, {
      cwd: root,
      env: { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR },
      windowsHide: true,
      timeout: 10000,
      maxBuffer: 4096,
    })
    return stdout.trim()
  } catch {
    throw Error(
      'Windows could not read HDMI 6. Check ATEM Switchers, the selected adapter and camera control.',
    )
  }
}
export function inspectReply(answer: string) {
  if (!/^READY 6( AF)?( AWB)?( CARD)?$/.test(answer))
    throw Error('No matching Mini Extreme ISO G2 with HDMI 6 focus was confirmed.')
  return (
    ' · Mini Extreme ISO G2 answered. HDMI 6 focus' +
    (answer.includes(' AF') ? ' and one-push AF' : '') +
    (answer.includes(' CARD') ? ' and manual color control' : '') +
    (answer.includes(' AWB') ? ' and auto white balance' : '') +
    ' available. Verify sharpness on the picture.'
  )
}
export async function inspect(root: string, key: RouteKey, plan: Plan) {
  const peer = ipv4.parse(plan[routes[key].ip])
  const info = await adapters()
  const check = matchRoute(plan, key, info, await sourceFor(peer))
  if (!check.ok) throw Error(check.reason)
  const nic = info.find((n) => n.address === check.source)!
  if (!onSubnet(nic, peer))
    throw Error(
      'This Studio profile requires a device on the selected adapter’s subnet. Check the device address and network prefix.',
    )
  await macAccess(root, key, peer)
  const message = nic.device + ' · ' + nic.address + '/' + nic.prefix + ' → ' + peer
  if (key !== 'atem' || !['darwin', 'win32'].includes(process.platform))
    return message + ' · Route checked. Device response still needs verification.'
  if (plan.atem_input !== 6) throw Error('Studio requires the Pocket 6K on HDMI 6.')
  if (!(await drivers(root)).atem) throw Error(issue(3))
  if ((await sourceFor(peer)) !== check.source) throw Error('ATEM route changed. Check again.')
  const answer =
    process.platform === 'win32' ? await readWindows(root, peer) : await native(root, peer, 'inspect', '6')
  if ((await sourceFor(peer)) !== check.source) throw Error('ATEM route changed during verification.')
  return message + inspectReply(answer)
}
