import { demo } from '../src/core/demo.ts'
import type { Status } from '../src/core/status.ts'
export function fixture(): Status {
  const s = demo(2)
  const plan = { session: 34, revision: 'demo' }
  const pair = { ...plan, pair: 'b'.repeat(64) }
  Object.assign(s, {
    mode: 'hardware',
    armed: false,
    reason: 'Sony controls ready · Check 5 is yellow',
    stop_generation: 12,
    active: {},
    zoom_mark_ready: true,
    presets: {
      saved: [1, 2, 3, 4],
      transition_seconds: { 1: null, 2: 5, 3: null, 4: 3.2 },
      transition_editable: true,
      timed_recall_available: false,
      store_ready: false,
      position: { pan_raw: 805, tilt_raw: 129, zoom_raw: 2600 },
      zoom_marks: { '1': 2240, '2': 2600 },
      reason: null,
      last_event: 'Hold STORE on the Sony to save a steady framing.',
    },
    pictures: {
      ready: true,
      closed: false,
      measured: true,
      pending: false,
      slots: [1, 2],
      train: true,
      plan: pair,
      reason: 'Test picture',
    },
    snapshot_slots: [1, 2, 3],
    snapshot_versions: { 1: '1234', 2: '2345', 3: '3456' },
    axis_test: { plan },
    zoom_test: { plan: { ...plan, wide: 2240, tele: 2600 } },
    recall_test: { plan: pair, sony_ready: true },
  })
  s.sony.slot = '01-05'
  s.sony.activity!.last_control = {
    channel: 'preset',
    number: 2,
    action: 'store',
    release: false,
    accepted: true,
  }
  Object.assign(s.zoom_profile, { ranges: { Stage: [980, 3230] } })
  Object.assign(s.session!, {
    zoom_raw: 2600,
    zoom_report_stable: true,
    axis_report_raw: [805, 129, 160],
    axis_report_age: 0.06,
    heartbeat_ms: 9,
  })
  s.sony_control!.tuning = {
    pan_curve: 'framing',
    tilt_curve: 'quick_stop',
    focus_response: 'standard',
    rise_ms: 40,
    fall_ms: 15,
  }
  return s
}
