import type { Status } from './status.ts'

// No network sources. Documentation-only IPv4 ranges, deterministic 20 s loop.
export function demo(t: number): Status {
  const a = (t * 2 * Math.PI) / 20
  const rounded = (n: number) => Math.round(n * 100) / 100
  const pan = rounded(0.66 * Math.sin(a * 3) * Math.sin(a)),
    tilt = rounded(0.38 * Math.cos(a * 4)),
    zoom = rounded(0.6 * Math.cos(a))
  const raw = Math.round(2070 + 1040 * Math.sin(a))
  const focus = Math.floor(t) % 6 === 0 ? 0.03125 : 0
  const n = Math.floor(t + 100)
  return {
    mode: 'simulation',
    armed: false,
    reason: 'Generated example • no hardware output',
    waiting_for_sony_release: [],
    tilt_available: true,
    sony_last_seen_s: 0.08,
    active: {
      pan_tilt: { command: [pan, tilt] },
      zoom: { command: [zoom] },
      ...(focus ? { focus: { command: [focus] } } : {}),
    },
    channels: {
      pan_tilt: { available: true, target: 'raveneye' },
      zoom: { available: true, target: 'raveneye' },
      focus: { available: true, target: 'atem' },
    },
    disabled: ['Tracking', 'Calibration', 'Absolute positions', 'Continuous autofocus'],
    last_raveneye_command: { channel: 'zoom', commanded_raw: raw + Math.round(zoom * 32) },
    last_atem_command: { input: 6, commanded_offset: 0.03125, sdk_accepted: true },
    sony_control: {
      one_push_available: true,
      one_push_requests: 2,
      seconds_left: 0,
      session_seconds: 300,
      zoom_hold: false,
      last_sony_speeds: [Math.round(Math.abs(pan * 24)), Math.round(Math.abs(tilt * 24))],
      held: [],
      updates: { pan_tilt: n, zoom: n, focus: Math.floor(n / 6) },
      last_stop: {},
    },
    zoom_profile: {
      lens: 'Studio zoom 24–105 mm',
      wide: 640,
      tele: 3600,
      mount_range: [480, 4080],
      confirmed_at: 'demo',
    },
    zoom_mark_ready: false,
    camera_id: 'example',
    hardware: {
      controller: 'Sony RM-IP500',
      gimbal: 'DJI RS 3 Pro',
      camera: 'Pocket Cinema Camera 6K',
      switcher: 'ATEM Mini Extreme ISO G2',
      zoom: 'DJI external motor',
    },
    routes: {
      sony: {
        label: 'Production',
        device: 'LAN',
        source: '192.0.2.2',
        peer: '192.0.2.20',
        verified: true,
      },
      raveneye: {
        label: 'Wi-Fi',
        device: 'WLAN',
        source: '198.51.100.2',
        peer: '198.51.100.20',
        verified: true,
      },
      atem: {
        label: 'Switcher',
        device: 'USB',
        source: '203.0.113.2',
        peer: '203.0.113.20',
        verified: true,
      },
    },
    ronin_running: false,
    raveneye_client_connected: true,
    session: {
      established: true,
      zoom_raw: raw,
      zoom_report_stable: false,
      feedback_age: 0.08,
      counts: { heartbeat_reply: n * 2, zoom_reports: n * 6 },
    },
    atem_input: 6,
    atem_baseline_verified: true,
    focus_step: 0.03125,
    sony: {
      slot: '01-03',
      destination: '192.0.2.2',
      port: 52381,
      listener: 'companion-live',
      reverse_tilt: false,
      zoom_control: 'both',
      activity: {
        valid_envelopes: n * 6,
        malformed: 0,
        virtual_tally: true,
        unsupported: 0,
        relay_connected: true,
        relay_state: 'Demo relay',
      },
    },
  }
}
