import { useEffect, useState, useRef } from 'react'
import {
  ArrowRight,
  ArrowLeft,
  ChevronRight,
  RefreshCw,
  CircleCheck,
  CircleDashed,
  Cable,
  ExternalLink,
  Wifi,
  Radio,
  Camera,
} from 'lucide-react'
import {
  emptyPlan,
  fields,
  planSchema,
  librarySchema,
  marksSchema,
  sameMount,
  routes,
  ipv4,
  slot,
  type Adapter,
  type RouteKey,
  type Field,
  type Plan,
  type Marks,
} from '../core/profile.ts'
import type { Check as Drivers } from '../core/drivers.ts'
import type { EditorProps } from './Setup.tsx'
import { Dialog, Notice } from './common.tsx'
import { SetupCheck } from './Tools.tsx'
import './guide.css'

type Test = { ok: boolean; message: string }
type Props = Omit<EditorProps, 'feed'> & { close: () => void; first: number }
const steps = [
  'Your rig',
  'Software & access',
  'Sony controller',
  'RavenEye',
  'Zoom range',
  'ATEM focus',
  'Live picture',
  'Review',
]
const titles = [
  'Name this camera setup',
  'Prepare this computer',
  'Give the Sony a destination',
  'Connect over Wi-Fi',
  'Check the zoom ring',
  'Check electronic focus',
  'Bring in Camera 6',
  'Review before connecting',
]
const defaults = { ...emptyPlan, sony_slot: 5 }
const stamps = (m?: Marks | null) => ({
  wide: String(m?.wide ?? ''),
  tele: String(m?.tele ?? ''),
  start: String(m?.start ?? ''),
  end: String(m?.end ?? ''),
})
const manual = [
  '',
  '',
  '01-05 points to this computer.',
  'I verified pan and tilt with Ronin on this computer.',
  'These marks match this lens and motor mounting.',
  'I saw focus change with the zoom ring still.',
  'I verified Camera 6 on the output.',
  '',
]

