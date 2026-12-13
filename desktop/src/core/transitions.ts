import { z } from 'zod'

const key = z.string().regex(/^(?:[1-9]|[1-9][0-9]|100)$/)
export const seconds = z
  .number()
  .finite()
  .min(0.1)
  .max(120)
  .refine((n) => Math.round(n * 10) / 10 === n)
export const bridgeTimes = z.record(key, seconds.nullable())
export const offlineTimes = z.strictObject({
  schema: z.literal(1),
  camera: z
    .string()
    .min(1)
    .max(512)
    .regex(/^[^\x00-\x1f\x7f]+$/),
  seconds: z.record(key, seconds),
})
export type Times = z.infer<typeof offlineTimes>
export function parseTime(text: string) {
  if (!/^\d{1,3}(?:[.,]\d)?$/.test(text.trim())) return
  const value = seconds.safeParse(Number(text.replace(',', '.')))
  if (value.success) return value.data
}
export function updatedTimes(current: Times, slot: number, duration: number | null) {
  if (!key.safeParse(String(slot)).success) throw Error('Invalid preset')
  const map = { ...current.seconds }
  if (duration === null) delete map[slot]
  else map[slot] = duration
  return offlineTimes.parse({ ...current, seconds: map })
}
export const formatTime = (value: number | null) => (value === null ? 'Auto' : value.toFixed(1) + ' s')
