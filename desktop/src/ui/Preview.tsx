import { useEffect, useRef, useState } from 'react'
import type { Status } from '../core/status.ts'

// Webcam stills are local thumbnails only. They never become measured references.
function cache(key: string, image?: Blob): Promise<Blob | undefined> {
  return new Promise((resolve, reject) => {
    const db = indexedDB.open('ptz-preview', 1)
    db.onupgradeneeded = () => db.result.createObjectStore('shots')
    db.onerror = () => reject(db.error)
    db.onsuccess = () => {
      const tx = db.result.transaction('shots', image ? 'readwrite' : 'readonly')
      const shots = tx.objectStore('shots')
      const req = image ? shots.put(image, key) : shots.get(key)
      tx.oncomplete = () => {
        db.result.close()
        resolve(image ?? req.result)
      }
      tx.onabort = () => {
        db.result.close()
        reject(tx.error)
      }
    }
  })
}
export function WebcamStill({ id, shot, refresh }: { id: number; shot: string; refresh: number }) {
  const [url, show] = useState('')
  useEffect(() => {
    let done = false,
      local = ''
    show('')
    void cache(shot)
      .then((blob) => {
        if (!done && blob) show((local = URL.createObjectURL(blob)))
      })
      .catch(() => {})
    return () => {
      done = true
      if (local) URL.revokeObjectURL(local)
    }
  }, [shot, refresh])
  return url ? (
    <img alt={'Webcam snapshot for preset ' + id} src={url} />
  ) : (
    <span className="no-shot">Position only</span>
  )
}

export function Webcam({
  s,
  locked,
  onLive,
  onShot,
  overlay,
}: {
  overlay?: React.ReactNode
  s: Status
  locked: boolean
  onLive: (on: boolean) => void
  onShot: () => void
}) {
  const [devices, list] = useState<MediaDeviceInfo[]>([]),
    [device, pick] = useState(''),
    [problem, report] = useState('Looking for video inputs…')
  const video = useRef<HTMLVideoElement>(null)
  const prev = useRef(s.shot_keys)
  const [revision, refresh] = useState(0)
  const [live, mark] = useState(false)
  useEffect(() => {
    let done = false
    const update = async () => {
      try {
        const all = (await navigator.mediaDevices.enumerateDevices()).filter(
          (d) => d.kind === 'videoinput' && d.deviceId,
        )
        if (done) return
        list(all)
        const atem = all.filter((d) => /atem|blackmagic design/i.test(d.label))
        const saved = localStorage.getItem('ptz-webcam')
        const match = saved ? all.find((d) => d.deviceId === saved) : atem.length === 1 ? atem[0] : undefined
        if (!device && match && !locked) pick(match.deviceId)
        else if (!device)
          report(
            all.length
              ? 'Choose the ATEM webcam input above.'
              : 'No video inputs found. Check the webcam cable and camera permission.',
          )
      } catch {
        if (!done) report('Cannot list cameras. Check camera permission for PTZ Thief.')
      }
    }
    void update()
    navigator.mediaDevices?.addEventListener('devicechange', update)
    return () => {
      done = true
      navigator.mediaDevices?.removeEventListener('devicechange', update)
    }
  }, [revision, device, locked])
  const last = useRef(0)
  useEffect(() => {
    const el = video.current
    if (!device || !el) return
    let done = false,
      stream: MediaStream | undefined,
      frame = 0
    const state = (v: boolean) => {
      mark(v)
      onLive(v)
    }
    report('Opening the selected video input…')
    const watch = () => {
      if (done) return
      last.current = performance.now()
      state(true)
      frame = el.requestVideoFrameCallback(watch)
    }
    const timer = setInterval(() => {
      if (!done && performance.now() - last.current > 1000) {
        state(false)
        report('No fresh frames. Check the ATEM webcam output or choose another input.')
      }
    }, 600)
    void navigator.mediaDevices
      .getUserMedia({
        audio: false,
        video: { deviceId: { exact: device }, width: { ideal: 1280 } },
      })
      .then(async (current) => {
        if (done) {
          current.getTracks().forEach((t) => t.stop())
          return
        }
        stream = current
        el.srcObject = current
        await el.play()
        if (done) return
        localStorage.setItem('ptz-webcam', device)
        frame = el.requestVideoFrameCallback(watch)
        const all = await navigator.mediaDevices.enumerateDevices()
        if (!done) list(all.filter((d) => d.kind === 'videoinput' && d.deviceId))
      })
      .catch(() => {
        if (!done) {
          clearInterval(timer)
          report('Webcam unavailable. Check camera permission and close other viewers.')
        }
      })
    return () => {
      done = true
      clearInterval(timer)
      last.current = 0
      state(false)
      el.cancelVideoFrameCallback(frame)
      el.srcObject = null
      stream?.getTracks().forEach((t) => t.stop())
    }
  }, [device, onLive, revision])
  useEffect(() => {
    const earlier = prev.current
    prev.current = s.shot_keys
    const el = video.current
    if (!earlier || !el || !live || !el.videoWidth || performance.now() - last.current > 450) return
    for (const [n, key] of Object.entries(s.shot_keys ?? {})) {
      if (earlier[n] === key) continue
      const canvas = document.createElement('canvas')
      canvas.width = 480
      canvas.height = Math.round((480 * el.videoHeight) / el.videoWidth)
      canvas.getContext('2d')?.drawImage(el, 0, 0, canvas.width, canvas.height)
      canvas.toBlob(
        (blob) => {
          if (blob)
            void cache(key, blob)
              .then(onShot)
              .catch(() => report('Could not save this webcam thumbnail.'))
        },
        'image/jpeg',
        0.82,
      )
    }
  }, [s.shot_keys, live, onShot])
  return (
    <>
      <div className="webcam-input">
        <select
          aria-label="Webcam input"
          disabled={locked}
          value={device}
          onChange={(e) => pick(e.target.value)}
        >
          <option disabled value="">
            Choose video input
          </option>
          {devices.map((d, i) => (
            <option key={d.deviceId} value={d.deviceId}>
              {d.label || 'Video input ' + (i + 1)}
            </option>
          ))}
        </select>
        <button disabled={locked} onClick={() => refresh((v) => v + 1)}>
          Retry
        </button>
      </div>
      <div className="view-screen">
        {overlay}
        <video ref={video} muted playsInline hidden={!live} />
        {!live ? (
          <div className="studio-empty">{problem}</div>
        ) : (
          <span className="live-badge">
            <i />
            Live
          </span>
        )}
      </div>
    </>
  )
}
