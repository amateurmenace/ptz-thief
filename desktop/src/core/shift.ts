import type { Status } from './status.ts'

type Receipt = NonNullable<NonNullable<Status['presets']>['last_recall']>
export function resultText(rec: Receipt) {
  const { target, measured, seconds, glide_seconds } = rec
  if (rec.error) return rec.error
  if (!measured || !target) return 'started'
  const error = target.map((v, i) => measured[i] - v)
  return (
    'Offset P/T/R/Z ' +
    error.join('/') +
    ' counts' +
    (glide_seconds != null ? ' · glide ' + glide_seconds.toFixed(2) + ' s' : '') +
    (seconds != null ? ' · verified in ' + seconds.toFixed(2) + ' s' : '')
  )
}
export function elapsed(ms: number) {
  const t = Math.floor(ms / 1000)
  return [Math.floor(t / 3600), Math.floor(t / 60) % 60, t % 60]
    .map((n) => String(n).padStart(2, '0'))
    .join(':')
}
// Only consecutive live hardware samples earn time. Sleep, breaks in
// supervision and synthetic inputs cannot be inferred as successful operation.
export class Shift {
  observed = 0
  armed = 0
  continuous = 0
  longest = 0
  breaks = 0
  peak = 0
  reached = 0
  failed = 0
  seen = 0
  maximum = [0, 0, 0, 0]
  lastResult = ''
  private last?: number
  private wasArmed = false
  private open = false
  private receipt?: number
  private uptime?: number
  private session = false
  private gap() {
    if (this.open) this.breaks++
    this.open = false
    this.continuous = 0
    this.last = undefined
  }
  disconnect() {
    this.session = false
    this.open = false
    this.last = undefined
    this.continuous = 0
    this.receipt = undefined
    this.uptime = undefined
  }
  observe(s: Status | null, now: number) {
    if (!s) {
      this.gap()
      return
    }
    if (s.mode !== 'hardware') {
      this.disconnect()
      return
    }
    if (this.uptime != null && s.bridge_uptime_s != null && s.bridge_uptime_s < this.uptime) {
      this.gap()
      this.session = false
      this.receipt = undefined
    }
    this.uptime = s.bridge_uptime_s ?? undefined
    const r = s.session,
      age = r?.traffic_age_ms
    if (age != null && age >= 0) this.peak = Math.max(this.peak, Math.round(age))
    const rec = s.presets?.last_recall
    if (rec && (rec.measured || rec.error) && rec.id !== this.receipt) {
      this.receipt = rec.id
      // A joined bridge can already have a completed move from a previous shift.
      if (this.session) {
        this.lastResult = 'Preset ' + rec.number + ' · ' + resultText(rec)
        if (rec.error) this.failed++
        else if (rec.target && rec.measured) {
          this.reached++
          const measured = rec.measured
          this.maximum = this.maximum.map((old, i) => Math.max(old, Math.abs(measured[i] - rec.target![i])))
        }
      }
    }
    this.session = true
    if (
      !r?.established ||
      !s.raveneye_client_connected ||
      s.route_fault ||
      age == null ||
      age < 0 ||
      age > 450 ||
      s.raveneye_recovery?.checking ||
      s.raveneye_recovery?.connecting
    ) {
      this.gap()
      return
    }
    if (this.last != null) {
      const dt = now - this.last
      if (dt > 1500 || dt < 0) this.gap()
      else {
        this.continuous += dt
        this.observed += dt
        this.longest = Math.max(this.longest, this.continuous)
        if (s.armed && this.wasArmed) this.armed += dt
      }
    }
    this.open = true
    this.seen++
    this.last = now
    this.wasArmed = s.armed
  }
  lines() {
    return [
      'Hardware observation · single-rig Studio · this app launch',
      'Observed ' +
        elapsed(this.observed) +
        ' · armed ' +
        elapsed(this.armed) +
        ' · longest continuous ' +
        elapsed(this.longest),
      'Observation gaps ' +
        this.breaks +
        ' · peak receive age ' +
        this.peak +
        ' ms · valid samples ' +
        this.seen,
      'Reached ' +
        this.reached +
        ' · interrupted or refused ' +
        this.failed +
        ' · peak absolute error P/T/R/Z ' +
        (this.reached ? this.maximum.join('/') + ' counts' : 'unmeasured'),
      this.lastResult,
    ].filter(Boolean)
  }
}
export const shift = new Shift()

// Compare only decoded, downsampled luma from the original sources. A match
// score is advisory. It never changes a preset or sends a correction.
export const width = 128,
  height = 72
export function compare(a: Uint8Array, b: Uint8Array) {
  if (a.length !== width * height || a.length !== b.length) throw Error('Missing reference')
  let best = -2,
    atZero = -2,
    x = 0,
    y = 0,
    runner = -2
  const results: number[][] = []
  for (let dy = -5; dy <= 5; dy++)
    for (let dx = -8; dx <= 8; dx++) {
      let sa = 0,
        sb = 0,
        saa = 0,
        sbb = 0,
        sab = 0,
        n = 0
      for (let i = 6; i < height - 6; i += 2)
        for (let j = 9; j < width - 9; j += 2) {
          const v = a[i * width + j],
            w = b[(i + dy) * width + j + dx]
          sa += v
          sb += w
          saa += v * v
          sbb += w * w
          sab += v * w
          n++
        }
      const va = saa - (sa * sa) / n,
        vb = sbb - (sb * sb) / n
      if (Math.min(va, vb) < n * 64) continue
      const corr = (sab - (sa * sb) / n) / Math.sqrt(va * vb)
      if (dx === 0 && dy === 0) atZero = corr
      results.push([dx, dy, corr])
      if (corr > best) {
        best = corr
        x = dx
        y = dy
      }
    }
  for (const [dx, dy, s] of results)
    if (Math.abs(dx - x) > 1 || Math.abs(dy - y) > 1) runner = Math.max(runner, s)
  if (atZero === -2 || best < 0.65 || best - runner < 0.015 || Math.abs(x) === 8 || Math.abs(y) === 5)
    return null
  return { x, y, atZero, best }
}
