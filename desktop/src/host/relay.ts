import { lstat, open } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { ipv4, type Plan } from '../core/profile.ts'

const port = z.number().int().min(1).max(65535)
const descriptor = z.strictObject({
  version: z.literal('PTZT1'),
  peer: ipv4,
  port,
  local: port,
  pid: z.number().int().positive(),
  key: z.string().regex(/^[0-9a-f]{64}$/),
})
export type Relay = z.infer<typeof descriptor>
// Only a registration for the selected rig can be resolved. Never expose its
// private handoff material through the renderer, command line or status.
export async function registration(home: string, plan: Plan): Promise<Relay | null> {
  if (!plan.sony_controller_ip) return null
  const peer = ipv4.parse(plan.sony_controller_ip)
  const number = port.parse(plan.visca_udp_port)
  const folder = join(home, '.ptz-thief')
  const file = join(folder, peer + '-' + number + '.json')
  const secure = (s: Awaited<ReturnType<typeof lstat>>) =>
    process.platform === 'win32' || (s.uid === process.getuid?.() && (Number(s.mode) & 0o077) === 0)
  try {
    const dir = await lstat(folder)
    if (!dir.isDirectory() || !secure(dir)) throw Error()
    const stat = await lstat(file)
    if (!stat.isFile() || !secure(stat) || stat.size > 512) throw Error()
    const handle = await open(file, 'r')
    try {
      const current = await handle.stat()
      if (current.ino !== stat.ino || current.dev !== stat.dev || current.size > 512 || !secure(current))
        throw Error()
      const relay = descriptor.parse(JSON.parse(await handle.readFile('utf8')))
      if (relay.peer !== peer || relay.port !== number) throw Error()
      return relay
    } finally {
      await handle.close()
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw Error('Check the PTZ Thief connection in Companion and save it again.')
  }
}
