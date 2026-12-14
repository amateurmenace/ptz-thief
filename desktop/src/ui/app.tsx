import { useState, useEffect, useCallback, useRef } from 'react'
import { useJournal } from './Journal.tsx'
import { createRoot } from 'react-dom/client'
import {
  SlidersHorizontal,
  BookOpen,
  Radio,
  PanelsTopLeft,
  Layers3,
  Info,
  CircleStop,
  Joystick,
  Aperture,
  AudioLines,
  ChevronDown,
  Play,
} from 'lucide-react'
import { emptyLibrary, type Library } from '../core/profile.ts'
import type { Source } from '../core/status.ts'
import { Multi } from './Multi.tsx'
import { About, Suite, DeskDetails } from './Workspace.tsx'
import type { DeskState } from '../core/multi.ts'
import { useFeed, type Frame } from './feed.ts'
import { Footer } from './Telemetry.tsx'
import { Studio } from './Studio.tsx'
import { Presenter, DisplayWindow, useDesk } from './Presenter.tsx'
import { Control } from './Control.tsx'
import { Setup } from './Setup.tsx'
import { Diagnostics } from './Diagnostics.tsx'
import { Lens } from './Lens.tsx'
import { Dialog, Dot, Notice } from './common.tsx'
import './app.css'
import './workspace.css'
const tabs = {
  Control: Joystick,
  'Multi-rig': Layers3,
  'Tool Suite': PanelsTopLeft,
  'Rig setup': SlidersHorizontal,
  'Lens marks': Aperture,
  Diagnostics: AudioLines,
  About: Info,
}
type Tab = keyof typeof tabs | 'Clock' | 'Prompter'
const blank: Frame = {
  status: null,
  ms: null,
  source: 'bridge',
  error: null,
  lostArmed: false,
  history: [],
  at: 0,
}
function App({ version, preview }: { version: string; preview: boolean }) {
  const desk = useDesk()
  const [source, setSource] = useState<Source>(preview ? 'demo' : 'bridge')
  const [single, lock] = useState(false)
  const [multi, lockMulti] = useState(false)
  const [row, publishMulti] = useState<DeskState>()
  const [current, publish] = useState<Frame>(blank)
  const [response, editResponse] = useState(0)
  const locked = single || multi
  const [studio, link] = useState(false)
  const attaching = useRef(false)
  const [internal, setInternal] = useState(false)
  const [sessionNumber, bumpSession] = useState(0)
  async function attach(restart = false) {
    if (
      attaching.current ||
      (locked && !restart) ||
      edited ||
      (restart && (!studio || !internal || !!current.status))
    )
      return
    attaching.current = true
    try {
      if (restart) {
        const closed = await window.ptz.detach()
        link(false)
        lock(false)
        publish(blank)
        if (closed.error) {
          say(closed.error)
          return
        }
        bumpSession((n) => n + 1)
      }
      const result = await window.ptz.integrate()
      if (result && result !== 'joined') {
        say(result)
        return
      }
      setInternal(result !== 'joined')
      say('')
      lock(true)
      link(true)
      window.scrollTo(0, 0)
    } catch {
      say('Finish editing or disconnect the built-in engine before connecting.')
    } finally {
      attaching.current = false
    }
  }
  const [checkBridge, checking] = useState(false)
  const [lib, store] = useState<Library>(emptyLibrary),
    [ready, loaded] = useState(false),
    [broken, fail] = useState(false)
  const [page, change] = useState<Tab>(preview ? 'Diagnostics' : 'Control'),
    [edited, edit] = useState(false),
    [next, request] = useState<Tab | null>(null)
  const local = page === 'Control'
  const presenting = page === 'Prompter' || page === 'Clock'
  const remote = useFeed(
    local ? 'bridge' : source,
    locked ||
      presenting ||
      page === 'Tool Suite' ||
      page === 'About' ||
      page === 'Multi-rig' ||
      (local && !checkBridge),
  )
  const feed = single ? current : remote
  useEffect(() => {
    if (!single) {
      publish(blank)
      editResponse(0)
    }
  }, [single])
  const here = multi ? 'Multi-rig' : 'Control'
  const away = locked && page !== here
  const armed = multi ? row?.rigs.some((r) => r.armed) : feed.status?.armed
  const [popup, open] = useState<'guide' | 'source' | null>(null),
    [busy, block] = useState(false),
    [note, show] = useState(''),
    [error, say] = useState('')
  useJournal(
    feed,
    multi ? row : null,
    error,
    single
      ? studio
        ? internal
          ? 'Built-in bridge'
          : 'Joined bridge'
        : 'Test session'
      : multi
        ? 'Multi-rig'
        : 'Idle',
  )
  useEffect(() => {
    window.ptz
      .read()
      .then(store)
      .catch(() => fail(true))
      .finally(() => loaded(true))
  }, [])
  useEffect(() => {
    if (note) {
      const id = setTimeout(() => show(''), 3500)
      return () => clearTimeout(id)
    }
  }, [note])
  const dirty = useCallback((v: boolean) => {
    edit(v)
    window.ptz.dirty(v)
  }, [])
  function go(tab: Tab) {
    if (page === tab || busy || attaching.current) return
    show('')
    if (edited) request(tab)
    else {
      change(tab)
      say('')
      window.scrollTo(0, 0)
    }
  }
  async function commit(lib: Library, message: string) {
    if (busy || broken || !ready || locked) return false
    block(true)
    try {
      await window.ptz.save(lib)
      store(lib)
      show(message)
      say('')
      dirty(false)
      return true
    } catch {
      say('Could not save. Check free space and write access, then try again.')
      return false
    } finally {
      block(false)
    }
  }
  const rig = lib.rigs.find((r) => r.id === lib.selected)
  const props = { rig, lib, feed, commit, dirty, busy: busy || broken || locked }
  const demo = () => setSource('demo')
  return (
    <>
      <header className="top">
        <div className="brand">
          <img src="ptz-thief.svg" alt="PTZ Thief" width="152" height="35" />
        </div>
        <nav>
          {Object.entries(tabs).map(([tab, Icon]) => (
            <button
              key={tab}
              aria-current={(presenting ? 'Tool Suite' : page) === tab ? 'page' : undefined}
              onClick={() => go(tab as Tab)}
            >
              <Icon />
              {tab}
              {edited && page === tab ? ' *' : ''}
            </button>
          ))}
        </nav>
        <div className="actions">
          {away ? (
            <button
              className="stop quick-stop"
              onClick={() =>
                window.ptz.stopSession().catch(() => say('Stop unconfirmed. Check the rig immediately.'))
              }
            >
              <CircleStop /> {multi ? 'Stop all' : 'Stop & disarm'}
            </button>
          ) : locked ? (
            <button className="source" onClick={() => go('Diagnostics')}>
              <Dot on={multi ? !!row : !!current.status} />
              {multi ? 'Desk' : studio ? (internal ? 'Built-in bridge' : 'Joined bridge') : 'Built-in engine'}
            </button>
          ) : page === 'Diagnostics' ? (
            <button className={'source ' + (source === 'demo' ? 'demo' : '')} onClick={() => open('source')}>
              {source === 'demo' ? (
                <>
                  <Play /> Demo
                </>
              ) : (
                <>
                  <Dot on={!!feed.status} />
                  {feed.status ? 'Local bridge' : 'Offline'}
                </>
              )}
              <ChevronDown />
            </button>
          ) : (
            <button className="source" onClick={() => go('Diagnostics')}>
              <Radio /> View status
            </button>
          )}
          <button
            className="icon guide"
            title="Operator guide"
            aria-label="Operator guide"
            onClick={() => open('guide')}
          >
            <BookOpen />
          </button>
        </div>
      </header>
      {away && (
        <div className="operator-strip">
          <button className="bare" onClick={() => go(here)}>
            <Dot on={multi ? !!row : !!feed.status} />
            {multi ? 'Multi-rig' : studio ? 'Studio' : 'Test session'} ·{' '}
            {!(multi ? row : feed.status)
              ? 'Signal unavailable · check rig'
              : armed
                ? 'Armed'
                : 'Controls off'}{' '}
            · Return to {here}
          </button>
          <span>{multi ? row?.message : feed.status?.reason}</span>
        </div>
      )}
      {broken && (
        <Notice tone="bad">
          Could not read saved rigs. Your file is preserved. Ask your technician to check the saved rig files
          in the PTZ Thief data folder. Saving is disabled.
        </Notice>
      )}
      {error && (!local || studio) && <Notice tone="bad">{error}</Notice>}
      {!locked && feed.lostArmed && (
        <Notice tone="bad">
          Bridge signal lost while armed. Release the controls and check the rig in person. Stop from the
          bridge.
        </Notice>
      )}
      {!locked && source !== 'demo' && feed.status?.armed && (
        <Notice tone="bad">Bridge armed · Use the separate bridge controls to stop.</Notice>
      )}
      {(local || single) && !multi && (
        <div hidden={!local} className="session-page">
          {studio ? (
            <Studio
              key={sessionNumber}
              retry={() => attach(true)}
              internal={internal}
              visible={local && !popup}
              publish={publish}
              diagnose={() => go('Diagnostics')}
              lens={() => go('Lens marks')}
              response={response}
              leave={(error) => {
                link(false)
                lock(false)
                say(error || '')
              }}
            />
          ) : (
            <Control
              editor={{ lib, rig, commit, dirty, busy: busy || broken }}
              issue={error}
              clearIssue={() => say('')}
              ready={ready && !broken}
              attach={attach}
              checking={checking}
              rig={rig}
              lock={lock}
              feed={feed}
              setup={() => go('Rig setup')}
              publish={publish}
            />
          )}
        </div>
      )}
      {(page === 'Multi-rig' || multi) && !single && ready && (
        <div hidden={page !== 'Multi-rig'} className="session-page">
          <Multi rigs={lib.rigs} lock={lockMulti} publish={publishMulti} setup={() => go('Rig setup')} />
        </div>
      )}
      {((page === 'Multi-rig' && single) || (local && multi)) && (
        <main>
          <section className="panel exclusive">
            <h1>{multi ? 'Multi-rig is running' : 'Single rig is running'}</h1>
            <p>
              Use the current session to operate the camera. Disconnect there before switching modes so only
              one bridge controls each rig.
            </p>
            <button className="primary" onClick={() => go(here)}>
              Return to {here}
            </button>
          </section>
        </main>
      )}
      {page === 'Tool Suite' && <Suite choose={go} locked={locked} />}
      {presenting && <Presenter key={page} store={desk} view={page === 'Prompter' ? 'prompter' : 'clock'} />}
      {page === 'About' && <About version={version} />}
      {page === 'Diagnostics' &&
        (multi && row ? (
          <DeskDetails state={row} rigs={lib.rigs} back={() => go('Multi-rig')} />
        ) : (
          <Diagnostics
            feed={feed}
            demo={demo}
            locked={locked}
            rigSetup={() => go('Rig setup')}
            lens={() => go('Lens marks')}
            back={() => go('Control')}
            response={
              studio && feed.status?.sony_control
                ? () => {
                    editResponse((v) => v + 1)
                    go('Control')
                  }
                : undefined
            }
          />
        ))}
      {ready && (page === 'Rig setup' || page === 'Lens marks') && (
        <>
          {locked && (
            <Notice>
              Viewing the active configuration. Disconnect before editing routes, profiles or lens limits.
            </Notice>
          )}
          <fieldset className="settings-scope" disabled={locked}>
            {page === 'Rig setup' ? <Setup {...props} /> : <Lens {...props} setup={() => go('Rig setup')} />}
          </fieldset>
        </>
      )}
      {presenting ? (
        <footer>
          <button className="bare" onClick={() => go('Tool Suite')}>
            ← Tool Suite
          </button>
          <span>{page === 'Prompter' ? 'Space · Play or pause' : 'Space · Start or pause'}</span>
          <span>Displays stay open across tabs</span>
        </footer>
      ) : local && !studio && !multi ? (
        <footer>
          <span>
            <Joystick /> Built-in engine
          </span>
          <span>{locked ? 'Session active' : 'No session'}</span>
          <span>Escape · Stop</span>
        </footer>
      ) : !locked && ['Diagnostics', 'Rig setup', 'Lens marks'].includes(page) ? (
        <Footer feed={feed} go={() => go('Diagnostics')} />
      ) : null}
      {note && (
        <div className="toast" role="status">
          {note}
        </div>
      )}
      {next && (
        <Dialog title="Discard unsaved edits?" close={() => request(null)}>
          <p>Save changes before leaving to keep them on this computer.</p>
          <div className="actions">
            <button onClick={() => request(null)}>Keep editing</button>
            <button
              className="primary"
              onClick={() => {
                dirty(false)
                change(next)
                request(null)
                window.scrollTo(0, 0)
              }}
            >
              Discard edits
            </button>
          </div>
        </Dialog>
      )}
      {popup === 'source' && (
        <Dialog title="Diagnostics source" close={() => open(null)}>
          <button
            className="choice"
            onClick={() => {
              setSource('bridge')
              open(null)
            }}
          >
            <Radio />
            <div>
              Local bridge<p>Read status from 127.0.0.1 on port 8765.</p>
            </div>
          </button>
          <button
            className="choice"
            onClick={() => {
              demo()
              open(null)
            }}
          >
            <Play />
            <div>
              Demo<p>Explore generated signals without a bridge.</p>
            </div>
          </button>
          <p>External bridge sessions stay active when PTZ Thief closes.</p>
        </Dialog>
      )}
      {popup === 'guide' && (
        <Dialog title="Operator guide" close={() => open(null)}>
          <h3>Start offline</h3>
          <p>
            Choose Guided setup for a walkthrough. Use Rehearsal to practice offline. Save a rig name, lens
            and RavenEye path in Rig setup. Sony and ATEM entries are optional. Saving changes no device
            settings.
          </p>
          <h3>Prompter and Clock</h3>
          <p>
            Open Tool Suite. Choose Prompter to paste or import a script. Edits reset playback. Clock offers a
            countdown, stopwatch and local time. Each tool has an independent display window. Cues appear on
            both until cleared. Scripts and settings stay on this computer. Closing the app closes both
            displays and resets playback.
          </p>
          <h3>Connect your rig</h3>
          <p>
            Use Control → Guided setup once. Close Ronin, then click Connect. PTZ Thief joins the matching
            bridge or opens the built-in bridge disarmed. Only one operator can arm. Check the Connections
            panel and verify the picture. Use the source menu for ATEM Thunderbolt or Webcam / ATEM USB.
          </p>
          <h3>Frame and recall</h3>
          <p>
            Select 01-05. When 5 is yellow, center the joystick and check clearance. Arm controls enables
            motion. Turn DIRECT RECALL off, enter a number and hold STORE. To move to a saved shot, turn
            DIRECT RECALL on and press its number or click a thumbnail in the armed app. With controls off, a
            click just selects a shot. Older bridges may only offer a guide.
          </p>
          <p>
            Use any tab while the session stays visible. Stop &amp; disarm or Escape stops your session.
            Disconnect closes the built-in bridge. An external bridge stays running.
          </p>
          <h3>Inspect a bridge</h3>
          <p>
            Choose Diagnostics for live data from the connected session or a compatible local service.
            External monitoring is read-only. Use Demo for a generated example.
          </p>
          <h3>Use the built-in engine</h3>
          <p>
            Find Rehearsal under Control → Advanced tools. The experimental hardware modes require a separate
            handoff. Sony works directly or through the optional Companion relay. Escape and focus loss disarm
            individual device tests. Switch tabs freely during Studio control.
          </p>
          <h3>Read the signals</h3>
          <p>
            Commands show signed requests sampled while connected. Short steps can fall between samples. Check
            the raw zoom report for motor feedback and inspect the image for focus. The bridge may supply raw
            pan and tilt counts. These are not angles.
          </p>
          <h3>Prepare a handoff</h3>
          <p>
            Export a saved profile for another editor or a technician handoff for a separate bridge. Verify
            the lens and routes again on the destination. Keep files private.
          </p>
          <Notice>
            Stay with the rig and check stops in person. External bridges have their own stop controls. Escape
            requests Stop for a session started here. Use the physical stop if delivery is uncertain.
          </Notice>
          <div className="row">
            <small>PTZ Thief · {version}</small>
            <button
              className="bare"
              onClick={() => window.ptz.notices().catch(() => say('The notices file could not be opened.'))}
            >
              Third-party notices
            </button>
          </div>
        </Dialog>
      )}
    </>
  )
}
const root = createRoot(document.getElementById('root')!)
if (location.hash === '#display-prompter' || location.hash === '#display-clock') {
  root.render(<DisplayWindow view={location.hash === '#display-clock' ? 'clock' : 'prompter'} />)
} else window.ptz.info().then((info) => root.render(<App {...info} />))
