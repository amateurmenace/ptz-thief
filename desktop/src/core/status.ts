import { bridgeFields, tuning } from './studio.ts'
import { mode } from './engine.ts'
import { z } from 'zod'
import { format, routeKeys, routes, slot, planSchema, type Plan } from './profile.ts'

const str = z.string().max(512)
const flag = z.boolean()
const num = z.number().finite()
const raw = num.int().min(0).max(65535)
const channel = z.object({
  available: flag,
  target: str,
  reason: str.nullish(),
})
const route = z.object({
  label: str,
  device: str.nullish(),
  peer: str.nullish(),
  verified: flag,
  source: str.nullish(),
  error: str.nullish(),
})
const command = z.object({
  command: z.array(num).max(2),
  remaining_ms: num.optional(),
})
const counts = z.object({ pan_tilt: num, zoom: num, focus: num })
export const statusSchema = z.object({
  ...bridgeFields,
  bridge_uptime_s: num.optional(),
  ethernet_client_connected: flag.optional(),
  desktop: z.object({ mode, seconds: num, generation: num.int().nonnegative() }).optional(),
  mode: z.enum(['hardware', 'simulation']),
  armed: flag,
  reason: str,
  owner: str.nullish(),
  waiting_for_sony_release: z.array(str),
  sony_last_seen_s: num.nullish(),
  tilt_available: flag,
  active: z.object({
    pan_tilt: command.optional(),
    zoom: command.optional(),
    focus: command.optional(),
  }),
  channels: z.object({ pan_tilt: channel, zoom: channel, focus: channel }),
  disabled: z.array(str),
  last_raveneye_command: z
    .object({
      channel: str,
      requested: z.array(num).optional(),
      commanded_raw: raw.optional(),
    })
    .nullish(),
  last_atem_command: z
    .object({
      input: num.optional(),
      commanded_offset: num.optional(),
      card: str.optional(),
      meter: str.optional(),
      image_set: str.optional(),
      refused: flag.optional(),
      one_push: flag.optional(),
      auto_white_balance: flag.optional(),
      sdk_accepted: flag.optional(),
    })
    .nullish(),
  sony_control: z
    .object({
      tuning: tuning.nullish(),
      early_stops: num.optional(),
      waiting_for_preset_speed: flag.optional(),
      zoom_waiting_for_feedback: flag.optional(),
      pan_hold: flag.optional(),
      pan_quiet: flag.optional(),
      trimmed_focus_steps: num.optional(),
      one_push_available: flag,
      awb_available: flag.optional(),
      card_available: flag.optional(),
      image_sample: z.tuple([str, z.record(str, z.array(num).max(4))]).nullish(),
      card_sample: z.tuple([str, num, num, num]).nullish(),
      one_push_requests: num,
      seconds_left: num,
      session_seconds: num,
      zoom_hold: flag,
      last_sony_speeds: z.array(num),
      held: z.array(str),
      updates: counts,
      last_stop: z.object({
        pan_tilt: str.optional(),
        zoom: str.optional(),
        focus: str.optional(),
      }),
    })
    .optional(),
  supervised_test: z.object({ direction: str.nullish(), remaining_s: num }).optional(),
  joystick_test: z.object({ seconds_left: num, updates: num, gestures: num }).optional(),
  zoom_profile: z.object({
    lens: str,
    wide: raw.nullish(),
    tele: raw.nullish(),
    confirmed_at: str.nullish(),
    ranges: z.record(str, z.tuple([raw, raw])).optional(),
    mount_range: z.tuple([raw, raw]).optional(),
  }),
  zoom_mark_ready: flag.optional(),
  camera_id: str,
  hardware: z.object({
    controller: str,
    gimbal: str,
    camera: str,
    switcher: str,
    zoom: str,
  }),
  routes: z.object({
    sony: route.optional(),
    raveneye: route.optional(),
    atem: route.optional(),
  }),
  route_fault: str.nullish(),
  ronin_running: flag,
  raveneye_client_connected: flag,
  session: z
    .object({
      heartbeat_ms: num.nullish(),
      traffic_age_ms: num.nullish(),
      axis_report_raw: z.array(num).nullish(),
      axis_report_age: num.nullish(),
      position_report_requested: flag.optional(),
      position_report_enabled: flag.optional(),
      established: flag,
      zoom_raw: raw.nullish(),
      zoom_report_stable: flag,
      feedback_age: num.nullish(),
      counts: z.object({
        heartbeat_reply: num.optional(),
        submitted: num.optional(),
        send_errors: num.optional(),
        tx_gap_cleared: num.optional(),
        zoom_reports: num.optional(),
      }),
    })
    .nullish(),
  atem_input: num.nullish(),
  atem_baseline_verified: flag,
  focus_step: num.optional(),
  sony: z.object({
    slot: str,
    destination: str,
    port: num,
    listener: str,
    reverse_tilt: flag,
    zoom_control: str.nullish(),
    firmware: str.nullish(),
    activity: z
      .object({
        valid_envelopes: num,
        malformed: num,
        virtual_tally: flag.nullish(),
        unsupported: num,
        last_unsupported: str.nullish(),
        power_polls: num.optional(),
        idle_polls: num.optional(),
        replies_submitted: num.optional(),
        power_age: num.nullish(),
        await_poll: flag.optional(),
        relay_connected: flag.optional(),
        relay_state: str.optional(),
        rejected: num.optional(),
        last_control: z
          .object({
            channel: str,
            values: z.array(num).optional(),
            action: str.optional(),
            number: num.optional(),
            accepted: flag,
            release: flag,
          })
          .nullish(),
      })
      .nullish(),
  }),
})
export type Status = z.infer<typeof statusSchema>
export type Source = 'bridge' | 'demo'
export type Snapshot =
  { at: number; ms: number; status: Status } | { error: 'offline' | 'timeout' | 'invalid' | 'stale' }
