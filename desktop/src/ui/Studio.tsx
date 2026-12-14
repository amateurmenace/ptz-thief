import { ShotCheck } from './ShotCheck.tsx'
import { record } from './Journal.tsx'
import { useEffect, useRef, useState } from 'react'
import {
  Camera,
  CircleStop,
  Unplug,
  Aperture,
  Radio,
  Activity,
  Timer,
  Crosshair,
  Video,
  CameraOff,
  Focus,
  SlidersHorizontal,
} from 'lucide-react'
import type { Frame } from './feed.ts'
import { Commands, Meters } from './Telemetry.tsx'
import { Webcam, WebcamStill } from './Preview.tsx'
import { report, sample, type Sample, type Status } from '../core/status.ts'
import {
  blocked,
  compatible,
  editableTime,
  runs,
  snapshots,
  testPlan,
  validLimits,
  type StudioFrame,
  type Check,
  type Command,
  type Run,
  type Tuning,
} from '../core/studio.ts'
import { Dialog, Dot, Notice } from './common.tsx'
import { TimeEditor } from './Transitions.tsx'
import { formatTime } from '../core/transitions.ts'
import { PreviewDrive } from './PreviewDrive.tsx'
import './studio.css'

const pad = (v: number) => String(v).padStart(2, '0')
const seconds = (v: number) => Math.floor(v / 60) + ':' + pad(v % 60)
const signed = (v: number) => (v > 0 ? '+' + v : String(v))
const slotList = (arr: number[] | undefined) => arr?.map(pad).join(' · ') || 'None'
const waiting = 'Waiting for bridge status…'
const permission = 'Confirm you have control. Keep people and cables clear and a physical stop within reach.'
const tabs = ['Presets', 'Response', 'Zoom', 'Checks'] as const
const choices: Record<Check, [string, string]> = {
  'short-axes': [
    'Test short steps',
    'The camera moves in eight small pan and tilt steps. This measures response for picture recall.',
  ],
  axes: [
    'Test pan and tilt',
    'The camera moves through a sequence of pan and tilt steps. Keep the full path clear.',
  ],
  zoom: [
    'Test zoom repeatability',
    'The motor will move between the zoom marks of shots 1 and 2 four times.',
  ],
  recall: [
    'Test 2 → 1 → 2',
    'Confirm the current framing as shot 2. The camera moves to shot 1 and returns to 2. Check both pictures.',
  ],
  'sony-recall': [
    'Verify Sony recall',
    'Confirm both pictures matched. Use RECALL 1 and then RECALL 2 on the Sony. Each command moves the camera.',
  ],
  train: [
    'Check presets 1 and 2',
    'The camera will automatically visit 1 → 2 → 1 → 2. The first two visits replace temporary picture references. The last two verify the returns. Allow up to eight minutes. Leave camera 5 yellow and the Sony controls still. Changing tabs stops this check.',
  ],
  visual: [
    'Start Sony recall',
    'Each RECALL command on the Sony can now move the rig to a current picture reference. Check the path before each shot.',
  ],
}

function Picture({
  id,
  version,
  onLive,
}: {
  id: number | 'live'
  version?: string
  onLive?: (up: boolean) => void
}) {
  const node = useRef<HTMLImageElement>(null)
  const [available, show] = useState(false)
  useEffect(() => {
    const img = node.current!
    let cancelled = false,
      timer = 0,
      watchdog = 0,
      url = '',
      retry = 0,
      visible = id === 'live'
    const clear = () => {
      if (url) URL.revokeObjectURL(url)
      url = ''
      img.removeAttribute('src')
      show(false)
      onLive?.(false)
    }
    clear()
    const next = async () => {
      if (cancelled) return
      const start = performance.now()
      if (document.hidden || !visible) {
        if (url) clear()
        timer = window.setTimeout(next, 180)
        return
      }
      const bytes = await window.ptz.picture(id).catch(() => null)
      if (cancelled) return
      if (bytes?.length && visible && !document.hidden) {
        retry = 0
        const prev = url
        url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'image/jpeg' }))
        img.src = url
        if (prev) URL.revokeObjectURL(prev)
        try {
          await img.decode()
          if (cancelled) return
          show(true)
          onLive?.(true)
          clearTimeout(watchdog)
          if (id === 'live') watchdog = window.setTimeout(clear, 660)
        } catch {
          if (!cancelled) clear()
        }
      } else {
        clear()
        retry++
      }
      if (!cancelled)
        timer = window.setTimeout(
          next,
          id === 'live'
            ? Math.max(10, 145 - (performance.now() - start))
            : retry
              ? Math.min(3500, 350 * retry)
              : version
                ? 12000
                : 3000,
        )
    }
    const watcher = new IntersectionObserver(([entry]) => {
      if (!visible && entry.isIntersecting && !url && !cancelled) {
        clearTimeout(timer)
        timer = window.setTimeout(next, 0)
      }
      visible = entry.isIntersecting
    })
    if (id !== 'live') watcher.observe(img)
    const hide = () => {
      if (document.hidden) clear()
    }
    document.addEventListener('visibilitychange', hide)
    void next()
    return () => {
      cancelled = true
      watcher.disconnect()
      document.removeEventListener('visibilitychange', hide)
      clearTimeout(timer)
      clearTimeout(watchdog)
      if (url) URL.revokeObjectURL(url)
    }
  }, [id, version, onLive])
  return (
    <>
      <img
        draggable={false}
        alt={id === 'live' ? 'Camera 6 preview' : 'Snapshot for preset ' + id}
        data-ready={available}
        ref={node}
      />
      {!available && (
        <span className="no-shot">
          <CameraOff />
          {id === 'live' ? 'Waiting for a fresh frame' : 'No snapshot'}
        </span>
      )}
    </>
  )
}
type Panel = {
  s: Status
  owned: boolean
  busy: boolean
  send: (c: Command, message?: string, title?: string) => void
}
function PairCheck({ s, owned, busy, send, cancel }: Panel & { cancel: () => void }) {
  const p = s.pictures
  const axes = s.axis_test?.run?.checking_pair ? s.axis_test.run : null
  const visual = !axes?.running && s.visual_run?.train ? s.visual_run : null
  const report = axes?.running ? axes : visual || (!s.visual_run && axes && !axes.passed ? axes : null)
  const active = report?.running
  if (!active && (s.armed || !p || ![1, 2].every((n) => s.presets?.saved.includes(n)))) return null
  const plan = testPlan(s, 'train')
  const intro = p?.measured
    ? 'Pan and tilt are already measured. '
    : 'The camera will first take eight short pan and tilt steps. '
  const stops = visual?.stops ?? []
  const result = (index: number) => {
    const slot = 1 + (index % 2)
    const v = stops[index]
    const expectedReference = index < 2
    const valid = v?.number === slot && v.reference === expectedReference && v.matched === true
    const now = visual?.running && index === stops.length
    const label = valid
      ? expectedReference
        ? 'Saved'
        : 'Matched'
      : v
        ? 'Failed'
        : now
          ? 'Checking'
          : active
            ? 'Pending'
            : '—'
    return (
      <span data-state={valid ? 'ok' : v ? 'failed' : now ? 'active' : ''}>
        {slot} · {label}
      </span>
    )
  }
  const count = axes?.running ? Math.max(0, (axes.leg ?? 1) - 1) : visual ? 8 : (axes?.results?.length ?? 0)
  return (
    <section className="pair-check" aria-label="Preset check">
      {report && (
        <>
          <div className="studio-line">
            <h3>{active ? 'Checking presets' : 'Last preset check'}</h3>
            <span className="code">{active ? 'Off air only' : report.passed ? 'Passed' : 'Stopped'}</span>
          </div>
          <div className="pair-stage">
            <b>Short steps</b>
            <div className="pair-steps" aria-hidden="true">
              {Array.from({ length: 8 }, (_, i) => (
                <i key={i} data-state={i < count ? 'ok' : axes?.running && i === count ? 'active' : ''} />
              ))}
            </div>
            <span>{visual ? 'Measured' : (axes?.running ? (axes.leg ?? 1) : count) + ' of 8'}</span>
            <b>References</b>
            {result(0)}
            {result(1)}
            <b>Verified returns</b>
            {result(2)}
            {result(3)}
          </div>
          <p className="studio-sub" role="status">
            {active
              ? owned
                ? 'Stay on Presets. Stop or Esc cancels.'
                : 'Watching another operator’s check. Only Stop and disarm interrupts it from here.'
              : report.reason || 'Check the result before moving again.'}
          </p>
        </>
      )}
      {active
        ? owned && (
            <button className="stop wide" onClick={cancel}>
              <CircleStop />
              Cancel check
            </button>
          )
        : !s.armed && (
            <>
              <button
                className="wide pair-start"
                disabled={busy || !!blocked(s) || !s.zoom_mark_ready || !plan}
                onClick={() =>
                  send({ kind: 'test', check: 'train' }, intro + choices.train[1], choices.train[0])
                }
              >
                <Crosshair />
                {choices.train[0]}
              </button>
              <p className="studio-sub">
                {!p?.ready
                  ? 'Wait for a fresh Camera 6 picture.'
                  : blocked(s) ||
                    (!s.zoom_mark_ready
                      ? 'Release the zoom lever and wait for steady motor readings.'
                      : !plan
                        ? 'Wait for a steady position and a clear route to both presets.'
                        : 'Off air only · ' + (p.measured ? '' : '8 short steps, then ') + '1 → 2 → 1 → 2')}
              </p>
            </>
          )}
    </section>
  )
}

