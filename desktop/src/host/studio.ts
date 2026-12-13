import type { Embedded } from './embedded.ts'
import { request } from 'node:http'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { poll } from './service.ts'
import type { Status, Snapshot } from '../core/status.ts'
import {
  blocked,
  compatible,
  editableTime,
  command,
  previewInput,
  preset,
  runs,
  snapshots,
  testPlan,
  validLimits,
  type Command,
  type Outcome,
  type StudioFrame,
} from '../core/studio.ts'

const local = '127.0.0.1'
const failed = 'The bridge did not confirm the request. Check the rig in person.'
const refused = 'Bridge refused the request. Check the status and release the controls.'
const stopped = 'Stop could not be confirmed. Use the physical stop and inspect the rig.'
const fault = (message: string): never => {
  throw Error(message)
}
const message = (e: unknown) => (e instanceof Error ? e.message : failed)
// Only private builders below can choose the HTTP path. No cookies, redirects,
// renderer-provided URLs, system proxy, response caching or diagnostic body logs.
function send(port: number, path: string, body: object | null, timeout: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const image = body === null
    const data = image ? undefined : JSON.stringify(body)
    const headers: Record<string, string> = {
      'Cache-Control': 'no-store',
      Origin: 'http://' + local + ':' + port,
      Accept: image ? 'image/jpeg' : 'application/json',
    }
    if (!image) headers['Content-Type'] = 'application/json'
    let done = false
    const end = (error?: string, b?: Buffer) => {
      if (done) return
      done = true
      clearTimeout(timer)
      req.destroy()
      if (error || !b) reject(Error(error || failed))
      else resolve(b)
    }
    const req = request(
      {
        method: image ? 'GET' : 'POST',
        hostname: local,
        port,
        path,
        headers,
        agent: false,
      },
      (res) => {
        const type = res.headers['content-type']?.split(';')[0]
        const ok = res.statusCode === 200
        if (type !== headers.Accept || (!ok && (image || !res.statusCode || res.statusCode < 400)))
          return end(failed)
        const chunks: Buffer[] = []
        let size = 0
        res.on('data', (chunk: Buffer) => {
          size += chunk.length
          if (size > (image ? 2 * 1024 * 1024 : 262144)) return end(failed)
          chunks.push(chunk)
        })
        res.once('error', () => end(failed))
        res.once('end', () => {
          if (done) return
          const bytes = Buffer.concat(chunks)
          if (image && path === '/sony/pictures/live.jpg' && res.headers['x-frame-time'] != null) {
            const age = Date.now() - Number(res.headers['x-frame-time']) * 1000
            if (!Number.isFinite(age) || age < -50 || age > 550) return end(failed)
          }
          if (!image) {
            try {
              const json = JSON.parse(bytes.toString())
              if (!ok || json?.error)
                return end(typeof json?.error === 'string' ? json.error.slice(0, 350) : refused)
              if (!json || typeof json !== 'object' || Array.isArray(json)) return end(failed)
            } catch {
              return end(failed)
            }
          } else if (
            bytes.length < 10 ||
            bytes.readUInt16BE(0) !== 0xffd8 ||
            bytes.readUInt16BE(bytes.length - 2) !== 0xffd9
          )
            return end(failed)
          end(undefined, bytes)
        })
      },
    )
    const timer = setTimeout(() => end(failed), timeout)
    req.once('error', () => end(failed))
    req.end(data)
  })
}
const idle = (s: Status) =>
  !s.armed &&
  !s.sony_control?.held.length &&
  !s.waiting_for_sony_release.length &&
  !Object.keys(s.active).length
