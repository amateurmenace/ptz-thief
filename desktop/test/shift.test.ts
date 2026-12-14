import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Shift, compare, width, height, elapsed } from '../src/core/shift.ts'
import { fixture } from './studio-fixture.ts'
test('shift totals exclude rehearsal, stale samples, long sleeps and previous recalls', () => {
  const s = fixture(),
    watch = new Shift()
  s.raveneye_client_connected = true
  s.session!.traffic_age_ms = 33
  s.session!.established = true
  s.armed = true
  const r = (s.presets!.last_recall = { id: 1, number: 2, measured: [3, 4, 0, 101], target: [2, 4, 0, 102] })
  watch.observe(s, 0)
  watch.observe(s, 500)
  watch.observe(s, 6000)
  assert.equal(watch.observed, 500)
  assert.equal(watch.reached, 0)
  s.presets!.last_recall = { ...r, id: 2 }
  watch.observe(s, 7000)
  watch.observe(s, 7500)
  assert.equal(watch.reached, 1)
  assert.deepEqual(watch.maximum, [1, 0, 0, 1])
  watch.observe(null, 7800)
  watch.observe(null, 8000)
  s.session!.traffic_age_ms = 451
  watch.observe(s, 9000)
  assert.equal(watch.breaks, 2)
  s.session!.traffic_age_ms = 20
  s.presets!.last_recall = { id: 3, number: 2, error: 'Cancelled' }
  watch.observe(s, 10000)
  s.mode = 'simulation'
  watch.observe(s, 11000)
  assert.equal(watch.failed, 1)
  assert.equal(watch.armed, 2000)
  assert.equal(watch.longest, 1500)
  assert.equal(elapsed(watch.armed), '00:00:02')
})
test('eight hours of continuous samples persist beyond the 1000-line log window', () => {
  const s = fixture(),
    watch = new Shift()
  s.raveneye_client_connected = true
  s.session!.traffic_age_ms = 10
  s.session!.established = true
  for (let i = 0; i <= 8 * 3600 * 5; i++) watch.observe(s, i * 200)
  assert.equal(elapsed(watch.longest), '08:00:00')
  assert.equal(watch.breaks, 0)
})
test('framing estimate recognizes displacement, rejects low detail and periodic patterns', () => {
  const a = new Uint8Array(width * height)
  assert.equal(compare(a, a), null)
  for (let i = 0; i < a.length; i++) a[i] = i % 2 ? 255 : 0
  assert.equal(compare(a, a), null)
  for (let i = 0; i < a.length; i++) a[i] = (i * i * 47 + (i % 67) * 11 + (i % 5) * 17) % 197
  const shifted = new Uint8Array(a.length)
  for (let i = 0; i < a.length; i++) shifted[i + width + 2] = a[i] + 20
  const match = compare(a, shifted)
  assert.equal(match?.x, 2)
  assert.equal(match?.y, 1)
  assert.equal(compare(a, a)?.atZero, 1)
})
