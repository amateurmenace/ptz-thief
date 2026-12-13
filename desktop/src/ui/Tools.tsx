import { useEffect, useState } from 'react'
import { CheckCircle2, Circle, ExternalLink } from 'lucide-react'
import { Dialog, Notice } from './common.tsx'
import { offlineTimes, parseTime } from '../core/transitions.ts'

type Props = { close: () => void }
import type { Check, Component, InstallStatus } from '../core/drivers.ts'
import { missing, sizeGB } from '../core/drivers.ts'

function QuickSetup() {
  return (
    <details className="rig-instructions">
      <summary>Sony controller &amp; ATEM setup</summary>
      <ol>
        <li>
          <b>Confirm the picture.</b> Off air, open ATEM Software Control on the switcher’s address.
          Identify the Pocket 6K on HDMI 6. On Camera 6, make a small manual focus adjustment. Confirm
          sharpness changes and the zoom ring stays still.
        </li>
        <li>
          <b>Save the rig.</b> In Rig setup, enter the Sony controller IP and this computer’s production
          Ethernet IP. Use group 1, camera 5 and UDP 52381. Save the RavenEye Wi-Fi path and ATEM route
          separately. Check the mounted lens marks.
        </li>
        <li>
          <b>Check camera 5.</b> If 01-05 already points to this computer, leave it alone. For an empty
          slot, use the controller guide before connecting. Discovery requires a temporary responder. Never
          move camera 4 into slot 5.
        </li>
        <li>
          <b>Connect disarmed.</b> Quit Ronin at handoff. Choose Control → Connect. Check routes. On a Mac,
          verify Thunderbolt Out shows Camera 6, or select Webcam / ATEM USB above the picture.
        </li>
        <li>
          <b>Try the controls.</b> Center the joystick and select group 1, camera 5. Check that 5 is yellow
          and travel is clear. Choose Arm controls. Try one small move and release. W widens, T tightens,
          FOCUS adjusts the lens. Stop before switching cameras.
        </li>
      </ol>
    </details>
  )
}
export function SetupCheck({ close }: Props) {
  const [results, set] = useState<Check>()
  const [error, fail] = useState(false)
  const [busy, work] = useState<Component>()
  const [status, report] = useState<InstallStatus | null>(null)
  const [message, say] = useState('')
  const check = () => {
    set(undefined)
    fail(false)
    window.ptz
      .drivers()
      .then(set)
      .catch(() => fail(true))
  }
  useEffect(check, [])
  useEffect(() => {
    if (!busy) return
    let watching = true
    const poll = setInterval(
      () =>
        void window.ptz
          .installState()
          .then((s) => {
            if (watching) report(s)
          })
          .catch(() => {}),
      350,
    )
    return () => {
      watching = false
      clearInterval(poll)
    }
  }, [busy])
  async function install(component: Component) {
    if (busy) return
    work(component)
    say('')
    try {
      say(await window.ptz.install(component))
    } catch {
      say('Could not start setup. Check again or visit Blackmagic Support.')
    } finally {
      report(null)
      work(undefined)
      check()
    }
  }
  const item = (ok: boolean, name: string, detail: string, link?: Component) => {
    const plan = results && missing(results, link)
    return (
      <div className="component-row">
        {ok ? <CheckCircle2 color="#68dcb3" /> : <Circle color="#f4b764" />}
        <div>
          <b>{name}</b>
          <p>
            {ok ? 'Detected' : 'Missing'} · {detail}
          </p>
          {plan && (
            <p>
              {plan.title} · {sizeGB(plan)}
            </p>
          )}
        </div>
        {link && (
          <div className="setup-actions">
            {plan && (
              <button disabled={!!busy} className="primary" onClick={() => void install(link)}>
                Download &amp; install
              </button>
            )}
            <button
              disabled={!!busy}
              aria-label={name + ' support'}
              onClick={() => void window.ptz.vendor(link)}
            >
              Blackmagic <ExternalLink />
            </button>
          </div>
        )}
      </div>
    )
  }
  const phase = status?.phase
  const installing = phase === 'installing'
  return (
    <Dialog title="Setup check" close={close} locked={!!busy}>
      <p>Check this computer locally. Downloads start only after confirmation.</p>
      {results ? (
        <section>
          {item(results.sdk, 'Built-in engine and ATEM SDK', 'Included in PTZ Thief')}
          {item(results.atem, 'ATEM Switchers', 'Used for HDMI 6 focus in Studio', 'atem')}
          {results.mac && results.preview ? (
            item(results.video, 'Desktop Video', 'Used for Thunderbolt preview and snapshots', 'video')
          ) : (
            <Notice>
              Thunderbolt preview and picture checks require macOS 14 or newer on a compatible Mac.
            </Notice>
          )}
          {!results.sdk && <Notice>Reinstall PTZ Thief to restore the built-in engine and SDK.</Notice>}
        </section>
      ) : (
        <p>{error ? 'Could not check installed software.' : 'Checking…'}</p>
      )}
      {busy ? (
        <div className="setup-progress" role="status">
          <b>{busy === 'atem' ? 'ATEM Switchers' : 'Desktop Video'}</b>
          <p>
            {installing
              ? 'Finish the Blackmagic installer and close it to check again.'
              : phase === 'checking'
                ? 'Unpacking and checking the publisher…'
                : phase === 'downloading'
                  ? 'Downloading · ' + status?.percent + '%'
                  : 'Preparing the official download…'}
          </p>
          <progress max="100" value={status?.percent} />
          {!installing && <button onClick={() => void window.ptz.cancelInstall()}>Cancel setup</button>}
        </div>
      ) : (
        <>
          {message && <Notice>{message}</Notice>}
          <p>
            Detection checks local files or registration. Studio checks the device when you connect. Follow
            any system approval or restart prompts.
          </p>
          <button
            onClick={() => {
              say('')
              check()
            }}
          >
            Check again
          </button>
          <QuickSetup />
        </>
      )}
    </Dialog>
  )
}
export function Lab({ close }: Props) {
  const [delta, edit] = useState([48, 92, 550]),
    [profile, choose] = useState('Gentle'),
    [seconds, duration] = useState(''),
    [overlap, mix] = useState(true)
  const [busy, wait] = useState(false),
    [error, fail] = useState(''),
    [result, set] = useState<Awaited<ReturnType<typeof window.ptz.lab>>>()
  const [saved] = useState(() => {
    try {
      return offlineTimes.parse(JSON.parse(localStorage.getItem('ptz.offline.transitions.v1') || ''))
        .seconds
    } catch {
      return {}
    }
  })
  async function run() {
    const value = seconds.trim() ? parseTime(seconds) : null
    if (value === undefined || Math.abs(delta[0]) + Math.abs(delta[1]) > 154 || !delta.some(Boolean)) {
      fail(
        'Use a nonzero move with at most 154 combined pan and tilt counts. Enter a time in tenths from 0.1 to 120 seconds or leave it blank.',
      )
      return
    }
    fail('')
    wait(true)
    try {
      set(await window.ptz.lab({ delta, profile, overlap, seconds: value }))
    } catch {
      fail('Check the range and timing, then retry with the camera disconnected.')
    } finally {
      wait(false)
    }
  }
  const speeds = result?.curve ?? []
  return (
    <Dialog title="Recall lab" close={close}>
      <div className="kicker">Simulation only · No device connection</div>
      <p>
        Compare motion profiles using a synthetic camera. Enter changes in raw counts for a move between
        shots.
      </p>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void run()
        }}
        onChange={() => {
          set(undefined)
          fail('')
        }}
      >
        <fieldset disabled={busy} className="lab-grid">
          {['Pan', 'Tilt', 'Zoom'].map((name, i) => (
            <label key={name}>
              {name}
              <input
                required
                type="number"
                value={delta[i]}
                step={1}
                min={-[96, 100, 560][i]}
                max={[96, 100, 560][i]}
                onChange={(e) => edit(delta.map((v, j) => (j === i ? Number(e.target.value) : v)))}
              />
            </label>
          ))}
          <label>
            Profile
            <select value={profile} onChange={(e) => choose(e.target.value)}>
              {['Gentle', 'Standard', 'Brisk'].map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </label>
          <label>
            Time (s)
            <input
              type="number"
              step=".1"
              min=".1"
              max="120"
              placeholder="Auto"
              value={seconds}
              onChange={(e) => duration(e.target.value)}
            />
          </label>
          <label>
            Zoom
            <select
              value={overlap ? 'Together' : 'Separate'}
              onChange={(e) => mix(e.target.value === 'Together')}
            >
              <option>Together</option>
              <option>Separate</option>
            </select>
          </label>
        </fieldset>
        {Object.keys(saved).length > 0 && (
          <label>
            Use a saved offline time
            <select disabled={busy} value="" onChange={(e) => duration(e.target.value)}>
              <option value="">Choose a preset</option>
              {Object.entries(saved).map(([n, s]) => (
                <option value={s} key={n}>
                  Preset {n} · {s} s
                </option>
              ))}
            </select>
          </label>
        )}
        <button type="submit" className="primary" disabled={busy}>
          {busy ? 'Simulating…' : 'Run simulation'}
        </button>
      </form>
      {error && <Notice tone="bad">{error}</Notice>}
      {result && (
        <section className="lab-output" role="status">
          <b>{result.total.toFixed(1)} s including settling</b>
          <p>
            Modeled minimum {result.minimum.toFixed(1)} s{' '}
            {result.limited ? '· Requested time extended to fit this move' : ''}
          </p>
          {!!delta[2] && (
            <>
              <svg viewBox="0 0 480 66" aria-label="Simulated zoom speed over time">
                <path d="M0 63H480" stroke="currentColor" opacity=".3" />
                <polyline
                  points={speeds
                    .map((v, i) =>
                      [i * 4, 63 - (58 * Math.abs(v)) / Math.max(...speeds.map(Math.abs), 0.001)].join(','),
                    )
                    .join(' ')}
                  fill="none"
                  stroke="#65d9c8"
                  strokeWidth="2"
                />
              </svg>
              <p>Relative zoom speed over the move</p>
            </>
          )}
          {result.tests && (
            <p>
              Pan and tilt within tolerance · Tracked {result.tests.tracked.within}/
              {result.tests.tracked.count} · Fixed {result.tests.fixed.within}/{result.tests.fixed.count}
            </p>
          )}
        </section>
      )}
    </Dialog>
  )
}
