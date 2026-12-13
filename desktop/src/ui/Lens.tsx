import { useEffect, useState } from 'react'
import { Aperture, ArrowRight, Save, ScanLine } from 'lucide-react'
import { marksSchema, saveRig, type Marks } from '../core/profile.ts'
import { differences, report } from '../core/status.ts'
import { Data, Dialog, Notice } from './common.tsx'
import { Ruler, bridgeMarks } from './Monitor.tsx'
import type { EditorProps } from './Setup.tsx'

const blank = () => ({ start: '', end: '', wide: '', tele: '' })
const strings = (m: Marks | null) =>
  m
    ? { start: String(m.start), end: String(m.end), wide: String(m.wide), tele: String(m.tele) }
    : blank()
export function Lens({
  lib,
  rig,
  dirty,
  commit,
  busy,
  feed,
  setup,
}: EditorProps & { setup: () => void }) {
  const original = strings(rig?.marks ?? null)
  const [form, set] = useState(original),
    [clear, ask] = useState(false)
  const [revision, remember] = useState<string | null>(null)
  const changed = JSON.stringify(original) !== JSON.stringify(form)
  useEffect(() => dirty(changed), [changed, dirty])
  const s = feed.status,
    linked =
      s && feed.source === 'bridge' && rig && !differences(rig.plan, s).length && s.mode === 'hardware'
  const { reading, canMark, stable } = report(s)
  const measured = !!(linked && s?.zoom_profile.confirmed_at && s.zoom_profile.mount_range)
  const bridgeRev = measured ? s!.zoom_profile.confirmed_at! : null
  const stale = !!revision && revision !== bridgeRev
  const parse = marksSchema.safeParse(
    Object.fromEntries(Object.entries(form).map(([k, v]) => [k, v === '' ? NaN : Number(v)])),
  )
  const matches =
    measured &&
    Number(form.start) === s!.zoom_profile.mount_range![0] &&
    Number(form.end) === s!.zoom_profile.mount_range![1] &&
    form.start !== '' &&
    form.end !== ''
  const allowed = !!(matches && canMark && !stale && reading != null)
  function input(key: keyof Marks, label: string) {
    const capture = key === 'wide' || key === 'tele'
    return (
      <label>
        {label}
        <input
          type="number"
          min="0"
          max="65535"
          value={form[key]}
          onChange={(e) => set({ ...form, [key]: e.target.value })}
        />
        {capture && (
          <button
            aria-label={'Use reading for ' + label.toLowerCase()}
            disabled={!allowed}
            onClick={() => {
              if (allowed) {
                remember(bridgeRev)
                set({ ...form, [key]: String(reading) })
              }
            }}
          >
            <ScanLine />
            Use reading
          </button>
        )}
      </label>
    )
  }
  async function save(m: Marks | null) {
    if (!rig) return
    if (
      await commit(
        saveRig(lib, rig.id, rig.plan, m),
        m ? 'Saved locally. Bridge limits are unchanged.' : 'Local measurements cleared.',
      )
    ) {
      set(strings(m))
      remember(null)
      ask(false)
    }
  }
  const bounds = s ? bridgeMarks(s) : null
  return (
    <main>
      <div className="pagehead">
        <div>
          <h1>Lens marks</h1>
          <p>Record raw zoom units for one mounting. The app cannot detect a lens swap.</p>
        </div>
        <button onClick={setup}>
          Rig setup <ArrowRight />
        </button>
      </div>
      <div className="editor">
        <div className="stack">
          {!rig ? (
            <section className="panel form-section">
              <h2>Choose a rig first</h2>
              <p>
                Save a profile with the mounted lens in Rig setup to record working marks on this
                computer.
              </p>
              <button className="primary" onClick={setup}>
                Set up a rig
              </button>
            </section>
          ) : (
            <section className="panel form-section">
              <div className="kicker">{rig.plan.site}</div>
              <h2>
                <Aperture />
                {rig.plan.lens}
              </h2>
              <p>
                After a remount, clear old measurements and verify both ends independently. The built-in
                engine uses these limits only when you enable zoom for a session.
              </p>
              <Ruler
                marks={parse.success ? parse.data : null}
                reading={matches ? reading : null}
                target={null}
              />
              <h3>Measured range</h3>
              <div className="fields">
                {input('start', 'Measured wide')}
                {input('end', 'Measured tele')}
              </div>
              <h3>Working marks</h3>
              <div className="fields">
                {input('wide', 'Wide mark')}
                {input('tele', 'Tele mark')}
              </div>
              <div className="row">
                <button onClick={() => set({ ...form, wide: form.start, tele: form.end })}>
                  Use full range
                </button>
                {measured && (
                  <button
                    onClick={() => {
                      remember(bridgeRev)
                      set(strings(bounds))
                    }}
                  >
                    Copy bridge range and marks
                  </button>
                )}
              </div>
              {stale ? (
                <Notice tone="bad">
                  The bridge lens revision changed or went offline. Discard edits or copy fresh
                  measurements.
                </Notice>
              ) : !parse.success && changed ? (
                <Notice tone="bad">
                  {Object.values(form).every(
                    (v) => v !== '' && Number.isInteger(+v) && +v >= 0 && +v <= 65535,
                  )
                    ? parse.error.issues[0].message
                    : 'Enter four whole readings between 0 and 65535.'}
                </Notice>
              ) : null}
              <div className="actions">
                <button
                  className="primary"
                  disabled={!changed || !parse.success || stale || busy}
                  onClick={() => parse.success && save(parse.data)}
                >
                  <Save />
                  Save local marks
                </button>
                <button
                  disabled={!changed || busy}
                  onClick={() => {
                    set(original)
                    remember(null)
                  }}
                >
                  Discard edits
                </button>
                <button disabled={busy || !rig.marks} className="bare" onClick={() => ask(true)}>
                  Clear mounting
                </button>
              </div>
            </section>
          )}
        </div>
        <aside className="stack">
          <section className="panel form-section">
            <h2>{feed.source === 'demo' ? 'Demo readings' : 'Bridge readings'}</h2>
            {s ? (
              <>
                <Data
                  items={[
                    [
                      s.zoom_profile.lens,
                      stable ? 'Stable' : reading == null ? 'No report' : 'Settling',
                    ],
                    ['Raw report', reading],
                    ['Measured range', s.zoom_profile.mount_range?.join(' → ')],
                    ['Working marks', bounds ? bounds.wide + ' → ' + bounds.tele : null],
                  ]}
                />
                <p>
                  {!linked
                    ? 'Select a matching hardware profile to copy readings.'
                    : !matches
                      ? 'Confirm the measured range matches the bridge.'
                      : canMark
                        ? 'The bridge reports a stable reading with controls released.'
                        : 'Release all controls and wait for the bridge to report a stable, mark-ready reading.'}
                </p>
              </>
            ) : (
              <p>Bridge offline. Enter independently measured readings by hand.</p>
            )}
          </section>
          <Notice>
            Local marks stay with this profile. Use the separate bridge controls to change external
            limits.
          </Notice>
        </aside>
      </div>
      {clear && (
        <Dialog title="Clear this mounting?" close={() => ask(false)}>
          <p>
            This erases both measured ends and local working marks for this profile. Live settings stay
            intact.
          </p>
          <button className="primary" onClick={() => save(null)}>
            Clear local marks
          </button>
        </Dialog>
      )}
    </main>
  )
}
