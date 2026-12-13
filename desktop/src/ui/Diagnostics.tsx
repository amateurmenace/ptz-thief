import { Cable, Radio, ArrowRight, Activity, ScanLine } from 'lucide-react'
import { routeKeys, routes } from '../core/profile.ts'
import { Data, Dot, Notice, onOff, names } from './common.tsx'
import { offline } from './Monitor.tsx'
import type { Frame } from './feed.ts'

export function Diagnostics({ feed, demo }: { feed: Frame; demo: () => void }) {
  const s = feed.status,
    sim = feed.source === 'demo',
    sony = s?.sony.activity,
    ctrl = s?.sony_control,
    last = sony?.last_control
  return (
    <main>
      <div className="pagehead">
        <div>
          <h1>Diagnostics</h1>
          <p>
            {sim
              ? 'Generated demo signals · No devices connected'
              : s
                ? 'Local bridge · ' + s.mode + ' · ' + s.sony.listener
                : 'Local bridge · 127.0.0.1:8765'}
          </p>
        </div>
        {!s && (
          <button onClick={demo}>
            Explore demo <ArrowRight />
          </button>
        )}
      </div>
      {!s ? (
        <section className="panel form-section">
          <h2>{feed.error ? offline[feed.error] : 'Connecting…'}</h2>
          <ol>
            <li>
              Confirm the bridge is running on this computer. PTZ Thief monitors an existing service and
              does not install one.
            </li>
            <li>
              Check that the operator can see the local bridge page. If it is already running, leave it
              open. Never run two bridges.
            </li>
            <li>
              {feed.error === 'invalid'
                ? 'Ask your technician to check that port 8765 serves a compatible JSON status response.'
                : 'If a session was active, check the rig in person. Ask the operator to stop using the bridge controls.'}
            </li>
          </ol>
          <p>PTZ Thief will reconnect automatically. Profiles remain available offline.</p>
        </section>
      ) : (
        <>
          {s.route_fault && (
            <Notice tone="bad">
              {s.route_fault} · Stop at the bridge and check the physical connections before continuing.
            </Notice>
          )}
          {s.ronin_running && (
            <Notice tone="bad">
              Ronin is running. Ask the operator to complete the handoff before using RavenEye.
            </Notice>
          )}
          {sony?.relay_connected === false && (
            <Notice tone="bad">
              Companion is disconnected. Check that the approved relay is running and assigned to this
              controller.
            </Notice>
          )}
          {s.waiting_for_sony_release.length > 0 && (
            <Notice tone="bad">
              Release {s.waiting_for_sony_release.map((k) => names[k] ?? k).join(', ')} before
              continuing.
            </Notice>
          )}
          <div className="routes">
            {routeKeys.map((k, i) => {
              const r = s.routes[k]
              return (
                <section key={k} className="panel form-section">
                  <h2>
                    <Cable />
                    {[s.hardware.controller, 'DJI RavenEye', 'ATEM'][i] || routes[k].name}
                  </h2>
                  <b>
                    <Dot on={r?.verified} />
                    {!r ? 'Unknown' : r.verified ? 'Route verified' : 'Check route'}
                  </b>
                  <Data
                    items={[
                      [r?.label ?? 'Adapter', r?.device],
                      ['Source', r?.source],
                      ['Peer', r?.peer],
                    ]}
                  />
                  {r && !r.verified && <p>{r.error} Check the adapter, cable and assigned network.</p>}
                </section>
              )
            })}
          </div>
          <p className="hint">
            A verified route identifies the network path. Device responses and physical results require
            separate checks.
          </p>
          <div className="routes">
            <section className="panel form-section">
              <h2>
                <Radio />
                Controller
              </h2>
              <Data
                items={[
                  [s.sony.slot, s.sony.destination + ':' + s.sony.port],
                  [
                    'Relay',
                    sony?.relay_connected == null ? '—' : sony.relay_connected ? 'Connected' : 'Lost',
                  ],
                  ['Virtual tally', onOff(sony?.virtual_tally)],
                  [
                    'Last seen',
                    s.sony_last_seen_s != null ? s.sony_last_seen_s.toFixed(2) + ' s ago' : null,
                  ],
                  ['Valid / malformed', sony ? sony.valid_envelopes + ' / ' + sony.malformed : null],
                  ['Unsupported', sony?.unsupported],
                  [
                    'Last input',
                    last
                      ? (last.channel === 'preset'
                          ? (last.action || 'Preset') + ' ' + (last.number ?? '')
                          : (names[last.channel] ?? last.channel)) +
                        (last.release ? ' release' : '') +
                        (last.accepted ? ' · accepted' : ' · blocked')
                      : null,
                  ],
                  ['Last speeds · P / T', ctrl?.last_sony_speeds.join(' / ')],
                  ['Push away', s.sony.reverse_tilt ? 'Down' : 'Up'],
                ]}
              />
            </section>
            <section className="panel form-section">
              <h2>
                <Activity />
                Gimbal & zoom
              </h2>
              <Data
                items={[
                  [s.hardware.gimbal, s.raveneye_client_connected ? 'Linked' : 'No link'],
                  ['Ronin running', onOff(s.ronin_running)],
                  ['Heartbeat replies', s.session?.counts.heartbeat_reply],
                  ['Zoom reports', s.session?.counts.zoom_reports],
                  [
                    'Report age',
                    s.session?.feedback_age != null ? s.session.feedback_age.toFixed(2) + ' s' : null,
                  ],
                  ['Zoom hold', onOff(ctrl?.zoom_hold)],
                  ['Last zoom stop', ctrl?.last_stop.zoom],
                  ['Tilt enabled', onOff(s.tilt_available)],
                  ['PT / zoom updates', ctrl ? ctrl.updates.pan_tilt + ' / ' + ctrl.updates.zoom : null],
                ]}
              />
            </section>
            <section className="panel form-section">
              <h2>
                <ScanLine />
                Lens focus
              </h2>
              <Data
                items={[
                  [s.hardware.switcher, s.atem_input ? 'HDMI ' + s.atem_input : 'No input'],
                  ['Verified baseline', s.atem_baseline_verified ? 'Yes' : 'No'],
                  ['Usual step', s.focus_step],
                  ['Focus updates', ctrl?.updates.focus],
                  ['One-push requests', ctrl?.one_push_requests],
                  ['Last focus stop', ctrl?.last_stop.focus],
                ]}
              />
              <p>
                Inspect the image to confirm focus. An SDK receipt only confirms the request was
                accepted.
              </p>
            </section>
          </div>
          <section className="panel form-section">
            <h2>Session</h2>
            <Data
              items={[
                [s.armed ? 'Armed' : 'Disarmed', s.reason],
                ['Owner', s.owner ?? 'None'],
                ['Control source', s.sony.listener],
                ['Camera', s.hardware.camera],
                ['Disabled', s.disabled.join(', ')],
              ]}
            />
            {Object.entries(s.channels)
              .filter(([, c]) => !c.available)
              .map(([k, c]) => (
                <Notice key={k} tone="bad">
                  {names[k]} · {c.reason ?? 'Unavailable'}
                </Notice>
              ))}
          </section>
        </>
      )}
    </main>
  )
}
