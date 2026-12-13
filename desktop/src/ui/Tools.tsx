import { useEffect, useState } from 'react'
import { CheckCircle2, Circle, ExternalLink } from 'lucide-react'
import { Dialog, Notice } from './common.tsx'
import { offlineTimes, parseTime } from '../core/transitions.ts'

type Props = { close: () => void }
export function SetupCheck({ close }: Props) {
  const [results, set] = useState<Awaited<ReturnType<typeof window.ptz.drivers>>>()
  const [error, fail] = useState(false)
  const check = () => {
    set(undefined)
    fail(false)
    window.ptz
      .drivers()
      .then(set)
      .catch(() => fail(true))
  }
  useEffect(check, [])
  const item = (ok: boolean, name: string, detail: string, link?: 'atem' | 'video') => (
    <div className="component-row">
      {ok ? <CheckCircle2 color="#68dcb3" /> : <Circle color="#f4b764" />}
      <div>
        <b>{name}</b>
        <p>
          {ok ? 'Detected' : 'Missing'} · {detail}
        </p>
      </div>
      {link && (
        <button onClick={() => void window.ptz.vendor(link)}>
          Blackmagic <ExternalLink />
        </button>
      )}
    </div>
  )
  return (
    <Dialog title="Setup check" close={close}>
      <p>Check this computer without contacting a camera or changing the network.</p>
      {results ? (
        <>
          {item(results.sdk, 'Built-in engine and ATEM SDK', 'Included in PTZ Thief')}
          {item(results.atem, 'ATEM Switchers', 'Required for HDMI 6 focus in Studio', 'atem')}
          {results.mac && results.preview ? (
            item(results.video, 'Desktop Video', 'Required for Thunderbolt preview and snapshots', 'video')
          ) : (
            <Notice>
              Thunderbolt preview and picture checks require macOS 14 or newer on a compatible Mac.
            </Notice>
          )}
          <p>
            Use the Blackmagic links for the vendor installers. Follow any system approval or restart
            prompts, then check again. Detection checks local files or registration only. Studio checks the
            device on connection.
          </p>
        </>
      ) : (
        <p>{error ? 'Could not check installed software.' : 'Checking…'}</p>
      )}
      <button onClick={check}>Check again</button>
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
