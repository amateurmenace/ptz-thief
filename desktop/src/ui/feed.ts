import { useEffect, useState } from 'react'
import { sample, type Snapshot, type Source, type Status, type Sample } from '../core/status.ts'
import { demo } from '../core/demo.ts'
export type Frame = {
  source: Source
  status: Status | null
  ms: number | null
  error: string | null
  lostArmed: boolean
  history: Sample[]
  at: number
}
const empty = (source: Source): Frame => ({
  source,
  status: null,
  ms: null,
  error: null,
  lostArmed: false,
  history: [],
  at: 0,
})
export function useFeed(source: Source, paused = false) {
  const [frame, set] = useState(empty(source))
  useEffect(() => {
    if (paused) {
      set(empty(source))
      return
    }
    let armed = false,
      gone = false,
      timer: number,
      history: Sample[] = [],
      last = 0,
      identity = ''
    const start = performance.now()
    function clear(error: string | null) {
      last = 0
      history = []
      set({ ...empty(source), error, lostArmed: armed })
    }
    clear(null)
    if (source === 'demo') history = Array.from({ length: 30 }, (_, i) => sample(demo(5 + i / 2)))
    const tick = async () => {
      const begin = performance.now()
      const result: Snapshot =
        source === 'demo'
          ? { at: Date.now(), ms: 0, status: demo(20 + (begin - start) / 1000) }
          : await window.ptz.poll().catch(() => ({ error: 'offline' as const }))
      if (gone) return
      if ('error' in result) clear(result.error)
      else if (Date.now() - result.at > 1600) clear('stale')
      else {
        const { status, ms, at } = result
        const next = [
          status.mode,
          status.camera_id,
          status.sony.listener,
          status.sony.slot,
          status.zoom_profile.lens,
        ].join('/')
        if ((next !== identity && identity) || (at - last > 1800 && last)) history = []
        armed = status.mode === 'hardware' && status.armed
        last = at
        identity = next
        history = [...history.slice(-30), sample(status)]
        set({ source, status, ms, history, at, error: null, lostArmed: false })
      }
      const delay = 'error' in result ? 2400 : 500
      timer = window.setTimeout(tick, Math.max(100, delay - (performance.now() - begin)))
    }
    void tick()
    const watchdog = window.setInterval(() => {
      if (last && (Date.now() - last > 1800 || Date.now() < last)) clear('stale')
    }, 300)
    return () => {
      gone = true
      clearTimeout(timer)
      clearInterval(watchdog)
    }
  }, [source, paused])
  return frame.source === source ? frame : empty(source)
}
