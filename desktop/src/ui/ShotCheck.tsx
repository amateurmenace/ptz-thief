import { useEffect, useRef, useState } from 'react'
import type { Status } from '../core/status.ts'
import { compare, height, width, resultText } from '../core/shift.ts'
import { record } from './Journal.tsx'

function luma(img: HTMLImageElement) {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')!
  ctx.drawImage(img, 0, 0, width, height)
  const rgb = ctx.getImageData(0, 0, width, height).data
  const out = new Uint8Array(width * height)
  for (let i = 0; i < out.length; i++)
    out[i] = (54 * rgb[4 * i] + 183 * rgb[4 * i + 1] + 19 * rgb[4 * i + 2]) >> 8
  return out
}
async function readReference(n: number) {
  const img = document.querySelector<HTMLImageElement>(
    '.studio img[alt="Snapshot for preset ' + n + '"][data-ready=true]',
  )
  if (img?.complete && img.naturalWidth) return luma(img)
  const bytes = await window.ptz.picture(n)
  if (!bytes?.length) throw Error()
  const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'image/jpeg' }))
  try {
    const shot = new Image()
    shot.src = url
    await shot.decode()
    return luma(shot)
  } finally {
    URL.revokeObjectURL(url)
  }
}
export function ShotCheck({ s, live }: { s: Status; live: boolean }) {
  const [info, set] = useState('')
  const rec = s.presets?.last_recall,
    tracking = useRef<number | undefined>(undefined)
  const busy = !!s.presets?.moving_to || Object.keys(s.active).length > 0
  const current = rec?.id,
    complete = !!rec?.measured
  const source = rec && s.snapshot_versions?.[String(rec.number)]
  useEffect(() => {
    if (!rec) return
    if (!complete && !rec.error) {
      tracking.current = current
      set('')
      return
    }
    if (tracking.current !== current || !complete || rec.error) return
    if (!live || busy || document.hidden) {
      tracking.current = undefined
      set('Picture check unavailable')
      return
    }
    let cancelled = false
    function show(text: string, warning = false) {
      if (cancelled) return
      tracking.current = undefined
      set(text)
      record('Thunderbolt', 'Preset ' + rec!.number + ' · ' + text, warning)
    }
    const start = performance.now()
    const frame = () => document.querySelector<HTMLImageElement>('.studio .view-screen img[data-ready=true]')
    let key = frame()?.currentSrc
    const read = async () => {
      const ref = await readReference(rec.number)
      const hits: ReturnType<typeof compare>[] = []
      while (!cancelled && hits.length < 3 && performance.now() - start < 2100) {
        await new Promise((done) => setTimeout(done, 95))
        if (cancelled || document.hidden) throw Error()
        const img = frame()
        if (!img?.complete || !img.naturalWidth || !img.currentSrc || img.currentSrc === key) continue
        key = img.currentSrc
        hits.push(compare(ref, luma(img)))
      }
      if (hits.length !== 3) throw Error()
      const first = hits[0]
      if (!first || !hits.every((r) => r && r.x === first.x && r.y === first.y)) {
        show('Picture inconclusive · check framing', true)
        return
      }
      const score = Math.round(Math.min(...hits.map((h) => h!.atZero)) * 100)
      const similar = Math.abs(first.x) <= 1 && Math.abs(first.y) <= 1 && score >= 90
      show(
        (similar ? 'Similar picture' : 'Check framing') +
          ' · correlation ' +
          score +
          '% · shift ' +
          first.x +
          ', ' +
          first.y +
          ' px at 128×72',
        !similar,
      )
    }
    void read().catch(() => show('Picture check unavailable · inspect preview and snapshot', true))
    return () => {
      cancelled = true
    }
  }, [current, complete, live, busy, source, rec?.error])
  if (!rec?.measured || rec.error) return null
  return (
    <div className="shot-evidence" role="status">
      <b>Last recall · {rec.number}</b> {resultText(rec)}
      {info && <span>{info}</span>}
    </div>
  )
}
