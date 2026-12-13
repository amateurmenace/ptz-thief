import { useState, useEffect, useCallback } from 'react'
import { createRoot } from 'react-dom/client'
import {
  SlidersHorizontal,
  BookOpen,
  Radio,
  MonitorDot,
  Aperture,
  AudioLines,
  ChevronDown,
  Play,
} from 'lucide-react'
import { emptyLibrary, type Library } from '../core/profile.ts'
import type { Source } from '../core/status.ts'
import { useFeed } from './feed.ts'
import { Footer, Monitor } from './Monitor.tsx'
import { Setup } from './Setup.tsx'
import { Diagnostics } from './Diagnostics.tsx'
import { Lens } from './Lens.tsx'
import { Dialog, Dot, Notice } from './common.tsx'
import './app.css'
const tabs = {
  Monitor: MonitorDot,
  'Rig setup': SlidersHorizontal,
  'Lens marks': Aperture,
  Diagnostics: AudioLines,
}
type Tab = keyof typeof tabs
function App({ version, preview }: { version: string; preview: boolean }) {
  const [source, setSource] = useState<Source>(preview ? 'demo' : 'bridge')
  const feed = useFeed(source)
  const [lib, store] = useState<Library>(emptyLibrary),
    [ready, loaded] = useState(false),
    [broken, fail] = useState(false)
  const [page, change] = useState<Tab>('Monitor'),
    [edited, edit] = useState(false),
    [next, request] = useState<Tab | null>(null)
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
    if (page === tab || busy) return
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
          <img src="mark.svg" alt="" />
          PTZ Thief
        </div>
        <nav>
          {Object.entries(tabs).map(([tab, Icon]) => (
            <button
              key={tab}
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
          <button
            className={'source ' + (source === 'demo' ? 'demo' : '')}
            onClick={() => open('source')}
          >
            {source === 'demo' ? (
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
            <ChevronDown />
          </button>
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
      {broken && (
        <Notice tone="bad">
          Could not read saved rigs. Your file is preserved. Ask your technician to check rigs-v1.json in
          the PTZ Thief data folder. Saving is disabled.
        </Notice>
      )}
      {error && <Notice tone="bad">{error}</Notice>}
      {feed.lostArmed && (
        <Notice tone="bad">
          Bridge signal lost while armed. Release the controls and check the rig in person. Stop from the
          bridge.
        </Notice>
      )}
      {feed.status?.armed && page !== 'Monitor' && (
        <Notice tone="bad">Bridge armed · Use the separate bridge controls to stop.</Notice>
      )}
      {page === 'Monitor' ? (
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
      <Footer feed={feed} go={() => go('Diagnostics')} />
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
          <p>Switching views or closing PTZ Thief never stops an active session.</p>
        </Dialog>
      )}
      {popup === 'guide' && (
        <Dialog title="Operator guide" close={() => open(null)}>
          <h3>Start offline</h3>
          <p>
            Save one profile per mounting in Rig setup. Choose the existing controller, RavenEye and ATEM
            adapters. Check routes before exporting. No settings are written to devices.
          </p>
          <h3>Monitor a bridge</h3>
          <p>
            Choose Local bridge for live data from a compatible service on this computer. The app only
            reads status. Use Demo for a generated example.
          </p>
          <h3>Read the signals</h3>
          <p>
            Commands show signed requests sampled twice a second. Short steps can fall between samples.
            Check the raw zoom report for motor feedback and inspect the image for focus. No physical
            pose is reported.
          </p>
          <h3>Prepare a handoff</h3>
          <p>
            Export a saved profile for another editor or a technician handoff for a separate bridge.
            Verify the lens and routes again on the destination. Keep files private.
          </p>
          <Notice>
            Stay with an active rig. Stop on the bridge and verify the result in person. Quitting this
            app has no effect on motion.
          </Notice>
          <div className="row">
            <small>PTZ Thief · {version}</small>
            <button
              className="bare"
              onClick={() =>
                window.ptz.notices().catch(() => say('The notices file could not be opened.'))
              }
            >
              Third-party notices
            </button>
          </div>
        </Dialog>
      )}
    </>
  )
}
window.ptz.info().then((info) => createRoot(document.getElementById('root')!).render(<App {...info} />))