function ShotBank({
  s,
  owned,
  busy,
  send,
  cancel,
  refresh,
  options,
  index,
  choose,
}: Panel & {
  cancel: () => void
  refresh: number
  options: boolean
  index: string
  choose: (value: string) => void
}) {
  const p = s.presets!,
    pic = s.pictures,
    snaps = snapshots(s)
  const number = Number(index)
  const selected = p.saved.includes(number)
  const seconds = p.transition_seconds?.[number]
  const ready =
    owned &&
    p.store_ready &&
    !pic?.pending &&
    !busy &&
    Number.isInteger(number) &&
    number >= 1 &&
    number <= 100
  const g = p.guide
  const checking =
    (s.axis_test?.run?.checking_pair && s.axis_test.run.running) ||
    (s.visual_run?.train && s.visual_run.running)
  const shots = checking ? [1, 2] : p.saved
  const recording = pic?.pending || s.sony_control?.waiting_for_preset_speed
  return (
    <>
      {!options && (
        <>
          <div className="studio-line shots-title">
            <h2>Saved shots</h2>
            <span className="code">{p.saved.length} / 100</span>
          </div>
          {p.direct_supported && (
            <div className="recall-line" role="status">
              {p.moving_to
                ? 'Recalling ' + pad(p.moving_to) + ' · ' + p.phase + ' · Esc to stop'
                : !s.armed
                  ? 'Select a shot to edit it. Arm controls to recall.'
                  : !owned
                    ? 'Monitoring another session.'
                    : recording
                      ? 'Finishing STORE. Keep the controls still.'
                      : !p.store_ready
                        ? p.reason || 'Wait for steady position readings.'
                        : 'Click a thumbnail to move, or turn DIRECT RECALL on and press its number on the Sony.'}
            </div>
          )}
          {shots.length ? (
            <div className="shot-grid">
              {shots.map((n) => (
                <button
                  key={n}
                  aria-label={'Preset ' + n}
                  title={s.armed && p.direct_supported ? 'Move to preset ' + n : 'Select preset ' + n}
                  disabled={
                    !!checking ||
                    (s.armed && p.direct_supported && (!owned || !p.store_ready || busy || !!recording))
                  }
                  aria-pressed={!checking && number === n}
                  onClick={() => {
                    choose(String(n))
                    if (s.armed && owned && p.direct_supported) send({ kind: 'recall', number: n })
                  }}
                >
                  <div className="shot-photo">
                    {(snaps ?? p.saved).includes(n) ? (
                      <Picture id={n} version={s.snapshot_versions?.[n]} />
                    ) : s.shot_keys?.[n] ? (
                      <WebcamStill id={n} shot={s.shot_keys[n]} refresh={refresh} />
                    ) : (
                      <span className="no-shot">
                        <CameraOff />
                        Position only
                      </span>
                    )}
                  </div>
                  <div className="shot-meta">
                    <b>{pad(n)}</b>
                    {p.transition_seconds?.[n] !== undefined && (
                      <small>{formatTime(p.transition_seconds[n])}</small>
                    )}
                    <small>
                      {pic?.slots.includes(n) ? 'Reference' : snaps?.includes(n) ? 'Snapshot' : 'Position'}
                    </small>
                  </div>
                </button>
              ))}
            </div>
          ) : (
            <div className="studio-empty">
              <Camera />
              <strong>No saved shots</strong>
              <p>
                Open Camera 6 first for snapshots. With the rig armed and still, choose a number and use Store
                or the Sony STORE key.
              </p>
            </div>
          )}

          {p.direct_supported && p.last_event && !p.moving_to && <p className="shot-event">{p.last_event}</p>}
        </>
      )}
      {options && (
        <>
          {!p.direct_supported && <PairCheck {...{ s, owned, busy, send, cancel }} />}
          {s.visual_run && !s.axis_test?.run?.running && !s.visual_run.train && <Result run={s.visual_run} />}
          {checking ? (
            <h3>Saved positions</h3>
          ) : (
            <>
              <h3>Preset settings</h3>
              <div className="store-row">
                <input
                  aria-label="Preset number"
                  type="number"
                  value={index}
                  min={1}
                  max={100}
                  onChange={(e) => choose(e.target.value)}
                />
                {p.direct_supported && (
                  <button disabled={!ready || !selected} onClick={() => send({ kind: 'recall', number })}>
                    <Crosshair /> Recall
                  </button>
                )}
                <button disabled={busy || !selected} onClick={() => send({ kind: 'guide', number })}>
                  Guide
                </button>
                <button
                  disabled={!ready}
                  className="primary"
                  onClick={() =>
                    send(
                      { kind: 'store', number },
                      selected
                        ? 'Replace the saved framing and its picture for preset ' +
                            number +
                            '? This cannot be undone.'
                        : undefined,
                      'Replace preset ' + number,
                    )
                  }
                >
                  <Camera />
                  {selected ? 'Replace' : 'Store'}
                </button>
              </div>
              {!p.direct_supported && (
                <p className="studio-sub" role="status">
                  {recording
                    ? 'Finishing STORE. Keep the controls still.'
                    : p.last_event ||
                      p.reason ||
                      (p.store_ready ? 'Steady · ready for STORE' : 'Arm controls to store a framing.')}
                </p>
              )}
              {selected &&
                (p.transition_error ? (
                  <p role="alert">{p.transition_error}</p>
                ) : seconds !== undefined ? (
                  <TimeEditor
                    key={s.camera_id + '-' + number + '-' + seconds}
                    slot={number}
                    value={seconds}
                    disabled={busy || !editableTime(s, number)}
                    available={p.timed_recall_available}
                    save={(seconds) => send({ kind: 'transition', number, seconds })}
                  />
                ) : (
                  <small>Preset times require an updated bridge.</small>
                ))}
              {g && (
                <div className="shot-guide">
                  Guide {pad(g.number)} ·{' '}
                  {g.reason ||
                    (g.within_tolerance
                      ? 'Within three counts'
                      : g.delta
                        ? 'Move manually · P ' +
                          signed(g.delta.pan_raw) +
                          ' / T ' +
                          signed(g.delta.tilt_raw) +
                          ' / Z ' +
                          signed(g.delta.zoom_raw)
                        : 'Waiting for readings')}
                </div>
              )}
            </>
          )}
          {!checking && !p.direct_supported && (
            <>
              <div className="studio-rule" />
              <div className="studio-line">
                <h3>Picture recall</h3>
                <span className="code">{pic?.slots.length ?? 0} references</span>
              </div>
              {pic?.reason && <p className="studio-sub">{pic.reason}</p>}
              <p>
                {!pic?.ready
                  ? 'Connect Camera 6 while stopped. Snapshots survive disconnect. Movement references expire.'
                  : !pic.measured
                    ? 'Save positions 1 and 2, then check both presets while stopped. For individual shots, use Test short steps in Checks.'
                    : !pic.slots.length
                      ? 'Hold STORE on the Sony with the camera steady. Stop before starting recall.'
                      : 'Turn DIRECT RECALL off. Use the Sony RECALL button after starting a recall session.'}
              </p>
              <button
                className="wide"
                disabled={busy || !!blocked(s) || s.armed || !s.zoom_mark_ready || !testPlan(s, 'visual')}
                onClick={() => send({ kind: 'test', check: 'visual' }, choices.visual[1], choices.visual[0])}
              >
                <Crosshair />
                Start Sony recall
              </button>
              <p className="studio-sub">
                Selecting a thumbnail never moves the camera. Guide shows raw offsets for manual framing.
              </p>
            </>
          )}
        </>
      )}
    </>
  )
}
const curves = {
  firm_stop: 'Firm stop',
  quick_stop: 'Quick stop',
  framing: 'Framing',
  responsive: 'Responsive',
  linear: 'Linear',
  fine: 'Fine',
}
function ResponsePanel({ s, busy, send }: Panel) {
  const current = s.sony_control!.tuning!
  const [settings, edit] = useState(current)
  const changed = JSON.stringify(settings) !== JSON.stringify(current)
  const valid = [settings.rise_ms, settings.fall_ms].every((n) => Number.isInteger(n) && n >= 0 && n <= 600)
  return (
    <>
      <div className="studio-line">
        <h2>Control response</h2>
        <SlidersHorizontal />
      </div>
      <p>Use the speed knob on the Sony. Firm stop cuts motion sooner as the stick returns to center.</p>
      <button
        className="wide"
        disabled={busy || s.armed}
        onClick={() =>
          edit({
            ...settings,
            pan_curve: 'firm_stop',
            tilt_curve: 'firm_stop',
            focus_response: 'firm_stop',
          })
        }
      >
        Firm stop on all three
      </button>
      {(['pan_curve', 'tilt_curve', 'focus_response'] as const).map((key, i) => (
        <label className="studio-line" key={key}>
          {['Pan', 'Tilt', 'Focus knob'][i]}
          <select
            disabled={busy || s.armed}
            value={settings[key]}
            onChange={(e) => edit({ ...settings, [key]: e.target.value } as Tuning)}
          >
            {Object.entries(i === 2 ? { standard: 'Standard', firm_stop: 'Firm stop' } : curves).map(
              ([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ),
            )}
          </select>
        </label>
      ))}
      <div className="studio-rule" />
      <p>
        Early stops {s.sony_control?.early_stops ?? '—'} · Trimmed focus steps{' '}
        {s.sony_control?.trimmed_focus_steps ?? '—'}
      </p>
      {(['rise_ms', 'fall_ms'] as const).map((key, i) => (
        <label key={key} className="studio-line">
          {i ? 'Fall · ms' : 'Rise · ms'}
          <input
            type="number"
            min={0}
            max={600}
            value={Number.isNaN(settings[key]) ? '' : settings[key]}
            disabled={s.armed || busy}
            onChange={(e) => edit({ ...settings, [key]: e.target.valueAsNumber })}
          />
        </label>
      ))}
      <p>
        {s.armed
          ? 'Stop before changing the response.'
          : !valid
            ? 'Enter whole numbers from 0 to 600 ms.'
            : 'Ramps apply to pan and tilt. Release sends neutral immediately. Firm focus trims repeated steps.'}
      </p>
      <button
        className="primary wide"
        disabled={s.armed || busy || !changed || !valid}
        onClick={() => send({ kind: 'tune', settings })}
      >
        Save response to bridge
      </button>
    </>
  )
}
function ZoomPanel({ s, owned, send, busy }: Panel) {
  const z = s.zoom_profile,
    { reading, canMark } = report(s)
  const [wide, setWide] = useState(z.wide),
    [tele, setTele] = useState(z.tele),
    [name, setName] = useState('')
  const settings = {
    wide: wide ?? 0,
    tele: tele ?? 0,
    range_name: name.trim() || null,
    revision: z.confirmed_at || '',
    lens: z.lens,
  }
  const range = z.mount_range
  const can = wide != null && tele != null && validLimits(s, settings) && canMark
  const changed = wide !== z.wide || tele !== z.tele || !!name.trim()
  const stop = s.presets?.zoom_stop
  const marks = Object.entries(s.presets?.zoom_marks ?? {})
  return (
    <>
      <div className="studio-line">
        <h2>Motor limits</h2>
        <span className="code">{reading ?? '—'} raw</span>
      </div>
      <p>
        {z.lens} · {range ? 'Measured ' + range.join(' → ') : 'Confirm this mounting at the bridge first.'}
      </p>
      {range && (
        <>
          <div className="studio-pair">
            <button disabled={!canMark || busy} onClick={() => setWide(reading)}>
              Set Wide · {wide ?? '—'}
            </button>
            <button disabled={!canMark || busy} onClick={() => setTele(reading)}>
              Set Tele · {tele ?? '—'}
            </button>
          </div>
          <label className="studio-line">
            Load range
            <select
              value=""
              onChange={(e) => {
                const k = e.target.value
                if (!k) return
                const [w, t] =
                  k === 'mount' ? range : k === 'current' ? [z.wide, z.tele] : z.ranges![k.slice(1)]
                setWide(w)
                setTele(t)
                setName(k.startsWith('@') ? k.slice(1) : '')
              }}
            >
              <option value="">Choose…</option>
              <option value="current">Current limits</option>
              <option value="mount">Full mounting</option>
              {Object.keys(z.ranges ?? {}).map((k) => (
                <option value={'@' + k} key={k}>
                  {k}
                </option>
              ))}
            </select>
          </label>
          <input
            aria-label="Range name"
            placeholder="Range name (optional)"
            maxLength={40}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <p>
            {s.armed
              ? 'Frame each end, release and mark it. Stop before saving.'
              : !can
                ? 'Keep the current motor reading inside both marks. Check direction and wait for steady feedback.'
                : 'Save writes these limits to the running bridge. Recheck picture references after changing limits.'}
          </p>
          <button
            className="primary wide"
            disabled={busy || s.armed || !can || !changed}
            onClick={() =>
              send(
                { kind: 'limits', settings },
                'Apply ' +
                  settings.wide +
                  ' → ' +
                  settings.tele +
                  ' to ' +
                  z.lens +
                  ' on this bridge? This changes the working limits and can invalidate preset references.',
                'Save bridge limits',
              )
            }
          >
            Save bridge limits
          </button>
        </>
      )}
      {marks.length > 0 && (
        <>
          <div className="studio-rule" />
          <h3>Manual zoom stops</h3>
          <p>
            {stop
              ? 'Preset ' +
                stop.number +
                ' · ' +
                stop.state +
                ' · ' +
                (stop.state === 'waiting'
                  ? 'Move the lever toward ' +
                    (stop.toward_tele ? 'Tele' : 'Wide') +
                    ' and release at the stop.'
                  : 'Target ' +
                    stop.target +
                    ' · Measured ' +
                    (stop.measured ?? '—') +
                    ' · Error ' +
                    (stop.error ?? '—'))
              : 'Set a temporary stop while armed, then move with the Sony lever.'}
          </p>
          <div className="studio-pair">
            {marks.map(([k, v]) => (
              <button
                key={k}
                disabled={busy || !owned || !canMark || reading === v}
                onClick={() => send({ kind: 'zoom-stop', number: Number(k) })}
              >
                Shot {k} · {v}
              </button>
            ))}
          </div>
        </>
      )}
    </>
  )
}
function Result({ run: r }: { run?: Run | null }) {
  if (!r) return null
  const latest = r.results?.at(-1)
  return (
    <div className="run-report">
      <b>
        {r.running ? r.state : r.passed ? 'Passed' : 'Ended'} · {r.reason || r.direction || r.state}
      </b>
      {latest?.offset && <small>Last offset · {latest.offset.join(' / ')}</small>}
      {latest?.measured != null && (
        <small>
          Target {latest.target} · Measured {latest.measured}
        </small>
      )}
      {r.stops?.map((v, i) => (
        <small key={i}>
          Shot {v.number} ·{' '}
          {v.matched === undefined
            ? 'Position'
            : v.matched
              ? v.reference
                ? 'Reference saved'
                : 'Picture matched'
              : 'Mismatch'}
          {v.error ? ' · Offset ' + v.error.join(' / ') : ''}
          {v.samples?.length
            ? ' · ' + Math.round(100 * Math.min(...v.samples.map((x) => x.score))) + '% correlation'
            : ''}
        </small>
      ))}
    </div>
  )
}
function Checks({ s, busy, send }: Panel) {
  const available = !busy && !s.armed && !blocked(s) && s.zoom_mark_ready
  const test = (check: Check) => (
    <button
      className="wide"
      disabled={!available || !testPlan(s, check)}
      onClick={() => send({ kind: 'test', check }, choices[check][1], choices[check][0])}
    >
      {choices[check][0]}
    </button>
  )
  return (
    <>
      <h2>Off-air checks</h2>
      <p>
        These tests move the camera. Stay here and watch the rig. Stop or Esc cancels. Run only with the path
        clear.
      </p>
      {!s.session?.position_report_requested && (
        <button disabled={!available} onClick={() => send({ kind: 'reports' })}>
          Request position readings
        </button>
      )}
      <h3>Pan and tilt</h3>
      {test('short-axes')}
      {test('axes')}
      <Result run={s.axis_test?.run} />
      <h3>Zoom</h3>
      <p>Use two compatible zoom marks in shots 1 and 2.</p>
      {test('zoom')}
      <Result run={s.zoom_test?.run} />
      <h3>Picture verification</h3>
      <p>Use ATEM Thunderbolt for optical checks. For normal recall, arm controls and click a saved shot.</p>
      <Result run={s.visual_run} />
      <h3>Position verification</h3>
      <p>Use shot 2 as the starting frame. Check both returns visually before enabling the Sony pair.</p>
      {test('recall')}
      {test('sony-recall')}
      <Result run={s.recall_test?.run} />
    </>
  )
}

function Feedback({ s }: { s: Status }) {
  const c = s.sony_control!,
    axes = s.session?.axis_report_raw,
    fresh =
      axes && (s.session?.axis_report_age ?? Infinity) < 1 && s.raveneye_client_connected && !s.route_fault
  const receipt = s.last_atem_command,
    [x, y] = s.active.pan_tilt?.command ?? [0, 0]
  const motion = [x > 0 ? 'Right' : x < 0 ? 'Left' : '', y > 0 ? 'Up' : y < 0 ? 'Down' : '']
    .filter(Boolean)
    .join(' + ')
  const zoom = s.active.zoom?.command[0]
  const focus =
    c.held.includes('focus') && receipt?.commanded_offset != null
      ? receipt.commanded_offset < 0
        ? 'Near'
        : 'Far'
      : ''
  const af = receipt?.one_push
    ? 'One-push · ' + (receipt.sdk_accepted ? 'SDK accepted' : 'Pending')
    : c.one_push_available
      ? 'O.P.A.F. on Sony · ' + c.one_push_requests
      : 'One-push unavailable'
  const label = (key: string, v?: string) =>
    s.waiting_for_sony_release.includes(key) ? 'Release' : v || (s.armed ? 'Idle' : 'Off')
  const p = s.zoom_profile
  const last = s.last_raveneye_command
  return (
    <div className="channel-strip">
      <div>
        <small>
          <Crosshair />
          Pan / tilt
        </small>
        <strong>{label('pan_tilt', motion)}</strong>
        <span>Raw {fresh ? axes.slice(0, 2).join(' / ') : '—'}</span>
        <span>
          Sony speed {c.last_sony_speeds.join(' / ')} · {s.sony.reverse_tilt ? 'Pull up' : 'Push up'}
        </span>
      </div>
      <div>
        <small>
          <Aperture />
          Optical zoom
        </small>
        <strong>
          {label('zoom', c.zoom_waiting_for_feedback ? 'Waiting' : zoom ? (zoom > 0 ? 'Tele' : 'Wide') : '')}
        </strong>
        <span>
          Raw {report(s).reading ?? '—'} · Target {last?.commanded_raw ?? '—'}
        </span>
        <span>
          Limits {p.wide ?? '—'} → {p.tele ?? '—'}
        </span>
      </div>
      <div>
        <small>
          <Focus />
          Focus · HDMI 6
        </small>
        <strong>{label('focus', focus)}</strong>
        <span title="Press O.P.A.F. on the Sony controller. Verify focus in the image.">{af}</span>
        <span>
          {receipt?.commanded_offset != null
            ? 'Offset ' +
              signed(receipt.commanded_offset) +
              ' · ' +
              (receipt.sdk_accepted ? 'Accepted' : 'Pending')
            : 'Check focus in image'}
        </span>
      </div>
    </div>
  )
}
function hint(s: Status, owned: boolean) {
  const c = s.sony_control!,
    run = runs(s).find((r) => r?.running)
  if (s.route_fault) return s.route_fault
  if (s.presets?.moving_to && owned)
    return 'Moving to shot ' + pad(s.presets.moving_to) + ' · ' + s.presets.phase + ' · Esc to stop'
  if (s.armed && owned && s.sony.activity?.await_poll) return 'Waiting for fresh Sony traffic. Reselect 5.'
  if (s.armed && owned && (s.sony_last_seen_s ?? 0) > 2 && !c.waiting_for_preset_speed)
    return 'Sony quiet · waiting for a fresh controller poll'

  if (s.armed && !owned)
    return 'Another session is armed. Stop and disarm affects that operator. Disconnect leaves it running.'
  if (run) {
    if (run.checking_pair)
      return (
        'Short step ' + (run.leg ?? 1) + ' of 8 · ' + (run.direction || run.state) + ' · Keep the Sony still'
      )
    if (run === s.visual_run && run.train) {
      const i = run.stops?.length ?? 0
      if (i >= 4) return 'Waiting for the bridge result · Keep the Sony still'
      const phase =
        run.state === 'picture'
          ? 'Comparing Camera 6'
          : run.state === 'settling'
            ? 'Waiting for steady readings'
            : run.state === 'waiting'
              ? 'Waiting'
              : run.direction || run.state
      return (
        'Visit ' +
        (i + 1) +
        ' of 4 · ' +
        (i < 2 ? 'Capture reference ' : 'Verify return to ') +
        (1 + (i % 2)) +
        ' · ' +
        phase
      )
    }
    if (run.state === 'waiting' && run === s.visual_run && !run.train)
      return 'Ready for Sony RECALL · ' + slotList(s.pictures?.slots) + ' · Keep this window active.'
    if (run.state === 'waiting' && run.sony) return 'Waiting for Sony RECALL ' + run.number
    return [
      run.number ? 'Shot ' + run.number : run.leg ? 'Step ' + run.leg + ' of ' + run.legs : 'Verification',
      run.state,
      run.direction,
      run.steps != null ? run.steps + ' steps' : '',
      'Keep this window active',
    ]
      .filter(Boolean)
      .join(' · ')
  }
  if (!s.armed) return blocked(s) || 'Controls off · Check the path, then click Arm controls.'
  if (s.waiting_for_sony_release.length)
    return (
      'Release ' +
      s.waiting_for_sony_release.map((x) => x.replace('_', ' / ')).join(', ') +
      ' · ' +
      (c.last_stop.zoom || c.last_stop.pan_tilt || 'Wait for idle')
    )
  if (s.pictures?.pending || c.waiting_for_preset_speed) return 'Saving the preset. Keep the camera still.'
  if (c.pan_hold || c.zoom_hold) return 'Sony control held · Release to stop. Press Stop if motion continues.'
  return s.reason || 'Use the Sony controls. Stop before changing cameras.'
}
type Approval = { c: Command; stamp: string; text: string; title: string }
export function Studio({
  leave,
  retry,
  internal = false,
  visible,
  publish,
  diagnose,
  lens,
  response,
}: {
  retry: () => Promise<void>
  internal?: boolean
  leave: (error?: string) => void
  visible: boolean
  publish: (v: Frame) => void
  diagnose: () => void
  lens: () => void
  response: number
}) {
  const [smooth, glide] = useState(true)
  const [webcam, source] = useState(() => internal && localStorage.getItem('ptz-source') === 'webcam')
  const auto = useRef(false)
  const [webLive, webSignal] = useState(false),
    [refresh, shot] = useState(0)
  const [history, trace] = useState<Sample[]>([])
  const [index, choose] = useState<string>()
  const [frame, update] = useState<StudioFrame>(),
    [tab, pick] = useState<(typeof tabs)[number]>('Presets')
  const [busy, wait] = useState(false),
    [error, fail] = useState(''),
    [approval, review] = useState<Approval>()
  const [live, signal] = useState(false),
    [ending, end] = useState(false)
  const s = frame?.sample && 'status' in frame.sample ? frame.sample.status : undefined
  useEffect(() => {
    if (error) record('Control', error, true)
  }, [error])
  const lastConfirmedArm = useRef(false)
  useEffect(() => {
    if (frame?.warning) record('Bridge warning', frame.warning, true)
  }, [frame?.warning])
  const owned = frame?.owned ?? false
  const stamp = frame?.stamp || ''
  useEffect(() => {
    const snap = frame?.sample
    if (s) lastConfirmedArm.current = s.armed
    publish({
      source: 'bridge',
      status: s ?? null,
      history,
      at: snap && 'at' in snap ? snap.at : 0,
      ms: snap && 'ms' in snap ? snap.ms : null,
      error: snap && 'error' in snap ? snap.error : null,
      lostArmed: !s && lastConfirmedArm.current,
    })
  }, [frame, s, history, publish])
  useEffect(() => {
    if (!visible) review(undefined)
  }, [visible])
  useEffect(() => {
    if (response) {
      pick('Response')
      page.current?.closest('.studio-panel')?.scrollIntoView({ block: 'center' })
    }
  }, [response])
  const pulse = useRef(() => {})
  const page = useRef<HTMLDivElement>(null)
  function interrupt(scope?: 'tab') {
    review(undefined)
    void window.ptz
      .studioInterrupt(scope)
      .then(() => pulse.current())
      .catch(() => fail('Check the physical stop.'))
  }
  useEffect(() => {
    let done = false,
      inFlight = false,
      timer = 0,
      seen = 0
    async function tick() {
      if (done || inFlight) return
      clearTimeout(timer)
      inFlight = true
      try {
        const v = await window.ptz.studioStatus()
        if (!done && (!('error' in v.sample) || v.sample.error !== 'stale')) {
          seen = Date.now()
          update(v)
          const sampleFrame = 'status' in v.sample ? sample(v.sample.status) : null
          trace((h) => (sampleFrame ? [...h.slice(-30), sampleFrame] : []))
        }
      } catch {
        if (!done) update(undefined)
      } finally {
        inFlight = false
        if (!done) timer = window.setTimeout(tick, 125)
      }
    }
    pulse.current = () => void tick()
    const heartbeat = window.setInterval(() => {
      if (seen && Math.abs(Date.now() - seen) > 1250) update(undefined)
      if (!document.hidden) void window.ptz.studioBeat().catch(() => {})
    }, 160)
    const hide = () => {
      if (document.hidden) interrupt()
    }
    const leavePage = () => interrupt()
    const blur = () => {
      review(undefined)
    }
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.repeat) {
        fail('')
        interrupt()
      }
      if (e.repeat && (e.key === ' ' || e.key === 'Enter')) e.preventDefault()
    }
    window.addEventListener('keydown', esc, true)
    document.addEventListener('visibilitychange', hide)
    window.addEventListener('pagehide', leavePage)
    window.addEventListener('blur', blur)
    void tick()
    return () => {
      done = true
      clearTimeout(timer)
      clearInterval(heartbeat)
      window.removeEventListener('keydown', esc, true)
      document.removeEventListener('visibilitychange', hide)
      window.removeEventListener('pagehide', leavePage)
      window.removeEventListener('blur', blur)
    }
  }, [])
  useEffect(() => {
    page.current?.scrollTo(0, 0)
  }, [tab])
  useEffect(() => {
    if (!s?.pictures?.ready || s.route_fault) signal(false)
  }, [s?.pictures?.ready, s?.route_fault])
  async function act(c: Command, stamp: string) {
    review(undefined)
    fail('')
    wait(true)
    try {
      const result = await window.ptz.studioAction({
        command: c,
        stamp,
        at: Date.now(),
      })
      if (result.error) fail(result.error)
      if (!result.error && c.kind === 'reconnect') auto.current = false
      if (!result.error && c.kind === 'test') {
        page.current?.scrollTo(0, 0)
      }
    } catch {
      fail('Command unconfirmed. Check the rig.')
    } finally {
      wait(false)
      pulse.current()
    }
  }
  const send: Panel['send'] = (c, text, title) => {
    if (text) review({ c, text, title: title || 'Confirm', stamp })
    else void act(c, stamp)
  }
  async function stop() {
    review(undefined)
    const result = await window.ptz
      .studioStop()
      .catch(() => ({ error: 'Check the rig and use the physical stop.' }))
    fail(result.error || '')
    pulse.current()
  }
  async function disconnect() {
    end(true)
    const result = await window.ptz.detach().catch(() => ({
      error: 'Bridge disconnect unconfirmed. Check the rig.',
    }))
    leave(result.error)
  }
  const [video, videoReady] = useState(!internal)
  useEffect(() => {
    if (internal)
      void window.ptz
        .drivers()
        .then((d) => videoReady(d.video && d.preview))
        .catch(() => videoReady(false))
  }, [internal])
  const valid = !!s && compatible(s)
  const c = s?.sony_control,
    p = s?.pictures
  const go = valid && !s.armed && !blocked(s) && !busy && !!stamp
  const locked = busy || ending || (!!s?.armed && !owned) || (!!s && runs(s).some((r) => r?.running))
  const props = s && { s, owned, busy: locked || !!s.presets?.moving_to, send }
  useEffect(() => {
    if (
      !internal ||
      !video ||
      webcam ||
      !valid ||
      !s.raveneye_client_connected ||
      busy ||
      ending ||
      s.armed ||
      p ||
      auto.current ||
      !stamp ||
      !s.axis_test?.plan ||
      s.route_fault
    )
      return
    auto.current = true
    void act({ kind: 'open' }, stamp)
  }, [internal, video, webcam, valid, busy, ending, s, p, stamp])
  const shotProps = {
    index: index ?? String(s?.presets?.saved[0] ?? 1),
    choose: (n: string) => {
      choose(n)
      if (!s?.armed) pick('Presets')
    },
    refresh,
    cancel: () => interrupt('tab'),
  }
  const overlay = internal && valid && (
    <PreviewDrive
      s={s}
      thunderbolt={!webcam}
      stamp={stamp}
      live={webcam ? webLive : live && !!p?.ready && !p.closed}
      enabled={visible && (owned || !s.armed) && !locked && !approval && !ending}
    />
  )
  const recovering = s?.raveneye_recovery
  return (
    <main className="control studio">
      <header className="studio-head">
        <div>
          <div className="kicker">
            <Dot on={!!s} />
            {internal ? 'Built-in bridge' : 'Running bridge'}
          </div>
          <h1>{valid ? 'Sony ' + s.sony.slot : 'Local bridge'}</h1>
        </div>
        <div className="studio-actions">
          {valid && (
            <>
              {internal && (
                <select
                  className="glide-choice"
                  aria-label="Recall mode"
                  value={smooth ? 'smooth' : 'step'}
                  disabled={s.armed || busy}
                  onChange={(e) => glide(e.target.value === 'smooth')}
                >
                  <option value="smooth">Smooth recall</option>
                  <option value="step">Step recall</option>
                </select>
              )}
              <span className={'state-code ' + (s.armed ? 'on' : '')}>
                <Timer />
                {s.armed
                  ? internal && !runs(s).some((r) => r?.running)
                    ? 'Armed · ' + (s.owner === 'page' ? 'Preview' : 'Sony')
                    : 'Armed · ' + seconds(c!.seconds_left)
                  : 'Controls off'}
              </span>
              {!s.armed && (
                <button
                  className="primary"
                  disabled={!go}
                  onClick={() =>
                    send(
                      internal ? { kind: 'arm', smooth } : { kind: 'arm' },
                      'Check that 5 is yellow and the joystick is centered. ' +
                        (internal
                          ? (smooth
                              ? 'Smooth recall moves pan, tilt and zoom together. Experimental · test off air. '
                              : 'Step recall moves each axis separately. ') +
                            'Sony controls stay armed when switching apps. Keep this window visible and watch the rig. Hide or minimize to stop. '
                          : 'Arming enables pan, tilt, zoom and HDMI 6 focus for up to ' +
                            seconds(c!.session_seconds) +
                            '. ') +
                        (s.presets?.direct_supported
                          ? 'A thumbnail or Sony RECALL can move the rig. Confirm the lens, gimbal base and position reference still match your saved shots and the entire path is clear.'
                          : 'This bridge uses a separate picture recall check.'),
                      'Arm controls',
                    )
                  }
                >
                  <Radio />
                  Arm controls
                </button>
              )}
            </>
          )}
          <button className="stop" disabled={!!s && !valid} onClick={stop}>
            <CircleStop />
            Stop &amp; disarm {owned && <kbd>Esc</kbd>}
          </button>
          <button
            disabled={ending || busy}
            onClick={disconnect}
            title={
              internal
                ? 'Stop and close the built-in bridge'
                : owned
                  ? 'Stops this session before disconnecting'
                  : 'Leaves the bridge running'
            }
          >
            <Unplug />
            Disconnect
          </button>
        </div>
      </header>
      {(error || frame?.warning) && <Notice tone="bad">{error || frame?.warning}</Notice>}
      {!valid || !props ? (
        <section className="studio-off panel">
          <Radio />
          <h2>{s ? 'Status only' : frame ? 'Bridge unavailable' : waiting}</h2>
          <p>
            {s
              ? blocked(s)
              : frame?.sample && 'error' in frame.sample && frame.sample.error === 'invalid'
                ? 'Unexpected status. Check that the bridge and app versions match.'
                : internal
                  ? 'If contact was lost, check the physical stop and release the controls. Reconnect starts a fresh session with controls off.'
                  : 'Waiting for a compatible Sony performance bridge on this computer. Keep the existing bridge running. Verify the camera in person if the signal was lost.'}
          </p>
          {internal && !s && !!frame?.warning && (
            <button
              className="primary"
              disabled={ending || busy}
              onClick={() => {
                end(true)
                void retry().finally(() => end(false))
              }}
            >
              {ending ? 'Checking…' : 'Reconnect disarmed'}
            </button>
          )}
          <p>Open Diagnostics for details. Disconnect before starting Rehearsal.</p>
        </section>
      ) : (
        <>
          {!s.armed && s.reason && !['Startup', 'Disarmed', 'Operator stop'].includes(s.reason) && (
            <div className="off-reason">Controls off · {s.reason}</div>
          )}
          <div className="studio-grid">
            <div className="studio-left">
              <div className="viewer panel">
                <div className="view-info">
                  <span>
                    <Video /> {webcam ? 'Preview' : 'Camera 6'}
                    <select
                      aria-label="Picture source"
                      disabled={locked || s.armed}
                      value={webcam ? 'webcam' : 'thunderbolt'}
                      onChange={(e) => {
                        const cam = e.target.value === 'webcam'
                        if (cam && internal && p && !p.closed) send({ kind: 'close' })
                        if (!cam) auto.current = false
                        source(cam)
                        localStorage.setItem('ptz-source', e.target.value)
                      }}
                    >
                      <option value="thunderbolt">ATEM Thunderbolt</option>
                      <option value="webcam">Webcam / ATEM USB</option>
                    </select>
                  </span>
                  {!webcam && (
                    <button
                      disabled={locked || s.armed || (!video && !p) || (!!s.route_fault && !p)}
                      onClick={() =>
                        p && !p.closed
                          ? send(
                              { kind: 'close' },
                              'Close the bridge’s picture feed for everyone? This clears temporary movement references. Saved snapshots remain.',
                              'Disconnect picture',
                            )
                          : send({ kind: 'open' })
                      }
                    >
                      {p && !p.closed ? 'Disconnect picture' : 'Connect picture'}
                    </button>
                  )}
                </div>
                {webcam ? (
                  <Webcam
                    overlay={overlay}
                    s={s}
                    locked={locked || s.armed}
                    onLive={webSignal}
                    onShot={() => shot((v) => v + 1)}
                  />
                ) : (
                  <div className="view-screen">
                    {overlay}
                    {p?.ready && !p.closed && !s.route_fault ? (
                      <Picture id="live" onLive={signal} />
                    ) : (
                      <div className="studio-empty">
                        <CameraOff />
                        <strong>{p && !p.closed ? 'Waiting for Camera 6' : 'Picture disconnected'}</strong>
                        <p>
                          {p?.reason ||
                            (!video &&
                              'Select Webcam / ATEM USB above, or install Desktop Video for Thunderbolt on Mac.') ||
                            'Use Camera 6 on ATEM Thunderbolt Out. Connect the picture while disarmed to enable preview and snapshots.'}
                        </p>
                      </div>
                    )}
                    {p?.ready && !s.route_fault && live && (
                      <span className="live-badge">
                        <i />
                        Live
                      </span>
                    )}
                  </div>
                )}
                <div className="bridge-status" role="status">
                  <Activity />
                  <span>{hint(s, owned)}</span>
                </div>
              </div>
              <ShotCheck s={s} live={!webcam && live && visible && !s.route_fault && !!s.pictures?.ready} />
              <section className="shot-bank panel studio-scroll">
                <ShotBank {...props} {...shotProps} options={false} />
              </section>
              {recovering?.reopen_in_s != null && (
                <button
                  disabled={locked || s.armed || recovering.reopen_in_s > 0 || recovering.connecting}
                  onClick={() =>
                    send(
                      { kind: 'reconnect' },
                      'Confirm the original Wi-Fi route is available and Ronin is closed. The bridge will reconnect disarmed.',
                      'Reconnect RavenEye',
                    )
                  }
                >
                  {recovering.connecting ? 'Connecting RavenEye…' : 'Reconnect RavenEye'}{' '}
                  {recovering.reopen_in_s > 0 ? 'in ' + recovering.reopen_in_s + ' s' : ''}
                </button>
              )}
              <section className="studio-panel panel">
                <div className="studio-tabs">
                  {tabs.map((t) => (
                    <button
                      key={t}
                      disabled={busy || ending}
                      aria-pressed={tab === t}
                      onClick={() => {
                        if (t !== tab) {
                          interrupt('tab')
                          pick(t)
                        }
                      }}
                    >
                      {t}
                    </button>
                  ))}
                </div>
                <div ref={page} className="studio-scroll">
                  {tab === 'Presets' ? (
                    <>
                      <ShotBank {...props} {...shotProps} options />{' '}
                      <p>
                        Store a shot with DIRECT RECALL off. Enter its number and hold STORE.{' '}
                        {s.presets?.direct_supported
                          ? 'For recall, turn DIRECT RECALL on and press a saved number. Only pan, tilt and optical zoom move. Check the picture when motion stops.'
                          : 'This bridge requires a separate recall session.'}
                      </p>
                    </>
                  ) : tab === 'Response' ? (
                    c?.tuning ? (
                      <ResponsePanel {...props} key={JSON.stringify(c.tuning)} />
                    ) : (
                      <p>Response settings unavailable.</p>
                    )
                  ) : tab === 'Zoom' ? (
                    <ZoomPanel key={s.zoom_profile.confirmed_at} {...props} />
                  ) : (
                    <>
                      <Checks {...props} />
                      {s.presets?.direct_supported && <PairCheck {...props} cancel={shotProps.cancel} />}
                    </>
                  )}
                </div>
              </section>
            </div>
            <aside className="studio-side">
              <div className="image-slot" />
              <Commands s={s} history={history} />
              <Connections diagnose={diagnose} s={s} picture={webcam ? webLive : live} webcam={webcam} />
              <Meters s={s} lens={lens} />
              <Feedback s={s} />
            </aside>
          </div>
        </>
      )}
      <footer>
        <span>
          <Radio />
          {internal ? 'Built-in bridge · Private session' : 'Running bridge · 127.0.0.1'}
        </span>
        <span>
          {owned
            ? internal && s && !runs(s).some((r) => r?.running)
              ? 'Stay with the rig · Hide or minimize to stop'
              : 'Keep this window active · Focus loss requests Stop'
            : 'Connecting never arms the camera'}
        </span>
        <span>Verify stops at the rig</span>
      </footer>
      {approval && (
        <Dialog title={approval.title} close={() => review(undefined)}>
          <p>{approval.text}</p>
          {(approval.c.kind === 'arm' || approval.c.kind === 'test') && (
            <Notice>
              {permission} {approval.c.kind === 'test' ? 'Off air only. ' : ''}
              Stay in this window. Escape requests Stop.
            </Notice>
          )}
          {approval.stamp !== stamp && <Notice>Session changed. Close and review current status.</Notice>}
          <div className="actions">
            <button onClick={() => review(undefined)}>Cancel</button>
            {owned && (
              <button className="stop" onClick={stop}>
                Stop &amp; disarm
              </button>
            )}
            <button
              className="primary"
              disabled={
                busy ||
                approval.stamp !== stamp ||
                !valid ||
                (['test', 'arm'].includes(approval.c.kind) && !go)
              }
              onClick={() => void act(approval.c, approval.stamp)}
            >
              {approval.c.kind === 'arm'
                ? 'Rig clear · Arm'
                : approval.c.kind === 'test'
                  ? 'Rig clear · Start'
                  : 'Confirm'}
            </button>
          </div>
        </Dialog>
      )}
    </main>
  )
}

