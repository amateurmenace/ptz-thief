import { z } from 'zod'
import { emptyPlan, rigSchema, slot, type Rig } from './profile.ts'

export const maxRigs = 4
export const deskStart = z.strictObject({
  mode: z.enum(['example', 'rehearse', 'hardware']),
  rigs: z.array(rigSchema).max(maxRigs),
  focus: z.uuid().nullable(),
})
export type DeskStart = z.infer<typeof deskStart>
export const deskActions = z.enum([
  'poll',
  'stop',
  'close',
  'select',
  'arm',
  'tally',
  'pan_tilt',
  'zoom',
  'focus',
  'store',
  'guide',
])
export type DeskAction = z.infer<typeof deskActions>
export const deskRequest = z.strictObject({
  action: deskActions,
  token: z.uuid(),
  at: z.int(),
  revision: z.int().nonnegative(),
  rig: z.uuid().nullable(),
  number: z.int().min(1).max(100).optional(),
})
export type DeskRequest = z.infer<typeof deskRequest>
const axis = z.enum(['pan_tilt', 'zoom', 'focus'])
const rigState = z.strictObject({
  rig: z.uuid(),
  armed: z.boolean(),
  seconds: z.int().nonnegative(),
  tally: z.boolean().nullable(),
  sony: z.boolean(),
  connected: z.boolean(),
  focus: z.boolean(),
  af: z.boolean(),
  focusStatus: z.string(),
  zoom: z.int().nullable(),
  zoomIssue: z.string().nullable(),
  axes: z.tuple([z.int(), z.int()]).nullable(),
  active: z.array(axis),
  held: z.array(axis),
  updates: z.record(axis, z.int().nonnegative()),
  blocked: z.string(),
  saved: z.array(z.int().min(1).max(100)),
  storeIssue: z.string(),
  event: z.string(),
  guide: z.string().nullable(),
})
export const deskState = z.strictObject({
  demo: z.boolean(),
  selected: z.uuid().nullable(),
  revision: z.int().nonnegative(),
  message: z.string(),
  warning: z.string().nullable().optional(),
  rigs: z.array(rigState).min(2).max(maxRigs),
})
export type DeskState = z.infer<typeof deskState> & { token: string }
export type DeskResult = { state?: DeskState; error?: string; closed?: boolean }
export function focusEligible(r: Rig) {
  return slot(r.plan) === '01-05' && !!r.plan.atem_ip && r.plan.atem_input === 6
}
export function checkDesk(rigs: Rig[], focus: string | null): string[] {
  const errors = new Set<string>()
  if (rigs.length < 2 || rigs.length > maxRigs) errors.add('Choose two to four saved rigs.')
  if (focus && !rigs.some((r) => r.id === focus && focusEligible(r)))
    errors.add('Focus requires the verified Pocket 6K on Sony 01-05 and ATEM HDMI 6.')
  const seen = new Map<string, string>()
  for (const r of rigs) {
    const p = r.plan
    function claim(kind: string, value: string) {
      const key = kind + '/' + value
      const old = seen.get(key)
      if (old) errors.add(old + ' and ' + p.site + ' share ' + kind + ' ' + value + '.')
      seen.set(key, p.site)
    }
    claim('rig ID', r.id)
    claim('Sony slot', slot(p))
    claim('Sony destination', p.visca_bind_ip + ':' + p.visca_udp_port)
    claim('RavenEye peer', p.raveneye_peer)
    claim('RavenEye adapter', p.wifi_label.trim().toLowerCase())
    if (p.atem_ip) claim('focus target', p.atem_ip + ' HDMI ' + p.atem_input)
    if (!p.visca_bind_ip || !p.sony_controller_ip) errors.add(p.site + ' needs a complete direct Sony route.')
    if (p.raveneye_port !== 9005 || p.visca_udp_port === 9005)
      errors.add(p.site + ' must reserve UDP 9005 for RavenEye only.')
  }
  return [...errors]
}
// Documentation networks only. Example identifiers never enter the saved library.
export const examples: Rig[] = ['Stage left', 'Stage right'].map((site, i) => ({
  id: '7c7bb077-7f8e-4ef1-bcc1-4b09ff00000' + i,
  plan: {
    ...emptyPlan,
    site,
    lens: i ? '70–200 mm' : '24–105 mm',
    wifi_label: 'Radio ' + (i ? 'B' : 'A'),
    raveneye_peer: '198.51.100.' + (i ? 140 : 12),
    lan_connection_label: 'Control LAN',
    visca_bind_ip: '192.0.2.' + (i + 5),
    sony_controller_ip: '192.0.2.20',
    sony_slot: i + 5,
    atem_ip: i ? '' : '203.0.113.4',
    atem_connection_label: i ? '' : 'Switcher LAN',
  },
  marks: i
    ? { start: 4000, end: 100, wide: 3500, tele: 350 }
    : { start: 100, end: 4000, wide: 500, tele: 3600 },
}))
