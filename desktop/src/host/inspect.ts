import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { adapters, sourceFor } from './service.ts'
import { ipv4, matchRoute, routes, type Plan, type RouteKey, type Adapter } from '../core/profile.ts'
import { drivers } from './embedded.ts'

export const permission =
  'macOS blocked Local Network access. Open System Settings → Privacy & Security → Local Network and allow PTZ Thief. Then check the connection again.'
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
      return 'macOS could not confirm a network path yet. Check Local Network access for PTZ Thief, then try again.'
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
    throw Error(issue(Number((e as NodeJS.ErrnoException).code)))
  }
}
export async function macAccess(root: string, key: RouteKey, ip: string) {
  if (process.platform === 'darwin') await native(root, ipv4.parse(ip), 'check-path', port[key])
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
  if (key !== 'atem' || process.platform !== 'darwin')
    return message + ' · Route checked. Device response still needs verification.'
  if (plan.atem_input !== 6) throw Error('Studio requires the Pocket 6K on HDMI 6.')
  if (!(await drivers(root)).atem) throw Error(issue(3))
  if ((await sourceFor(peer)) !== check.source) throw Error('ATEM route changed. Check again.')
  const answer = await native(root, peer, 'inspect', '6')
  if (!/^READY 6( AF)?$/.test(answer)) throw Error(issue(0))
  return (
    message +
    ' · Mini Extreme ISO G2 answered. HDMI 6 focus' +
    (answer.endsWith(' AF') ? ' and one-push AF' : '') +
    ' available. Verify sharpness on the picture.'
  )
}