function Connections({
  s,
  picture,
  webcam,
  diagnose,
}: {
  diagnose: () => void
  s: Status
  picture: boolean
  webcam: boolean
}) {
  const a = s.sony.activity,
    age = s.sony_last_seen_s
  const controller = !!a && age != null && age <= 2 && !a.await_poll
  const selected = controller && !!a?.virtual_tally
  const status = blocked(s)
  const rows: [string, boolean, string][] = [
    [
      s.sony.listener === 'built-in-direct' ? 'Direct VISCA' : 'Companion relay',
      s.sony.listener === 'built-in-direct' || !!a?.relay_connected,
      s.sony.listener === 'built-in-direct'
        ? 'Port ' + s.sony.port
        : a?.relay_connected
          ? 'Connected'
          : 'Check Companion',
    ],
    [
      'Sony ' + s.sony.slot,
      selected,
      selected
        ? 'Tally · ' + age?.toFixed(1) + ' s'
        : a?.virtual_tally === false
          ? 'Select camera 5'
          : controller
            ? 'Reselect 5'
            : age == null
              ? 'Waiting for input'
              : 'Quiet · ' + Math.round(age) + ' s',
    ],
    [
      'RavenEye',
      !!s.raveneye_client_connected && !!s.session?.established && !s.route_fault,
      s.session?.heartbeat_ms != null ? Math.round(s.session.heartbeat_ms) + ' ms' : 'Check Wi-Fi',
    ],
    [
      'Optical zoom',
      s.channels.zoom.available || !!s.active.zoom,
      report(s).reading != null ? 'Motor · ' + report(s).reading : 'Waiting for motor',
    ],
    [
      'ATEM · HDMI 6',
      s.channels.focus.available,
      s.channels.focus.available ? 'Focus available' : 'Check ATEM',
    ],
    [webcam ? 'Webcam' : 'Thunderbolt', picture, picture ? 'Picture live' : 'Check picture source'],
  ]
  return (
    <section className="panel connections">
      <div className="studio-line">
        <h2>Connections</h2>
        <button className="bridge-settings" onClick={diagnose}>
          <SlidersHorizontal /> Bridge settings
        </button>
        <span className="code">
          {rows.filter(([, ok]) => ok).length} / {rows.length}
        </span>
      </div>
      {rows.map(([name, ok, state]) => (
        <div className={'connection-row ' + (ok ? '' : 'attention')} key={name}>
          <Dot on={ok} />
          <b>{name}</b>
          <span>{state}</span>
        </div>
      ))}
      {!s.armed && <p>{status || 'Ready. Arm controls when the rig is clear.'}</p>}
      <details>
        <summary>Sony signal &amp; camera 5 light</summary>
        {Object.entries(s.routes).map(([id, r]) => (
          <p key={id}>
            {id.toUpperCase()} · {r?.verified ? r.device || r.label : 'Check route'} · {r?.source} → {r?.peer}
          </p>
        ))}
        <p>
          Yellow means selected. Blue is expected when available. If 5 stays dark, select 5 and check for
          fresh messages here. The bridge cannot read the lamp.
        </p>
        <p>
          {a?.valid_envelopes ?? 0} received · {a?.replies_submitted ?? '—'} replies sent ·{' '}
          {a?.unsupported ?? 0} unsupported
        </p>
        <p>
          Power inquiries {a?.power_polls ?? '—'} · after tally off {a?.idle_polls ?? '—'} · last{' '}
          {a?.power_age == null ? '—' : a.power_age + ' s ago'}
        </p>
        {a?.last_unsupported && <p>Last unsupported · {a.last_unsupported}</p>}
      </details>
    </section>
  )
}