function route(s: Status, c: Command, owned: boolean): [string, object] {
  if (!compatible(s)) return fault('The connected bridge cannot run this session.')
  if (s.armed && !owned) return fault('Another operator is armed. Monitor until they release this rig.')
  if (runs(s).some((r) => r?.running)) return fault('Stop the active verification first.')
  if (!idle(s) && !['guide', 'store', 'zoom-stop', 'recall'].includes(c.kind))
    return fault('Stop and release the Sony controls first.')
  if (c.kind === 'close') return ['/sony/pictures/close', {}]
  if (c.kind === 'transition') {
    if (!editableTime(s, c.number))
      return fault('Choose a saved preset while stopped and release all controls.')
    return ['/presets/' + c.number + '/transition', { seconds: c.seconds }]
  }
  if (s.raveneye_recovery?.checking || s.raveneye_recovery?.connecting)
    return fault('Wait for RavenEye to finish connecting.')
  if (c.kind === 'reconnect' && s.raveneye_recovery?.reopen_in_s === 0) return ['/raveneye/reconnect', {}]
  if (s.route_fault || s.ronin_running || !s.raveneye_client_connected)
    return fault('Check the RavenEye path before continuing.')
  const reason = blocked(s)
  switch (c.kind) {
    case 'open':
      if (!s.pictures || s.pictures.closed) return ['/sony/pictures/open', {}]
      break
    case 'tune':
      if (s.sony_control?.tuning) return ['/sony/tuning', c.settings]
      break
    case 'limits':
      if (validLimits(s, c.settings)) return ['/lens/limits', c.settings]
      break
    case 'reports':
      if (s.zoom_mark_ready && !s.session?.position_report_requested) return ['/presets/reports', {}]
      break
    case 'guide':
      if (s.presets?.saved.includes(c.number)) return ['/presets/' + c.number + '/guide', {}]
      break
    case 'recall':
      if (reason) return fault(reason)
      if (
        owned &&
        s.armed &&
        s.presets?.direct_supported &&
        s.presets.saved.includes(c.number) &&
        s.presets.store_ready &&
        !s.presets.moving_to
      )
        return ['/presets/' + c.number + '/recall', {}]
      return fault('Arm controls, select 5 and wait for steady position readings.')
    case 'store':
      if (!reason && s.armed && s.presets?.store_ready && !s.pictures?.pending)
        return ['/presets/' + c.number + '/store', {}]
      break
    case 'zoom-stop':
      if (!reason && s.armed && s.zoom_mark_ready && s.presets?.zoom_marks?.[String(c.number)] != null)
        return ['/presets/' + c.number + '/zoom-stop', {}]
      break
    case 'arm':
      if (reason) return fault(reason)
      return [
        '/sony/start',
        s.presets?.direct_supported
          ? {
              same_mount: true,
              ...(c.smooth != null ? { smooth: c.smooth } : {}),
            }
          : {},
      ]
    case 'test': {
      if (reason) return fault(reason)
      const plan = testPlan(s, c.check)
      if (plan && s.zoom_mark_ready)
        return [
          '/self-test/' + (c.check !== 'train' ? c.check : 'origin' in plan ? 'verify-pair' : 'visual'),
          { ...plan, generation: s.stop_generation },
        ]
    }
  }
  return fault('Readings or session changed. Check the bridge and try again.')
}
// Bind each approval to the exact session, marks and verification plan displayed.
function identity(s: Status) {
  const p = s.pictures
  const prep = p?.measured === false && p.prepare
  return JSON.stringify([
    s.mode,
    s.camera_id,
    s.sony.slot,
    s.sony.listener,
    s.atem_input,
    s.armed,
    s.stop_generation,
    s.zoom_profile,
    s.sony_control?.tuning,
    s.presets?.saved,
    s.presets?.transition_seconds,
    s.presets?.transition_editable,
    s.snapshot_versions,
    p?.plan,
    p?.slots,
    p?.ready,
    p?.closed,
    p?.measured,
    p?.pending,
    p?.train,
    prep && [prep.session, prep.revision, prep.pair],
    s.axis_test?.plan,
    s.recall_test?.plan,
    s.zoom_test?.plan,
  ])
}
const envelope = z.strictObject({
  command,
  stamp: z.string().uuid(),
  at: z.number().int(),
})
export class Studio {
  private current?: Status
  private identity = ''
  private origin?: number[]
  private stamp = ''
  private at = 0
  private observed = false
  private owned = false
  private gesture?: { id: string; channel: string }
  private key = ''
  private pending = false
  private starting = false
  private serial = 0
  private ended = false
  private lastBeat = 0
  private pulse = false
  private warning = ''
  private timer: ReturnType<typeof setInterval>
  private stopping?: Promise<Outcome>
  private operation?: Promise<Outcome>
  private read?: Promise<StudioFrame>
  private images = new Set<number | 'live'>()
  constructor(
    private port: number,
    private foreground: () => boolean,
    private embedded?: Embedded,
    private visible: () => boolean = foreground,
  ) {
    if (!Number.isInteger(port) || port <= 0 || port > 65535) throw Error('Invalid local port')
    this.timer = setInterval(() => {
      if (
        this.owned &&
        (!this.supervised() || Date.now() - this.lastBeat > 550 || Date.now() - this.at > 1250)
      )
        void this.interrupt('Control window or status lost. Check the rig before rearming.')
    }, 90)
    this.timer.unref()
  }
  private supervised() {
    return this.key || this.starting ? this.foreground() : this.visible()
  }
  blur() {
    if (this.gesture) void this.releaseGesture(this.gesture.id)
    if (!this.supervised()) return this.interrupt('Window supervision lost. Verify the stop.')
  }
  private reset() {
    this.gesture = undefined
    this.owned = false
    this.key = ''
    this.serial++
  }
  private invalidate() {
    this.current = undefined
    this.at = 0
    this.stamp = this.identity = ''
  }
  private frame(sample: Snapshot): StudioFrame {
    return {
      sample,
      owned: this.owned,
      warning: this.warning,
      stamp: this.stamp,
    }
  }
  status() {
    return (this.read ??= this.refresh().finally(() => {
      this.read = undefined
    }))
  }
  private send(path: string, body: object | null, timeout: number) {
    return this.embedded ? this.embedded.send(path, body, timeout) : send(this.port, path, body, timeout)
  }
  private readStatus(ms: number) {
    return this.embedded ? this.embedded.poll(ms) : poll(this.port, ms)
  }
  private async refresh() {
    const serial = this.serial
    const sample = await this.readStatus(850)
    if (this.ended || serial !== this.serial) return this.frame({ error: 'stale' })
    if ('error' in sample) {
      this.invalidate()
      const message = this.embedded?.failure || 'Bridge signal lost. Check the rig immediately.'
      if (this.owned) void this.interrupt(message)
      else if (this.embedded?.failure) this.warning = message
    } else {
      const s = sample.status
      if (this.owned && !this.starting && (!s.armed || !compatible(s))) {
        this.reset()
        if (s.armed) this.warning = 'Bridge changed. Check the rig and stop from its controls.'
      }
      if (this.owned && s.route_fault) void this.interrupt('Route fault. Check the rig.')
      this.current = s
      this.at = sample.at
      this.observed = compatible(s)
      const id = identity(s)
      // Match the bridge's three-count resting tolerance against one fixed
      // position. Consecutive small changes must never permit unbounded drift.
      const pose = s.pictures?.measured === false ? s.pictures.prepare?.origin : undefined
      if (this.identity !== id || pose?.some((v, i) => Math.abs(v - this.origin![i]) > 3)) {
        this.origin = pose
        this.stamp = randomUUID()
        this.identity = id
      }
    }
    return this.frame(sample)
  }
  async picture(which: unknown): Promise<Uint8Array | null> {
    const id = which === 'live' ? 'live' : preset.parse(which)
    const s = this.current
    if (this.ended || !s || !compatible(s) || Date.now() - this.at > 1150 || this.images.has(id)) return null
    if (id === 'live') {
      if (!s.pictures?.ready || s.pictures.closed || s.route_fault) return null
    } else if (
      !s.presets?.saved.includes(id) ||
      !(snapshots(s) ?? s.presets.saved).includes(id) ||
      this.images.size >= 4
    )
      return null
    this.images.add(id)
    try {
      const file = await this.send(
        '/sony/pictures/' + (id === 'live' ? 'live' : 'snapshots/' + id) + '.jpg',
        null,
        id === 'live' ? 550 : 950,
      )
      return !this.ended && this.current && Date.now() - this.at < 1150 ? new Uint8Array(file) : null
    } catch {
      return null
    } finally {
      this.images.delete(id)
    }
  }
  private async releaseGesture(id: string): Promise<Outcome> {
    if (this.gesture?.id !== id || !this.embedded) return {}
    this.gesture = undefined
    try {
      await this.send('/preview', { id, phase: 'end' }, 300)
      return {}
    } catch {
      await this.interrupt('Preview release unconfirmed. Check the rig.')
      return { error: stopped }
    }
  }
  async previewDrive(value: unknown): Promise<Outcome> {
    const parsed = previewInput.safeParse(value)
    if (!parsed.success || !this.embedded) return { error: 'Use the built-in bridge.' }
    const { stamp, ...data } = parsed.data,
      { id, phase, channel } = data
    if (phase === 'end') return this.releaseGesture(id)
    const s = this.current
    const first = phase === 'start'
    const readOnly = first && channel === 'image_read' && !s?.armed
    if (
      !s ||
      !compatible(s) ||
      (!readOnly && (!this.owned || !s.armed)) ||
      !this.foreground() ||
      !this.visible() ||
      this.key ||
      this.ended ||
      this.pending ||
      this.stopping ||
      this.operation ||
      Math.abs(Date.now() - data.at) > 125 ||
      Date.now() - this.at > 500 ||
      Date.now() - this.lastBeat > 450 ||
      s.route_fault ||
      s.ronin_running ||
      !s.raveneye_client_connected ||
      (!readOnly && !s.sony.activity?.virtual_tally) ||
      s.presets?.moving_to ||
      s.pictures?.pending ||
      s.sony_control?.held.length ||
      (first
        ? this.gesture || stamp !== this.stamp || !!s.owner
        : this.gesture?.id !== id || this.gesture.channel !== channel)
    ) {
      await this.releaseGesture(id)
      return { error: 'Release, check camera 5 and press again when ready.' }
    }
    if (first && ['pan_tilt', 'zoom', 'focus'].includes(channel)) this.gesture = { id, channel }
    try {
      const reply = await this.send('/preview', { ...data, generation: s.stop_generation }, 250)
      if (JSON.parse(reply.toString()).accepted !== true) throw Error('Preview control refused.')
      return {}
    } catch (e) {
      await this.releaseGesture(id)
      return { error: message(e) }
    }
  }
  act(value: unknown): Promise<Outcome> {
    if (this.gesture) return Promise.resolve({ error: 'Release preview controls first.' })
    if (this.operation) return Promise.resolve({ error: 'Finish the previous request first.' })
    return (this.operation = this.perform(value).finally(() => {
      this.operation = undefined
    }))
  }
  private async perform(value: unknown): Promise<Outcome> {
    const parsed = envelope.safeParse(value)
    const s = this.current
    if (
      !parsed.success ||
      !s ||
      !this.foreground() ||
      this.ended ||
      this.pending ||
      this.stopping ||
      parsed.data.stamp !== this.stamp ||
      Math.abs(Date.now() - parsed.data.at) > 550 ||
      Math.abs(Date.now() - this.at) > 950
    )
      return { error: 'Wait for current bridge status in the active window.' }
    const c = parsed.data.command
    const start = c.kind === 'arm' || c.kind === 'test'
    const id = ++this.serial
    this.pending = true
    try {
      const [path, body] = route(s, c, this.owned)
      this.warning = ''
      if (start) {
        this.starting = true
        this.lastBeat = Date.now()
      }
      const result = JSON.parse(
        (await this.send(path, body, c.kind === 'reconnect' ? 4500 : 1250)).toString(),
      )
      if (
        c.kind === 'transition' &&
        (result.transition_error || result.transition_seconds?.[c.number] !== c.seconds)
      )
        return {
          error: 'The bridge did not confirm this time. Check the saved value before continuing.',
        }
      if (c.kind === 'recall' && result.moving_to !== c.number) {
        await this.interrupt('Recall was not confirmed. Check the rig.')
        return { error: 'Recall was not confirmed. Check the rig.' }
      }
      if (start) {
        if (this.ended || id !== this.serial || !this.foreground() || Date.now() - this.lastBeat > 550) {
          await this.stop()
          return { error: 'Start cancelled. Confirm the rig has stopped.' }
        }
        this.owned = true
        if (c.kind === 'test')
          this.key = z
            .string()
            .regex(/^[a-f0-9]{48}$/)
            .parse(result.key)
        else if (result.armed !== true) throw Error(failed)
        this.at = Date.now()
        void this.beat()
      }
      return {}
    } catch (e) {
      if (this.starting && (message(e) === failed || this.owned)) await this.stop()
      return { error: message(e) }
    } finally {
      this.starting = false
      this.pending = false
      this.stamp = this.identity = ''
      this.serial++
    }
  }
  // Heartbeats originate only in the visible renderer. A hung renderer may
  // never keep a self-test alive. Keys do not cross the preload boundary.
  async beat() {
    if (this.ended || !this.supervised()) return
    this.lastBeat = Date.now()
    if (!this.key || this.pulse || !this.owned) return
    const token = this.key
    this.pulse = true
    try {
      await this.send('/self-test/pulse', { key: token }, 480)
    } catch {
      // The server also retires its key on a normal completion. A redundant
      // stop would change stop_generation and discard a verified pair.
      const latest = await this.readStatus(210)
      if (this.key === token) {
        if ('status' in latest && !latest.status.armed) this.reset()
        else await this.interrupt('Verification heartbeat lost. Check the rig and result.')
      }
    } finally {
      this.pulse = false
    }
  }
  leaveTab() {
    // Panel changes are allowed during manual Sony control, never during a check.
    if (this.key || this.starting) return this.interrupt('Check interrupted. Confirm the rig has stopped.')
  }
  interrupt(reason = 'Control window lost focus. Confirm the rig has stopped.') {
    if (!this.starting && !this.owned) return this.stopping
    this.warning = reason
    return this.stop()
  }
  stop(): Promise<Outcome> {
    if (this.stopping) return this.stopping
    if (!this.observed && !this.owned && !this.starting)
      return Promise.resolve({ error: 'No Sony bridge session detected.' })
    this.reset()
    this.invalidate()
    return (this.stopping = this.send(
      '/stop',
      this.embedded && this.warning ? { reason: this.warning } : {},
      1200,
    )
      .then((bytes) => {
        if (JSON.parse(bytes.toString()).armed !== false) throw Error()
        return {}
      })
      .catch(() => {
        this.warning = stopped
        return { error: stopped }
      })
      .finally(() => {
        this.stopping = undefined
      }))
  }
  async close() {
    this.ended = true
    clearInterval(this.timer)
    this.invalidate()
    const result = await this.interrupt()
    // A response to an earlier start can arrive after the first stop.
    // Keep the application alive for the late-response stop in perform().
    await this.operation
    await this.embedded?.close()
    return this.warning === stopped ? { error: stopped } : (result ?? {})
  }
}
