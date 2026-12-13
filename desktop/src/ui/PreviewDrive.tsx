import { ImagePanel } from './ImagePanel.tsx'
import { Aperture } from 'lucide-react'
import { scenePatch } from './Scene.ts'
import { useEffect, useRef, useState, type PointerEvent, type KeyboardEvent } from 'react'
import { FocusWheel } from './FocusWheel.tsx'
import { Crosshair, Focus, Pipette, X } from 'lucide-react'
import type { PreviewInput } from '../core/studio.ts'
import type { Status } from '../core/status.ts'

type Channel = PreviewInput['channel']
type Gesture = {
  channel: Channel
  id: string
  x: number
  y: number
  origin: number[]
  pointer: number
  active: boolean
  busy: boolean
  timer: number
}
const clamp = (n: number) => Math.max(-1, Math.min(1, n))
const shape = (v: number) => (Math.abs(v) < 0.06 ? 0 : Math.sign(v) * Math.pow(Math.abs(v), 1.35))

// Estimate a bounded correction for a neutral, midtone card in display RGB.
// This is deliberately a proposal. A graded image cannot recover the illuminant.
export function cardPatch(data: Uint8ClampedArray) {
  const sums = [0, 0, 0],
    low = [255, 255, 255],
    high = [0, 0, 0]
  for (let i = 0; i < data.length; i += 4)
    for (let j = 0; j < 3; j++) {
      sums[j] += data[i + j]
      low[j] = Math.min(low[j], data[i + j])
      high[j] = Math.max(high[j], data[i + j])
    }
  const rgb = sums.map((n) => (n * 4) / data.length)
  if (Math.min(...low) < 50 || Math.max(...high) > 235)
    throw Error('Card too dark or bright. Adjust lighting and retry.')
  if (high.some((v, i) => v - low[i] > 22) || Math.max(...rgb) / Math.min(...rgb) > 1.6)
    throw Error('Use a plain, evenly lit neutral card.')
  return rgb
}
export function correction(k: number, tint: number, [r, g, b]: number[]): [number, number] {
  const red = Math.log(r / b)
  const green = Math.log(g / Math.sqrt(r * b))
  const temp = Math.round(1e6 / (1e6 / k + 240 * red) / 10) * 10
  const next = Math.abs(r - b) < 3 ? k : Math.max(2500, k - 600, Math.min(10000, k + 600, temp))
  const t = Math.abs(g - Math.sqrt(r * b)) < 2 ? tint : tint + Math.round(95 * green)
  return [next, Math.max(-50, tint - 8, Math.min(50, tint + 8, t))]
}

