import { shift, elapsed, resultText } from '../core/shift.ts'
import { useEffect, useRef, useState } from 'react'
import { Download, Pause, Play } from 'lucide-react'
import type { DeskState } from '../core/multi.ts'
import type { Frame } from './feed.ts'

type Line = { id: number; at: string; topic: string; detail: string; issue: boolean }
const lines: Line[] = []
let serial = 0
// Keep the journal independent of preview frames and the command queue.
// Only named fields are sampled. Never serialize a snapshot or raw request.
function clean(value: string) {
  return value
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ')
    .replace(/(?:https?|wss?):\/\/\S+/gi, '[url]')
    .replace(/(?:\/Users\/|\/home\/|[A-Za-z]:\\)[^\n]*/gi, '[local path]')
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '[address]')
    .replace(/\b(?:bearer|password|token|secret|authorization|api[-_ ]?key)\b.*/gi, '[private]')
    .replace(/[a-zA-Z0-9_-]{32,}/g, '[id]')
    .trim()
    .slice(0, 360)
}
export function record(topic: string, detail: string, issue = false) {
  const text = clean(detail)
  if (!text) return
  lines.unshift({
    id: ++serial,
    at: new Date().toISOString(),
    topic: clean(topic).slice(0, 32),
    detail: text,
    issue,
  })
  if (lines.length > 1000) lines.pop()
}
const warn =
  /fail|discontinu|reject|refus|lost|reset required|unavailable|error|stale|outside|abort|timeout|did not|too far|cannot|denied|interrupted|missing|fault|stopped unexpectedly|delayed/i
