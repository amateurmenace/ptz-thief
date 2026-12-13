import { useEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  Aperture,
  Check,
  Radio,
  Joystick,
  Play,
  Plus,
  Power,
  Save,
  Shield,
  Square,
  Unplug,
} from 'lucide-react'
import { slot, type Rig } from '../core/profile.ts'
import {
  checkDesk,
  examples,
  focusEligible,
  maxRigs,
  type DeskAction,
  type DeskStart,
  type DeskState,
} from '../core/multi.ts'
import { Dialog, Dot, Notice, names } from './common.tsx'
import './multi.css'

type Props = {
  publish: (value: DeskState | undefined) => void
  rigs: Rig[]
  lock: (v: boolean) => void
  setup: () => void
}
type Row = DeskState['rigs'][number]
function Route({ rig, focus }: { rig: Rig; focus: boolean }) {
  const p = rig.plan
  return (
    <div className="route-map">
      <div>
        <Joystick />
        <div>
          <b>Sony {slot(p)}</b>
          <small>{p.visca_bind_ip ? p.visca_bind_ip + ':' + p.visca_udp_port : 'Add Sony input'}</small>
        </div>
      </div>
      <ArrowRight />
      <div>
        <Radio />
        <div>
          <b>{p.wifi_label}</b>
          <small>
            {p.raveneye_peer} · {p.raveneye_port}
          </small>
        </div>
      </div>
      <ArrowRight />
      <div>
        <Aperture />
        <div>
          <b>{rig.marks ? 'Motor zoom' : 'Zoom off'}</b>
          <small>{focus ? 'Focus · HDMI 6' : 'Focus off'}</small>
        </div>
      </div>
    </div>
  )
}
function Signals({ rig, row }: { rig: Rig; row: Row }) {
  return (
    <div className="multi-signals">
      <div>
        <Dot on={row.sony} />
        Sony {row.sony ? (row.tally ? '· tally on' : '· listening') : '· no traffic'}
      </div>
      <div>
        <Dot on={row.connected} />
        Pan / tilt {row.connected ? '· linked' : '· offline'}
      </div>
      <div title={row.zoomIssue || undefined}>
        <Dot on={rig.marks ? !row.zoomIssue || row.active.includes('zoom') : null} />
        Zoom {rig.marks ? '· ' + (row.zoom ?? 'waiting') : 'off'}
      </div>
      <div>
        <Dot on={row.focus || null} />
        {row.focus ? 'HDMI 6' + (row.af ? ' · AF' : ' · focus') : 'Focus off'}
      </div>
    </div>
  )
}
export function Multi({ rigs, lock, setup, publish }: Props) {
  const [ids, choose] = useState(() => rigs.slice(0, maxRigs).map((r) => r.id))
  const [focus, enable] = useState<string | null>(null)
  const [state, set] = useState<DeskState>()
  const [mode, setMode] = useState<DeskStart['mode']>('example')
  const [error, say] = useState('')
  const [pending, wait] = useState(false)
  const [number, preset] = useState(1)
  const [confirmation, ask] = useState<{ action: 'arm' | 'store'; revision: number } | null>(null)
  const confirm = confirmation?.revision === state?.revision ? confirmation?.action : undefined
  const current = useRef<DeskState | undefined>(undefined)
  const closing = useRef(false)
  const chosen = rigs.filter((r) => ids.includes(r.id))
  const issues = checkDesk(chosen, focus)
  const list = mode === 'example' ? examples : chosen
  function update(next?: DeskState) {
    current.current = next
    publish(next)
    set(next)
    lock(!!next)
  }
  async function open(mode: DeskStart['mode']) {
    if (pending || current.current) return
    wait(true)
    lock(true)
    closing.current = false
    say('')
    try {
      const result = await window.ptz.startDesk({ mode, rigs: chosen, focus })
      setMode(mode)
      update(result.state)
      say(result.error || '')
    } catch {
      update()
      say('Could not start the desk. Check the rig settings.')
    } finally {
      wait(false)
    }
  }
  async function send(action: DeskAction, rig?: string) {
    // Bind operator actions to the exact selection that painted the button.
    const snapshot = ['poll', 'stop', 'close'].includes(action) ? current.current : state
    if (!snapshot || snapshot.token !== current.current?.token || closing.current) return
    if (action === 'close') closing.current = true
    if (action !== 'poll') {
      ask(null)
      say('')
    }
    try {
      const res = await window.ptz.desk({
        action,
        rig: rig ?? snapshot.selected,
        token: snapshot.token,
        revision: snapshot.revision,
        at: Date.now(),
        number,
      })
      if (current.current?.token !== snapshot.token || (closing.current && action !== 'close')) return
      if (res.closed || !res.state) update()
      else if (res.state.revision >= current.current.revision) update(res.state)
      if (res.error || res.state?.warning) say(res.error || res.state?.warning || '')
    } catch {
      if (current.current?.token !== snapshot.token) return
      if (action !== 'close') void send('close')
      else update()
      say('Desk connection lost. Check every rig in person.')
    }
  }
  const token = state?.token
  useEffect(() => {
    if (!token) return
    let busy = false
    const timer = window.setInterval(async () => {
      if (busy) return
      busy = true
      await send('poll')
      busy = false
    }, 150)
    const hidden = () => {
      if (document.hidden) void send('stop')
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.repeat) void send('stop')
    }
    window.addEventListener('keydown', escape)
    document.addEventListener('visibilitychange', hidden)
    return () => {
      clearInterval(timer)
      window.removeEventListener('keydown', escape)
      document.removeEventListener('visibilitychange', hidden)
    }
  }, [token])
  useEffect(() => {
    ask(null)
  }, [state?.revision, token])
  const selected = state?.rigs.find((r) => r.rig === state.selected)
  const rig = list.find((r) => r.id === state?.selected)
  const owner = state?.rigs.find((r) => r.armed)
  const review = (action: 'store' | 'arm') => {
    if ((action === 'arm' && !state?.demo) || (action === 'store' && selected?.saved.includes(number)))
      ask({ action, revision: state!.revision })
    else void send(action)
  }
  return (
    <main className="multi control">
      <div className="pagehead">
        <div>
          <h1>Multi-gimbal bridge</h1>
          <p>
            {!state
              ? 'Keep two to four rigs connected. Give the Sony control of one at a time.'
              : state.demo
                ? 'Offline rehearsal · Synthetic devices and temporary presets'
                : 'Hardware preview · Direct VISCA · Keep a physical stop within reach'}
          </p>
        </div>
        {state ? (
          <div className="actions">
            <button onClick={() => send('close')}>
              <Unplug />
              Disconnect all
            </button>
            <button className="stop" onClick={() => send('stop')}>
              <Square fill="currentColor" />
              Stop all <kbd>Esc</kbd>
            </button>
          </div>
        ) : (
          <button disabled={pending} onClick={setup}>
            <Plus />
            Rig setup
          </button>
        )}
      </div>
      {error && <Notice tone="bad">{error}</Notice>}
      {!state ? (
        <div className="multi-columns">
          <section className="panel rig-list">
            <div className="row">
              <h2>
                <Joystick />
                Saved rigs
              </h2>
              <span className="kicker">
                {chosen.length} / {maxRigs} selected
              </span>
            </div>
            {!rigs.length ? (
              <div className="no-rigs">
                <h2>Start with two virtual cameras</h2>
                <p>
                  Try the Sony selector and motor zoom. Only the first camera has simulated electronic focus.
                </p>
                {examples.map((r) => (
                  <div className="example-path" key={r.id}>
                    <div className="kicker">{r.plan.site}</div>
                    <Route rig={r} focus={focusEligible(r)} />
                  </div>
                ))}
                <button className="primary" disabled={pending} onClick={() => open('example')}>
                  <Play />
                  Try two virtual rigs
                </button>
              </div>
            ) : (
              rigs.map((r) => {
                const included = ids.includes(r.id)
                return (
                  <div className="rig-option" key={r.id}>
                    <label>
                      <input
                        type="checkbox"
                        checked={included}
                        disabled={pending || (!included && ids.length >= maxRigs)}
                        onChange={() => {
                          choose(included ? ids.filter((i) => i !== r.id) : [...ids, r.id])
                          if (focus === r.id) enable(null)
                        }}
                      />
                      <b>{r.plan.site}</b> · {r.plan.lens}
                    </label>
                    <Route rig={r} focus={focus === r.id} />
                    {included && focusEligible(r) && (
                      <label>
                        <input
                          type="checkbox"
                          disabled={pending}
                          checked={focus === r.id}
                          onChange={(e) => enable(e.target.checked ? r.id : null)}
                        />
                        Pocket 6K focus via {r.plan.atem_ip} · HDMI 6
                      </label>
                    )}
                  </div>
                )
              })
            )}
            {rigs.length > 0 && (
              <div className="actions">
                <button disabled={pending || !!issues.length} onClick={() => open('rehearse')}>
                  <Play />
                  Rehearse selected
                </button>
                <button
                  className="primary"
                  disabled={pending || !!issues.length}
                  onClick={() => open('hardware')}
                >
                  <Power />
                  Connect hardware
                </button>
              </div>
            )}
          </section>
          <aside className="panel multi-guide">
            <div className="kicker">
              <Shield />
              Local preview
            </div>
            <h2>Before connecting</h2>
            <p>
              Save each camera in <b>Rig setup</b>. Give each Sony slot a unique local IP and port
              combination.
            </p>
            <p>
              Use a dedicated adapter and separate subnet for each RavenEye. Identical transmitter addresses
              will block connection.
            </p>
            <p>
              Save measured <b>Lens marks</b> for zoom and presets. Enable focus only for the Pocket 6K on
              Sony 01-05 and ATEM HDMI 6.
            </p>
            {!!rigs.length &&
              issues.map((issue) => (
                <Notice key={issue} tone="bad">
                  {issue}
                </Notice>
              ))}
            {!!rigs.length && (
              <button disabled={pending} onClick={() => open('example')}>
                <Play />
                Try two virtual rigs
              </button>
            )}
            <small>
              {pending
                ? 'Starting disarmed…'
                : 'Rehearsal uses no network or hardware. Each mounting keeps separate marks and presets.'}
            </small>
          </aside>
        </div>
      ) : (
        <>
          <div className="desk-message">
            <span className={'kicker ' + (owner ? 'live' : '')}>
              {state.demo ? 'Simulation' : 'Hardware'} · {owner ? 'Armed' : 'Disarmed'}
            </span>
            {state.message}
          </div>
          <div className="multi-columns">
            <div className="multi-rows">
              {state.rigs.map((row) => {
                const item = list.find((r) => r.id === row.rig)!
                const isSelected = state.selected === row.rig
                return (
                  <section
                    key={row.rig}
                    data-slot={slot(item.plan)}
                    className={'panel rig-row ' + (isSelected ? 'selected' : '')}
                  >
                    <div className="row">
                      <div>
                        <span className="kicker">
                          Sony {slot(item.plan)} · {row.armed ? 'Owner' : isSelected ? 'Selected' : 'Standby'}
                        </span>
                        <h2>{item.plan.site}</h2>
                      </div>
                      <div className="actions">
                        {state.demo && (
                          <button disabled={!!row.tally} onClick={() => send('tally', row.rig)}>
                            <Joystick />
                            Sony {slot(item.plan)}
                          </button>
                        )}
                        <button disabled={isSelected} onClick={() => send('select', row.rig)}>
                          {isSelected ? (
                            <>
                              <Check />
                              Selected
                            </>
                          ) : owner ? (
                            'Stop & select'
                          ) : (
                            'Select'
                          )}
                        </button>
                      </div>
                    </div>
                    <Signals rig={item} row={row} />
                    <small>
                      {item.plan.visca_bind_ip}:{item.plan.visca_udp_port} → {item.plan.wifi_label} ·{' '}
                      {item.plan.raveneye_peer} · {item.plan.lens}
                    </small>
                    <div className="row rig-stats">
                      <span className="mono">Pan / tilt {row.axes?.join(' / ') ?? '—'}</span>
                      <span className="mono">
                        {row.active.map((k) => names[k]).join(' + ') || 'Idle'} · {row.saved.length} saved
                      </span>
                    </div>
                    {!!row.held.length && (
                      <small className="live">Release {row.held.map((k) => names[k]).join(', ')}</small>
                    )}
                  </section>
                )
              })}
            </div>
            <aside className="panel multi-guide">
              {selected && rig ? (
                <>
                  <div className="kicker">
                    <Joystick />
                    Sony {slot(rig.plan)} · {selected.armed ? 'Armed' : 'Disarmed'}
                  </div>
                  <h2>{rig.plan.site}</h2>
                  <p>
                    {selected.armed
                      ? 'Stop before switching. A change of selection disarms every rig.'
                      : selected.blocked || 'Ready for a fresh arm. Keep all controls centered.'}
                  </p>
                  {!selected.armed && (
                    <button className="primary" disabled={!!selected.blocked} onClick={() => review('arm')}>
                      <Shield />
                      {state.demo ? 'Arm simulation' : 'Arm Sony'}
                    </button>
                  )}
                  {state.demo && (
                    <div className="virtual-inputs">
                      <div className="kicker">Simulated Sony taps</div>
                      <div className="actions">
                        {(['pan_tilt', 'zoom', 'focus'] as const).map((key, i) => (
                          <button
                            key={key}
                            disabled={
                              !selected.armed ||
                              (key === 'zoom' && !!selected.zoomIssue) ||
                              (key === 'focus' && !selected.focus)
                            }
                            onClick={() => send(key)}
                          >
                            {['Pan', 'Zoom', 'Focus'][i]} · {selected.updates[key]}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                  <small>
                    {rig.marks
                      ? 'DJI zoom · ' + rig.marks.wide + ' → ' + rig.marks.tele
                      : 'Pan and tilt only'}
                    {selected.zoomIssue ? ' · ' + selected.zoomIssue : ''}
                  </small>
                  {selected.focus && (
                    <small>
                      Electronic focus · Pocket 6K · HDMI 6
                      {selected.focusStatus && ' · ' + selected.focusStatus}
                    </small>
                  )}
                  <div className="multi-presets">
                    <div className="kicker">Position presets · Manual guide</div>
                    <div className="actions">
                      <select
                        aria-label="Preset number"
                        value={number}
                        onChange={(e) => preset(Number(e.target.value))}
                      >
                        {Array.from({ length: 100 }, (_, i) => (
                          <option key={i} value={i + 1}>
                            {i + 1}
                            {selected.saved.includes(i + 1) ? ' •' : ''}
                          </option>
                        ))}
                      </select>
                      <button
                        disabled={!selected.armed || !!selected.storeIssue}
                        onClick={() => review('store')}
                      >
                        <Save />
                        Store
                      </button>
                      <button disabled={!selected.saved.includes(number)} onClick={() => send('guide')}>
                        Guide
                      </button>
                    </div>
                    <small>
                      {selected.event || selected.storeIssue || 'Wait for steady readings before storing.'}
                    </small>
                    {selected.guide && <span className="mono">{selected.guide}</span>}
                  </div>
                </>
              ) : (
                <p>Choose one Sony camera or select a rig here. A matching Sony tally is required to arm.</p>
              )}
            </aside>
          </div>
          {confirm && selected && rig && (
            <Dialog
              title={
                confirm === 'arm' ? 'Arm Sony ' + slot(rig.plan) + '?' : 'Overwrite preset ' + number + '?'
              }
              close={() => ask(null)}
            >
              <p>
                {rig.plan.site} · {rig.plan.lens}
              </p>
              <p>
                {confirm === 'arm'
                  ? 'Confirm the matching Sony selection, centered controls, a clear path and an independent physical stop. Keep the desk visible. A healthy session stays armed until stopped or switched.'
                  : 'The saved position on this rig will be replaced.'}
              </p>
              <div className="actions">
                <button onClick={() => ask(null)}>Cancel</button>
                <button className="primary" onClick={() => send(confirm)}>
                  {confirm === 'arm' ? 'Rig clear · Arm Sony' : 'Overwrite'}
                </button>
              </div>
            </Dialog>
          )}
        </>
      )}
    </main>
  )
}
