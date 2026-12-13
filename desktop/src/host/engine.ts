import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'
import { join } from 'node:path'
import { statusSchema } from '../core/status.ts'
import type { Result, Start, Request } from '../core/engine.ts'
import { matchRoute, routes, type Adapter, type Plan } from '../core/profile.ts'
import { adapters, sourceFor } from './service.ts'
import type { Relay } from './relay.ts'
import { isIP } from 'node:net'

export async function paths(
  plan: Plan,
  direct: boolean,
  info: Adapter[],
  lookup = sourceFor,
  all = false,
  multi = false,
) {
  const entries: Record<string, unknown> = {}
  for (const key of all
    ? (['atem', 'raveneye', 'sony'] as const)
    : direct
      ? (['raveneye', 'sony'] as const)
      : (['raveneye'] as const)) {
    const spec = routes[key],
      peer = plan[spec.ip]
    const routed = await lookup(peer)
    const alias = multi && key === 'sony' && routed !== plan.visca_bind_ip
    const check = matchRoute(plan, key, info, alias ? plan.visca_bind_ip : routed)
    if (alias) {
      const primary = info.filter((a) => a.address === routed)
      if (!check.device || primary.length !== 1 || primary[0].device !== check.device)
        throw Error('Sony · Destination and system route must share one controller adapter.')
    }
    if (!check.ok) throw Error(spec.name + ' · ' + check.reason)
    const local = info.find((a) => a.address === check.source)!
    // Hardware mode is limited to directly attached IPv4 peers.
    const bits = Number(local.prefix)
    const asNumber = (s: string) => s.split('.').reduce((n, x) => n * 256 + Number(x), 0)
    const host = 2 ** (32 - bits),
      id = asNumber(peer) % host
    if (
      !isIP(peer) ||
      !Number.isInteger(bits) ||
      bits < 1 ||
      bits > 30 ||
      id === 0 ||
      id === host - 1 ||
      Math.floor(asNumber(peer) / host) !== Math.floor(asNumber(local.address) / host)
    )
      throw Error(spec.name + ' · Choose a connected adapter on the same subnet as the device.')
    entries[key] = {
      ...(multi ? { prefix: bits, ...(alias ? { route_source: routed } : {}) } : {}),
      label: plan[spec.label],
      peer,
      source: check.source,
      device: check.device,
      verified: true,
    }
  }
  return entries
}

const unavailable = 'Engine stopped. Check the rig in person before reconnecting.'
type Resolver = (r: Result) => void
export class Engine {
  private child?: ChildProcessWithoutNullStreams
  private pending = new Map<number, Resolver>()
  private serial = 0
  private closing?: Promise<Result>
  private finished?: Resolver
  private ended = false
  private reason = ''
  private mode?: Start['mode']
  private ready = false
  constructor(
    private root: string,
    private allowHardware: boolean,
  ) {}
  async open(input: Start, valid = () => true, relay: Relay | null = null): Promise<Result> {
    if (this.mode) return { error: 'Session already started.' }
    this.mode = input.mode
    let payload: object = { mode: input.mode }
    if (input.mode !== 'bench') {
      if (!this.allowHardware || input.handoff !== true)
        return { error: 'Hardware is unavailable in test mode.' }
      const { plan, marks } = input.rig
      if ((input.mode === 'joystick' && input.input === 'companion') !== !!relay)
        return { error: 'Sony route changed. Select the route again.' }
      if (input.mode === 'joystick' && !plan.sony_controller_ip)
        return { error: 'Add a Sony route in Rig setup.' }
      if (plan.raveneye_port !== 9005) return { error: 'This engine requires RavenEye UDP port 9005.' }
      if (input.zoomChecked && !marks) return { error: 'Save verified marks first.' }
      try {
        const routes = await paths(plan, input.mode === 'joystick', await adapters())
        payload = {
          ...payload,
          plan,
          routes,
          marks: input.zoomChecked ? marks : null,
          zoomChecked: input.zoomChecked,
          handoff: true,
          input: input.mode === 'joystick' ? input.input : undefined,
          relay,
        }
      } catch (e) {
        return { error: e instanceof Error ? e.message : 'Check the adapter settings.' }
      }
    }
    if (this.ended || !valid()) return { error: 'Session cancelled.' }
    const exe = join(this.root, process.platform === 'win32' ? 'python.exe' : 'ptz-worker')
    const child = spawn(exe, ['-I', '-B', '-S', '-X', 'utf8', join(this.root, 'engine', '__main__.py')], {
      windowsHide: true,
      cwd: this.root,
      env: { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, LANG: 'en_US.UTF-8' },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    this.child = child
    child.stderr.resume()
    child.stdin.on('error', () => {
      void this.close()
    })
    child.on('error', () => {
      this.reason = 'Engine failed to launch. Reinstall PTZ Thief.'
    })
    child.on('close', (code) => {
      this.ended = true
      if (code !== 0 || !this.closing) this.reason ||= unavailable
      for (const settle of this.pending.values()) settle({ error: this.reason || 'Session closed.' })
      this.finished?.(this.reason ? { error: this.reason, closed: true } : { closed: true })
    })
    createInterface({ input: child.stdout }).on('line', (line) => {
      try {
        const msg = JSON.parse(line)
        if (msg.fatal) {
          this.reason = String(msg.fatal).slice(0, 400)
          return
        }
        if (msg.closed) return
        const resolve = this.pending.get(msg.id)
        const status = statusSchema.parse(msg.status)
        if (
          !resolve ||
          status.desktop?.mode !== this.mode ||
          status.mode !== (this.mode === 'bench' ? 'simulation' : 'hardware')
        )
          throw Error()
        if (!this.ready && (status.armed || Object.keys(status.active).length)) throw Error()
        resolve({ status, error: msg.error || undefined })
      } catch {
        this.reason = 'Unexpected engine response. Check the rig and reopen PTZ Thief.'
        void this.close()
      }
    })
    const result = await this.send({ ...payload, action: 'open' }, 7000)
    if (result.status) this.ready = true
    else await this.close()
    return result
  }
  private send(message: object, timeout = 800): Promise<Result> {
    if (this.ended || this.closing || !this.child)
      return Promise.resolve({ error: this.reason || unavailable })
    const id = ++this.serial
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.reason = 'Engine response expired. Check the rig before reconnecting.'
        void this.close()
        this.pending.get(id)?.({ error: this.reason })
      }, timeout)
      this.pending.set(id, (r) => {
        clearTimeout(timer)
        this.pending.delete(id)
        resolve(r)
      })
      this.child!.stdin.write(JSON.stringify({ ...message, id }) + '\n')
    })
  }
  request(msg: Request): Promise<Result> {
    if (msg.action === 'close') return this.close()
    if (!this.ready) return Promise.resolve({ error: 'Wait for the engine to start.' })
    if (this.pending.size >= 3) return this.close()
    return this.send(msg)
  }
  stop() {
    if (this.ready && !this.closing && !this.ended)
      void this.request({ action: 'stop', at: Date.now(), generation: 0 })
  }
  close(): Promise<Result> {
    if (this.closing) return this.closing
    if (this.ended || !this.child) {
      this.ended = true
      return Promise.resolve({ closed: true, error: this.reason || undefined })
    }
    this.closing = new Promise((resolve) => {
      this.finished = resolve
      this.child!.stdin.end('{"action":"close"}\n')
      const kill = setTimeout(() => {
        if (!this.ended) {
          this.reason = unavailable
          this.child?.kill()
        }
      }, 5000)
      kill.unref()
      this.child!.once('close', () => clearTimeout(kill))
    })
    return this.closing
  }
}
