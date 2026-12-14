import { z } from 'zod'
import { bridgeTimes, seconds } from './transitions.ts'
import type { Status, Snapshot } from './status.ts'
const n = z.number().finite(),
  flag = z.boolean(),
  text = z.string().max(512)
export const preset = n.int().min(1).max(100)
const list = z.array(preset).max(100)
const raw = n.int().min(0).max(65535)
const curve = z.enum(['firm_stop', 'quick_stop', 'framing', 'responsive', 'linear', 'fine'])
const ms = n.int().min(0).max(600)
export const tuning = z.strictObject({
  pan_curve: curve,
  tilt_curve: curve,
  focus_response: z.enum(['standard', 'firm_stop']),
  rise_ms: ms,
  fall_ms: ms,
})
export type Tuning = z.infer<typeof tuning>
const revision = z.string().min(1).max(64)
const limits = z.strictObject({
  lens: z.string().min(1).max(96),
  revision,
  wide: raw,
  tele: raw,
  range_name: z
    .string()
    .trim()
    .min(1)
    .max(40)
    .regex(/^[^\x00-\x1f\x7f]+$/)
    .nullable(),
})
const xyz = z.object({ pan_raw: n, tilt_raw: n, zoom_raw: n })
const plan = z.object({ session: n.int(), revision })
const pair = plan.extend({ pair: z.string().regex(/^[a-f0-9]{64}$/) })
const preparation = pair.extend({
  origin: z.tuple([n.int(), n.int(), n.int(), raw]),
})
const run = z.object({
  running: flag,
  state: text,
  reason: text.nullish(),
  passed: flag.nullish(),
  number: n.nullish(),
  leg: n.optional(),
  legs: n.optional(),
  steps: n.optional(),
  direction: text.nullish(),
  target: n.nullish().or(z.array(n)),
  train: flag.optional(),
  checking_pair: flag.optional(),
  sony: flag.optional(),
  results: z
    .array(
      z.object({
        measured: n.nullish(),
        target: n.nullish(),
        offset: z.array(n).nullish(),
      }),
    )
    .optional(),
  stops: z
    .array(
      z.object({
        number: n,
        matched: flag.optional(),
        reference: flag.optional(),
        error: z.array(n).nullish(),
        samples: z.array(z.object({ score: n })).optional(),
      }),
    )
    .optional(),
})
export type Run = z.infer<typeof run>
export const bridgeFields = {
  stop_generation: n.int().nonnegative().optional(),
  raveneye_recovery: z.object({ checking: flag, connecting: flag, reopen_in_s: n.nullish() }).nullish(),
  snapshot_slots: list.nullish(),
  snapshot_versions: z.record(z.string(), text).nullish(),
  shot_keys: z.record(z.string(), text).nullish(),
  presets: z
    .object({
      saved: list,
      transition_seconds: bridgeTimes.optional(),
      transition_error: text.nullish(),
      transition_editable: flag.optional(),
      timed_recall_available: flag.optional(),
      store_ready: flag,
      reason: text.nullish(),
      last_event: text.nullish(),
      last_recall: z
        .object({
          id: n,
          number: n,
          origin: z.array(n).length(4).optional(),
          target: z.array(n).length(4).optional(),
          measured: z.array(n).length(4).optional(),
          seconds: n.nonnegative().optional(),
          glide_seconds: n.nonnegative().optional(),
          error: text.optional(),
        })
        .nullish(),
      recall_available: flag.optional(),
      direct_supported: flag.optional(),
      moving_to: preset.nullish(),
      phase: z.string().nullish(),
      position: xyz.nullish(),
      guide: z
        .object({
          number: preset,
          target: xyz,
          delta: xyz.nullish(),
          within_tolerance: flag.optional(),
          reason: text.nullish(),
        })
        .nullish(),
      zoom_marks: z.record(z.string(), raw).optional(),
      snapshot_slots: list.nullish(),
      zoom_stop: z
        .object({
          number: preset,
          target: raw,
          toward_tele: flag,
          state: text,
          measured: raw.nullish(),
          error: n.nullish(),
        })
        .nullish(),
    })
    .nullish(),
  pictures: z
    .object({
      ready: flag,
      closed: flag.optional(),
      measured: flag.optional(),
      pending: flag.optional(),
      reason: text.nullish(),
      slots: list,
      snapshot_slots: list.nullish(),
      plan: pair.nullish(),
      prepare: preparation.nullish(),
      train: flag.optional(),
    })
    .nullish(),
  visual_run: run.nullish(),
  axis_test: z.object({ plan: plan.nullish(), run: run.nullish() }).nullish(),
  zoom_test: z
    .object({
      plan: plan.extend({ wide: raw, tele: raw }).nullish(),
      run: run.nullish(),
    })
    .nullish(),
  recall_test: z
    .object({
      plan: pair.nullish(),
      run: run.nullish(),
      partial: flag.optional(),
      sony_ready: flag.optional(),
      qualified: flag.optional(),
    })
    .nullish(),
}
export const checks = ['short-axes', 'axes', 'zoom', 'recall', 'sony-recall', 'train', 'visual'] as const
export type Check = (typeof checks)[number]
export const command = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('transition'),
    number: preset,
    seconds: seconds.nullable(),
  }),
  z.strictObject({ kind: z.enum(['open', 'close', 'reports', 'reconnect']) }),
  z.strictObject({ kind: z.literal('arm'), smooth: flag.optional() }),
  z.strictObject({
    kind: z.enum(['store', 'guide', 'zoom-stop', 'recall']),
    number: preset,
  }),
  z.strictObject({ kind: z.literal('tune'), settings: tuning }),
  z.strictObject({ kind: z.literal('limits'), settings: limits }),
  z.strictObject({ kind: z.literal('test'), check: z.enum(checks) }),
])
export const previewInput = z.strictObject({
  id: z.uuid(),
  phase: z.enum(['start', 'hold', 'end']),
  channel: z.enum([
    'pan_tilt',
    'zoom',
    'focus',
    'focus_step',
    'af',
    'awb',
    'kelvin',
    'image_read',
    'image_set',
    'meter',
    'card',
  ]),
  setting: z
    .enum([
      'iris',
      'autoIris',
      'wb',
      'duration',
      'detail',
      'ae',
      'angle',
      'speed',
      'db',
      'iso',
      'lift',
      'gamma',
      'gain',
      'offset',
      'contrast',
      'mix',
      'color',
    ])
    .optional(),
  component: n.int().min(0).max(3).optional(),
  reading: z.uuid().optional(),
  previous: n.optional(),
  value: n.optional(),
  kelvin: n.int().min(3200).max(5600).optional(),
  proposal: z.tuple([n.int().min(2500).max(10000), n.int().min(-50).max(50)]).optional(),
  x: n.min(-1).max(1),
  y: n.min(-1).max(1),
  at: n.int(),
  stamp: z.string().max(64),
})
export type PreviewInput = z.infer<typeof previewInput>
export type Command = z.infer<typeof command>
export type Outcome = { error?: string }
export type StudioFrame = {
  sample: Snapshot
  owned: boolean
  warning: string
  stamp: string
}
export function snapshots(s: Status) {
  return s.snapshot_slots ?? s.pictures?.snapshot_slots ?? s.presets?.snapshot_slots
}
export function runs(s: Status) {
  return [s.visual_run, s.recall_test?.run, s.axis_test?.run, s.zoom_test?.run]
}
export function editableTime(s: Status, number: number) {
  const p = s.presets
  return (
    !!p?.saved.includes(number) &&
    !!p.transition_seconds &&
    Object.hasOwn(p.transition_seconds, number) &&
    p.transition_editable !== false &&
    !p.transition_error &&
    !s.armed &&
    !s.pictures?.pending &&
    !s.sony_control?.held.length &&
    !s.sony_control?.waiting_for_preset_speed &&
    !s.waiting_for_sony_release.length &&
    !Object.keys(s.active).length &&
    !runs(s).some((r) => r?.running)
  )
}
export function compatible(s: Status) {
  return (
    s.mode === 'hardware' &&
    ['companion-live', 'built-in-direct', 'built-in-relay'].includes(s.sony.listener) &&
    s.sony.slot === '01-05' &&
    s.atem_input === 6 &&
    !!s.sony_control &&
    !!s.presets &&
    s.stop_generation != null &&
    !s.ethernet_client_connected
  )
}
export function blocked(s: Status) {
  const live = s.sony_control
  if (!compatible(s)) return 'Use the Sony 01-05 performance bridge with RavenEye and ATEM HDMI 6.'
  if (s.raveneye_recovery?.connecting) return 'Reconnecting RavenEye. Keep the controls released.'
  if (s.raveneye_recovery?.checking) return 'Checking RavenEye. Keep the controls released.'
  if (s.route_fault) return s.route_fault
  if (s.ronin_running) return 'Close Ronin and check the RavenEye connection.'
  if (!s.raveneye_client_connected || !s.session?.established)
    return 'Waiting for RavenEye. Check the camera Wi-Fi.'
  if (!s.sony.activity || (s.sony.listener !== 'built-in-direct' && !s.sony.activity.relay_connected))
    return 'Check the studio relay in Companion.'
  if (s.sony.activity.await_poll) return 'Waiting for Sony polling to resume. Reselect camera 5.'
  if (!s.sony.activity.virtual_tally || s.sony_last_seen_s == null || s.sony_last_seen_s > 2)
    return 'Select group 1, camera 5 on the Sony and check for a yellow light.'
  if (s.waiting_for_sony_release.length || live?.held.length || Object.keys(s.active).length)
    return 'Release the Sony controls and let the rig settle.'
  const bad = Object.values(s.channels).find((c) => !c.available)
  if (bad) return bad.reason || 'Check the unavailable channel.'
  return ''
}
export function validLimits(s: Status, m: z.infer<typeof limits>) {
  const z = s.zoom_profile,
    bounds = z.mount_range,
    raw = s.session?.zoom_raw
  return (
    !!bounds &&
    z.confirmed_at === m.revision &&
    z.lens === m.lens &&
    (m.tele - m.wide) * (bounds[1] - bounds[0]) > 0 &&
    Math.min(m.tele, m.wide) >= Math.min(...bounds) &&
    Math.max(m.tele, m.wide) <= Math.max(...bounds) &&
    s.zoom_mark_ready === true &&
    raw != null &&
    raw >= Math.min(m.tele, m.wide) - 2 &&
    raw <= Math.max(m.tele, m.wide) + 2
  )
}
export function testPlan(s: Status, check: Check) {
  switch (check) {
    case 'short-axes':
    case 'axes':
      return s.presets?.position ? s.axis_test?.plan : null
    case 'zoom':
      return s.zoom_test?.plan
    case 'recall':
      return (
        s.recall_test?.plan && {
          ...s.recall_test.plan,
          confirm_current_as_two: true,
        }
      )
    case 'sony-recall':
      return s.recall_test?.sony_ready && s.recall_test.plan && { ...s.recall_test.plan, both_matched: true }
    default: {
      const p = s.pictures
      if (!p?.ready || p.closed || p.pending) return null
      if (check === 'train' && p.measured === false) return p.prepare
      if (!p.plan || !p.measured || !(check === 'train' ? p.train : p.slots.length)) return null
      return { ...p.plan, training: check === 'train' }
    }
  }
}
