import { request } from 'node:http'
import { networkInterfaces } from 'node:os'
import { createSocket } from 'node:dgram'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { statusSchema, type Snapshot } from '../core/status.ts'
import { matchRoute, routeKeys, routes, type Adapter, type Plan } from '../core/profile.ts'

// Fixed loopback origin. No ambient proxy, redirects, cookies or body logging.
export function poll(port = 8765, timeout = 1200): Promise<Snapshot> {
  return new Promise((resolve) => {
    const start = performance.now()
    let ended = false
    const finish = (result: Snapshot) => {
      if (ended) return
      ended = true
      clearTimeout(timer)
      req.destroy()
      resolve(result)
    }
    const req = request(
      {
        method: 'GET',
        hostname: '127.0.0.1',
        port,
        path: '/status',
        headers: {
          Accept: 'application/json',
          'Cache-Control': 'no-store',
          Origin: 'http://127.0.0.1:' + port,
        },
        agent: false,
      },
      (res) => {
        const invalid = () => finish({ error: 'invalid' })
        if (res.statusCode !== 200 || res.headers['content-type']?.split(';')[0] !== 'application/json')
          return invalid()
        const chunks: Buffer[] = []
        let bytes = 0
        res.on('data', (chunk: Buffer) => {
          bytes += chunk.length
          if (bytes > 65536) return invalid()
          chunks.push(chunk)
        })
        res.once('error', invalid)
        res.once('end', () => {
          if (ended) return
          try {
            const status = statusSchema.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')))
            finish({ at: Date.now(), ms: Math.round(performance.now() - start), status })
          } catch {
            invalid()
          }
        })
      },
    )
    const timer = setTimeout(() => finish({ error: 'timeout' }), timeout)
    req.once('error', (e: NodeJS.ErrnoException) =>
      finish({ error: e.code === 'ECONNREFUSED' ? 'offline' : 'invalid' }),
    )
    req.end()
  })
}
export async function adapters(): Promise<Adapter[]> {
  const labels = new Map<string, string>()
  if (process.platform === 'darwin') {
    try {
      const { stdout } = await promisify(execFile)('/usr/sbin/networksetup', ['-listnetworkserviceorder'], {
        timeout: 2500,
      })
      for (const m of stdout.matchAll(/^\(\d+\) (.+)\n\(Hardware Port: .+?, Device: ([\w.]+)\)/gm))
        labels.set(m[2], m[1])
    } catch {
      /* Fall back to device names if service labels cannot be read. */
    }
  }
  return Object.entries(networkInterfaces()).flatMap(([device, info]) =>
    (info || [])
      .filter((a) => a.family === 'IPv4' && !a.internal)
      .map((a) => ({
        device,
        label: labels.get(device) ?? device,
        address: a.address,
        prefix: a.cidr?.split('/')[1] ?? '',
      })),
  )
}
// UDP connect selects a local source in the OS routing table. No send, no
// device probes, no VISCA port ownership. Never run automatically.
export function sourceFor(peer: string): Promise<string | null> {
  return new Promise((resolve) => {
    const socket = createSocket('udp4')
    let done = false
    const close = (ip: string | null) => {
      if (done) return
      done = true
      clearTimeout(timer)
      socket.close()
      resolve(ip)
    }
    const timer = setTimeout(() => close(null), 1500)
    socket.on('error', () => close(null))
    socket.connect(9, peer, () => {
      if (!done) close(socket.address().address)
    })
  })
}
export async function checkRoutes(plan: Plan) {
  const info = await adapters()
  return Promise.all(
    routeKeys.map(async (key) =>
      plan[routes[key].ip]
        ? matchRoute(plan, key, info, await sourceFor(plan[routes[key].ip]))
        : { ok: false, reason: 'Unused', device: null, source: null },
    ),
  )
}
