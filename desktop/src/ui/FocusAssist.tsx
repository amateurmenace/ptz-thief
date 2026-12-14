import { useEffect, useRef } from 'react'

// Local display only. Work from the unmodified preview so peaking cannot
// affect snapshots, white balance, exposure, or the switcher's image.
export function peak(data: Uint8ClampedArray, width: number, gray: Uint8Array) {
  for (let i = 0, j = 0; i < data.length; i += 4, j++) {
    gray[j] = (54 * data[i] + 183 * data[i + 1] + 19 * data[i + 2]) >> 8
  }
  data.fill(0)
  for (let p = width + 1; p < gray.length - width - 1; p++) {
    if (p % width === 0 || p % width === width - 1) continue
    const laplace = Math.abs(gray[p] * 4 - gray[p - 1] - gray[p + 1] - gray[p - width] - gray[p + width])
    if (laplace < 32) continue
    const edge = Math.abs(gray[p - 1] - gray[p + 1]) + Math.abs(gray[p - width] - gray[p + width])
    if (edge < 38) continue
    data[p * 4] = 255
    data[p * 4 + 3] = Math.min(255, 110 + laplace * 2)
  }
}
export function FocusAssist({ fail }: { fail: () => void }) {
  const layer = useRef<HTMLCanvasElement>(null)
  const report = useRef(fail)
  report.current = fail
  useEffect(() => {
    const out = layer.current!
    const ctx = out.getContext('2d', { willReadFrequently: true })
    if (!ctx) {
      report.current()
      return
    }
    let gray = new Uint8Array(0)
    let last: string | number = ''
    function paint() {
      if (document.hidden || !out.isConnected || !out.clientWidth) return
      const src = out.parentElement?.querySelector<HTMLImageElement | HTMLVideoElement>(
        'img[data-ready="true"], video:not([hidden])',
      )
      if (!src || (src instanceof HTMLImageElement ? !src.complete : src.readyState < 2)) {
        ctx!.clearRect(0, 0, out.width, out.height)
        last = ''
        return
      }
      const key = src instanceof HTMLImageElement ? src.currentSrc : src.currentTime
      if (key === last) return
      last = key
      const w = src instanceof HTMLImageElement ? src.naturalWidth : src.videoWidth
      const h = src instanceof HTMLImageElement ? src.naturalHeight : src.videoHeight
      if (!w || !h) return
      const scale = Math.min(1, 640 / w, 480 / h)
      const width = Math.round(w * scale),
        height = Math.round(h * scale)
      if (out.width !== width || out.height !== height || !gray.length) {
        out.width = width
        out.height = height
        gray = new Uint8Array(width * height)
      }
      try {
        ctx!.drawImage(src, 0, 0, width, height)
        const pixels = ctx!.getImageData(0, 0, width, height)
        peak(pixels.data, width, gray)
        ctx!.putImageData(pixels, 0, 0)
      } catch {
        ctx!.clearRect(0, 0, width, height)
        report.current()
      }
    }
    paint()
    const timer = window.setInterval(paint, 85)
    return () => clearInterval(timer)
  }, [])
  return <canvas className="focus-peaking" aria-hidden="true" ref={layer} />
}
