import { z } from 'zod'

export const format = {
  format: 'big-ptz-rig/1',
  dji_motor_role: 'zoom',
  lens_focus_transport: 'atem',
} as const
export const emptyPlan = {
  ...format,
  site: '',
  lens: '',
  lan_connection_label: '',
  wifi_label: 'Wi-Fi',
  atem_connection_label: '',
  visca_bind_ip: '',
  sony_controller_ip: '',
  raveneye_peer: '',
  atem_ip: '',
  sony_group: 1,
  sony_slot: 1,
  visca_udp_port: 52381,
  raveneye_port: 9005,
  atem_input: 6,
  sony_reverse_tilt: false,
}
export type Plan = typeof emptyPlan
export type Field = keyof Plan
export const fields: Partial<Record<Field, string>> = {
  site: 'Rig name',
  lens: 'Mounted lens',
  lan_connection_label: 'Controller adapter',
  wifi_label: 'RavenEye adapter',
  atem_connection_label: 'ATEM adapter',
  visca_bind_ip: 'Computer IPv4',
  sony_controller_ip: 'Sony IPv4',
  raveneye_peer: 'RavenEye IPv4',
  atem_ip: 'ATEM IPv4',
  sony_group: 'Group',
  sony_slot: 'Camera',
  visca_udp_port: 'VISCA UDP port',
  raveneye_port: 'Control UDP port',
  atem_input: 'HDMI input',
  sony_reverse_tilt: 'Reverse tilt',
}
const label = z
  .string()
  .refine(
    (v) => !!v.trim() && [...v].length <= 96 && !/[\p{C}\p{Z}]/u.test(v.replaceAll(' ', '')),
    'Enter 1–96 printable characters.',
  )
export const ipv4 = z.string().refine((v) => {
  const octets = v.split('.')
  return (
    octets.length === 4 &&
    octets.every((o) => /^(0|[1-9]\d{0,2})$/.test(o) && +o <= 255) &&
    ![0, 127].includes(+octets[0]) &&
    +octets[0] < 224
  )
}, 'Enter a unicast IPv4 address.')
const addrs = ['visca_bind_ip', 'sony_controller_ip', 'raveneye_peer', 'atem_ip'] as const
const int = (min: number, max: number) => z.number().int().min(min).max(max)
export const planSchema = z
  .strictObject({
    format: z.literal(format.format),
    dji_motor_role: z.literal('zoom'),
    lens_focus_transport: z.literal('atem'),
    site: label,
    lens: label,
    lan_connection_label: label,
    wifi_label: label,
    atem_connection_label: label,
    visca_bind_ip: ipv4,
    sony_controller_ip: ipv4,
    raveneye_peer: ipv4,
    atem_ip: ipv4,
    sony_group: int(1, 10),
    sony_slot: int(1, 10),
    atem_input: int(1, 8),
    visca_udp_port: int(1, 65535),
    raveneye_port: int(1, 65535),
    sony_reverse_tilt: z.boolean(),
  })
  .superRefine((p, ctx) => {
    for (const k of addrs)
      if (p[k] && addrs.some((o) => o !== k && p[k] === p[o]))
        ctx.addIssue({ code: 'custom', path: [k], message: 'Each device needs a different address.' })
  })
// A local rig may omit the Sony and ATEM paths. Partially entered paths are invalid.
export const localPlanSchema = planSchema
  .safeExtend({
    lan_connection_label: label.or(z.literal('')),
    sony_controller_ip: ipv4.or(z.literal('')),
    visca_bind_ip: ipv4.or(z.literal('')),
    atem_connection_label: label.or(z.literal('')),
    atem_ip: ipv4.or(z.literal('')),
  })
  .superRefine((p, ctx) => {
    for (const group of [
      ['lan_connection_label', 'sony_controller_ip', 'visca_bind_ip'],
      ['atem_connection_label', 'atem_ip'],
    ] as const) {
      if (group.some((key) => !!p[key]))
        for (const key of group)
          if (!p[key])
            ctx.addIssue({
              code: 'custom',
              path: [key],
              message: 'Complete this route or clear all its text fields.',
            })
    }
  })
