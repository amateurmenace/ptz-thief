import {
  Activity,
  ArrowUpRight,
  Aperture,
  Focus,
  Shield,
  Timer,
  Unplug,
  SlidersHorizontal,
  ScanLine,
  Scan,
  ArrowRight,
} from 'lucide-react'
import { axes, channelKeys, report, type Status, type Sample } from '../core/status.ts'
import { pad, type Marks } from '../core/profile.ts'
import { Dot, Notice, names } from './common.tsx'
import type { Frame } from './feed.ts'
export const offline: Record<string, string> = {
  offline: 'No bridge on this computer',
  timeout: 'The bridge stopped responding',
  invalid: 'Unexpected bridge response',
  stale: 'Waiting for fresh status',
}
const signed = (v: number) =>
  v === 0 ? '0.00' : (v > 0 ? '+' : '−') + Math.abs(v).toFixed(Math.abs(v) < 0.1 ? 3 : 2)
function Schematic({ s }: { s: Status | null }) {
  const channels = ['pan_tilt', 'zoom', 'focus'] as const
  const labels = [
    ['Pan / Tilt', 'RavenEye'],
    ['Zoom', 'DJI motor'],
    ['Focus', 'ATEM'],
  ]
  return (
    <div className="panel schematic">
      <div className="hud">
        <span>
          <Scan /> Rig map
        </span>
        <span>{s?.hardware.gimbal || 'Reference rig'}</span>
      </div>
      <svg
        viewBox="0 0 690 316"
        role="img"
        aria-label="Camera on a gimbal. Pan and tilt via RavenEye, zoom via DJI motor, lens focus via ATEM."
      >
        <g className="registration">
          <path d="M18 66v14m-7-7h14M670 66v14m-7-7h14" />
          <circle cx="340" cy="159" r="132" strokeDasharray="2 6" />
          <circle cx="340" cy="159" r="112" strokeDasharray="1 9" />
        </g>
        <image href="rig.svg" width="690" height="316" />
        {channels.map((k, i) => {
          const ready = s?.channels[k].available || !!s?.active[k]
          const [x, y, tx, ty] = [
            [248, 132, 39, 105],
            [410, 172, 532, 210],
            [443, 91, 532, 69],
          ][i]
          const color = !s ? '#969ba0' : ready ? '#c6f75b' : '#f9b764'
          return (
            <g key={k}>
              <path
                fill="none"
                stroke={color}
                opacity=".72"
                d={['M248 132H165l-14-14H39', 'M410 172h62l48 48h96', 'M443 91l10-10h163'][i]}
              />
              <circle cx={x} cy={y} r="8" stroke={color} fill="#111416" />
              <circle cx={x} cy={y} r="3.6" fill={color} />
              <text x={tx} y={ty} fill="#f8faf4" className="callout">
                {i === 0 && s && !s.tilt_available ? 'Pan only' : labels[i][0]}
              </text>
              <text x={tx} y={ty + 37} fill={color} className="subcall">
                {s && !ready ? 'Unavailable' : labels[i][1]}
              </text>
            </g>
          )
        })}
      </svg>
      <div className="map-caption">
        <span>{s ? 'Channel availability' : 'Signal paths'}</span>
        <span>
          {s
            ? channels.filter((k) => s.channels[k].available || s.active[k]).length + ' / 3 available'
            : 'Offline'}
        </span>
      </div>
    </div>
  )
}
function Trace({ history, index }: { history: Sample[]; index: number }) {
  let pen = false
  const d = history
    .map((row, i) => {
      const v = row[index]
      if (v == null) {
        pen = false
        return ''
      }
      const op = pen ? 'L' : 'M'
      pen = true
      return op + (31 - history.length + i) * 9 + ' ' + (22 - Math.max(-1, Math.min(1, v)) * 20)
    })
    .join(' ')
  const last = history.at(-1)?.[index]
  return (
    <svg viewBox="0 0 274 44" preserveAspectRatio="none" aria-hidden="true">
      <path d="M0 22h270" stroke="#434649" strokeDasharray="3 3" />
      <path
        d={d}
        fill="none"
        stroke="currentColor"
        vectorEffect="non-scaling-stroke"
        strokeWidth="1.7"
        strokeLinejoin="round"
      />
      {last != null && <circle cx="270" cy={22 - last * 20} r="3" fill="currentColor" />}
    </svg>
  )
}
export function Commands({ s, history }: { s: Status; history: Sample[] }) {
  return (
    <section className="panel commands">
      <div className="row">
        <h2>
          <Activity />
          Commands
        </h2>
        <span className="mono muted">{history.length} / 31 samples</span>
      </div>
      <div className="traces">
        {axes.map((axis, i) => {
          const value = history.at(-1)?.[i],
            cmd = s.active[channelKeys[i]]?.command
          const state =
            value == null
              ? 'Disabled'
              : !cmd || value === 0
                ? 'Idle'
                : (value < 0 ? ['Left', 'Down', 'Wide', 'Near'] : ['Right', 'Up', 'Tele', 'Far'])[i]
          return (
            <div className={'trace t' + i} key={axis}>
              <div>
                <strong>{axis}</strong>
                <small>{state}</small>
              </div>
              <Trace history={history} index={i} />
              <span
                className="mono"
                title={value == null ? (s.channels[channelKeys[i]].reason ?? undefined) : undefined}
              >
                {value == null ? '—' : signed(value)}
              </span>
            </div>
          )
        })}
      </div>
      <p className="hint">
        Sampled commands only. No physical position feedback for pan, tilt or focus.
      </p>
    </section>
  )
}
export function Ruler({
  marks,
  reading,
  target,
}: {
  marks: Marks | null
  reading: number | null
  target: number | null
}) {
  const start = marks?.start ?? 0,
    end = marks?.end ?? 65535
  const pct = (n: number) => Math.max(0, Math.min(1, (n - start) / (end - start)))
  const x = (n: number) => 6 + pct(n) * 588
  const wide = x(marks?.wide ?? start),
    tele = x(marks?.tele ?? end)
  const inside = (n: number) => n >= Math.min(start, end) && n <= Math.max(start, end)
  return (
    <div className="ruler">
      <svg viewBox="0 0 600 54" data-ruler="" preserveAspectRatio="none" aria-hidden="true">
        <path d="M6 35h588" stroke="#373b3e" strokeWidth="4" />
        {marks && <path d={`M${wide} 35H${tele}`} stroke="#85966c" strokeWidth="4" />}
        {marks && reading != null && inside(reading) && x(reading) >= wide && (
          <path d={`M${wide} 35H${Math.min(tele, x(reading))}`} stroke="#c6f75b" strokeWidth="4" />
        )}
        {Array.from({ length: 101 }, (_, i) => (
          <path
            key={i}
            d={`M${6 + i * 5.88} 28v-${i % 10 === 0 ? 15 : i % 5 === 0 ? 10 : 5}`}
            stroke={i % 10 ? '#63676b' : '#a5aaaf'}
          />
        ))}
        {marks &&
          [wide, tele].map((pos, i) => (
            <path key={i} d={`M${pos} 29v13`} stroke="#e0e9da" strokeWidth="2" />
          ))}
        {target != null && inside(target) && <path d={`M${x(target)} 48l-5 6h10Z`} fill="#98bcff" />}
        {reading != null && inside(reading) && (
          <path
            d={`M${x(reading)} 45V10l-5-6h10l-5 6`}
            stroke="#c6f75b"
            fill="#c6f75b"
            strokeWidth="2"
          />
        )}
      </svg>
      <div className="row mono muted">
        <span>{marks ? 'W  ' + marks.wide : '0'}</span>
        <span>{marks ? 'T  ' + marks.tele : '65 535'}</span>
      </div>
    </div>
  )
}
export function bridgeMarks(s: Status): Marks | null {
  const p = s.zoom_profile
  if (!p.confirmed_at || p.wide == null || p.tele == null || p.wide === p.tele) return null
  return {
    wide: p.wide,
    tele: p.tele,
    start: p.mount_range?.[0] ?? p.wide,
    end: p.mount_range?.[1] ?? p.tele,
  }
}
function Feedback({ s, lens }: { s: Status; lens: () => void }) {
  const { reading, stable } = report(s),
    marks = bridgeMarks(s)
  const target =
    s.last_raveneye_command?.channel === 'zoom' ? (s.last_raveneye_command.commanded_raw ?? null) : null
  const last = s.last_atem_command
  const outside =
    marks &&
    reading != null &&
    (reading < Math.min(marks.wide, marks.tele) || reading > Math.max(marks.wide, marks.tele))
  return (
    <>
      <section className="panel zoom">
        <div className="row">
          <h2>
            <Aperture />
            Optical zoom
          </h2>
          <button className="bare" onClick={lens}>
            Lens marks <ArrowUpRight />
          </button>
        </div>
        <div className="readout">
          <strong>{reading ?? '—'}</strong>
          <span className="mono">RAW</span>
          <span className={outside ? 'warning' : 'muted'}>
            {reading == null
              ? 'No fresh report'
              : outside
                ? 'Outside marks'
                : stable
                  ? 'Stable report'
                  : 'Settling'}
          </span>
          <span className="target">
            <i /> Last target <b>{target ?? '—'}</b>
          </span>
        </div>
        <Ruler marks={marks} reading={reading} target={target} />
      </section>
      <section className="panel focus">
        <div className="row">
          <h2>
            <Focus />
            Electronic focus
          </h2>
          <span className="mono muted">ATEM · HDMI {s.atem_input ?? '—'}</span>
        </div>
        <div className="focusdata">
          <div>
            <span>Last request</span>
            <b>
              {last?.one_push
                ? 'One-push AF'
                : last?.commanded_offset != null
                  ? (last.commanded_offset > 0 ? '+' : '') + last.commanded_offset
                  : '—'}
            </b>
          </div>
          <div>
            <span>SDK receipt</span>
            <b>
              {!last || last.sdk_accepted == null ? '—' : last.sdk_accepted ? 'Accepted' : 'Unconfirmed'}
            </b>
          </div>
        </div>
        <div className="row focusfoot">
          <span>One-push AF</span>
          <span>
            <Dot on={s.sony_control?.one_push_available} />
            {s.sony_control?.one_push_available ? 'Supported' : 'Unavailable'}
          </span>
        </div>
      </section>
    </>
  )
}
export function Monitor({
  feed,
  go,
  demo,
}: {
  feed: Frame
  go: (p: 'Rig setup' | 'Lens marks' | 'Diagnostics') => void
  demo: () => void
}) {
  const s = feed.status,
    isDemo = feed.source === 'demo'
  if (!s)
    return (
      <main className="welcome">
        <Schematic s={null} />
        <article>
          <div className="kicker">
            <Unplug /> {feed.error ? 'Bridge offline' : 'Connecting'}
          </div>
          <h1>{feed.error ? offline[feed.error] : 'Looking for the bridge…'}</h1>
          <p>
            Open Control to rehearse a move with the built-in engine. For external monitoring, run a
            compatible bridge on this computer.
          </p>
          <div className="actions">
            <button className="primary" onClick={() => go('Rig setup')}>
              <SlidersHorizontal />
              Rig setup
            </button>
            <button onClick={demo}>
              Explore demo <ArrowRight />
            </button>
          </div>
          <button className="bare" onClick={() => go('Diagnostics')}>
            Check connection <ArrowUpRight />
          </button>
        </article>
      </main>
    )
  const [group, camera] = s.sony.slot.split('-')
  const left =
    s.sony_control?.seconds_left ?? s.joystick_test?.seconds_left ?? s.supervised_test?.remaining_s
  const release = s.waiting_for_sony_release
  return (
    <main data-demo={isDemo} className="monitor">
      <div className="pagehead">
        <div className="camera-title">
          <div className="slot">{camera ?? '—'}</div>
          <div>
            <div className="kicker">
              Group {group} <i />{' '}
              {isDemo ? 'Demo rig' : s.sony.listener === 'off' ? 'Listener off' : s.hardware.controller}
            </div>
            <h1>{s.zoom_profile.lens}</h1>
          </div>
        </div>
        <div className="session">
          <div>
            <span className={'state ' + (s.armed ? 'warning' : '')}>
              <Shield />
              {isDemo ? 'Demo · No output' : s.armed ? 'Armed' : 'Disarmed'}
            </span>
            {s.armed && left != null && !isDemo && (
              <span className="time">
                <Timer />
                {pad(Math.floor(Math.ceil(left) / 60))}:{pad(Math.ceil(left) % 60)}
              </span>
            )}
          </div>
          <small>{isDemo ? 'Simulated telemetry' : s.reason}</small>
        </div>
      </div>
      {s.mode === 'simulation' && !isDemo && <Notice>Bridge simulation · No hardware output</Notice>}
      {s.armed && s.mode === 'hardware' && (
        <Notice tone="bad">
          Use the bridge controls to stop. Closing PTZ Thief will leave the session running.
        </Notice>
      )}
      {(s.route_fault || release.length > 0) && (
        <Notice tone="bad">
          {s.route_fault ||
            'Release the Sony controls for ' + release.map((c) => names[c] ?? c).join(', ')}
        </Notice>
      )}
      <div className="dashboard">
        <Schematic s={s} />
        <Commands s={s} history={feed.history} />
        <Feedback s={s} lens={() => go('Lens marks')} />
      </div>
    </main>
  )
}
export function Footer({ feed, go }: { feed: Frame; go: () => void }) {
  const s = feed.status
  const listener = s?.sony.listener.toLowerCase()
  const relay = listener === 'companion' || listener?.startsWith('companion-')
  const input = relay
    ? 'Companion'
    : listener === 'off'
      ? 'Sony off'
      : listener === 'loopback'
        ? 'Sony loopback'
        : ['belkin', 'direct', 'direct visca'].includes(listener ?? '')
          ? 'Direct VISCA'
          : 'Sony input'
  return (
    <footer>
      <button className="bare" onClick={go}>
        <span>
          <Dot on={relay ? s?.sony.activity?.relay_connected : null} />
          {input}
        </span>
        <span>
          <Dot on={s?.raveneye_client_connected} />
          RavenEye
        </span>
        <span>
          <Dot
            on={s?.mode === 'simulation' && feed.source !== 'demo' ? null : s?.channels.focus.available}
          />
          ATEM focus
        </span>
      </button>
      <span>
        <ScanLine />
        Read only
      </span>
      <span className="mono">
        {feed.source === 'demo'
          ? 'Generated data'
          : !s
            ? 'Waiting for status'
            : feed.ms + ' ms · ' + new Date(feed.at).toLocaleTimeString('en-GB')}
      </span>
    </footer>
  )
}