export type Sample = [number | null, number | null, number | null, number | null]
export const axes = ['Pan', 'Tilt', 'Zoom', 'Focus'] as const
export const channelKeys = ['pan_tilt', 'pan_tilt', 'zoom', 'focus'] as const
export function sample(s: Status | null): Sample {
  return axes.map((_, i) => {
    const key = channelKeys[i]
    if (!s) return null
    const cmd = s.active[key]?.command[i === 1 ? 1 : 0]
    if (cmd !== undefined) return cmd
    return s.channels[key].available && (i !== 1 || s.tilt_available) ? 0 : null
  }) as Sample
}
export function report(s: Status | null) {
  const session = s?.session
  const fresh =
    !!s?.raveneye_client_connected &&
    session?.established &&
    session.feedback_age != null &&
    session.feedback_age >= 0 &&
    session.feedback_age <= 1 &&
    !s.route_fault
  const reading = fresh ? (session?.zoom_raw ?? null) : null
  const stable = !!session?.zoom_report_stable && reading != null
  return {
    reading,
    stable,
    canMark:
      stable &&
      s?.mode === 'hardware' &&
      s.zoom_mark_ready === true &&
      !s.waiting_for_sony_release.length &&
      !Object.keys(s.active).length &&
      !s.sony_control?.held.length,
  }
}
export function differences(plan: Plan, s: Status) {
  const diff: string[] = []
  if (s.sony.slot !== slot(plan)) diff.push('Group or camera')
  if (s.sony.reverse_tilt !== plan.sony_reverse_tilt) diff.push('Tilt direction')
  if (s.sony.destination !== plan.visca_bind_ip || s.sony.port !== plan.visca_udp_port)
    diff.push('VISCA destination')
  if (s.zoom_profile.lens !== plan.lens) diff.push('Mounted lens')
  if (s.atem_input !== plan.atem_input) diff.push('HDMI input')
  for (const k of routeKeys) {
    const r = s.routes[k],
      spec = routes[k]
    if (r?.label !== plan[spec.label] || r?.peer !== plan[spec.ip]) diff.push(spec.name + ' route')
  }
  return diff
}
export function fromStatus(s: Status): Plan {
  const [sony_group, sony_slot] = s.sony.slot.split('-').map(Number)
  return planSchema.parse({
    ...format,
    site: 'Camera ' + s.sony.slot,
    lens: s.zoom_profile.lens,
    sony_group,
    sony_slot,
    visca_bind_ip: s.sony.destination,
    visca_udp_port: s.sony.port,
    sony_reverse_tilt: s.sony.reverse_tilt,
    atem_input: s.atem_input,
    lan_connection_label: s.routes.sony?.label,
    sony_controller_ip: s.routes.sony?.peer,
    wifi_label: s.routes.raveneye?.label,
    raveneye_peer: s.routes.raveneye?.peer,
    raveneye_port: 9005,
    atem_connection_label: s.routes.atem?.label,
    atem_ip: s.routes.atem?.peer,
  })
}
