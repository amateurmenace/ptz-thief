import { Journal } from './Journal.tsx'
import { useState } from 'react'
import {
  Activity,
  ArrowUpRight,
  AudioLines,
  Clock3,
  ExternalLink,
  ScrollText,
  Timer,
  Waypoints,
  Network,
  ArrowRight,
} from 'lucide-react'
import type { Status } from '../core/status.ts'
import type { DeskState } from '../core/multi.ts'
import type { Rig } from '../core/profile.ts'
import { examples } from '../core/multi.ts'
import { Data, Dot, Notice } from './common.tsx'
import { OfflineTimes } from './Transitions.tsx'
import { Lab } from './Tools.tsx'
const time = (s?: number | null) =>
  s == null ? '—' : s < 1 ? Math.round(1000 * s) + ' ms' : s.toFixed(1) + ' s'
function duration(value?: number) {
  if (value == null) return '—'
  const n = Math.floor(value)
  return [Math.floor(n / 3600), Math.floor(n / 60) % 60, n % 60]
    .map((x) => String(x).padStart(2, '0'))
    .join(':')
}
export function LiveDetails({ s, ms }: { s: Status; ms: number | null }) {
  const a = s.sony.activity,
    link = s.session,
    counts = link?.counts
  const fresh = !!link?.established && !s.route_fault && s.raveneye_client_connected
  const axes = fresh && (link?.axis_report_age ?? Infinity) < 1.6 ? link?.axis_report_raw : undefined
  return (
    <div className="routes telemetry">
      <section className="panel form-section">
        <h2>
          <Activity /> Bridge health
        </h2>
        <Data
          items={[
            ['Session time', duration(s.bridge_uptime_s)],
            ['Status request', ms == null ? '—' : Math.round(ms) + ' ms'],
            [
              'Motion',
              s.presets?.moving_to
                ? 'Recalling ' + s.presets.moving_to
                : Object.keys(s.active).join(' · ') || 'Idle',
            ],
            [
              'Camera picture',
              s.pictures?.ready ? 'Thunderbolt ready' : s.pictures?.reason || 'No bridge feed',
            ],
            ['Last stop', s.sony_control?.last_stop.pan_tilt ?? '—'],
          ]}
        />
      </section>
      <section className="panel form-section">
        <h2>
          <Network /> RavenEye traffic
        </h2>
        <Data
          items={[
            [
              'Last packet',
              fresh ? (link?.traffic_age_ms == null ? '—' : link.traffic_age_ms + ' ms') : 'Offline',
            ],
            ['Heartbeat', fresh && link?.heartbeat_ms != null ? Math.round(link.heartbeat_ms) + ' ms' : '—'],
            ['Packets sent', counts?.submitted],
            ['Send errors', counts ? (counts.send_errors ?? 0) : null],
            ['Gaps cleared', counts ? (counts.tx_gap_cleared ?? 0) : null],
          ]}
        />
      </section>
      <section className="panel form-section">
        <h2>
          <AudioLines /> Live readings
        </h2>
        <Data
          items={[
            ['Pan / tilt · raw', axes?.slice(0, 2).join(' / ')],
            ['Report age', fresh ? time(link?.axis_report_age) : '—'],
            ['Motor · raw', fresh && (link?.feedback_age ?? Infinity) < 1 ? link?.zoom_raw : null],
            ['VISCA replies', a?.replies_submitted],
            ['Rejected inputs', a?.rejected],
          ]}
        />
      </section>
    </div>
  )
}
export function DeskDetails({ state, rigs, back }: { state: DeskState; rigs: Rig[]; back: () => void }) {
  return (
    <main>
      <div className="pagehead">
        <div>
          <h1>Diagnostics</h1>
          <p>
            {state.demo ? 'Multi-rig simulation' : 'Multi-rig bridge'} · {state.message}
          </p>
        </div>
        <button onClick={back}>
          Open Multi-rig <ArrowRight />
        </button>
      </div>
      <Journal />
      <div className="routes">
        {state.rigs.map((r, i) => (
          <section key={r.rig} className="panel form-section">
            <h2>
              <Dot on={r.connected} />
              {(state.demo ? [...rigs, ...examples] : rigs).find((x) => x.id === r.rig)?.plan.site ||
                'Rig ' + (i + 1)}
            </h2>
            <Data
              items={[
                ['Controls', r.armed ? 'Armed' : 'Off'],
                ['Sony', r.sony ? (r.tally ? 'Selected' : 'Standby') : 'No signal'],
                ['Gimbal', r.connected ? 'Linked' : 'Disconnected'],
                ['Pan / tilt · raw', r.axes?.join(' / ')],
                ['Zoom · raw', r.zoom],
                ['ATEM focus', r.focus ? 'HDMI 6' : 'Off'],
                [
                  'PT / zoom / focus updates',
                  [r.updates.pan_tilt, r.updates.zoom, r.updates.focus].join(' / '),
                ],
                ['Saved shots', r.saved.length],
              ]}
            />
            {r.blocked && <p>{r.blocked}</p>}
          </section>
        ))}
      </div>
    </main>
  )
}
export function Suite({ choose, locked }: { choose: (tool: 'Clock' | 'Prompter') => void; locked: boolean }) {
  const [panel, set] = useState<'times' | 'lab' | null>(null)
  return (
    <main className="suite">
      <div className="pagehead">
        <div>
          <h1>Tool Suite</h1>
          <p>Run the show or plan a move. Display windows keep running when you change pages.</p>
        </div>
      </div>
      <div className="tool-list">
        {(
          [
            ['Prompter', ScrollText, 'Read a script with adjustable speed, mirroring and live cues.'],
            ['Clock', Clock3, 'Put a countdown, stopwatch or local time on another display.'],
            ['Preset times', Timer, 'Prepare a list of transition times for export.'],
            ['Recall lab', Waypoints, 'Compare motion curves and travel times in a simulation.'],
          ] as const
        ).map(([name, Icon, text]) => (
          <button
            data-tool={name.toLowerCase()}
            aria-label={name}
            key={name}
            disabled={locked && (name === 'Preset times' || name === 'Recall lab')}
            onClick={() =>
              name === 'Clock' || name === 'Prompter'
                ? choose(name)
                : set(name === 'Preset times' ? 'times' : 'lab')
            }
          >
            <Icon />
            <div>
              <h2>{name}</h2>
              <p>{text}</p>
            </div>
            <ArrowUpRight />
          </button>
        ))}
      </div>
      {locked && (
        <p className="hint">
          Offline planning is available after disconnecting. For the connected rig, use Presets on Control.
        </p>
      )}
      {panel === 'lab' && <Lab close={() => set(null)} />}
      {panel === 'times' && <OfflineTimes close={() => set(null)} />}
    </main>
  )
}
const sites = {
  author: ['Stephen Walter', 'https://weirdmachine.org/'],
  big: ['Brookline Interactive Group', 'https://brooklineinteractive.org/'],
  community: ['A Community AI project', 'https://communityai.studio/'],
} as const
function Credit({ id }: { id: keyof typeof sites }) {
  const [error, set] = useState(false)
  return (
    <>
      <a
        href={sites[id][1]}
        onClick={(e) => {
          e.preventDefault()
          window.ptz.aboutSite(id).catch(() => set(true))
        }}
      >
        {sites[id][0]} <ExternalLink />
      </a>
      {error && <Notice>Open {sites[id][1]} in a browser.</Notice>}
    </>
  )
}
export function About({ version }: { version: string }) {
  return (
    <main className="about">
      <div className="about-head">
        <img src="ptz-thief.svg" alt="PTZ Thief" />
        <span>Version {version}</span>
      </div>
      <div className="about-label">The idea behind PTZ Thief</div>
      <h1>
        A PTZ camera with a cinema-level sensor like the Sony FR7 costs $15k. Solutions to break into this
        fort from Middle Things add up to $1k of additional fees and hardware.{' '}
        <span>
          Now you can steal the ability to produce gorgeous images while utilizing the power of
          single-operator PTZ remote control with your existing equipment, or a used RS3, a used Raveneye for
          WiFi control or $25 ethernet to CAN adapter, and this source-available software at no cost.
        </span>
      </h1>
      <p className="byline">
        <strong>
          Designed and developed by <Credit id="author" /> with AI in 2026 at <Credit id="big" />.
        </strong>
      </p>
      <div className="credit">
        <Credit id="community" />
      </div>
      <p className="release-note">
        This preview uses an RS 3 Pro with RavenEye. Ethernet-to-CAN support is planned. Prices are estimates.
        Forks must keep the original credit and stay public. See the PTZ Thief Public Fork License below.
      </p>
      <div className="chapters">
        <section>
          <h2>Why we built it</h2>
          <p>
            Brookline Interactive Group wanted to put a cinema camera on the same joystick as its studio
            cameras. PTZ Thief gives the operator a familiar way to frame shots, pull focus and return to a
            saved composition with the equipment already in the studio.
          </p>
        </section>
        <section>
          <h2>How it works</h2>
          <p>
            A local bridge translates Sony VISCA commands and on-screen gestures. RavenEye moves the DJI
            gimbal and the motor on the zoom ring. The ATEM sends electronic focus commands to the Pocket 6K
            on HDMI 6. A saved shot pairs position readings with a reference image when a picture is
            available.
          </p>
        </section>
        <section>
          <h2>Limits on set</h2>
          <p>
            Wi-Fi can drop and the gimbal can drift. Check framing after recall and verify lens marks whenever
            the mounting changes. Motor counts describe ring travel. Focus requests cannot tell you whether a
            subject is sharp. Keep a physical stop within reach and test new shots off air.
          </p>
        </section>
        <section>
          <h2>What’s next</h2>
          <p>
            Work ahead includes measuring recall accuracy across more lenses, testing multiple rigs together
            on real networks and exploring a direct Ethernet-to-CAN connection. These are development goals.
          </p>
        </section>
      </div>
      <button onClick={() => window.ptz.notices()}>License and third-party notices</button>
    </main>
  )
}
