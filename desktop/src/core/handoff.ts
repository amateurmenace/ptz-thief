import { planSchema, type Plan } from './profile.ts'

export const toJSON = (data: unknown) => JSON.stringify(data, null, 2) + '\n'
export function parsePlan(data: Buffer) {
  if (data.byteLength > 16384) throw Error('Profile exceeds 16 KB')
  return planSchema.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data)))
}

// The controller reads a full defaults.toml and a small allowlist of local overrides.
// These files are templates for a NEW installation. Nothing is installed by the app.
export function handoff(input: Plan) {
  const p = planSchema.parse(input)
  const local = {
    atem_input: p.atem_input,
    atem_baseline_verified: false,
    raveneye_peer: p.raveneye_peer,
    raveneye_ports: [p.raveneye_port],
    raveneye_verified: [],
    sony_reverse_tilt: p.sony_reverse_tilt,
    sony_zoom_control: 'both',
  }
  const base = {
    sony_controller_ip: p.sony_controller_ip,
    sony_group: p.sony_group,
    sony_slot: p.sony_slot,
    sony_reverse_tilt: p.sony_reverse_tilt,
    sony_zoom_control: 'both',
    sony_firmware: 'unverified',
    lan_connection_label: p.lan_connection_label,
    visca_bind_ip: p.visca_bind_ip,
    visca_udp_port: p.visca_udp_port,
    dji_motor_role: p.dji_motor_role,
    lens_focus_transport: p.lens_focus_transport,
    atem_ip: p.atem_ip,
    atem_input: p.atem_input,
    atem_connection_label: p.atem_connection_label,
    atem_baseline_verified: false,
    focus_step: 0.00390625,
    jog_ms: 180,
    camera_id: 'ptz-thief',
    api_port: 8765,
  }
  const hardware = {
    controller: 'Sony RM-IP500',
    gimbal: 'DJI RS 3 Pro',
    link: 'DJI RavenEye',
    camera: 'Pocket Cinema Camera 6K',
    lens: p.lens,
    zoom: 'DJI external motor on zoom ring',
    switcher: 'ATEM Mini Extreme ISO G2',
    inputs: 'Sony RM-IP500 via Companion',
  }
  const toml = (items: object) =>
    Object.entries(items)
      .map(([k, v]) => k + ' = ' + JSON.stringify(v) + '\n')
      .join('')
  return {
    'rig.bigptz.json': toJSON(p),
    'defaults.toml': toml(base) + '\n[hardware]\n' + toml(hardware),
    'config.json': toJSON(local),
    'READ ME.txt': `PTZ Thief   /   Private planning files

Give this folder to the technician preparing a separate, stopped bridge installation.
Keep the original rig intact. Never overwrite an active setup or reuse its approvals.

Open rig.bigptz.json in Rig setup to review. For a fresh, isolated BIG PTZ bridge
checkout only, review defaults.toml for its root and config.json for its private
folder. Check the actual equipment and installed engine version first. The listed
models describe the reference system. Confirm the lens, source addresses, input,
controller assignment and tilt direction locally. Start in simulation.

These files cannot install a bridge, register a controller or enable hardware.
No endpoint marks or approvals travel. The reference engine assumes Wi-Fi for
RavenEye and a site-specific Companion relay, combined-mode address, HDMI 6
and Mac transport helpers. Other sites need engineering and verification.
Use the engine's commissioning procedure before any supervised hardware work.
`,
  }
}