export function planErrors(plan: Plan) {
  const result = localPlanSchema.safeParse(plan)
  const errors: Partial<Record<Field, string>> = {}
  if (!result.success)
    for (const issue of result.error.issues) {
      const key = issue.path[0] as Field
      errors[key] ??= issue.message
    }
  return errors
}
const raw = int(0, 65535)
export const marksSchema = z
  .strictObject({ wide: raw, tele: raw, start: raw, end: raw })
  .superRefine((m, ctx) => {
    if (m.start === m.end)
      ctx.addIssue({ code: 'custom', message: 'The measured ends must be different.' })
    else if (
      (m.tele - m.wide) * (m.end - m.start) <= 0 ||
      [m.wide, m.tele].some((v) => v < Math.min(m.start, m.end) || v > Math.max(m.start, m.end))
    )
      ctx.addIssue({
        code: 'custom',
        message: 'Keep wide and tele distinct, in the measured direction and within the measured range.',
      })
  })
export type Marks = z.infer<typeof marksSchema>
export const rigSchema = z.strictObject({
  plan: localPlanSchema,
  marks: marksSchema.nullable(),
  id: z.uuid(),
})
export type Rig = z.infer<typeof rigSchema>
export const librarySchema = z
  .strictObject({
    version: z.literal(2),
    selected: z.uuid().nullable(),
    rigs: z.array(rigSchema).max(100),
  })
  .refine(
    (v) =>
      (v.selected === null ? !v.rigs.length : v.rigs.some((r) => r.id === v.selected)) &&
      new Set(v.rigs.map((r) => r.id)).size === v.rigs.length &&
      new Set(v.rigs.map((r) => r.plan.site.trim().toLowerCase())).size === v.rigs.length,
  )
export type Library = z.infer<typeof librarySchema>
export const emptyLibrary: Library = { version: 2, selected: null, rigs: [] }
export function sameMount(a: Plan, b: Plan) {
  return (
    a.lens === b.lens &&
    a.raveneye_peer === b.raveneye_peer &&
    a.raveneye_port === b.raveneye_port &&
    a.wifi_label === b.wifi_label
  )
}
export function saveRig(lib: Library, id: string, plan: Plan, marks: Marks | null): Library {
  const old = lib.rigs.find((r) => r.id === id)
  const next = { id, plan, marks: old && sameMount(old.plan, plan) ? marks : null }
  return librarySchema.parse({
    ...lib,
    selected: id,
    rigs: old ? lib.rigs.map((r) => (r === old ? next : r)) : [...lib.rigs, next],
  })
}
export const pad = (n: number) => String(n).padStart(2, '0')
export const slot = (p: Plan) => pad(p.sony_group) + '-' + pad(p.sony_slot)
export const routeKeys = ['sony', 'raveneye', 'atem'] as const
export type RouteKey = (typeof routeKeys)[number]
export const routes = {
  sony: { label: 'lan_connection_label', ip: 'sony_controller_ip', name: 'Sony RM-IP500' },
  raveneye: { label: 'wifi_label', ip: 'raveneye_peer', name: 'DJI RavenEye' },
  atem: { label: 'atem_connection_label', ip: 'atem_ip', name: 'ATEM' },
} as const
export type Adapter = { device: string; label: string; address: string; prefix: string }
export type RouteCheck = { ok: boolean; source: string | null; device: string | null; reason: string }
export function matchRoute(
  plan: Plan,
  key: RouteKey,
  adapters: Adapter[],
  source: string | null,
): RouteCheck {
  const expected = plan[routes[key].label]
  const found = adapters.filter((a) => a.address === source)
  const device = found.length === 1 ? found[0].device : null
  const reason = !source
    ? 'No route found. Check the adapter and network settings.'
    : !device
      ? 'The source address is missing or ambiguous. Check connected adapters.'
      : ![found[0].label, device].includes(expected)
        ? 'The system chose a different adapter. Check the network label and routing.'
        : key === 'sony' && source !== plan.visca_bind_ip
          ? 'The source differs from the computer IPv4. Check the controller adapter.'
          : adapters.some((a) => a.address === plan[routes[key].ip])
            ? 'The peer address belongs to this computer. Check the device address.'
            : ''
  return { ok: !reason, source, device, reason }
}