export function useJournal(feed: Frame, desk: DeskState | null | undefined, error: string, mode: string) {
  const prev = useRef(new Map<string, string>()),
    last = useRef(0)
  useEffect(() => {
    if (error) record('Connect', error, true)
  }, [error])
  useEffect(() => {
    if (mode === 'Built-in bridge' || mode === 'Joined bridge') shift.observe(feed.status, performance.now())
    else shift.disconnect()
    const seen = prev.current
    function change(key: string, value?: string | null, issue?: boolean, topic = key) {
      if (seen.get(key) === (value || '')) return
      seen.set(key, value || '')
      if (value) record(topic, value, issue ?? warn.test(value))
    }
    const source =
      mode +
      (mode === 'Multi-rig' ? (desk?.demo ? ' · rehearsal' : '') : feed.source === 'demo' ? ' · demo' : '')
    if (source !== seen.get('Session')) {
      seen.clear()
      change('Session', source)
      last.current = 0
    }
    if (mode === 'Multi-rig') {
      change('Desk', desk?.message)
      change('Desk alert', desk?.warning, true)
      desk?.rigs.forEach((r, i) => {
        const label = 'Rig ' + (i + 1)
        change(
          label,
          [
            r.connected ? 'Connected' : 'Offline',
            r.armed ? 'armed' : 'off',
            r.sony ? 'Sony ready' : 'no Sony',
            r.focusStatus,
            r.zoomIssue,
          ]
            .filter(Boolean)
            .join(' · '),
          !r.connected || !!r.zoomIssue,
        )
      })
      return
    }
    const s = feed.status
    if (!s) {
      change('Bridge', feed.lostArmed ? 'Contact lost · last confirmed state armed' : feed.error, true)
      return
    }
    change('Bridge', s.mode + ' · ' + (s.armed ? 'Armed' : 'Controls off'))
    change('Status', s.reason)
    const r = s.session,
      p = s.presets,
      a = s.sony.activity
    change(
      'RavenEye',
      r ? (r.established ? 'Connected' : 'Waiting for session') : null,
      !!r && !r.established,
    )
    change(
      'Sony',
      s.sony.slot +
        ' · ' +
        (a?.virtual_tally == null ? 'selection unknown' : a.virtual_tally ? 'selected' : 'away') +
        (a?.relay_state ? ' · ' + a.relay_state : ''),
    )
    change(
      'ATEM',
      s.atem_input != null
        ? 'Input ' + s.atem_input + ' · focus ' + (s.channels.focus.available ? 'ready' : 'unavailable')
        : null,
    )
    change('Preview', s.pictures?.reason)
    change('Preset', p?.last_event)
    const rec = p?.last_recall
    change(
      'Recall',
      rec
        ? '#' +
            rec.id +
            ' · Preset ' +
            rec.number +
            ' · ' +
            (rec.origin && rec.target ? rec.origin.join('/') + ' → ' + rec.target.join('/') + ' · ' : '') +
            resultText(rec)
        : null,
      !!rec?.error,
    )
    change('Tracking', p?.moving_to ? 'Preset ' + p.moving_to + ' · ' + (p.phase || 'moving') : null)
    const counts = r?.counts
    change('Transport', counts?.send_errors ? 'Send errors ' + counts.send_errors : null, true)
    change('Recovery', counts?.tx_gap_cleared ? 'Recovered gaps ' + counts.tx_gap_cleared : null)
    change('VISCA', a?.malformed ? 'Malformed ' + a.malformed : null, true)
    const unknown = a?.last_unsupported
    change(
      'Sony inquiry',
      a?.unsupported
        ? 'Unsupported payload ' + (unknown && /^[0-9a-f]{2,48}$/i.test(unknown) ? unknown : 'received')
        : null,
      true,
    )
    if (Date.now() - last.current >= (p?.moving_to ? 1000 : 10000)) {
      last.current = Date.now()
      const data = [
        'Bridge ' + (feed.ms == null ? '—' : Math.round(feed.ms) + ' ms'),
        r?.traffic_age_ms != null ? 'RX age ' + Math.round(r.traffic_age_ms) + ' ms' : '',
        r?.axis_report_raw ? 'Axes ' + r.axis_report_raw.join('/') : '',
        r?.zoom_raw != null ? 'Zoom ' + r.zoom_raw : '',
        a ? 'VISCA ' + a.valid_envelopes + ' · unsupported ' + a.unsupported : '',
      ].filter(Boolean)
      record('Sample', data.join(' · '))
    }
  }, [feed, desk, mode])
}
export function Journal() {
  const [rows, show] = useState(() => lines.slice()),
    [paused, pause] = useState(false),
    [only, filter] = useState(false),
    [message, say] = useState(''),
    [saving, save] = useState(false)
  useEffect(() => {
    if (paused) return
    const refresh = () => show((old) => (old[0]?.id === lines[0]?.id ? old : lines.slice()))
    refresh()
    const timer = setInterval(refresh, 450)
    return () => clearInterval(timer)
  }, [paused])
  async function download() {
    save(true)
    const snapshot = lines.slice().reverse()
    const body =
      [
        ...shift.lines().map(clean),
        '',
        'UTC time | Level | Source | Event',
        'Preset readings are raw pan/tilt/roll/zoom counts.',
        ...snapshot.map((r) => [r.at, r.issue ? 'WARN' : 'INFO', r.topic, r.detail].join(' | ')),
      ].join('\n') + '\n'
    try {
      say((await window.ptz.saveLog(body)) ? 'Exported ' + snapshot.length + ' events' : 'Export canceled')
    } catch {
      say('Export failed. Choose a writable text file.')
    } finally {
      save(false)
    }
  }
  const visible = only ? rows.filter((r) => r.issue) : rows
  return (
    <section className="panel live-journal" aria-label="Diagnostics journal">
      <div className="shift-summary">
        <strong>Hardware watch</strong>
        <span>
          Observed <b>{elapsed(shift.observed)}</b>
        </span>
        <span>
          Armed <b>{elapsed(shift.armed)}</b>
        </span>
        <span>
          Longest run <b>{elapsed(shift.longest)}</b>
        </span>
        <span>
          Gaps <b>{shift.breaks}</b>
        </span>
        <span>
          Reached <b>{shift.reached}</b>
        </span>
        <span>
          Stopped or refused <b>{shift.failed}</b>
        </span>
        <small>
          {clean(shift.lastResult) ||
            'Single-rig Studio · live RavenEye samples only · includes time across pages until quit'}
        </small>
      </div>
      <header>
        <h2>Live log</h2>
        <span role="status">
          {message || (paused ? 'View paused · still logging' : 'Latest first · UTC')}
        </span>
        <button aria-pressed={only} onClick={() => filter(!only)}>
          Issues only
        </button>
        <button onClick={() => pause(!paused)}>
          {paused ? <Play /> : <Pause />}
          {paused ? 'Resume' : 'Pause view'}
        </button>
        <button disabled={saving || !rows.length} onClick={download}>
          <Download />
          Export log
        </button>
      </header>
      <div className="journal-list" tabIndex={0} aria-label="Recent events">
        {visible.length ? (
          visible.slice(0, 100).map((r) => (
            <div key={r.id} data-issue={r.issue}>
              <time dateTime={r.at}>{r.at.slice(11, 23)}</time>
              <b>
                {r.issue ? '! ' : ''}
                {r.topic}
              </b>
              <span>{r.detail}</span>
            </div>
          ))
        ) : (
          <p>{only ? 'No issues logged.' : 'Waiting for events…'}</p>
        )}
      </div>
      <small>
        Showing up to 100 events. Export saves the last 1,000 from this app session, including filtered
        events. No video or snapshots.
      </small>
    </section>
  )
}
