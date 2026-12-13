import { useEffect, useState } from 'react'
import {
  Plus,
  FolderOpen,
  FolderOutput,
  Trash2,
  Save,
  Network,
  Download,
  ArrowRight,
  RefreshCw,
  Copy,
} from 'lucide-react'
import {
  emptyPlan,
  fields,
  planErrors,
  planSchema,
  routeKeys,
  routes,
  sameMount,
  saveRig,
  slot,
  type Field,
  type Plan,
  type Library,
  type Rig,
  type Adapter,
  type RouteCheck,
} from '../core/profile.ts'
import { differences, fromStatus } from '../core/status.ts'
import { Dialog, Notice, Data, Dot } from './common.tsx'
import type { Frame } from './feed.ts'

export type EditorProps = {
  lib: Library
  rig?: Rig
  feed: Frame
  commit: (data: Library, message: string) => Promise<boolean>
  dirty: (value: boolean) => void
  busy: boolean
}
type Draft = { plan: Plan; id: string | null; imported?: string }
export function Setup({ lib, rig, feed, commit, dirty, busy }: EditorProps) {
  const saved = (): Draft => ({ id: rig?.id ?? null, plan: rig?.plan ?? emptyPlan })
  const [draft, set] = useState(saved),
    [confirm, ask] = useState<{ title: string; body: string; action: () => void } | null>(null)
  const [warn, show] = useState(false),
    [message, say] = useState(''),
    [review, setReview] = useState(false)
  const [adapters, list] = useState<Adapter[]>([]),
    [results, check] = useState<RouteCheck[] | null>(null)
  const [checking, wait] = useState(false),
    [exported, output] = useState(''),
    [pending, block] = useState(false)
  const p = draft.plan,
    errors = planErrors(p),
    invalid = Object.keys(errors).length > 0
  const changed =
    (Object.keys(p) as Field[]).some((k) => p[k] !== (draft.id ? rig?.plan : emptyPlan)?.[k]) ||
    !!draft.imported
  const s = feed.source === 'bridge' ? feed.status : null
  const losingMarks = !!(draft.id && rig?.marks && !sameMount(rig.plan, p))
  useEffect(() => dirty(changed), [changed, dirty])
  function loadAdapters() {
    window.ptz
      .adapters()
      .then(list)
      .catch(() => say('Could not list adapters. Enter the network labels manually.'))
  }
  useEffect(loadAdapters, [])
  function replace(next: Draft) {
    set(next)
    show(false)
    say('')
    check(null)
  }
  function guard(action: () => void) {
    if (changed)
      ask({ title: 'Discard unsaved edits?', body: 'Your saved profiles will stay intact.', action })
    else action()
  }
  function patch(values: Partial<Plan>) {
    set({ ...draft, plan: { ...p, ...values } })
    check(null)
    say('')
  }
  function field(key: Field, min?: number, max?: number) {
    const err = warn && errors[key]
    return (
      <label key={key}>
        {fields[key]}
        <input
          name={key}
          autoComplete="off"
          aria-invalid={!!err}
          type={min ? 'number' : 'text'}
          min={min}
          max={max}
          maxLength={96}
          value={Number.isNaN(p[key]) ? '' : String(p[key])}
          onChange={(e) => patch({ [key]: min ? e.target.valueAsNumber : e.target.value })}
        />
        {err && (
          <small className="error">
            {min ? 'Enter a whole number from ' + min + ' to ' + max + '.' : err}
          </small>
        )}
      </label>
    )
  }
  async function open() {
    try {
      const plan = await window.ptz.open()
      if (plan)
        guard(() =>
          replace({
            plan,
            id: null,
            imported: 'Review the imported plan. Saving creates a separate profile on this computer.',
          }),
        )
    } catch {
      say(
        'Choose a valid .bigptz.json file under 16 KB. Use distinct IPv4 addresses and omit any extra settings.',
      )
    }
  }
  function read() {
    try {
      const plan = fromStatus(s!)
      guard(() =>
        replace({
          id: null,
          plan,
          imported:
            'Copied the reported settings. Confirm the RavenEye port manually. The bridge does not report it.',
        }),
      )
    } catch {
      say('The bridge is missing route details. Enter the rig manually.')
    }
  }
  function validate() {
    show(true)
    if (invalid) {
      say('Review the highlighted fields before continuing.')
      requestAnimationFrame(() =>
        document.querySelector<HTMLInputElement>('input[aria-invalid="true"]')?.focus(),
      )
    }
    return !invalid
  }
  async function save() {
    if (!validate()) return
    if (
      lib.rigs.some(
        (r) => r.plan.site.trim().toLowerCase() === p.site.trim().toLowerCase() && r.id !== draft.id,
      )
    )
      return say('Choose a different rig name. This name is already saved.')
    if (lib.rigs.length >= 100 && !draft.id)
      return say('You have 100 rigs. Export and remove an unused profile first.')
    const action = async () => {
      const id = draft.id ?? crypto.randomUUID()
      if (
        await commit(
          saveRig(lib, id, p, draft.id ? (rig?.marks ?? null) : null),
          'Profile saved on this computer.',
        )
      )
        replace({ id, plan: p })
    }
    if (losingMarks)
      ask({
        title: 'Clear the previous marks?',
        body: 'The lens or RavenEye path changed. Saving will clear the old mounting measurements.',
        action,
      })
    else await action()
  }
  async function run() {
    if (!validate()) return
    say('')
    wait(true)
    try {
      check(await window.ptz.check(p))
    } catch {
      say('Could not read local routes. Check the network settings and try again.')
    } finally {
      wait(false)
    }
  }
  async function send(kind: 'plan' | 'handoff') {
    block(true)
    try {
      const name = await window.ptz.export(p, kind)
      if (name) output(name)
    } catch {
      output('Failed')
    } finally {
      block(false)
    }
  }
  const select = (id: string) =>
    guard(async () => {
      if (!id) return replace({ id: null, plan: emptyPlan })
      const item = lib.rigs.find((r) => r.id === id)!
      if (id === rig?.id || (await commit({ ...lib, selected: id }, 'Profile opened.')))
        replace({ id, plan: item.plan })
    })
  const complete = planSchema.safeParse(p).success
  const diff = s ? differences(p, s) : []
  return (
    <main>
      <div className="pagehead">
        <div>
          <h1>Rig setup</h1>
          <p>
            For RavenEye alone, leave the Sony and ATEM routes blank. Complete all routes for bridge
            exports.
          </p>
        </div>
        <div className="actions">
          <button disabled={busy || checking} onClick={() => select('')}>
            <Plus />
            New rig
          </button>
          <button disabled={busy || checking} onClick={open}>
            <FolderOpen />
            Import
          </button>
          <button
            title={
              complete ? 'Export a complete bridge plan' : 'Bridge exports require all three routes'
            }
            disabled={!draft.id || changed || busy || !complete}
            onClick={() => {
              output('')
              setReview(true)
            }}
          >
            <FolderOutput />
            Export
          </button>
        </div>
      </div>
      <div className="editor">
        <form
          autoComplete="off"
          onSubmit={(e) => {
            e.preventDefault()
            void save()
          }}
        >
          <fieldset disabled={checking || busy}>
            <section className="panel form-section">
              <div className="row">
                <h2>
                  <span className="number">01</span>Rig profile
                </h2>
                <button type="button" className="bare" onClick={read} disabled={!s || checking || busy}>
                  <Download />
                  Read from bridge
                </button>
              </div>
              {draft.imported && <Notice>{draft.imported}</Notice>}
              <div className="fields">
                {field('site')}
                {field('lens')}
              </div>
            </section>
            {routeKeys.map((key, i) => {
              const spec = routes[key]
              return (
                <section key={key} className="panel form-section">
                  <h2>
                    <span className="number">0{i + 2}</span>
                    {spec.name}
                    <span className="muted role">
                      {['Optional controller', 'Gimbal & zoom', 'Optional focus'][i]}
                    </span>
                  </h2>
                  {adapters.length > 0 && (
                    <label className="adapter">
                      Use a local adapter
                      <select
                        aria-label={spec.name + ' local adapter'}
                        value=""
                        onChange={(e) => {
                          const adapter = adapters[Number(e.target.value)]
                          if (e.target.value)
                            patch({
                              [spec.label]: adapter.label,
                              ...(key === 'sony' ? { visca_bind_ip: adapter.address } : {}),
                            })
                        }}
                      >
                        <option value="">Choose adapter or enter a label below</option>
                        {adapters.map((a, n) => (
                          <option value={n} key={n}>
                            {a.label} · {a.device} · {a.address}/{a.prefix}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <div className="fields">
                    {field(spec.label)}
                    {field(spec.ip)}
                    {i === 0 && (
                      <>
                        {field('visca_bind_ip')}
                        {field('visca_udp_port', 1, 65535)}
                        {field('sony_group', 1, 10)}
                        {field('sony_slot', 1, 10)}
                        <label className="tick">
                          <input
                            type="checkbox"
                            checked={p.sony_reverse_tilt}
                            onChange={(e) => patch({ sony_reverse_tilt: e.target.checked })}
                          />
                          Reverse tilt · Pull for up
                        </label>
                      </>
                    )}
                    {i === 1 && field('raveneye_port', 1, 65535)}
                    {i === 2 && field('atem_input', 1, 8)}
                  </div>
                  {i === 1 && p.wifi_label !== 'Wi-Fi' && (
                    <p>
                      The reference bridge expects a service named Wi-Fi. Check compatibility with your
                      technician.
                    </p>
                  )}
                  {i === 2 && p.atem_input !== 6 && (
                    <p>Combined Sony control and one-push AF on the reference bridge require HDMI 6.</p>
                  )}
                </section>
              )
            })}
          </fieldset>
        </form>
        <aside className="stack">
          <section className="panel form-section">
            <div className="row">
              <h2>Profiles</h2>
              <span className="mono muted">{changed ? 'Unsaved' : draft.id ? 'Saved' : 'New'}</span>
            </div>
            <select
              aria-label="Saved profiles"
              value={draft.id ?? ''}
              disabled={busy || checking}
              onChange={(e) => select(e.target.value)}
            >
              <option value="">New rig</option>
              {lib.rigs.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.plan.site}
                </option>
              ))}
            </select>
            <div className="actions">
              <button disabled={busy || checking} className="primary grow" onClick={save}>
                <Save />
                Save profile
              </button>
              <button
                disabled={!draft.id || busy || checking}
                className="icon"
                aria-label="Duplicate profile"
                title="Duplicate without marks"
                onClick={() =>
                  guard(() => replace({ id: null, plan: { ...p, site: p.site + ' copy' } }))
                }
              >
                <Copy />
              </button>
              <button
                disabled={!draft.id || busy || checking}
                className="icon"
                aria-label="Delete profile"
                title="Delete profile"
                onClick={() =>
                  ask({
                    title: 'Delete this profile?',
                    body:
                      'This removes ' +
                      rig!.plan.site +
                      ' and its local lens marks, including unsaved edits.',
                    action: async () => {
                      const rigs = lib.rigs.filter((r) => r.id !== draft.id)
                      if (
                        await commit({ ...lib, rigs, selected: rigs[0]?.id ?? null }, 'Profile deleted.')
                      )
                        replace({ id: rigs[0]?.id ?? null, plan: rigs[0]?.plan ?? emptyPlan })
                    },
                  })
                }
              >
                <Trash2 />
              </button>
            </div>
            {changed && (
              <button className="bare" onClick={() => guard(() => replace(saved()))}>
                Discard changes
              </button>
            )}
            {message && <Notice tone="bad">{message}</Notice>}
          </section>
          <section className="panel form-section">
            <div className="row">
              <h2>
                <Network />
                Network paths
              </h2>
              <button
                className="icon"
                aria-label="Refresh adapters"
                onClick={() => {
                  check(null)
                  loadAdapters()
                }}
              >
                <RefreshCw />
              </button>
            </div>
            <p>Check which adapter this computer would use. No packets are sent to devices.</p>
            {routeKeys.map((k, i) => {
              const r = results?.[i]
              if (!p[routes[k].ip] && k !== 'raveneye') return null
              return (
                <div className="path" key={k}>
                  <b>
                    <Dot on={r?.ok} />
                    {routes[k].name}
                  </b>
                  <small>
                    {p[routes[k].label] || 'Adapter'} <ArrowRight /> {p[routes[k].ip] || 'Peer'}
                  </small>
                  {r && (
                    <>
                      <small>
                        {r.device} {r.source} {r.ok ? '· Matches' : ''}
                      </small>
                      {r.reason && <small className="warning">{r.reason}</small>}
                    </>
                  )}
                </div>
              )
            })}
            <button onClick={run} disabled={checking}>
              {checking ? 'Checking…' : 'Check routes'}
            </button>
          </section>
          {s && (
            <section className="panel form-section">
              <h2>Bridge comparison</h2>
              <p>
                {diff.length
                  ? diff.join(' · ') + ' differ from the bridge.'
                  : 'Reported fields match. Check the RavenEye port separately.'}
              </p>
            </section>
          )}
        </aside>
      </div>
      {confirm && (
        <Dialog title={confirm.title} close={() => ask(null)}>
          <p>{confirm.body}</p>
          <div className="actions">
            <button onClick={() => ask(null)}>Cancel</button>
            <button
              className="primary"
              onClick={() => {
                ask(null)
                confirm.action()
              }}
            >
              Continue
            </button>
          </div>
        </Dialog>
      )}
      {review && (
        <Dialog
          title="Review export"
          close={() => {
            if (!pending) setReview(false)
          }}
        >
          <Data
            items={[
              [p.site, slot(p)],
              ['Mounted lens', p.lens],
              ['Sony', p.sony_controller_ip + ' → ' + p.visca_bind_ip + ':' + p.visca_udp_port],
              ['RavenEye', p.raveneye_peer + ':' + p.raveneye_port],
              ['ATEM', p.atem_ip + ' · HDMI ' + p.atem_input],
            ]}
          />
          <p>
            Keep these network settings private. Only planning data travels. Lens marks, live status and
            verification stay behind.
          </p>
          <p>
            Choose a profile to reopen elsewhere. A technician handoff also includes defaults.toml,
            config.json with hardware checks off and setup instructions for a separate installation.
          </p>
          <div className="actions">
            <button disabled={pending} onClick={() => send('handoff')}>
              Technician handoff
            </button>
            <button disabled={pending} className="primary" onClick={() => send('plan')}>
              Export profile
            </button>
          </div>
          {exported &&
            (exported === 'Failed' ? (
              <Notice tone="bad">
                Could not complete the export. Choose a writable folder and try again.
              </Notice>
            ) : (
              <Notice tone="good">Saved {exported}</Notice>
            ))}
        </Dialog>
      )}
    </main>
  )
}
