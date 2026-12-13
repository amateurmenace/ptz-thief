import { z } from 'zod'
import type { Status } from './status.ts'
import { rigSchema } from './profile.ts'

export const mode = z.enum(['bench', 'manual', 'joystick'])
export const startSchema = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('bench') }),
  z.strictObject({
    mode: z.literal('manual'),
    rig: rigSchema,
    handoff: z.literal(true),
    zoomChecked: z.boolean(),
  }),
  z.strictObject({
    mode: z.literal('joystick'),
    rig: rigSchema,
    handoff: z.literal(true),
    zoomChecked: z.boolean(),
    input: z.enum(['direct', 'companion']),
  }),
])
export const actionSchema = z.enum([
  'arm',
  'stop',
  'poll',
  'left',
  'right',
  'up',
  'down',
  'wide',
  'tele',
  'close',
])
export const requestSchema = z.strictObject({
  action: actionSchema,
  generation: z.number().int().nonnegative(),
  at: z.number().int(),
})
export type Start = z.infer<typeof startSchema>
export type Action = z.infer<typeof actionSchema>
export type Request = z.infer<typeof requestSchema>
export type Result = { status?: Status; error?: string; closed?: boolean }
