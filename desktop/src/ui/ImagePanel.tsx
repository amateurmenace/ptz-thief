import { record } from './Journal.tsx'
import { useEffect, useRef, useState } from 'react'
import { X, RefreshCw, ScanLine, ChevronRight } from 'lucide-react'
import type { Status } from '../core/status.ts'
import type { PreviewInput } from '../core/studio.ts'
import { exposureMeter, exposureSuggestion } from './Scene.ts'

type Key = NonNullable<PreviewInput['setting']>
type Row = {
  key: Key
  label: string
  min: number
  max: number
  step: number
  index?: number
  scale?: number
  unit?: string
  choices?: string[]
}
const exposure: Row[] = [
  {
    key: 'ae',
    label: 'Auto exposure',
    min: 0,
    max: 4,
    step: 1,
    choices: ['Manual', 'Iris', 'Shutter', 'Iris then shutter', 'Shutter then iris'],
  },
  { key: 'iris', label: 'Iris · open', min: 0, max: 100, step: 0.1, scale: 100, unit: '%' },
  { key: 'iso', label: 'ISO', min: 100, max: 25600, step: 1 },
  { key: 'db', label: 'Sensor gain', min: -12, max: 36, step: 1, unit: ' dB' },
  { key: 'duration', label: 'Shutter', min: 1, max: 42000, step: 1, unit: ' µs' },
  { key: 'speed', label: 'Shutter speed', min: 60, max: 5000, step: 1 },
  { key: 'angle', label: 'Shutter angle', min: 1, max: 360, step: 0.01, scale: 0.01, unit: '°' },
]
const color: Row[] = [
  { key: 'wb', label: 'Temperature', min: 3200, max: 5600, step: 1, unit: ' K' },
  { key: 'wb', label: 'Tint', index: 1, min: -50, max: 50, step: 1 },
  { key: 'color', label: 'Saturation', index: 1, min: 0, max: 200, step: 0.1, unit: '%', scale: 100 },
  { key: 'color', label: 'Hue', min: -100, max: 100, step: 0.1, unit: '%', scale: 100 },
  { key: 'contrast', label: 'Contrast', index: 1, min: 0, max: 200, step: 0.1, unit: '%', scale: 100 },
  { key: 'contrast', label: 'Pivot', min: 0, max: 100, step: 0.1, unit: '%', scale: 100 },
  { key: 'mix', label: 'Luma mix', min: 0, max: 100, step: 0.1, unit: '%', scale: 100 },
  { key: 'detail', label: 'Sharpening', min: 0, max: 3, step: 1, choices: ['Off', 'Low', 'Medium', 'High'] },
]
const grade = { lift: 2, gamma: 4, gain: 16, offset: 8 }
const tabs = ['Exposure', 'Color', 'Grade'] as const
function display(row: Row, n: number) {
  if (row.choices) return row.choices[n]
  if (row.key === 'speed') return '1/' + n + ' s'
  const v = n * (row.scale ?? 1)
  return +v.toFixed(row.step === 1 ? 0 : row.step === 0.1 ? 1 : 3) + (row.unit ?? '')
}
type Props = {
  history: Map<string, { before: number; after: number }>
  preview: HTMLElement
  s: Status
  stamp: string
  ready: boolean
  inspect: boolean
  thunderbolt: boolean
  close: () => void
  balance?: () => void
}
export function ImagePanel({
  history,
  preview,
  s,
  stamp,
  ready,
  inspect,
  thunderbolt,
  close,
  balance,
}: Props) {
  const canRead = ready || inspect
  const [tab, select] = useState<(typeof tabs)[number]>('Exposure')
  const [group, pick] = useState<keyof typeof grade>('lift')
  const [request, setRequest] = useState('')
  const [confirmReset, confirm] = useState(false)
  const [resetting, reset] = useState<Row[]>([])
  const pending = useRef<{ row: Row; old: number; value: number } | null>(null)
  function keyOf(row: Row) {
    return row.key + '.' + (row.index ?? 0)
  }
  function resetValue(row: Row) {
    const before = history.get(keyOf(row))
    const n = sample?.[row.key]?.[row.index ?? 0]
    if (!before || n == null || Math.abs(n - before.after) > 0.00051 || Math.abs(before.before - n) < 0.00001)
      return
    return before.before
  }
  const [write, setWrite] = useState('')
  const [note, say] = useState('')
  const [active, edit] = useState<Row>()
  const [draft, type] = useState('')
  const [metering, meter] = useState(false)
  const [auto, proposal] = useState<ReturnType<typeof exposureSuggestion>>()
  const [reference, calibrate] = useState<{ iso: number; db: number }>()
  const [iso, setIso] = useState('')
  const root = useRef<HTMLDivElement>(null)
  const current = useRef(stamp)
  current.current = stamp
  const raw = s.sony_control?.image_sample
  const sample = canRead && raw && request && raw[0] === request ? raw[1] : null
  const changed = color.filter((row) => resetValue(row) != null)
  const prev = active ? sample?.[active.key]?.[active.index ?? 0] : undefined
  const value = active
    ? active.step === 1
      ? Number(draft)
      : Math.round((Number(draft) / (active.scale ?? 1)) * 1000000) / 1000000
    : NaN
  const valid =
    active &&
    prev != null &&
    draft.trim() &&
    isFinite(value) &&
    +draft >= active.min &&
    +draft <= active.max &&
    (active.step !== 1 || Number.isInteger(value)) &&
    (active.key !== 'angle' || Number.isInteger(value)) &&
    Math.abs(value - prev) > 0.00001
  const clear = () => {
    meter(false)
    proposal(undefined)
    edit(undefined)
  }
  function load(message = '') {
    clear()
    const id = crypto.randomUUID()
    setRequest(id)
    say(message)
    void window.ptz
      .previewDrive({
        id,
        stamp: current.current,
        phase: 'start',
        channel: 'image_read',
        at: Date.now(),
        x: 0,
        y: 0,
      })
      .then((r) => {
        if (r.error) {
          setRequest('')
          record('Image read', r.error, true)
          say(r.error)
        }
      })
      .catch(() => {
        setRequest('')
        say('Could not read HDMI 6.')
      })
  }
  useEffect(() => {
    if (canRead) load(ready ? '' : 'Read only · Arm controls to edit.')
    else {
      clear()
      setRequest('')
      setWrite('')
      reset([])
      confirm(false)
      pending.current = null
      say('Arm controls, select 5 and release the joystick.')
    }
  }, [canRead, ready])
  const receipt = s.last_atem_command
  const result =
    write && receipt?.image_set === write
      ? receipt.refused
        ? 'refused'
        : receipt.sdk_accepted
          ? 'accepted'
          : ''
      : ''
  useEffect(() => {
    if (!write) return
    const timer = window.setTimeout(
      () => {
        const op = pending.current
        pending.current = null
        if (result === 'accepted' && op && color.includes(op.row)) {
          const key = keyOf(op.row)
          const last = history.get(key)
          const before = last && Math.abs(op.old - last.after) <= 0.00051 ? last.before : op.old
          if (before === op.value) history.delete(key)
          else history.set(key, { before, after: op.value })
        } else reset([])
        setWrite('')
        if (result)
          load(
            result === 'accepted'
              ? 'ATEM accepted · check picture'
              : 'Value changed or refused · review settings',
          )
        else say('Unconfirmed. Refresh to check HDMI 6.')
      },
      result ? 360 : 2400,
    )
    return () => window.clearTimeout(timer)
  }, [write, result])
  useEffect(() => {
    if (!request || sample || write) return
    const timer = window.setTimeout(() => {
      say('No image readings. Try Refresh.')
      setRequest('')
    }, 2400)
    return () => window.clearTimeout(timer)
  }, [request, !!sample, write])
  function apply(row: Row, n: number) {
    if (!ready || !sample || !sample[row.key] || write || document.hidden || !document.hasFocus()) return
    const id = crypto.randomUUID()
    const component = row.index ?? 0
    const previous = sample[row.key][component] ?? 0
    pending.current = { row, old: previous, value: n }
    confirm(false)
    setWrite(id)
    clear()
    say('Requesting ' + row.label + '…')
    void window.ptz
      .previewDrive({
        channel: 'image_set',
        setting: row.key,
        component,
        previous,
        value: n,
        reading: request,
        stamp: current.current,
        phase: 'start',
        x: 0,
        y: 0,
        id,
        at: Date.now(),
      })
      .then((r) => {
        if (r.error) {
          reset([])
          pending.current = null
          setWrite('')
          record('Image write', r.error, true)
          say(r.error)
        }
      })
      .catch(() => {
        reset([])
        pending.current = null
        setWrite('')
        say('No HDMI 6 confirmation.')
      })
  }
  // Consume one verified setting per SDK reading. Never resume a reset
  // across a failed request, stale value or focus loss.
  useEffect(() => {
    if (!resetting.length) return
    const cancel = () => {
      reset([])
      say('Reset stopped. Check current settings.')
    }
    window.addEventListener('blur', cancel)
    if (!write && sample && request) {
      const [next, ...rest] = resetting
      const v = resetValue(next)
      if (v === undefined || !ready || !document.hasFocus() || document.hidden) cancel()
      else {
        reset(rest)
        apply(next, v)
      }
    } else if (!request && !write) cancel()
    return () => window.removeEventListener('blur', cancel)
  }, [resetting, request, write, !!sample, ready])
  const iris = sample?.iris?.[0]
  useEffect(() => {
    if (!metering || iris == null || !thunderbolt || !ready) return
    let last = ''
    const readings: number[][] = []
    const timer = window.setInterval(() => {
      const img = preview.querySelector<HTMLImageElement>('img[data-ready="true"]')
      if (!img?.complete || !img.naturalWidth || img.currentSrc === last) return
      last = img.currentSrc
      try {
        const c = document.createElement('canvas')
        c.width = 128
        c.height = 72
        const ctx = c.getContext('2d', { willReadFrequently: true })!
        ctx.drawImage(img, 0, 0, 128, 72)
        readings.push(exposureMeter(ctx.getImageData(0, 0, 128, 72).data, 128))
        if (readings.length === 3) {
          proposal(exposureSuggestion(readings, iris))
          meter(false)
        }
      } catch (e) {
        meter(false)
        say(e instanceof Error ? e.message : 'Check the picture.')
      }
    }, 90)
    const end = window.setTimeout(() => {
      meter(false)
      say('Need three fresh Thunderbolt frames.')
    }, 3500)
    return () => {
      clearInterval(timer)
      clearTimeout(end)
    }
  }, [metering, iris, thunderbolt, ready])
  useEffect(() => {
    if (!auto) return
    const expiry = window.setTimeout(() => {
      proposal(undefined)
      say('Estimate expired. Meter again.')
    }, 10000)
    return () => clearTimeout(expiry)
  }, [auto])
  const rows: Row[] =
    tab === 'Exposure'
      ? exposure
      : tab === 'Color'
        ? color
        : ['Red', 'Green', 'Blue', 'Luma'].map((label, index) => ({
            key: group,
            index,
            label,
            min: group === 'gain' ? 0 : -grade[group],
            max: grade[group],
            step: 0.001,
          }))
  const db = sample?.db?.[0]
  const target = reference && +iso > 0 ? Math.round(reference.db + 6 * Math.log2(+iso / reference.iso)) : NaN
  const usableIso = Number.isInteger(+iso) && +iso >= 100 && +iso <= 25600
  return (
    <div className="image-panel" role="region" aria-label="Camera image settings" ref={root}>
      <header>
        <strong>Image</strong>
        <small>HDMI 6</small>
        <button
          aria-label="Refresh image settings"
          disabled={!canRead || !!write || !!resetting.length}
          onClick={() => load(ready ? '' : 'Read only · Arm controls to edit.')}
        >
          <RefreshCw />
        </button>
        <button aria-label="Close image settings" onClick={close}>
          <X />
        </button>
      </header>
      <div className="image-tabs">
        {tabs.map((t) => (
          <button
            key={t}
            aria-pressed={t === tab}
            disabled={!!resetting.length}
            onClick={() => {
              select(t)
              confirm(false)
              clear()
            }}
          >
            {t}
          </button>
        ))}
      </div>
      <div className="image-scroll">
        {note && <p role="status">{note}</p>}
        {ready && sample && !write && <p>Apply changes the Camera 6 picture immediately.</p>}
        {!sample && canRead && !write && !note && <p>Reading HDMI 6…</p>}
        {sample && !write && (
          <>
            {tab === 'Grade' && (
              <div className="image-tabs">
                {(Object.keys(grade) as (keyof typeof grade)[]).map((k) => (
                  <button
                    key={k}
                    aria-pressed={group === k}
                    onClick={() => {
                      clear()
                      pick(k)
                    }}
                  >
                    {k}
                  </button>
                ))}
              </div>
            )}
            {tab === 'Color' && ready && balance && (
              <button className="meter-shot" onClick={balance}>
                White balance tools <ChevronRight />
              </button>
            )}
            {tab === 'Color' && (
              <div className="color-undo">
                {confirmReset ? (
                  <>
                    <span>
                      Restore {changed.length} settings to their values before edits in this session?
                    </span>
                    <button onClick={() => confirm(false)}>Cancel</button>
                    <button
                      className="primary"
                      disabled={!ready || !changed.length}
                      onClick={() => {
                        confirm(false)
                        clear()
                        reset(changed)
                      }}
                    >
                      Confirm reset
                    </button>
                  </>
                ) : (
                  <>
                    <span>Undo this session’s color edits</span>
                    <button disabled={!ready || !changed.length} onClick={() => confirm(true)}>
                      Reset all
                    </button>
                  </>
                )}
              </div>
            )}
            {tab === 'Exposure' && (
              <>
                {ready && sample.autoIris && (
                  <button
                    className="meter-shot"
                    onClick={() => apply({ key: 'autoIris', min: 0, max: 1, step: 1, label: 'Auto iris' }, 1)}
                  >
                    Camera auto iris · once
                  </button>
                )}
                <button
                  className="meter-shot"
                  disabled={!ready || !thunderbolt || iris == null || metering || !!sample.ae?.[0]}
                  onClick={() => {
                    clear()
                    say('')
                    meter(true)
                  }}
                >
                  <ScanLine />
                  {metering ? 'Measuring…' : 'Auto exposure · once'}
                </button>
                {!thunderbolt || iris == null ? (
                  <p>Requires Thunderbolt and adjustable iris.</p>
                ) : auto ? (
                  <div className="meter-reading">
                    <p>
                      Midtones {auto.light}% · {auto.clipping}% near white
                    </p>
                    {auto.value === iris ? (
                      <p>
                        {auto.limited
                          ? 'Iris at limit. Check gain or lighting.'
                          : 'Exposure looks balanced. Keep iris.'}
                      </p>
                    ) : (
                      <button className="primary" onClick={() => apply(exposure[1], auto.value)}>
                        Apply iris {display(exposure[1], iris)} → {display(exposure[1], auto.value)}
                      </button>
                    )}
                  </div>
                ) : (
                  <p>
                    {sample.ae?.[0]
                      ? 'Switch auto exposure to Manual to meter.'
                      : 'Measures three frames. Review before applying.'}
                  </p>
                )}
              </>
            )}
            {rows.map((row) => {
              const n = sample[row.key]?.[row.index ?? 0]
              if (n == null) return null
              const expanded = tab === 'Exposure'
              const selected = active?.key === row.key && active.index === row.index
              const orig = String(+(n * (row.scale ?? 1)).toFixed(row.step === 1 ? 0 : 3))
              const input = selected ? draft : orig
              const update = (v: string) => {
                edit(row)
                type(v)
                proposal(undefined)
                meter(false)
                confirm(false)
              }
              const resetTo = tab === 'Color' ? resetValue(row) : undefined
              const title = (
                <>
                  <span>{row.label}</span>
                  <b>{row.key === 'duration' ? '1/' + Math.round(1e6 / n) + ' s' : display(row, n)}</b>
                </>
              )
              return (
                <div
                  className={'image-row' + (expanded ? ' exposure-control' : '')}
                  key={row.key + row.label}
                >
                  <div className="adjust-title">
                    {expanded ? (
                      <div>{title}</div>
                    ) : (
                      <button
                        disabled={!ready}
                        aria-expanded={selected}
                        onClick={() => {
                          clear()
                          say('')
                          if (!selected) update(orig)
                        }}
                      >
                        {title}
                        <ChevronRight />
                      </button>
                    )}
                    {tab === 'Color' && (
                      <button
                        className="reset-color"
                        aria-label={'Reset ' + row.label}
                        title={
                          resetTo == null
                            ? 'No applied edit in this session'
                            : 'Restore ' + display(row, resetTo)
                        }
                        disabled={!ready || (resetTo == null && (!selected || draft === orig))}
                        onClick={() => {
                          clear()
                          if (resetTo != null) apply(row, resetTo)
                        }}
                      >
                        Reset
                      </button>
                    )}
                  </div>
                  {(selected || expanded) && (
                    <fieldset disabled={!ready} className="image-edit">
                      {row.key === 'duration' && (
                        <div className="image-tabs">
                          {[50, 60, 100, 120].map((h) => (
                            <button key={h} onClick={() => update(String(Math.round(1e6 / h)))}>
                              1/{h}
                            </button>
                          ))}
                        </div>
                      )}
                      {row.choices ? (
                        <select aria-label={row.label} value={input} onChange={(e) => update(e.target.value)}>
                          {row.choices.map((opt, i) => (
                            <option key={i} value={i}>
                              {opt}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <>
                          <input
                            aria-label={row.label + ' slider'}
                            type="range"
                            min={row.min}
                            max={row.max}
                            step={row.step}
                            value={input}
                            onChange={(e) => update(e.target.value)}
                          />
                          <label>
                            <input
                              aria-label={row.label + ' value'}
                              type="number"
                              value={input}
                              min={row.min}
                              max={row.max}
                              step={row.step}
                              onChange={(e) => update(e.target.value)}
                            />
                            {row.unit}
                          </label>
                        </>
                      )}
                      <button
                        className="primary"
                        disabled={!selected || !valid}
                        onClick={() => apply(row, value)}
                      >
                        Apply
                      </button>
                    </fieldset>
                  )}
                </div>
              )
            })}
            {tab === 'Exposure' && ready && !sample.iso && db != null && (
              <details className="iso-reference">
                <summary>ISO via gain · estimated</summary>
                <p>
                  {reference
                    ? 'Reference ISO ' +
                      reference.iso +
                      ' at ' +
                      reference.db +
                      ' dB. About 6 dB per stop. Confirm ISO on the camera.'
                    : 'ATEM reports dB. Enter the ISO shown on the camera now to set a reference for this panel.'}
                </p>
                <label>
                  {reference ? 'Target ISO' : 'Current ISO'}
                  <input
                    type="number"
                    aria-label={reference ? 'Target ISO' : 'Current ISO'}
                    min="100"
                    max="25600"
                    value={iso}
                    onChange={(e) => setIso(e.target.value)}
                  />
                </label>
                {reference ? (
                  <>
                    <button
                      disabled={!usableIso || target === db || target < -12 || target > 36}
                      onClick={() => apply(exposure[3], target)}
                    >
                      Apply {usableIso ? target + ' dB' : 'gain'}
                    </button>
                    <button
                      onClick={() => {
                        calibrate(undefined)
                        setIso('')
                      }}
                    >
                      Clear
                    </button>
                  </>
                ) : (
                  <button
                    disabled={!usableIso}
                    onClick={() => {
                      calibrate({ db, iso: +iso })
                      setIso('')
                    }}
                  >
                    Set reference
                  </button>
                )}
              </details>
            )}
            {tab === 'Exposure' && !sample.ae && <p>Continuous auto exposure unavailable on this input.</p>}
            {!rows.some((r) => sample[r.key]) && <p>These settings are unavailable on this input.</p>}
          </>
        )}
      </div>
    </div>
  )
}
