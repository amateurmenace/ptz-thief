import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'

// A relative encoder. Only new displacement can send a step. There is no
// repeating hold, delayed packet or queued motion after pointer release.
export function FocusWheel({
  enabled,
  stamp,
  report,
  busy,
}: {
  enabled: boolean
  stamp: string
  report: (s: string) => void
  busy: () => boolean
}) {
  const drag = useRef<{ id: number; x: number; last: number } | null>(null)
  const flight = useRef(false),
    next = useRef(0)
  const [turn, rotate] = useState(0),
    [tracking, track] = useState(false)
  function end() {
    drag.current = null
    track(false)
  }
  useEffect(() => {
    if (!enabled) end()
  }, [enabled])
  useEffect(() => {
    const blur = () => end()
    window.addEventListener('blur', blur)
    document.addEventListener('visibilitychange', blur)
    return () => {
      window.removeEventListener('blur', blur)
      document.removeEventListener('visibilitychange', blur)
    }
  }, [])
  async function step(units: number) {
    if (
      !enabled ||
      busy() ||
      flight.current ||
      document.hidden ||
      !document.hasFocus() ||
      performance.now() < next.current
    )
      return
    flight.current = true
    next.current = performance.now() + 105
    try {
      const result = await window.ptz.previewDrive({
        id: crypto.randomUUID(),
        phase: 'start',
        channel: 'focus_step',
        x: units / 32,
        y: 0,
        stamp,
        at: Date.now(),
      })
      if (result.error) {
        end()
        report(result.error)
        return
      }
      rotate((n) => (n + units * 2) % 240)
      report('')
    } catch {
      end()
      report('Check focus on Camera 6. The step was unconfirmed.')
    } finally {
      flight.current = false
    }
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    const g = drag.current
    if (!g || g.id !== e.pointerId) return
    const now = performance.now()
    if (now - g.last > 175) g.x = e.clientX - e.movementX
    g.last = now
    const dx = e.clientX - g.x
    if (Math.abs(dx) < 3 || flight.current || now < next.current) return
    const steps = e.shiftKey ? 1 : Math.min(32, Math.max(1, Math.round(Math.pow(Math.abs(dx) / 5, 1.28))))
    g.x = e.clientX
    void step(Math.sign(dx) * steps)
  }
  return (
    <div className="ptz-axis focus-wheel">
      <div>
        <span>Near</span>
        <b>Focus</b>
        <span>Far</span>
      </div>
      <div className="wheel-line">
        <button
          type="button"
          aria-label="Focus nearer one step"
          disabled={!enabled}
          onClick={() => void step(-1)}
        >
          <ChevronLeft />
        </button>
        <div
          className={'focus-roller' + (tracking ? ' turning' : '')}
          role="group"
          tabIndex={enabled ? 0 : -1}
          aria-disabled={!enabled}
          aria-label="Focus wheel"
          title="Drag toward Near or Far. Hold Shift for fine focus. Arrow keys move one step."
          onPointerDown={(e) => {
            if (!enabled || e.button !== 0 || !e.isPrimary || busy() || drag.current) return
            e.preventDefault()
            e.currentTarget.setPointerCapture(e.pointerId)
            drag.current = { id: e.pointerId, x: e.clientX, last: performance.now() }
            track(true)
            report('')
          }}
          onPointerMove={move}
          onPointerUp={end}
          onPointerCancel={end}
          onLostPointerCapture={end}
          onBlur={end}
          onKeyDown={(e) => {
            if (['ArrowLeft', 'ArrowRight'].includes(e.key)) {
              e.preventDefault()
              if (!e.repeat) void step(e.key === 'ArrowLeft' ? -1 : 1)
            }
          }}
        >
          <i style={{ backgroundPositionX: turn + 'px' }} />
        </div>
        <button
          type="button"
          aria-label="Focus farther one step"
          disabled={!enabled}
          onClick={() => void step(1)}
        >
          <ChevronRight />
        </button>
      </div>
    </div>
  )
}
