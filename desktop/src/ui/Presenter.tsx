import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowUpRight,
  ChevronsLeft,
  ChevronsRight,
  Clock3,
  FileText,
  Maximize,
  Minus,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Send,
  SlidersHorizontal,
} from 'lucide-react'
import {
  changeSpeed,
  clockState,
  duration,
  elapsed,
  freshDesk,
  lengthSec,
  nowMs,
  presenters,
  sampleScript,
  seek,
  stopped,
  words,
  type Desk,
  type Display,
} from '../core/presenter.ts'
import { Dialog, Notice } from './common.tsx'
import './presenter.css'

const storageKey = 'ptz.presenter.v1'
const channel = 'ptz.presenter.output'
function loadDesk() {
  try {
    const data = localStorage.getItem(storageKey)
    if (data) return stopped(presenters.parse(JSON.parse(data)))
  } catch {
    /* Storage failures are surfaced on the next save. */
  }
  return freshDesk()
}
// The operator owns both tracks even when another app tab is selected.
export function useDesk() {
  const [desk, set] = useState(loadDesk)
  const [saved, save] = useState(true)
  const bus = useRef<BroadcastChannel | null>(null)
  useEffect(() => {
    const bc = new BroadcastChannel(channel)
    bus.current = bc
    return () => bc.close()
  }, [])
  useEffect(() => {
    const bc = bus.current!
    const publish = () => bc.postMessage(desk)
    bc.onmessage = (e) => {
      if (e.data === 'ready') publish()
    }
    publish()
    try {
      localStorage.setItem(storageKey, JSON.stringify(stopped(desk)))
      save(true)
    } catch {
      save(false)
    }
  }, [desk])
  useEffect(() => {
    const s = desk.script
    if (!s.start) return
    const id = setTimeout(
      () => set((d) => (d.script === s ? { ...d, script: { ...s, ...seek(lengthSec(s)) } } : d)),
      Math.max(0, lengthSec(s) - elapsed(s)) * 1000,
    )
    return () => clearTimeout(id)
  }, [desk.script])
  return { desk, set, saved }
}

function useTime(run: boolean) {
  const [, tick] = useState(0)
  useEffect(() => {
    if (!run) return
    const id = setInterval(() => tick((v) => v + 1), 100)
    return () => clearInterval(id)
  }, [run])
  return nowMs()
}
const wallFormats = [false, true].map(
  (hour24) =>
    new Intl.DateTimeFormat('en-US', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: hour24 ? 'h23' : 'h12',
    }),
)
function TimeFace({ clock: t }: { clock: Desk['clock'] }) {
  const now = useTime(true)
  const wall = wallFormats[Number(t.hour24)].format(new Date())
  const face = clockState(t, now)
  const local = t.mode === 'time'
  const digits = local ? wall : face.digits
  return (
    <div className="time-face" data-tone={local ? 'normal' : face.tone}>
      <span>{local ? 'Local time' : face.label}</span>
      <strong style={{ fontSize: 'min(' + 138 / digits.length + 'cqw, 40cqh)' }}>{digits}</strong>
      <small>
        {local
          ? new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })
          : wall}
      </small>
      {t.mode === 'down' && <i style={{ width: 100 * face.fraction + '%' }} />}
    </div>
  )
}