export function Guide({ lib, rig, commit, dirty, busy, close, first }: Props) {
  const [step, go] = useState(first)
  const [plan, set] = useState<Plan>(rig?.plan ?? defaults)
  const [values, edit] = useState(stamps(rig?.marks))
  const [devices, list] = useState<Adapter[]>([])
  const [drivers, software] = useState<Drivers>()
  const [show, details] = useState(false)
  const [pending, wait] = useState(false)
  const [feedback, say] = useState('')
  const [proof, record] = useState<Partial<Record<RouteKey, Test>>>({})
  const [confirm, tick] = useState<Partial<Record<number, boolean>>>({})
  const [discard, ask] = useState(false)
  const [newRig, fresh] = useState(!rig)
  const area = useRef<HTMLDivElement>(null)
  const current = newRig ? undefined : rig
  const changed =
    JSON.stringify(plan) !== JSON.stringify(current?.plan ?? defaults) ||
    JSON.stringify(values) !== JSON.stringify(stamps(current?.marks))
  const altered = changed && !!current
  const duplicate = lib.rigs.some(
    (r) => r.plan.site.trim().toLowerCase() === plan.site.trim().toLowerCase(),
  )
  const parsed = planSchema.safeParse(plan)
  const range = marksSchema.safeParse(
    Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v === '' ? NaN : Number(v)])),
  )
  const target =
    plan.sony_group === 1 &&
    plan.sony_slot === 5 &&
    plan.atem_input === 6 &&
    plan.visca_udp_port === 52381 &&
    plan.raveneye_port === 9005
  const key = step === 2 ? 'sony' : step === 3 ? 'raveneye' : step === 5 ? 'atem' : null
  const progress = [
    !!plan.site.trim() && !!plan.lens.trim(),
    drivers?.sdk && drivers.atem && (!drivers.mac || Object.values(proof).some((r) => r?.ok)),
    proof.sony?.ok && confirm[2],
    proof.raveneye?.ok && confirm[3],
    range.success && confirm[4],
    proof.atem?.ok && confirm[5],
    confirm[6] && (!drivers?.mac || drivers?.video),
    false,
  ]
  const blocked = busy || pending
  useEffect(() => {
    dirty(changed)
    return () => dirty(false)
  }, [dirty, changed])
  useEffect(() => {
    if (!show)
      void window.ptz
        .drivers()
        .then(software)
        .catch(() => say('Open Setup check to inspect installed software.'))
  }, [show])
  useEffect(() => {
    void window.ptz
      .adapters()
      .then(list)
      .catch(() => say('Could not list adapters. Try Refresh.'))
  }, [])
  useEffect(() => {
    if (area.current) area.current.scrollTop = 0
  }, [step])
  function jump(i: number) {
    go(i)
    say('')
    ask(false)
  }
  function patch(next: Partial<Plan>) {
    const p = { ...plan, ...next }
    if (!sameMount(plan, p)) {
      edit(stamps(current && sameMount(current.plan, p) ? current.marks : null))
      tick((old) => ({ ...old, 3: false, 4: false }))
    }
    if (key) {
      record((old) => ({ ...old, [key]: undefined }))
      tick((old) => ({ ...old, [step]: false, ...(key === 'atem' ? { 6: false } : {}) }))
    }
    set(p)
    say('')
  }
  function field(k: Field, label: string) {
    return (
      <label>
        {label}
        <input
          value={String(plan[k])}
          maxLength={96}
          placeholder={
            k === 'site' ? 'Studio camera' : k === 'lens' ? 'Lens model and range' : 'IPv4 address'
          }
          onChange={(e) => patch({ [k]: e.target.value })}
        />
      </label>
    )
  }
  function manualCheck(i: number) {
    return (
      <label className="walk-tick">
        <input
          type="checkbox"
          checked={!!confirm[i]}
          onChange={(e) => tick({ ...confirm, [i]: e.target.checked })}
        />
        {manual[i]}
      </label>
    )
  }
  async function checkSaved() {
    wait(true)
    say('')
    record({})
    try {
      list(await window.ptz.adapters())
      for (const [k, i] of [
        ['sony', 2],
        ['raveneye', 3],
        ['atem', 5],
      ] as const) {
        const result = await window.ptz.inspect(k, plan)
        record((old) => ({ ...old, [k]: result }))
        if (!result.ok) {
          jump(i)
          return
        }
      }
      jump(7)
    } catch {
      say('Could not finish the checks. Check each network separately.')
    } finally {
      wait(false)
    }
  }
  async function check(k: RouteKey) {
    wait(true)
    say('')
    try {
      list(await window.ptz.adapters())
      const value = await window.ptz.inspect(k, plan)
      record((old) => ({ ...old, [k]: value }))
    } catch {
      record((old) => ({
        ...old,
        [k]: { ok: false, message: 'The check could not run. Review the address and try again.' },
      }))
    } finally {
      wait(false)
    }
  }
  function adapter(k: RouteKey) {
    const spec = routes[k],
      result = proof[k]
    const nic = devices.find(
      (n) =>
        [n.label, n.device].includes(plan[spec.label]) &&
        (k !== 'sony' || n.address === plan.visca_bind_ip),
    )
    return (
      <>
        <div className="walk-fields">
          {field(
            spec.ip,
            k === 'sony' ? 'Sony controller IPv4' : k === 'atem' ? 'ATEM switcher IPv4' : 'RavenEye IPv4',
          )}
          <label>
            {fields[spec.label]}
            <select
              value={nic?.address ?? ''}
              onChange={(ev) => {
                const a = devices.find((n) => n.address === ev.target.value)
                if (a)
                  patch({ [spec.label]: a.label, ...(k === 'sony' ? { visca_bind_ip: a.address } : {}) })
              }}
            >
              <option value="" disabled>
                {plan[spec.label] ? plan[spec.label] + ' · Check adapter' : 'Select an adapter'}
              </option>
              {devices.map((n) => (
                <option key={n.device + n.address} value={n.address}>
                  {n.label} · {n.address}/{n.prefix}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="walk-wire">
          <Cable /> <span>{k === 'sony' ? 'Sony destination' : 'Computer address'}</span>
          <b>
            {k === 'sony'
              ? (plan.visca_bind_ip || 'Choose Ethernet') + ' · UDP ' + plan.visca_udp_port
              : (nic?.address ?? 'Choose adapter')}
          </b>
        </div>
        <div className="walk-actions">
          <button
            onClick={() => void check(k)}
            disabled={!nic || !ipv4.safeParse(plan[spec.ip]).success || plan[spec.ip] === nic.address}
          >
            <Radio />
            {k === 'atem' && drivers?.mac
              ? 'Check HDMI 6'
              : 'Check ' + (k === 'sony' ? 'Sony' : 'network') + ' route'}
          </button>
          <button
            className="quiet"
            onClick={() => {
              record({})
              void window.ptz
                .adapters()
                .then(list)
                .catch(() => say('Adapter list unavailable.'))
            }}
          >
            <RefreshCw />
            Refresh adapters
          </button>
        </div>
        {pending ? (
          <p role="status">Checking {spec.name}… Allow Local Network access if prompted.</p>
        ) : result ? (
          <Notice tone={result.ok ? 'good' : 'bad'}>{result.message}</Notice>
        ) : null}
        {drivers?.mac && result && !result.ok && /local network/i.test(result.message) && (
          <div className="walk-actions">
            <button onClick={() => void window.ptz.networkSettings()}>
              Open Local Network settings <ExternalLink />
            </button>
            <button onClick={() => void window.ptz.revealApp()}>Show this copy in Finder</button>
          </div>
        )}
      </>
    )
  }
  function leave() {
    if (changed && !discard) {
      ask(true)
      return
    }
    dirty(false)
    close()
  }
  async function finish() {
    if (!changed && current) {
      leave()
      return
    }
    if (!parsed.success || !target) {
      say(
        'Check the rig name, mounted lens, addresses and adapters. Studio uses Sony 01-05, UDP 52381, RavenEye UDP 9005 and HDMI 6.',
      )
      return
    }
    if (duplicate) {
      say(
        'Give this copy a different rig name in step 1. The existing profile and presets will stay intact.',
      )
      return
    }
    if (!range.success && Object.values(values).some(Boolean)) {
      say('Finish all four zoom values or clear them in step 5.')
      return
    }
    if (range.success && !confirm[4]) {
      say('Confirm the measured lens marks in step 5 or clear them to save without zoom.')
      return
    }
    const id = crypto.randomUUID()
    const data = librarySchema.safeParse({
      ...lib,
      selected: id,
      rigs: [...lib.rigs, { id, plan, marks: range.success ? range.data : null }],
    })
    if (!data.success) {
      say('Could not add another profile. Check Rig setup.')
      return
    }
    if (await commit(data.data, 'Saved locally. The bridge is still off.')) close()
    else say('Could not save the rig. Your previous setup is unchanged.')
  }
  const summary = [
    plan.site || 'Enter a rig name',
    progress[1] ? 'Local checks passed' : 'Check software and access',
    slot(plan) + ' · ' + (plan.visca_bind_ip || 'No destination'),
    plan.raveneye_peer || 'Choose Wi-Fi',
    range.success ? 'W ' + values.wide + ' · T ' + values.tele : 'Measurements needed',
    plan.atem_ip ? plan.atem_ip + ' · HDMI ' + plan.atem_input : 'Set switcher address',
    drivers?.mac ? 'Thunderbolt Out · Camera 6' : 'External monitor',
  ]
  return (
    <Dialog title="Guided setup" locked={blocked} close={leave}>
      <div className="walk">
        <aside>
          <div className="walk-caption">Studio setup</div>
          {steps.map((s, i) => (
            <button
              disabled={blocked}
              key={s}
              aria-current={step === i ? 'step' : undefined}
              onClick={() => jump(i)}
            >
              {progress[i] ? <CircleCheck /> : <span>{String(i + 1).padStart(2, '0')}</span>}
              {s}
            </button>
          ))}
          <small>
            <span /> Control stays off
          </small>
        </aside>
        <div className="walk-panel">
          <div ref={area} className="walk-body">
            <div className="walk-caption">
              Step {step + 1} of {steps.length}
            </div>
            <h2>{titles[step]}</h2>
            <fieldset disabled={blocked}>
              {step === 0 && (
                <>
                  <p>
                    Studio connects a Sony RM-IP500, DJI RS 3 Pro with RavenEye and a Pocket 6K through the
                    ATEM Mini Extreme ISO G2. You can work offline and come back for the equipment checks.
                  </p>
                  {rig && (
                    <div className="walk-actions">
                      <button
                        aria-pressed={!newRig}
                        disabled={changed}
                        onClick={() => {
                          fresh(false)
                          set(rig.plan)
                          edit(stamps(rig.marks))
                          tick({})
                          record({})
                        }}
                      >
                        Review saved rig
                      </button>
                      <button
                        aria-pressed={newRig}
                        disabled={changed}
                        onClick={() => {
                          fresh(true)
                          set(defaults)
                          edit(stamps())
                          tick({})
                          record({})
                        }}
                      >
                        New rig
                      </button>
                    </div>
                  )}
                  {current && !changed && parsed.success && target && (
                    <div className="walk-saved">
                      <button onClick={() => void checkSaved()}>
                        <Radio />
                        {pending ? 'Checking…' : 'Check saved connections'}
                      </button>
                      <p>
                        Checks three routes{drivers?.mac ? ' and reads HDMI 6 capabilities' : ''}. No
                        movement. Allow Local Network if asked.
                      </p>
                    </div>
                  )}
                  {field('site', 'Rig name')}
                  {field('lens', 'Mounted lens')}
                  {!current && (
                    <div className="walk-flow">
                      <span>
                        <Radio />
                        Sony 01-05
                      </span>
                      <ChevronRight />
                      <span>
                        <Wifi />
                        RavenEye
                      </span>
                      <ChevronRight />
                      <span>
                        <Camera />
                        HDMI 6
                      </span>
                    </div>
                  )}
                  <p>
                    {current
                      ? 'You are reviewing the selected profile. Changes save as a new rig with a new name. Existing presets and settings stay with the original.'
                      : 'Give each camera and lens combination its own profile. Save at the review step.'}
                  </p>
                </>
              )}
              {step === 1 && (
                <>
                  <p>
                    Keep the production Ethernet, RavenEye Wi-Fi and switcher network connected. Each uses
                    its own route. Leave their addresses and wiring in place.
                  </p>
                  <div className="walk-list">
                    {[
                      ['Built-in bridge', drivers?.sdk],
                      ['ATEM Switchers', drivers?.atem],
                      ...(drivers?.mac ? [['Desktop Video', drivers.video]] : []),
                    ].map(([name, ok]) => (
                      <div key={String(name)}>
                        <span>{String(name)}</span>
                        <b>{!drivers ? 'Checking…' : ok ? 'Detected' : 'Missing'}</b>
                      </div>
                    ))}
                  </div>
                  <div className="walk-actions">
                    <button onClick={() => details(true)}>Check software &amp; drivers</button>
                  </div>
                  {drivers?.mac ? (
                    <>
                      <h3>Allow local network access</h3>
                      <p>
                        On your first route check, click <b>Allow</b> for PTZ Thief. If you already
                        declined, enable <b>PTZ Thief</b> in System Settings → Privacy &amp; Security →
                        Local Network. Return here and repeat the check.
                      </p>
                      <p>
                        Already allowed or seeing multiple copies? Leave the switches alone. Locate this
                        copy, reopen it, then choose <b>Your rig → Check saved connections</b>. This checks
                        access with controls off.
                      </p>
                      <div className="walk-actions">
                        <button onClick={() => void window.ptz.revealApp()}>
                          Show this copy in Finder
                        </button>
                        <button onClick={() => void window.ptz.networkSettings()}>
                          Open Local Network settings <ExternalLink />
                        </button>
                      </div>
                    </>
                  ) : (
                    <p>
                      Use the trusted production network. Confirm Windows permits PTZ Thief to communicate
                      on the selected adapters. The Windows focus adapter is experimental.
                    </p>
                  )}
                </>
              )}
              {step === 2 && (
                <>
                  <p>
                    Read the controller’s own IP from its network settings. Choose this computer’s
                    production Ethernet adapter. The Sony sends camera 5 commands to the computer address
                    shown below.
                  </p>
                  {adapter('sony')}
                  <p>
                    Check group <b>1</b>, camera <b>5</b> on the RM-IP500. Leave a working registration and
                    any existing Companion relay in place. If another camera owns 01-05, stop here.
                  </p>
                  <details>
                    <summary>Registering a new controller</summary>
                    <p>
                      Schedule downtime. Windows RM-IP Setup Tool must first see the bridge in Camera →
                      Refresh. A new slot needs a separate temporary discovery responder. If absent, stop.
                      Never move camera 4 using CHANGE.
                    </p>
                    <p>
                      Enable MAINTENANCE → UPDATE MODE. Refresh Controller, select the Sony and export
                      Camera Table. For an empty 01-05, select the virtual camera. Apply only that row.
                      Check the table after restart and turn UPDATE MODE off.
                    </p>
                  </details>
                  {manualCheck(2)}
                </>
              )}
              {step === 3 && (
                <>
                  <p>
                    Keep Ethernet connected. Join the RavenEye Wi-Fi on this computer. Enter the
                    transmitter’s address from the working connection. This profile uses UDP 9005.
                  </p>
                  {adapter('raveneye')}
                  <p>
                    Off air and with clear travel, verify pan, tilt and release in Ronin. If already
                    verified, leave Ronin closed. The bridge opens the control session only at handoff.
                  </p>
                  {manualCheck(3)}
                </>
              )}
              {step === 4 && (
                <>
                  <p>
                    The DJI motor drives the <b>zoom ring</b>. Preserve its existing calibration. Use raw
                    motor readings for this mounting. W is the wider view and T is the tighter view.
                  </p>
                  <p>
                    Record the measured ends first. Choose working stops within them, in the same direction.
                    Leave all four blank if unknown. A profile without marks can be saved, but Studio
                    requires them.
                  </p>
                  <div className="walk-fields">
                    {(['start', 'end', 'wide', 'tele'] as const).map((k, i) => (
                      <label key={k}>
                        {['Measured wide end', 'Measured tele end', 'Working W stop', 'Working T stop'][i]}
                        <input
                          type="number"
                          min="0"
                          max="65535"
                          placeholder="Raw count"
                          value={values[k]}
                          onChange={(e) => {
                            edit({ ...values, [k]: e.target.value })
                            tick({ ...confirm, 4: false })
                          }}
                        />
                      </label>
                    ))}
                  </div>
                  {range.success ? (
                    manualCheck(4)
                  ) : Object.values(values).some(Boolean) ? (
                    <Notice tone="bad">
                      Use distinct whole counts from 0 to 65535. Keep W and T inside the measured range in
                      the same direction.
                    </Notice>
                  ) : null}
                  <div>
                    <button
                      onClick={() => {
                        edit(stamps())
                        tick({ ...confirm, 4: false })
                      }}
                    >
                      Clear draft marks
                    </button>
                  </div>
                  <p>
                    Use Lens marks for a verified reading from a connected bridge. Never use focal lengths
                    in millimeters here.
                  </p>
                </>
              )}
              {step === 5 && (
                <>
                  <p>
                    Open ATEM Software Control and check that the Pocket 6K is on HDMI <b>6</b>. Enter the
                    switcher address and choose its network adapter. Sony slot 5 is separate.
                  </p>
                  {adapter('atem')}
                  <p>
                    {drivers?.mac
                      ? 'Check HDMI 6 reads the model and focus capabilities without sending a lens command.'
                      : 'The route check only confirms the computer path.'}{' '}
                    Off air, make a small manual adjustment on the Camera 6 page in ATEM Software Control.
                    Watch a detailed subject.
                  </p>
                  {manualCheck(5)}
                </>
              )}
              {step === 6 && (
                <>
                  {drivers?.mac ? (
                    <>
                      <p>
                        Check the existing <b>Thunderbolt Out</b> assignment on your ATEM. Use Camera 6 for
                        the Pocket 6K. Leave Program and Preview untouched.
                      </p>
                      <div className="walk-flow">
                        <span>HDMI 6</span>
                        <ChevronRight />
                        <span>Thunderbolt Out</span>
                        <ChevronRight />
                        <span>PTZ Thief</span>
                      </div>
                      <p>
                        Thunderbolt preview opens automatically on a compatible Mac. Allow camera access for
                        the frame helper. If your ATEM uses USB, choose <b>Webcam / ATEM USB</b> above the
                        picture and select the correct video device. Check the live picture before saving a
                        shot.
                      </p>
                      {!drivers.video && <button onClick={() => details(true)}>Check Desktop Video</button>}
                    </>
                  ) : (
                    <p>
                      Choose Webcam / ATEM USB and select your ATEM video device. Confirm Camera 6 in the
                      picture. Automatic picture checks are available on compatible Macs.
                    </p>
                  )}
                  {manualCheck(6)}
                </>
              )}
              {step === 7 && (
                <>
                  <p>
                    Green checks reflect local results and your confirmations in this walkthrough. Open a
                    row to revisit it. Saving never starts the bridge.
                  </p>
                  {proof.sony?.ok && proof.raveneye?.ok && proof.atem?.ok && (
                    <Notice tone="good">
                      All three routes matched.
                      {drivers?.mac ? ' The ATEM reported HDMI 6 lens control.' : ''} Verify the Sony
                      selection and physical controls separately.
                    </Notice>
                  )}
                  <div className="walk-list">
                    {summary.map((s, i) => (
                      <button key={i} onClick={() => jump(i)}>
                        {progress[i] ? <CircleCheck /> : <CircleDashed />}
                        {steps[i]}
                        <b>{s}</b>
                        <ChevronRight />
                      </button>
                    ))}
                  </div>
                  {altered && (
                    <Notice>
                      Changing this rig creates a separate profile. Choose a new name. Presets and Companion
                      pairing stay with the original.
                    </Notice>
                  )}
                  {!target && (
                    <Notice tone="bad">
                      This saved rig uses a different destination. Choose a Studio profile in Rig setup.
                    </Notice>
                  )}
                  <p>
                    When the checks are complete, quit Ronin, close any older bridge and select{' '}
                    <b>Connect</b>. Verify all targets. Studio starts disarmed. Keep Camera 6 off air and
                    select 5 on the Sony. Confirm yellow, clear travel and a physical stop before choosing{' '}
                    <b>Arm controls</b>.
                  </p>
                </>
              )}
            </fieldset>
          </div>
          {(feedback || discard) && (
            <div className="walk-message" role="status">
              {discard ? 'Discard the unsaved edits to this setup?' : feedback}
            </div>
          )}
          <div className="walk-foot">
            {discard ? (
              <>
                <button onClick={() => ask(false)}>Keep editing</button>
                <button onClick={leave}>Discard edits</button>
              </>
            ) : (
              <>
                <button
                  className="quiet"
                  disabled={blocked}
                  onClick={() => (step ? jump(step - 1) : leave())}
                >
                  {step ? (
                    <>
                      <ArrowLeft />
                      Back
                    </>
                  ) : (
                    'Close guide'
                  )}
                </button>
                <button
                  className="primary"
                  disabled={blocked}
                  onClick={() => (step === 7 ? void finish() : jump(step + 1))}
                >
                  {step === 7
                    ? !changed && current
                      ? 'Return to Control'
                      : altered
                        ? 'Save as new rig'
                        : 'Save rig'
                    : steps[step + 1]}
                  <ArrowRight />
                </button>
              </>
            )}
          </div>
        </div>
      </div>
      {show && <SetupCheck close={() => details(false)} />}
    </Dialog>
  )
}
