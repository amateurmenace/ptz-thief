import { useState, useEffect, useRef } from 'react'
import {
  ArrowUp,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  Power,
  Shield,
  Square,
  Play,
  Joystick,
  Move,
  Focus,
  Radio,
  Timer,
  SlidersHorizontal,
  Minus,
  Plus,
  LockKeyhole,
  ListChecks,
  Download,
  Cable,
} from 'lucide-react'
import { Guide } from './Guide.tsx'
import type { EditorProps } from './Setup.tsx'
import type { Rig } from '../core/profile.ts'
import { slot, routes, routeKeys, type RouteCheck } from '../core/profile.ts'
import type { Action, Result, Start } from '../core/engine.ts'
import { report, sample, type Status, type Sample } from '../core/status.ts'
import type { Frame } from './feed.ts'
import { Schematic, Commands, Ruler, bridgeMarks } from './Telemetry.tsx'
import { Data, Notice, Dot, Dialog } from './common.tsx'
import { Lab, SetupCheck } from './Tools.tsx'
import { OfflineTimes } from './Transitions.tsx'

type Props = {
  editor: Omit<EditorProps, 'feed'>
  clearIssue: () => void
  issue: string
  ready: boolean
  attach: () => Promise<void>
  checking: (active: boolean) => void
  rig?: Rig
  feed: Frame
  publish: (value: Frame) => void
  lock: (v: boolean) => void
  setup: () => void
}
export function Control({
  rig,
  feed,
  publish,
  lock,
  setup,
  checking,
  attach,
  editor,
  clearIssue,
  issue,
  ready: canGuide,
}: Props) {
  const [guide, walk] = useState<number | null>(null)
  function showGuide(at = 0) {
    say('')
    clearIssue()
    walk(at)
  }
  const [finding, find] = useState(false)
  async function startStudio() {
    find(true)
    say('')
    clearIssue()
    try {
      await attach()
    } finally {
      find(false)
    }
  }
  const [tools, tool] = useState<'check' | 'lab' | null>(null)
  const [moduleHelp, help] = useState(false)
  const [timing, times] = useState(false)
  const [saved, result] = useState('')
  const [route, select] = useState<'direct' | 'companion' | 'invalid' | 'checking'>('checking')
  async function saveModule() {
    try {
      if (await window.ptz.saveModule()) result('Saved ptz-thief-relay.tgz. Import this file in Companion.')
    } catch {
      result('Choose a writable folder without an existing ptz-thief-relay.tgz file.')
    }
  }
  const [s, show] = useState<Status>()
  const [history, trace] = useState<Sample[]>([])
  const [mode, setMode] = useState<Start['mode']>('bench')
  const [error, say] = useState('')
  const [pending, wait] = useState(false)
  const [handoff, verify] = useState(false)
  const [zoom, include] = useState(false)
  const [clear, confirm] = useState(false)
  const stamp = useRef(0),
    epoch = useRef(0),
    busy = useRef(false),
    last = useRef(0)
  useEffect(() => {
    if (s)
      publish({
        status: s,
        history,
        at: last.current,
        source: 'bridge',
        ms: null,
        error: null,
        lostArmed: false,
      })
  }, [s, history, publish])
  const active = !!s
  const bench = mode === 'bench',
    direct = mode === 'joystick'
  const plan = rig?.plan
  useEffect(() => {
    checking(!bench)
    return () => checking(false)
  }, [bench, checking])
  useEffect(() => {
    if (!direct || active || pending || !plan?.sony_controller_ip) return
    let done = false
    const refresh = async () => {
      const r = await window.ptz.relay().catch(() => 'invalid' as const)
      if (!done) select(r)
    }
    void refresh()
    const timer = setInterval(refresh, 1200)
    return () => {
      done = true
      clearInterval(timer)
    }
  }, [active, direct, pending, plan])
  useEffect(() => {
    verify(false)
    include(false)
  }, [route, feed.error])
  function reset() {
    epoch.current++
    lock(false)
    wait(false)
    busy.current = false
    show(undefined)
    confirm(false)
    verify(false)
    include(false)
    trace([])
  }
  function receive(r: Result) {
    if (!r.status) {
      reset()
      say(r.error || '')
      return
    }
    if (r.status.armed) confirm(false)
    last.current = Date.now()
    show(r.status)
    trace((old) => [...old.slice(-30), sample(r.status!)])
    if (r.error) say(r.error)
  }
  async function connect() {
    if (busy.current) return
    let input: Start
    if (bench) input = { mode: 'bench' }
    else if (!rig || !handoff || feed.error !== 'offline' || feed.lostArmed) return
    else if (direct && route !== 'companion' && route !== 'direct') return
    else
      input = direct
        ? {
            mode: 'joystick',
            rig,
            handoff: true,
            zoomChecked: zoom,
            input: route === 'companion' ? 'companion' : 'direct',
          }
        : { mode: 'manual', rig, handoff: true, zoomChecked: zoom }
    lock(true)
    clearIssue()
    say('')
    busy.current = true
    wait(true)
    const r = await window.ptz
      .connect(input)
      .catch(() => ({ error: 'Check the rig profile and restart PTZ Thief.' }))
    busy.current = false
    wait(false)
    receive(r)
  }
  async function send(action: Action) {
    if (busy.current && action !== 'close' && action !== 'stop') return
    const id = ++stamp.current,
      session = epoch.current
    if (action !== 'poll') {
      say('')
      busy.current = true
      wait(true)
    }
    const result = await window.ptz
      .engine({ action, generation: s?.desktop?.generation ?? 0, at: Date.now() })
      .catch(() => ({ error: 'Control window lost the engine. Check the rig in person.' }))
    if (session !== epoch.current || id !== stamp.current) return
    if (action !== 'poll') {
      busy.current = false
      wait(false)
    }
    receive(result)
  }
  useEffect(() => {
    if (!active) return
    const id = setInterval(() => {
      const age = Date.now() - last.current
      if (age > 1300 || age < 0) {
        void send('close')
        return
      }
      if (!busy.current) void send('poll')
    }, 120)
    function escape(e: KeyboardEvent) {
      if (e.key === 'Escape' && !e.repeat) void send('stop')
      if (e.repeat && (e.key === 'Enter' || e.key === ' ')) e.preventDefault()
    }
    window.addEventListener('keydown', escape, true)
    return () => {
      clearInterval(id)
      window.removeEventListener('keydown', escape, true)
    }
  }, [active])
  const problem = error || issue
  const [checks, results] = useState<RouteCheck[]>([])
  useEffect(() => {
    results([])
    if (!issue || !plan || issue === 'Connection cancelled.' || active) return
    let stale = false
    void window.ptz
      .check(plan)
      .then((rows) => {
        if (!stale) results(rows)
      })
      .catch(() => {})
    return () => {
      stale = true
    }
  }, [issue, plan, active])
  const alert = problem && (
    <Notice tone="bad">
      {problem}
      {!s && /macOS.*Local Network/i.test(problem) && (
        <button className="fix-setup" onClick={() => void window.ptz.revealApp()}>
          Show this copy in Finder
        </button>
      )}
      {!s && canGuide && (
        <button
          className="fix-setup"
          onClick={() =>
            showGuide(
              /Local Network|permission/i.test(problem)
                ? 1
                : /ATEM/i.test(problem)
                  ? 5
                  : /Sony/i.test(problem)
                    ? 2
                    : /RavenEye/i.test(problem)
                      ? 3
                      : 0,
            )
          }
        >
          Review setup
        </button>
      )}
    </Notice>
  )
  if (!s) {
    const occupied = !!feed.status || feed.error !== 'offline' || feed.lostArmed
    const missingSony = direct && !plan?.sony_controller_ip
    const missingInput = direct && (route === 'invalid' || route === 'checking')
    return (
      <main className="control">
        <div className="pagehead">
          <div>
            <h1>Control room</h1>
            <p>Camera control and saved shots</p>
          </div>
          <div className="actions">
            <button onClick={() => times(true)} disabled={pending}>
              <Timer />
              Preset times
            </button>
            <button onClick={setup} disabled={pending}>
              <SlidersHorizontal /> Rig setup
            </button>
          </div>
        </div>
        <div className="entry">
          <Schematic s={feed.status} />
          <section className="connect-home panel">
            <div className="home-line">
              <div>
                <div className="kicker">
                  <Radio /> Studio · Sony 01-05
                </div>
                <h2>{rig?.plan.site || 'Connect your rig'}</h2>
                <p>
                  {rig
                    ? 'PTZ Thief finds the bridge on this computer or starts one for you.'
                    : 'First time here? Use Guided setup to save your rig. If your bridge is already running, click Connect.'}
                </p>
              </div>
              <button
                className="primary connect-bridge"
                disabled={pending || finding || editor.busy}
                onClick={startStudio}
              >
                <Power />
                {finding ? 'Checking…' : 'Connect'}
              </button>
            </div>
            <div className="connect-steps">
              <div>
                <b>01　Connect</b>
                <p>Close Ronin. Keep the controller centered. Connecting won’t arm the rig.</p>
              </div>
              <div>
                <b>02　Check connections</b>
                <p>Look for the picture. Select group 1, camera 5 on the Sony. Check for yellow.</p>
              </div>
              <div>
                <b>03　Arm controls</b>
                <p>Check clearance, then arm once for joystick, zoom, focus and preset recall.</p>
              </div>
            </div>
          </section>
        </div>
        <div className="home-tools">
          <button
            className="guided-button"
            disabled={pending || !canGuide || editor.busy || finding}
            onClick={() => showGuide()}
          >
            <ListChecks /> Guided setup
          </button>
          <button disabled={pending} onClick={() => tool('check')}>
            Setup check
          </button>
          <button
            disabled={pending}
            onClick={() => {
              result('')
              help(true)
            }}
          >
            <Cable /> Set up Companion
          </button>
        </div>
        {guide !== null && <Guide {...editor} first={guide} close={() => walk(null)} />}
        {tools === 'check' && <SetupCheck close={() => tool(null)} />}
        {tools === 'lab' && <Lab close={() => tool(null)} />}
        {alert}
        {issue && checks.length === 3 && (
          <section className="panel connections">
            <h2>Network paths</h2>
            {checks.map((row, i) => (
              <div key={routeKeys[i]} className={'connection-row ' + (row.ok ? '' : 'attention')}>
                <Dot on={row.ok} />
                <b>{routes[routeKeys[i]].name}</b>
                <span>{row.ok ? 'Route via ' + row.device + ' · ' + row.source : row.reason}</span>
              </div>
            ))}
            <p>
              These checks show where the computer will send traffic. Connect again to confirm equipment
              replies.
            </p>
          </section>
        )}
        {feed.status?.armed && (
          <Notice tone="bad">Stop the external session before entering a rehearsal.</Notice>
        )}
        <details className="advanced-tools">
          <summary>Advanced tools · Rehearsal and individual device tests</summary>
          <p>
            These standalone test modes run separately. For normal use, close this section and click Connect
            above.
          </p>
          <button disabled={pending} onClick={() => tool('lab')}>
            Recall lab
          </button>
          <div className="desk">
            <section className="mode-list">
              {(
                [
                  ['bench', 'Rehearsal', 'Try the controls without connecting to equipment.', Play],
                  [
                    'manual',
                    'RavenEye',
                    'Step pan and tilt. Enable physical zoom with verified marks.',
                    Move,
                  ],
                  [
                    'joystick',
                    'Sony joystick',
                    'Pan, tilt and optional zoom. Use a dedicated port or share through Companion.',
                    Joystick,
                  ],
                ] as const
              ).map(([id, title, detail, Icon]) => (
                <button
                  key={id}
                  aria-pressed={mode === id}
                  disabled={pending}
                  onClick={() => {
                    if (id !== mode) select('checking')
                    setMode(id)
                    say('')
                    verify(false)
                    include(false)
                  }}
                >
                  <Icon />
                  <div>
                    {title}
                    <p>{detail}</p>
                  </div>
                </button>
              ))}
            </section>
            <section className="panel prepare">
              <div className="kicker">
                <Shield />
                {bench ? 'Isolated simulation' : 'Experimental hardware'}
              </div>
              <h2>{bench ? 'Practice a short move' : plan?.site || 'Select a saved rig'}</h2>
              {bench ? (
                <>
                  <p>
                    Run the same timing and stop logic with a virtual camera. You’ll see your commands on the
                    traces. No device sockets open.
                  </p>
                  <Data
                    items={[
                      ['Arm window', '30 seconds'],
                      ['Single step', '150 ms'],
                      ['Stop and disarm', 'Escape'],
                    ]}
                  />
                </>
              ) : !rig ? (
                <p>
                  Save a profile in Rig setup. Verify the camera, connections and lens on this computer before
                  continuing.
                </p>
              ) : (
                <>
                  <Data
                    items={[
                      ['Lens', rig.plan.lens],
                      ['RavenEye', rig.plan.wifi_label + ' · ' + rig.plan.raveneye_peer],
                      ...(direct
                        ? [
                            [
                              'Sony ' + slot(rig.plan),
                              rig.plan.visca_bind_ip + ' · UDP ' + rig.plan.visca_udp_port,
                            ] as [string, string],
                          ]
                        : []),
                    ]}
                  />
                  {direct && !missingSony && (
                    <div className="selected-path">
                      <Cable />
                      <div>
                        <strong>
                          {route === 'companion'
                            ? 'Companion relay detected'
                            : route === 'direct'
                              ? 'Direct VISCA'
                              : route === 'invalid'
                                ? 'Check Companion'
                                : 'Checking Sony route…'}
                        </strong>
                        <p>
                          {route === 'companion'
                            ? 'PTZ Thief will request a share of Companion’s socket.'
                            : route === 'direct'
                              ? 'This UDP port must be free. If Companion owns it, set up the relay before connecting.'
                              : route === 'invalid'
                                ? 'Review the relay connection in Companion before proceeding.'
                                : 'Searching for a matching local relay.'}
                        </p>
                      </div>
                    </div>
                  )}
                  {missingSony ? (
                    <Notice>
                      Enter the Sony controller and computer addresses in Rig setup for a joystick session.
                    </Notice>
                  ) : occupied ? (
                    <Notice tone="bad">
                      {feed.status
                        ? 'An external bridge is running. Use Diagnostics or arrange a handoff.'
                        : 'Waiting for a clear bridge port. Check Diagnostics before switching.'}
                    </Notice>
                  ) : (
                    <>
                      <label>
                        <input
                          type="checkbox"
                          checked={handoff}
                          disabled={pending}
                          onChange={(e) => verify(e.target.checked)}
                        />
                        I have control of this rig. Ronin is closed. Pan, tilt and stop were verified.
                      </label>
                      {rig.marks ? (
                        <label>
                          <input
                            type="checkbox"
                            disabled={pending}
                            checked={zoom}
                            onChange={(e) => include(e.target.checked)}
                          />
                          Enable zoom. I verified the motor, lens, direction and limits on this mounting (wide{' '}
                          {rig.marks.wide}, tele {rig.marks.tele}).
                        </label>
                      ) : (
                        <small>Zoom stays disabled until you save and verify lens marks.</small>
                      )}
                      {direct && (
                        <p>
                          Only for a dedicated, trusted controller network. Select camera {slot(rig.plan)} and
                          center the controls. Arm only after confirming the selected input.
                        </p>
                      )}
                    </>
                  )}
                </>
              )}
              <button
                className="primary"
                disabled={
                  pending ||
                  !!feed.status?.armed ||
                  (!bench && (!rig || !handoff || occupied || missingSony || missingInput))
                }
                onClick={connect}
              >
                <Power />
                {pending ? 'Starting…' : bench ? 'Start rehearsal' : 'Connect disarmed'}
              </button>
              <small>Starts disarmed every time. Disconnect before changing profiles.</small>
            </section>
          </div>
        </details>
        {timing && <OfflineTimes close={() => times(false)} />}
        {moduleHelp && (
          <Dialog title="Companion relay" close={() => help(false)}>
            <p>
              Use this module to share the Sony port with Companion 5.1.2 or later on the same computer and
              user account. A dedicated port works without it.
            </p>
            <h3>1 · Save the module</h3>
            <button className="primary" onClick={saveModule}>
              <Download />
              Save Companion module
            </button>
            {saved && <p role="status">{saved}</p>}
            <h3>2 · Import in Companion</h3>
            <p>
              On this computer, open Modules → Import module package and select ptz-thief-relay.tgz. In
              Connections add PTZ Thief → Sony relay once.
            </p>
            <h3>3 · Match the Sony route</h3>
            <p>
              {plan?.sony_controller_ip
                ? 'Enter ' + plan.sony_controller_ip + ' and UDP ' + plan.visca_udp_port + '.'
                : 'Use the controller IPv4 and UDP port from Rig setup.'}{' '}
              Enable supervised control and save. Select Sony joystick here and check for “Companion relay
              detected”.
            </p>
            <Notice>
              Keep existing camera connections intact. If a studio bridge already manages the controller, use
              Diagnostics. Never enable duplicate relays.
            </Notice>
          </Dialog>
        )}
      </main>
    )
  }
  const { reading, stable } = report(s),
    marks = bridgeMarks(s)
  const ready = s.armed && !Object.keys(s.active).length && !pending
  const target = s.last_raveneye_command?.channel === 'zoom' ? s.last_raveneye_command.commanded_raw : null
  return (
    <main className="control">
      <div className="pagehead">
        <div>
          <div className="kicker">
            <Dot on={true} />
            {bench
              ? 'Simulation · No hardware output'
              : direct
                ? s.sony.listener + ' · Sony input'
                : 'RavenEye · live'}
          </div>
          <h1>{bench ? 'Rehearsal' : rig?.plan.site}</h1>
        </div>
        <div className="actions">
          <button className="stop" onClick={() => send('stop')}>
            <Square />
            Stop &amp; disarm <kbd>Esc</kbd>
          </button>
          <button onClick={() => send('close')}>
            <Power />
            Disconnect
          </button>
        </div>
      </div>
      {alert}
      <div className="dashboard">
        <section className={'panel console ' + (s.armed ? 'armed' : '')}>
          <div className="row">
            <h2>
              <Shield />
              {s.armed ? 'Armed' : 'Disarmed'}
            </h2>
            <span className="time">
              <Timer /> {s.armed ? s.desktop?.seconds + ' s' : direct ? '60 s window' : '30 s window'}
            </span>
          </div>
          {direct ? (
            <>
              <Data
                items={[
                  ['Sony ' + s.sony.slot, s.sony.activity?.virtual_tally ? 'Tally on' : 'Waiting for tally'],
                  [
                    'Controller',
                    s.sony_last_seen_s == null ? 'No traffic' : s.sony_last_seen_s.toFixed(1) + ' s ago',
                  ],
                  ['Input', s.sony.listener],
                  ['Gestures', s.joystick_test?.gestures],
                  ['Updates', s.joystick_test?.updates],
                ]}
              />
              <p>
                Center all controls for one second before arming. Release after each short gesture.{' '}
                {marks ? 'Zoom takes one step per press.' : 'Zoom is disabled.'}
              </p>
            </>
          ) : (
            <div className="jog-body">
              <div className="jog-pad">
                {(
                  [
                    ['up', ArrowUp, 'Tilt up'],
                    ['left', ArrowLeft, 'Pan left'],
                    ['right', ArrowRight, 'Pan right'],
                    ['down', ArrowDown, 'Tilt down'],
                  ] as const
                ).map(([action, Icon, title]) => (
                  <button
                    key={action}
                    className={action}
                    title={title}
                    aria-label={title}
                    disabled={!ready || !s.channels.pan_tilt.available}
                    onClick={() => send(action)}
                  >
                    <Icon />
                  </button>
                ))}
                <span>{s.armed ? <Focus /> : <LockKeyhole />}</span>
              </div>
              <div className="rocker">
                <button disabled={!ready || !s.channels.zoom.available} onClick={() => send('tele')}>
                  <Plus />
                  Tele
                </button>
                <span className="kicker">Zoom</span>
                <button disabled={!ready || !s.channels.zoom.available} onClick={() => send('wide')}>
                  <Minus />
                  Wide
                </button>
              </div>
            </div>
          )}
          <div className="row">
            {s.armed ? (
              <small>{direct ? 'Joystick enabled' : 'One step per click · 150 ms'}</small>
            ) : bench ? (
              <small>Rehearse motion and stop</small>
            ) : (
              <label>
                <input type="checkbox" checked={clear} onChange={(e) => confirm(e.target.checked)} />
                Rig clear. Physical stop within reach.
              </label>
            )}
            {!s.armed ? (
              <button
                disabled={pending || !!feed.status?.armed || (!bench && !clear)}
                className="primary"
                onClick={() => send('arm')}
              >
                Arm {bench ? 'rehearsal' : direct ? 'joystick' : 'controls'}
              </button>
            ) : (
              <span className="mono">{s.reason}</span>
            )}
          </div>
        </section>
        <Commands history={history} s={s} />
        <section className="panel zoom">
          <h2>
            <Radio />
            Zoom report
          </h2>
          <div className="readout">
            <strong>{reading ?? '—'}</strong>
            <span className="mono">RAW</span>
            <span className="muted">
              {bench ? 'Simulation' : reading == null ? 'No fresh report' : stable ? 'Stable' : 'Settling'}
            </span>
            <span className="target">
              Last target <b>{target ?? '—'}</b>
            </span>
          </div>
          <Ruler reading={reading} marks={marks} target={target ?? null} />
          {!bench && !s.channels.zoom.available && <small>{s.channels.zoom.reason}</small>}
        </section>
        <section className="panel focus">
          <h2>
            <Shield />
            Session
          </h2>
          <Data
            items={[
              ['Latest event', s.reason],
              ['Device', bench ? 'Virtual camera' : s.zoom_profile.lens],
              ['Electronic focus', 'Studio only'],
            ]}
          />
          <small>
            {bench
              ? 'Escape or switching apps disarms the rehearsal.'
              : 'Check motion and stop at the rig. A submitted zoom step can finish after stop.'}
          </small>
        </section>
      </div>
    </main>
  )
}