function Reading({ script: s }: { script: Desk['script'] }) {
  const copy = useRef<HTMLDivElement>(null)
  const lines = useMemo(
    () =>
      s.text
        .trim()
        .split('\n')
        .map((line, i) => <div key={i}>{line || '\u00a0'}</div>),
    [s.text],
  )
  useLayoutEffect(() => {
    const el = copy.current!
    let id = 0,
      distance = 0
    const length = lengthSec(s)
    function paint() {
      const progress = length ? Math.min(1, elapsed(s) / length) : 0
      el.style.transform = 'translate3d(0,' + -distance * progress + 'px,0)'
      if (s.start && progress < 1) id = requestAnimationFrame(paint)
    }
    function layout() {
      cancelAnimationFrame(id)
      distance = Math.max(0, el.offsetHeight - parseFloat(getComputedStyle(el).lineHeight))
      paint()
    }
    const watcher = new ResizeObserver(layout)
    watcher.observe(el)
    layout()
    return () => {
      watcher.disconnect()
      cancelAnimationFrame(id)
    }
  }, [s])
  return (
    <div
      className="read-face"
      style={{ transform: 'scale(' + (s.mirror ? -1 : 1) + ',' + (s.flip ? -1 : 1) + ')' }}
    >
      <div className="reading-line" style={{ top: s.line + '%', height: s.size * 1.38 + 'cqw' }} />
      <div
        ref={copy}
        className="reading-copy"
        style={{ top: 'calc(' + s.line + '% - ' + s.size * 0.69 + 'cqw)', fontSize: s.size + 'cqw' }}
      >
        {lines}
      </div>
    </div>
  )
}
function Screen({ view, desk, external = false }: { view: Display; desk: Desk; external?: boolean }) {
  return (
    <div
      className={'present-screen' + (external ? ' external' : '')}
      onDoubleClick={(e) => {
        if (document.fullscreenElement) void document.exitFullscreen()
        else void e.currentTarget.requestFullscreen()
      }}
    >
      {view === 'clock' ? <TimeFace clock={desk.clock} /> : <Reading script={desk.script} />}
      {desk.cue && (
        <div
          className="present-cue"
          style={
            view === 'prompter'
              ? {
                  transform:
                    'scale(' + (desk.script.mirror ? -1 : 1) + ',' + (desk.script.flip ? -1 : 1) + ')',
                }
              : undefined
          }
        >
          {desk.cue}
        </div>
      )}
    </div>
  )
}
export function DisplayWindow({ view }: { view: Display }) {
  const [desk, set] = useState<Desk>()
  useEffect(() => {
    document.title = 'PTZ Thief · ' + (view === 'prompter' ? 'Prompter' : 'Clock') + ' display'
    document.body.classList.add('display-only')
    const bc = new BroadcastChannel(channel)
    bc.onmessage = (e) => {
      const v = presenters.safeParse(e.data)
      if (v.success) set(v.data)
    }
    bc.postMessage('ready')
    return () => bc.close()
  }, [view])
  return desk ? <Screen view={view} desk={desk} external /> : null
}

function ReadBar({
  script: s,
  update,
}: {
  script: Desk['script']
  update: (v: Partial<Desk['script']>) => void
}) {
  const now = useTime(!!s.start)
  const length = useMemo(() => lengthSec(s), [s.text, s.wpm])
  const pos = Math.min(length, elapsed(s, now))
  return (
    <div className="read-bar">
      <span>{duration(pos)}</span>
      <input
        type="range"
        aria-label="Script position"
        disabled={!length}
        min={0}
        max={length || 1}
        step="any"
        value={pos}
        onChange={(e) => update(seek(e.target.valueAsNumber, !!s.start))}
      />
      <span>{duration(Math.ceil(length))}</span>
    </div>
  )
}

