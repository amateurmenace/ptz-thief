import { useState, useEffect, useCallback, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import {
  SlidersHorizontal,
  BookOpen,
  Radio,
  MonitorDot,
  Joystick,
  Aperture,
  AudioLines,
  ChevronDown,
  ScrollText,
  Clock3,
  Play,
} from 'lucide-react'
import { emptyLibrary, type Library } from '../core/profile.ts'
import type { Source } from '../core/status.ts'
import { useFeed } from './feed.ts'
import { Footer, Monitor } from './Monitor.tsx'
import { Studio } from './Studio.tsx'
import { Presenter, DisplayWindow, useDesk } from './Presenter.tsx'
import { Control } from './Control.tsx'
import { Setup } from './Setup.tsx'
import { Diagnostics } from './Diagnostics.tsx'
import { Lens } from './Lens.tsx'
import { Dialog, Dot, Notice } from './common.tsx'
import './app.css'
const tabs = {
  Control: Joystick,
  Monitor: MonitorDot,
  Prompter: ScrollText,
  Clock: Clock3,
  'Rig setup': SlidersHorizontal,
  'Lens marks': Aperture,
  Diagnostics: AudioLines,
}
type Tab = keyof typeof tabs
function App({ version, preview }: { version: string; preview: boolean }) {
  const desk = useDesk()
  const [source, setSource] = useState<Source>(preview ? 'demo' : 'bridge')
  const [locked, lock] = useState(false)
  const [studio, link] = useState(false)
  const attaching = useRef(false)
  const [internal, setInternal] = useState(false)
  async function attach() {
    if (attaching.current || locked || edited) return
    attaching.current = true
    try {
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
  const [page, change] = useState<Tab>(preview ? 'Monitor' : 'Control'),
    [edited, edit] = useState(false),
    [next, request] = useState<Tab | null>(null)
  const local = page === 'Control'
  const presenting = page === 'Prompter' || page === 'Clock'
  const feed = useFeed(local ? 'bridge' : source, presenting || locked || (local && !checkBridge))
  const [popup, open] = useState<'guide' | 'source' | null>(null),
    [busy, block] = useState(false),
    [note, show] = useState(''),
    [error, say] = useState('')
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
    if (locked || page === tab || busy) return
    show('')
    if (edited) request(tab)
    else {
      change(tab)
      say('')
      window.scrollTo(0, 0)
    }
  }
  async function commit(lib: Library, message: string) {
    if (busy || broken || !ready) return false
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
  const props = { rig, lib, feed, commit, dirty, busy: busy || broken }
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
              disabled={locked && tab !== page}
              aria-current={page === tab ? 'page' : undefined}
              onClick={() => go(tab as Tab)}
            >
              <Icon />
              {tab}
              {edited && page === tab ? ' *' : ''}
            </button>
          ))}
        </nav>
        <div className="actions">
          {presenting ? (
            <span className="kicker desk-local">Local displays</span>
          ) : (
            <button
              disabled={locked}
              title={local ? 'Monitor a separate bridge' : undefined}
              className={'source ' + (source === 'demo' ? 'demo' : '')}
              onClick={() => {
                if (local) {
                  setSource('bridge')
                  go('Monitor')
                } else open('source')
              }}
            >
              {local ? (
                locked ? (
                  studio ? (
                    internal ? (
                      'Built-in bridge'
                    ) : (
                      'Joined bridge'
                    )
                  ) : (
                    'Built-in engine'
                  )
                ) : (
                  <>
                    <Radio />
                    View status
                  </>
                )
              ) : source === 'demo' ? (
                <>
                  <Play />
                  Demo
                </>
              ) : (
                <>
                  <Dot on={!!feed.status} />
                  {feed.status
                    ? feed.status.mode === 'hardware'
                      ? 'Local bridge'
                      : 'Simulation'
                    : 'Offline'}
                </>
              )}
              {!local && <ChevronDown />}
            </button>
          )}
          <button
            className="icon guide"
            disabled={locked}
            title="Operator guide"
            aria-label="Operator guide"
            onClick={() => open('guide')}
          >
            <BookOpen />
          </button>
        </div>
      </header>
      {broken && (
        <Notice tone="bad">
          Could not read saved rigs. Your file is preserved. Ask your technician to check the saved rig
          files in the PTZ Thief data folder. Saving is disabled.
        </Notice>
      )}
      {error && (!local || studio) && <Notice tone="bad">{error}</Notice>}
      {!studio && feed.lostArmed && (
        <Notice tone="bad">
          Bridge signal lost while armed. Release the controls and check the rig in person. Stop from the
          bridge.
        </Notice>
      )}
      {!studio && feed.status?.armed && page !== 'Monitor' && (
        <Notice tone="bad">Bridge armed · Use the separate bridge controls to stop.</Notice>
      )}
      {studio ? (
        <Studio
          internal={internal}
          leave={(error) => {
            link(false)
            lock(false)
            say(error || '')
          }}
        />
      ) : page === 'Control' ? (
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
        />
      ) : presenting ? (
        <Presenter key={page} store={desk} view={page === 'Prompter' ? 'prompter' : 'clock'} />
      ) : page === 'Monitor' ? (
        <Monitor feed={feed} go={go} demo={demo} />
      ) : page === 'Diagnostics' ? (
        <Diagnostics feed={feed} demo={demo} />
      ) : ready ? (
        page === 'Rig setup' ? (
          <Setup {...props} />
        ) : (
          <Lens {...props} setup={() => go('Rig setup')} />
        )
      ) : null}
      {studio ? null : presenting ? (
        <footer>
          <span>{page === 'Prompter' ? 'Space · Play or pause' : 'Space · Start or pause'}</span>
          {page === 'Prompter' && <span>↑ ↓ Speed &nbsp; ← → Paragraph</span>}
          <span>Displays stay open across tabs</span>
        </footer>
      ) : page === 'Control' ? (
        <footer>
          <span>
            <Joystick />
            Built-in engine
          </span>
          <span>{locked ? 'Disconnect to change views' : 'No session'}</span>
          <span>Monitor · Read only</span>
        </footer>
      ) : (
        <Footer feed={feed} go={() => go('Diagnostics')} />
      )}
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
        <Dialog title="Monitor source" close={() => open(null)}>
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
            Choose Prompter to paste or import a script. Edits reset playback. Clock offers a countdown,
            stopwatch and local time. Each tool has an independent display window. Cues appear on both until
            cleared. Scripts and settings stay on this computer. Closing the app closes both displays and
            resets playback.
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
            DIRECT RECALL on and press its number or click a thumbnail in the armed app. With controls off,
            a click just selects a shot. Older bridges may only offer a guide.
          </p>
          <p>
            Stay in this window. Stop &amp; disarm or Escape stops your session. Disconnect closes the
            built-in bridge. An external bridge stays running.
          </p>
          <h3>Monitor a bridge</h3>
          <p>
            Choose Local bridge for live data from a compatible service on this computer. Monitor is
            read-only. Use Demo for a generated example.
          </p>
          <h3>Use the built-in engine</h3>
          <p>
            Find Rehearsal under Control → Advanced tools. The experimental hardware modes require a
            separate handoff. Sony works directly or through the optional Companion relay. Escape and focus
            loss disarm the built-in engine. Disconnect before leaving Control.
          </p>
          <h3>Read the signals</h3>
          <p>
            Commands show signed requests sampled twice a second. Short steps can fall between samples.
            Check the raw zoom report for motor feedback and inspect the image for focus. The bridge may
            supply raw pan and tilt counts. These are not angles.
          </p>
          <h3>Prepare a handoff</h3>
          <p>
            Export a saved profile for another editor or a technician handoff for a separate bridge. Verify
            the lens and routes again on the destination. Keep files private.
          </p>
          <Notice>
            Stay with the rig and check stops in person. External bridges have their own stop controls.
            Escape requests Stop for a session started here. Use the physical stop if delivery is uncertain.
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