export function PreviewDrive({
  s,
  stamp,
  live,
  enabled,
  thunderbolt,
}: {
  thunderbolt?: boolean
  s: Status
  stamp: string
  live: boolean
  enabled: boolean
}) {
  const [panel, drawer] = useState(false)
  useEffect(() => {
    if (!enabled) drawer(false)
  }, [enabled])
  const [open, show] = useState(false)
  const [confirm, whiteCard] = useState(false)
  const [note, say] = useState('')
  const [dial, draw] = useState<{
    channel: Channel
    x: number
    y: number
    origin: number[]
  }>()
  const ref = useRef<Gesture | null>(null)
  const ready =
    enabled &&
    live &&
    s.armed &&
    !s.route_fault &&
    !!s.sony.activity?.virtual_tally &&
    !s.presets?.moving_to &&
    !s.pictures?.pending &&
    !s.sony_control?.held.length &&
    (!s.owner || s.owner === 'page')
  const af = s.sony_control?.one_push_available
  const native = s.sony_control?.awb_available
  const card = !!thunderbolt && !!s.sony_control?.card_available
  const manual = !!s.sony_control?.card_available
  const wb = native || manual
  type Mode = 'native' | 'spot' | 'scene' | 'manual'
  const [wbMode, mode] = useState<Mode>('spot')
  const [point, positionBox] = useState([0.5, 0.5])
  const [kelvin, setK] = useState('4300')
  const [method, select] = useState(() => {
    const name = localStorage.getItem('focus-mode')
    return name === 'slider' || name === 'steps' ? name : 'wheel'
  })
  const [increment, setIncrement] = useState(1)
  function resetReading() {
    meterId('')
    color(undefined)
    reject('')
  }
  function spot(e: PointerEvent<HTMLDivElement>) {
    if (e.type === 'pointerdown') {
      if (e.button !== 0 || !e.isPrimary) return
      e.currentTarget.setPointerCapture(e.pointerId)
    } else if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
    const b = e.currentTarget.getBoundingClientRect()
    resetReading()
    positionBox([
      Math.max(0.06, Math.min(0.94, (e.clientX - b.left) / b.width)),
      Math.max(0.06, Math.min(0.94, (e.clientY - b.top) / b.height)),
    ])
  }
  async function manualWB() {
    const k = Number(kelvin)
    if (!ready || !manual || !Number.isInteger(k) || k < 3200 || k > 5600) return
    const id = crypto.randomUUID()
    whiteCard(false)
    submittedId(id)
    say('Requesting ' + k + ' K…')
    const r = await window.ptz
      .previewDrive({ channel: 'kelvin', id, phase: 'start', stamp, at: Date.now(), kelvin: k, x: 0, y: 0 })
      .catch(() => ({ error: 'Check Camera 6 white balance' }))
    if (r.error) {
      submittedId('')
      say(r.error)
    }
  }
  const [meter, meterId] = useState('')
  const [cardColor, color] = useState<number[]>()
  const [cardError, reject] = useState('')
  const box = useRef<HTMLDivElement>(null)
  const pair = s.sony_control?.card_sample
  const proposal =
    pair && pair[0] === meter && cardColor ? correction(pair[1], pair[2], cardColor) : undefined
  const [submitted, submittedId] = useState('')
  useEffect(() => {
    const last = s.last_atem_command
    if (submitted && last?.card === submitted && (last.refused || last.sdk_accepted)) {
      say(
        last.refused
          ? 'Camera settings changed or refused. Measure again.'
          : 'HDMI 6 accepted the correction · Check color',
      )
      submittedId('')
    }
  }, [submitted, s.last_atem_command])
  useEffect(() => {
    if (!confirm || !ready || !meter || !card) {
      meterId('')
      color(undefined)
      return
    }
    const scene = wbMode === 'scene'
    const readings: number[][] = []
    let previous = ''
    const timer = window.setInterval(() => {
      const img = box.current?.parentElement?.querySelector<HTMLImageElement>('img[data-ready="true"]')
      if (readings.length >= 3 || !img?.complete || !img.naturalWidth || img.currentSrc === previous) return
      previous = img.currentSrc
      try {
        const c = document.createElement('canvas')
        c.width = scene ? 128 : 20
        c.height = scene ? 72 : 20
        const ctx = c.getContext('2d', { willReadFrequently: true })!
        const w = img.naturalWidth,
          h = img.naturalHeight
        if (scene) ctx.drawImage(img, 0, 0, c.width, c.height)
        else
          ctx.drawImage(
            img,
            w * (point[0] - 0.06),
            h * (point[1] - 0.06),
            w * 0.12,
            h * 0.12,
            0,
            0,
            c.width,
            c.height,
          )
        const pixels = ctx.getImageData(0, 0, c.width, c.height).data
        const patch = scene ? scenePatch(pixels, c.width) : cardPatch(pixels)
        if (readings.some((row) => row.some((v, i) => Math.abs(v - patch[i]) > 5)))
          throw Error('Image changed. Hold steady and try again.')
        readings.push(patch)
        if (readings.length === 3) color(patch.map((_, i) => readings.reduce((v, row) => v + row[i] / 3, 0)))
      } catch (e) {
        reject(e instanceof Error ? e.message : 'Check the picture.')
        meterId('')
      }
    }, 60)
    const timer2 = window.setTimeout(() => {
      reject('Reading expired. Measure again.')
      meterId('')
    }, 10000)
    return () => {
      window.clearInterval(timer)
      window.clearTimeout(timer2)
    }
  }, [meter, ready, confirm, card, point, wbMode])
  async function measure() {
    if (!ready || !card) return
    const id = crypto.randomUUID()
    reject('')
    color(undefined)
    meterId(id)
    const result = await window.ptz
      .previewDrive({ id, channel: 'meter', phase: 'start', x: 0, y: 0, stamp, at: Date.now() })
      .catch(() => ({ error: 'No camera reading' }))
    if (result.error) {
      reject(result.error)
      meterId('')
    }
  }
  async function apply() {
    if (!ready || !card || !proposal || !meter) return
    whiteCard(false)
    submittedId(meter)
    say('Checking white balance…')
    const result = await window.ptz
      .previewDrive({
        id: meter,
        channel: 'card',
        phase: 'start',
        x: 0,
        y: 0,
        stamp,
        at: Date.now(),
        proposal,
      })
      .catch(() => ({ error: 'Could not confirm white balance' }))
    if (result.error) {
      say(result.error)
      submittedId('')
    }
  }
  const unavailable = !live
    ? 'Waiting for a live picture'
    : !s.armed
      ? 'Arm controls to move'
      : 'Wait for camera 5 and idle controls'
  function release(g: Gesture) {
    if (!g.active) return
    g.active = false
    void window.ptz
      .previewDrive({
        phase: 'end',
        id: g.id,
        channel: g.channel,
        x: 0,
        y: 0,
        at: Date.now(),
        stamp,
      })
      .then((r) => {
        if (r.error) say(r.error)
      })
      .catch(() => say('Check the physical stop'))
  }
  function finish() {
    const g = ref.current
    if (g) {
      ref.current = null
      window.clearInterval(g.timer)
      release(g)
      draw(undefined)
    }
  }
  useEffect(() => {
    const cancel = () => {
      finish()
      whiteCard(false)
    }
    const hide = () => {
      if (document.hidden) cancel()
    }
    window.addEventListener('blur', cancel)
    document.addEventListener('visibilitychange', hide)
    return () => {
      window.removeEventListener('blur', cancel)
      document.removeEventListener('visibilitychange', hide)
      finish()
    }
  }, [])
  useEffect(() => {
    if (!ready || !open) {
      finish()
      whiteCard(false)
    }
  }, [ready, open])
  function sample(g: Gesture) {
    if (ref.current !== g || g.busy || !ready || !document.hasFocus()) return
    if (!g.x && !g.y) {
      release(g)
      return
    }
    const phase = g.active ? 'hold' : 'start'
    g.active = true
    g.busy = true
    window.ptz
      .previewDrive({
        id: g.id,
        channel: g.channel,
        phase,
        x: shape(g.x),
        y: shape(g.y),
        stamp,
        at: Date.now(),
      })
      .then((r) => {
        if (r.error && ref.current === g) {
          finish()
          say(r.error)
        }
      })
      .catch(() => {
        if (ref.current === g) {
          finish()
          say('Check the physical stop')
        }
      })
      .finally(() => {
        g.busy = false
      })
  }
  function start(channel: Channel, origin: number[], pointer: number) {
    say('')
    const g: Gesture = {
      channel,
      id: crypto.randomUUID(),
      x: 0,
      y: 0,
      origin,
      pointer,
      active: false,
      busy: false,
      timer: 0,
    }
    ref.current = g
    g.timer = window.setInterval(() => sample(g), 65)
    return g
  }
  function update(g: Gesture, x: number, y: number) {
    const old = g.x
    g.x = Math.abs(x) < 0.06 ? 0 : clamp(x)
    g.y = Math.abs(y) < 0.06 ? 0 : clamp(y)
    draw({ ...g })
    if (g.channel === 'zoom' && old * g.x < 0) {
      finish()
      say('Release and let zoom settle before reversing')
      return
    }
    if (!g.x && !g.y) release(g)
    else if (!g.active) sample(g)
  }
  function position(e: PointerEvent<HTMLElement>) {
    const g = ref.current
    if (!g || g.pointer !== e.pointerId) return
    const b = e.currentTarget.getBoundingClientRect()
    if (g.channel === 'pan_tilt') {
      update(g, (e.clientX - b.left - g.origin[0]) / 76, (g.origin[1] - e.clientY + b.top) / 76)
    } else update(g, (2 * (e.clientX - b.left)) / b.width - 1, 0)
  }
  function press(e: PointerEvent<HTMLElement>, channel: Channel) {
    if (!ready || confirm || e.button !== 0 || ref.current || !e.isPrimary) return
    e.preventDefault()
    const b = e.currentTarget.getBoundingClientRect()
    e.currentTarget.setPointerCapture(e.pointerId)
    start(channel, [e.clientX - b.left, e.clientY - b.top], e.pointerId)
    position(e)
  }
  function keys(e: KeyboardEvent<HTMLElement>, channel: Channel) {
    if (!ready || confirm || !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return
    e.preventDefault()
    if (ref.current || e.repeat) return
    const b = e.currentTarget.getBoundingClientRect()
    const g = start(channel, [b.width / 2, b.height / 2], -1)
    const amount = ['ArrowLeft', 'ArrowDown'].includes(e.key) ? -0.32 : 0.32
    const vertical = channel === 'pan_tilt' && ['ArrowUp', 'ArrowDown'].includes(e.key)
    update(g, vertical ? 0 : amount, vertical ? amount : 0)
  }
  function handlers(channel: Channel) {
    const up = (e: PointerEvent<HTMLElement>) => {
      if (ref.current?.pointer === e.pointerId) finish()
    }
    return {
      tabIndex: ready && !confirm ? 0 : -1,
      'aria-disabled': !ready || confirm,
      onPointerDown: (e: PointerEvent<HTMLElement>) => press(e, channel),
      onPointerMove: position,
      onPointerUp: up,
      onPointerCancel: up,
      onLostPointerCapture: up,
      onKeyDown: (e: KeyboardEvent<HTMLElement>) => keys(e, channel),
      onKeyUp: () => {
        if (ref.current?.pointer === -1) finish()
      },
      onBlur: finish,
    }
  }
  async function trigger(channel: 'af' | 'awb') {
    if (!ready || ref.current) return
    whiteCard(false)
    try {
      const result = await window.ptz.previewDrive({
        id: crypto.randomUUID(),
        phase: 'start',
        channel,
        x: 0,
        y: 0,
        at: Date.now(),
        stamp,
      })
      say(
        result.error ||
          (channel === 'af'
            ? 'Autofocus requested · Check sharpness'
            : 'White balance requested · Check color'),
      )
    } catch {
      say('Camera request unconfirmed')
    }
  }
  function slider(channel: 'zoom' | 'focus', left: string, right: string) {
    const value = dial?.channel === channel ? dial.x : 0
    const label = channel === 'zoom' ? 'Zoom' : 'Focus'
    return (
      <div className="ptz-axis">
        <div>
          <span>{left}</span>
          <b>{label}</b>
          <span>{right}</span>
        </div>
        <div
          role="slider"
          aria-label={label + ' speed'}
          aria-valuemin={-100}
          aria-valuemax={100}
          aria-valuenow={Math.round(value * 100)}
          className="ptz-track"
          {...handlers(channel)}
        >
          <i style={{ left: 50 + value * 49 + '%' }} />
        </div>
      </div>
    )
  }
  return (
    <>
      {panel ? (
        <ImagePanel
          s={s}
          stamp={stamp}
          ready={ready}
          inspect={enabled && live && !s.armed && !s.route_fault}
          thunderbolt={!!thunderbolt}
          close={() => drawer(false)}
          balance={
            wb
              ? () => {
                  drawer(false)
                  show(true)
                  resetReading()
                  mode(native ? 'native' : card ? 'spot' : 'manual')
                  whiteCard(true)
                }
              : undefined
          }
        />
      ) : (
        <>
          {!confirm && (
            <button
              className="drive-toggle image-toggle"
              onClick={() => {
                finish()
                show(false)
                whiteCard(false)
                drawer(true)
              }}
            >
              <Aperture />
              Image
            </button>
          )}
          <button
            className="drive-toggle"
            aria-pressed={open}
            onClick={() => {
              finish()
              show(!open)
              say('')
            }}
          >
            {open ? <X /> : <Crosshair />}
            {open ? 'Hide controls' : 'On-screen controls'}
          </button>
        </>
      )}
      {open && (
        <div ref={box} className="drive-glass">
          {confirm && wbMode === 'spot' && (
            <div
              className="pick-spot"
              aria-label="White balance sample"
              onPointerDown={spot}
              onPointerMove={spot}
            >
              <div
                className="card-target"
                style={{ left: point[0] * 100 + '%', top: point[1] * 100 + '%' }}
              />
            </div>
          )}
          {!confirm && (
            <div
              className="drive-pad"
              role="group"
              aria-label="Drag to pan and tilt"
              {...handlers('pan_tilt')}
            >
              {dial?.channel === 'pan_tilt' && (
                <div className="drive-ring" style={{ left: dial.origin[0], top: dial.origin[1] }}>
                  <i
                    style={{
                      transform: 'translate(' + dial.x * 32 + 'px,' + -dial.y * 32 + 'px)',
                    }}
                  />
                </div>
              )}
            </div>
          )}
          <div
            className={
              confirm
                ? 'drive-dock balancing' + (point[1] > 0.66 && wbMode === 'spot' ? ' above' : '')
                : 'drive-dock'
            }
          >
            {confirm ? (
              <div className="drive-wb">
                <select
                  aria-label="White balance method"
                  value={wbMode}
                  onChange={(e) => {
                    mode(e.target.value as Mode)
                    resetReading()
                  }}
                >
                  {native && <option value="native">Camera auto</option>}
                  {card && (
                    <>
                      <option value="spot">Spot</option>
                      <option value="scene">Full scene</option>
                    </>
                  )}
                  {manual && <option value="manual">Manual K</option>}
                </select>
                {wbMode === 'manual' ? (
                  <label>
                    <input
                      aria-label="Color temperature"
                      type="number"
                      step="1"
                      min="3200"
                      max="5600"
                      value={kelvin}
                      onChange={(e) => setK(e.target.value)}
                    />{' '}
                    K <small>3200–5600 · keep tint</small>
                  </label>
                ) : (
                  <span role="status">
                    {wbMode === 'native'
                      ? 'Camera auto · Center a neutral card on Camera 6.'
                      : proposal && pair
                        ? 'Estimate · ' +
                          pair[1] +
                          ' K / ' +
                          pair[2] +
                          ' → ' +
                          proposal[0] +
                          ' K / ' +
                          proposal[1]
                        : cardError ||
                          (meter
                            ? 'Measuring three frames…'
                            : wbMode === 'scene'
                              ? 'Estimate from the whole image. Strong colors can mislead.'
                              : 'Click or drag the box onto an evenly lit white or gray area.')}
                  </span>
                )}
                <button onClick={() => whiteCard(false)}>Cancel</button>
                {wbMode === 'manual' ? (
                  <button
                    className="primary"
                    disabled={!Number.isInteger(+kelvin) || +kelvin < 3200 || +kelvin > 5600}
                    onClick={() => void manualWB()}
                  >
                    Apply K
                  </button>
                ) : wbMode === 'native' ? (
                  <button className="primary" onClick={() => void trigger('awb')}>
                    Set WB
                  </button>
                ) : proposal ? (
                  <button className="primary" onClick={() => void apply()}>
                    Apply WB
                  </button>
                ) : (
                  <button className="primary" disabled={!!meter} onClick={() => void measure()}>
                    Measure
                  </button>
                )}
              </div>
            ) : (
              <>
                <span role="status" className="drive-guide">
                  {!ready
                    ? unavailable
                    : note || (
                        <>
                          <strong>Click &amp; drag the picture</strong> to pan and tilt · Release to stop
                        </>
                      )}
                </span>
                {slider('zoom', 'W', 'T')}
                {method === 'wheel' ? (
                  <FocusWheel
                    enabled={ready && s.channels.focus.available}
                    busy={() => !!ref.current}
                    report={say}
                    stamp={stamp}
                  />
                ) : method === 'slider' ? (
                  slider('focus', 'Near', 'Far')
                ) : (
                  <div className="focus-steps">
                    <select
                      aria-label="Focus step size"
                      value={increment}
                      onChange={(e) => setIncrement(Number(e.target.value))}
                    >
                      <option value={1}>Fine</option>
                      <option value={4}>Medium</option>
                      <option value={16}>Coarse</option>
                    </select>
                    <div>
                      {[-1, 1].map((dir) => (
                        <button
                          key={dir}
                          disabled={!ready || !s.channels.focus.available}
                          onClick={() => {
                            if (!ready || ref.current) return
                            void window.ptz
                              .previewDrive({
                                channel: 'focus_step',
                                x: (dir * increment) / 32,
                                y: 0,
                                phase: 'start',
                                at: Date.now(),
                                stamp,
                                id: crypto.randomUUID(),
                              })
                              .then((r) => say(r.error || ''))
                              .catch(() => say('Check focus on Camera 6'))
                          }}
                        >
                          {dir === -1 ? 'Near' : 'Far'}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                <select
                  className="focus-choose"
                  aria-label="Focus method"
                  title="Choose how to pull focus"
                  value={method}
                  onChange={(e) => {
                    finish()
                    say('')
                    select(e.target.value)
                    localStorage.setItem('focus-mode', e.target.value)
                  }}
                >
                  <option value="wheel">Wheel</option>
                  <option value="slider">Slider</option>
                  <option value="steps">Steps</option>
                </select>
                <button
                  disabled={!ready || !af}
                  aria-label="One-push autofocus"
                  title={af ? 'One-push autofocus' : 'Autofocus unavailable on HDMI 6'}
                  onClick={() => void trigger('af')}
                >
                  <Focus />
                  AF
                </button>
                <button
                  disabled={!ready || !wb}
                  aria-label="Auto white balance"
                  title={
                    wb
                      ? 'White balance and color temperature'
                      : s.sony_control?.card_available
                        ? 'Use ATEM Thunderbolt for white-card measurement'
                        : 'Auto white balance unavailable on HDMI 6'
                  }
                  onClick={() => {
                    finish()
                    resetReading()
                    mode(native ? 'native' : card ? 'spot' : 'manual')
                    whiteCard(true)
                  }}
                >
                  <Pipette />
                  WB
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </>
  )
}