type ClockOptions = { clock: Desk['clock']; update: (v: Partial<Desk['clock']>) => void }
function ClockSettings({ clock: t, update }: ClockOptions) {
  const [mins, minutes] = useState(String(Math.floor(t.limit / 60)))
  const [secs, seconds] = useState(String(t.limit % 60).padStart(2, '0'))
  useEffect(() => {
    minutes(String(Math.floor(t.limit / 60)))
    seconds(String(t.limit % 60).padStart(2, '0'))
  }, [t.limit])
  const total = Number(mins) * 60 + Number(secs)
  const valid =
    /^\d{1,4}$/.test(mins) && /^\d{1,2}$/.test(secs) && Number(secs) < 60 && total >= 1 && total <= 86400
  return (
    <section className="present-block panel">
      <h2>
        <Clock3 />
        Clock settings
      </h2>
      <div className="time-modes">
        {(
          [
            ['down', 'Countdown'],
            ['up', 'Stopwatch'],
            ['time', 'Time of day'],
          ] as const
        ).map(([mode, title]) => (
          <button
            key={mode}
            aria-pressed={t.mode === mode}
            onClick={() => {
              if (t.mode !== mode) update({ mode, ...seek(0) })
            }}
          >
            {title}
          </button>
        ))}
      </div>
      {t.mode === 'down' && (
        <>
          <form
            className="time-inputs"
            onSubmit={(e) => {
              e.preventDefault()
              if (valid) update({ limit: total, ...seek(0) })
            }}
          >
            <label>
              Minutes
              <input
                inputMode="numeric"
                maxLength={4}
                value={mins}
                onChange={(e) => minutes(e.target.value)}
              />
            </label>
            <label>
              Seconds
              <input
                inputMode="numeric"
                maxLength={2}
                value={secs}
                onChange={(e) => seconds(e.target.value)}
              />
            </label>
            <button type="submit" disabled={!valid || total === t.limit}>
              Set time
            </button>
          </form>
          {!valid && <small>Use 1 second to 24 hours. Seconds must be below 60.</small>}
          <div className="time-quick">
            {[1, 5, 10, 15, 30, 60].map((n) => (
              <button key={n} onClick={() => update({ limit: n * 60, ...seek(0) })}>
                {n}m
              </button>
            ))}
          </div>
          <small>
            Setting a duration resets the clock. The last 30 seconds turn amber. Overtime appears in red.
          </small>
        </>
      )}
      <label className="present-check">
        <input
          type="checkbox"
          checked={t.hour24}
          onChange={(e) => update({ hour24: e.target.checked })}
        />
        24-hour time
      </label>
    </section>
  )
}

