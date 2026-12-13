// Share time anchors, never tick counts. Hidden windows catch up on the next frame.
import { z } from 'zod'

export type Display = 'prompter' | 'clock'
const timer = z.object({ base: z.number().nonnegative(), start: z.number().nonnegative() })
export type Track = z.infer<typeof timer>
export const presenters = z.object({
  script: timer.extend({
    text: z.string().max(60000),
    wpm: z.number().int().min(40).max(300),
    size: z.number().min(3).max(10),
    line: z.number().min(15).max(65),
    mirror: z.boolean(),
    flip: z.boolean(),
  }),
  clock: timer.extend({
    mode: z.enum(['down', 'up', 'time']),
    limit: z.number().int().min(1).max(86400),
    hour24: z.boolean(),
  }),
  cue: z.string().max(48),
})
export type Desk = z.infer<typeof presenters>
export const sampleScript = `Welcome back to the studio.

In a moment we’ll take you behind the scenes to meet the people who bring this show to life.

First, a look at what’s coming up this week.

We’ll hear from the director, step into the control room, and take your questions live.`

export function freshDesk(): Desk {
  return {
    script: {
      text: sampleScript,
      wpm: 130,
      size: 5,
      line: 34,
      mirror: false,
      flip: false,
      base: 0,
      start: 0,
    },
    clock: { mode: 'down', limit: 300, hour24: false, base: 0, start: 0 },
    cue: '',
  }
}
export function stopped(desk: Desk): Desk {
  return {
    script: { ...desk.script, base: 0, start: 0 },
    clock: { ...desk.clock, base: 0, start: 0 },
    cue: '',
  }
}
export const words = (s: string) => s.match(/\S+/g)?.length ?? 0
export const lengthSec = (s: Desk['script']) => (words(s.text) * 60) / s.wpm
export const nowMs = () => performance.timeOrigin + performance.now()
export const elapsed = (t: Track, now = nowMs()) =>
  t.base + (t.start ? Math.max(0, now - t.start) / 1000 : 0)
export const seek = (seconds: number, run = false, now = nowMs()): Track => ({
  base: Math.max(0, seconds),
  start: run ? now : 0,
})
export function changeSpeed(s: Desk['script'], speed: number, now = nowMs()) {
  const wpm = Math.min(300, Math.max(40, speed))
  const pos = Math.min(lengthSec(s), elapsed(s, now))
  return { ...s, wpm, ...seek((pos * s.wpm) / wpm, !!s.start && pos < lengthSec(s), now) }
}
export function duration(value: number) {
  const seconds = Math.floor(Math.max(value, 0))
  const parts = [Math.floor(seconds / 60) % 60, seconds % 60]
  if (seconds >= 3600) parts.unshift(Math.floor(seconds / 3600))
  return parts.map((n) => String(n).padStart(2, '0')).join(':')
}
export function clockState(t: Desk['clock'], now = nowMs()) {
  const down = t.mode === 'down'
  const seconds = elapsed(t, now)
  const left = t.limit - seconds
  return {
    digits: down
      ? (left < 0 ? '+' : '') + duration(left >= 0 ? Math.ceil(left) : -left)
      : duration(seconds),
    tone: !down || left > 30 ? 'normal' : left <= 0 ? 'over' : 'warn',
    fraction: Math.min(1, Math.max(0, left / t.limit)),
    label: !down ? 'Stopwatch' : left < 0 ? 'Over time' : 'Time remaining',
  }
}