function Cues({ value, send }: { value: string; send: (v: string) => void }) {
  const [draft, edit] = useState('')
  return (
    <section className="present-block panel cue-block">
      <div className="row">
        <h2>
          <Send />
          Presenter cue
        </h2>
        <button className="bare" disabled={!value} onClick={() => send('')}>
          Clear cue
        </button>
      </div>
      <div className="cue-list">
        {['Stand by', '30 seconds', 'Wrap up', 'Look at camera'].map((text) => (
          <button key={text} aria-pressed={text === value} onClick={() => send(text)}>
            {text}
          </button>
        ))}
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (draft.trim()) {
            send(draft.trim())
            edit('')
          }
        }}
      >
        <input
          maxLength={48}
          value={draft}
          aria-label="Custom cue"
          placeholder="Message for both displays"
          onChange={(e) => edit(e.target.value)}
        />
        <button type="submit" disabled={!draft.trim()}>
          Send cue
        </button>
      </form>
    </section>
  )
}
export function Presenter({ view, store }: { view: Display; store: ReturnType<typeof useDesk> }) {
  const { desk, set, saved } = store
  const { script: s, clock: t } = desk
  const reading = view === 'prompter'
  const running = !!(reading ? s.start : t.start)
  const [error, fail] = useState(''),
    [incoming, replace] = useState<string>()
  const file = useRef<HTMLInputElement>(null)
  const screen = useRef<HTMLDivElement>(null)
  const update = (v: Partial<Desk['script']>) => set((d) => ({ ...d, script: { ...d.script, ...v } }))
  const clock = (v: Partial<Desk['clock']>) => set((d) => ({ ...d, clock: { ...d.clock, ...v } }))
  const edit = (text: string) => {
    update({ text, ...seek(0) })
    replace(undefined)
  }
  const speed = (delta: number) => update(changeSpeed(s, s.wpm + delta))
  function play() {
    if (reading) {
      if (!lengthSec(s)) return
      const time = elapsed(s)
      update(seek(time >= lengthSec(s) ? 0 : time, !s.start))
    } else if (t.mode !== 'time') clock(seek(elapsed(t), !t.start))
  }
  function step(forward: boolean) {
    const el = screen.current?.querySelector<HTMLElement>('.reading-copy')
    const total = lengthSec(s)
    if (!el || !total) return
    const distance = el.offsetHeight - parseFloat(getComputedStyle(el).lineHeight)
    if (distance <= 0) return
    const ratio = elapsed(s) / total
    const stops = Array.from(el.children)
      .filter((v) => v.textContent?.trim())
      .map((v) => (v as HTMLElement).offsetTop / distance)
    const target = forward
      ? stops.find((v) => v > ratio + 0.001)
      : stops.reverse().find((v) => v < ratio - 0.01)
    update(seek(Math.min(1, target ?? (forward ? 1 : 0)) * total, !!s.start))
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (
        e.altKey ||
        e.metaKey ||
        e.ctrlKey ||
        document.querySelector('dialog[open]') ||
        (e.target as HTMLElement)?.closest('input, textarea, select, [contenteditable]')
      )
        return
      if (e.key === ' ') {
        if ((e.target as HTMLElement)?.closest('button')) return
        if (!e.repeat) play()
      } else if (reading && ['ArrowUp', 'ArrowDown'].includes(e.key)) speed(e.key === 'ArrowUp' ? 5 : -5)
      else if (reading && ['ArrowLeft', 'ArrowRight'].includes(e.key)) step(e.key === 'ArrowRight')
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })
  const title = reading ? 'Teleprompter' : 'Studio clock'
  const timed = reading || t.mode !== 'time'
  return (
    <main className="presenter">
      <div className="pagehead">
        <div className="actions">
          <h1>{title}</h1>
          <span className="kicker">
            <i className={running || !timed ? 'rolling' : ''} />
            {!timed ? 'Local time' : running ? (reading ? 'Rolling' : 'Running') : 'Paused'}
          </span>
        </div>
        <button
          className="primary"
          onClick={async () => {
            fail('')
            try {
              await window.ptz.display(view)
            } catch {
              fail('Could not open this display. Close any active control session first.')
            }
          }}
        >
          Open display <ArrowUpRight />
        </button>
      </div>
      {!saved && (
        <Notice tone="bad">
          Changes could not be saved on this computer. Save a text copy before closing.
        </Notice>
      )}
      {error && <Notice tone="bad">{error}</Notice>}
      <div className="present-grid">
        <div className="present-left">
          <section className="present-stage panel">
            <div ref={screen}>
              <Screen view={view} desk={desk} />
            </div>
            <div className="present-transport">
              {reading && <ReadBar script={s} update={update} />}
              <div className="row">
                {timed ? (
                  <div className="actions">
                    <button
                      className="icon"
                      aria-label={reading ? 'Restart script' : 'Reset clock'}
                      title="Reset"
                      onClick={() => (reading ? update(seek(0)) : clock(seek(0)))}
                    >
                      <RotateCcw />
                    </button>
                    {reading && (
                      <button
                        className="icon"
                        aria-label="Previous paragraph"
                        disabled={!words(s.text)}
                        onClick={() => step(false)}
                      >
                        <ChevronsLeft />
                      </button>
                    )}
                    <button className="primary roll" disabled={reading && !words(s.text)} onClick={play}>
                      {running ? <Pause /> : <Play />}
                      {running ? 'Pause' : reading ? 'Play' : 'Start'}
                    </button>
                    {reading ? (
                      <button
                        className="icon"
                        aria-label="Next paragraph"
                        disabled={!words(s.text)}
                        onClick={() => step(true)}
                      >
                        <ChevronsRight />
                      </button>
                    ) : (
                      t.mode === 'down' && (
                        <button
                          disabled={t.limit >= 86400}
                          onClick={() => clock({ limit: Math.min(86400, t.limit + 60) })}
                        >
                          +1 min
                        </button>
                      )
                    )}
                  </div>
                ) : (
                  <span className="mono">Computer time</span>
                )}
                {reading && (
                  <div className="actions pace">
                    <button
                      className="icon"
                      aria-label="Slower"
                      disabled={s.wpm <= 40}
                      onClick={() => speed(-5)}
                    >
                      <Minus />
                    </button>
                    <span className="mono">{s.wpm} wpm</span>
                    <button
                      className="icon"
                      aria-label="Faster"
                      disabled={s.wpm >= 300}
                      onClick={() => speed(5)}
                    >
                      <Plus />
                    </button>
                  </div>
                )}
                <button
                  className="icon bare"
                  aria-label="Full screen preview"
                  title="Full screen preview"
                  onClick={() => void screen.current?.firstElementChild?.requestFullscreen()}
                >
                  <Maximize />
                </button>
              </div>
            </div>
          </section>
          <small>
            Move the display window to a second screen. Press <kbd>F</kbd> for full screen or{' '}
            <kbd>Esc</kbd> to exit.
          </small>
          {reading && <Cues value={desk.cue} send={(cue) => set((d) => ({ ...d, cue }))} />}
        </div>
        <aside className="present-right">
          {reading ? (
            <>
              <section className="present-block panel">
                <div className="row">
                  <h2>
                    <FileText />
                    Script
                  </h2>
                  <div className="actions">
                    <input
                      hidden
                      ref={file}
                      type="file"
                      accept=".txt,text/plain"
                      onChange={async (e) => {
                        const f = e.target.files?.[0]
                        e.target.value = ''
                        if (!f) return
                        try {
                          if (f.size > 240000) throw Error()
                          const value = (await f.text()).replace(/\r\n?/g, '\n')
                          if (value.length > 60000 || value.includes('\0') || !value.trim())
                            throw Error()
                          fail('')
                          if (s.text.trim() && s.text !== sampleScript) replace(value)
                          else edit(value)
                        } catch {
                          fail('Choose a plain text file with 1 to 60,000 characters.')
                        }
                      }}
                    />
                    <button className="bare" onClick={() => file.current?.click()}>
                      Import .txt
                    </button>
                    <button
                      className="bare"
                      disabled={!s.text}
                      onClick={async () => {
                        try {
                          fail('')
                          await window.ptz.saveText(s.text)
                        } catch {
                          fail('Could not save the script. Choose a writable .txt file.')
                        }
                      }}
                    >
                      Save .txt
                    </button>
                  </div>
                </div>
                <textarea
                  aria-label="Script"
                  value={s.text}
                  placeholder="Paste your script here…"
                  maxLength={60000}
                  onChange={(e) => edit(e.target.value)}
                />
                <div className="row">
                  <small>
                    {words(s.text)} words · {duration(Math.ceil(lengthSec(s)))} est.
                  </small>
                  {s.text === sampleScript ? (
                    <button className="bare" onClick={() => edit('')}>
                      Clear sample
                    </button>
                  ) : (
                    <small>{saved ? 'Saved locally' : 'Unsaved'}</small>
                  )}
                </div>
              </section>
              <section className="present-block panel">
                <h2>
                  <SlidersHorizontal />
                  Reading settings
                </h2>
                <label className="read-setting">
                  <span className="row">
                    Text size<output>{Math.round(s.size * 20)}%</output>
                  </span>
                  <input
                    aria-label="Text size"
                    type="range"
                    min={3}
                    max={10}
                    step={0.25}
                    value={s.size}
                    onChange={(e) => update({ size: e.target.valueAsNumber })}
                  />
                </label>
                <label className="read-setting">
                  <span className="row">
                    Reading line<output>{s.line}%</output>
                  </span>
                  <input
                    aria-label="Reading line"
                    type="range"
                    min={15}
                    max={65}
                    value={s.line}
                    onChange={(e) => update({ line: e.target.valueAsNumber })}
                  />
                </label>
                <label className="present-check">
                  <input
                    type="checkbox"
                    checked={s.mirror}
                    onChange={(e) => update({ mirror: e.target.checked })}
                  />
                  Mirror text for glass
                </label>
                <label className="present-check">
                  <input
                    type="checkbox"
                    checked={s.flip}
                    onChange={(e) => update({ flip: e.target.checked })}
                  />
                  Flip vertically
                </label>
              </section>
            </>
          ) : (
            <>
              <ClockSettings clock={t} update={clock} />
              <Cues value={desk.cue} send={(cue) => set((d) => ({ ...d, cue }))} />
            </>
          )}
        </aside>
      </div>
      {incoming !== undefined && (
        <Dialog title="Replace current script?" close={() => replace(undefined)}>
          <p>Importing this text resets playback and replaces the saved script on this computer.</p>
          <div className="actions">
            <button onClick={() => replace(undefined)}>Cancel</button>
            <button className="primary" onClick={() => edit(incoming)}>
              Replace script
            </button>
          </div>
        </Dialog>
      )}
    </main>
  )
}
