import { useState } from 'react'
import { Timer } from 'lucide-react'
import { formatTime, offlineTimes, parseTime, updatedTimes, type Times } from '../core/transitions.ts'
import { Dialog } from './common.tsx'

type Props = {
  slot: number
  value: number | null
  disabled: boolean
  save: (seconds: number | null) => void
  offline?: boolean
  available?: boolean
}
export function TimeEditor({ slot, value, disabled, save, offline, available }: Props) {
  const [draft, edit] = useState(value?.toFixed(1) ?? '')
  const time = parseTime(draft)
  return (
    <div className="shot-time">
      <div className="row">
        <b>
          <Timer /> Transition to {String(slot).padStart(2, '0')}
        </b>
        <output aria-label="Requested time">{formatTime(value)}</output>
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (!disabled && time !== undefined && time !== value) save(time)
        }}
      >
        <label>
          <input
            aria-label="Transition seconds"
            type="text"
            inputMode="decimal"
            maxLength={7}
            placeholder="Auto"
            disabled={disabled}
            value={draft}
            onChange={(e) => edit(e.target.value)}
          />
          s
        </label>
        <button
          type="button"
          disabled={disabled || (value === null && !draft)}
          onClick={() => {
            edit('')
            if (value !== null) save(null)
          }}
        >
          Auto
        </button>
        <button type="submit" disabled={disabled || time === undefined || time === value}>
          Save time
        </button>
      </form>
      {draft && time === undefined && <small role="alert">Enter 0.1 to 120.0 seconds in tenths.</small>}
      <small>
        Requested travel time excludes settling and frame checks.{' '}
        {offline
          ? 'Offline only. No camera changes.'
          : available
            ? 'Smooth recall moves all three together. Short times are limited by travel and motor speed.'
            : 'Timed motion pending verification.'}
      </small>
      {!offline && disabled && <small>Stop and release the controls to edit.</small>}
    </div>
  )
}
const key = 'ptz.offline.transitions.v1'
function restore(): Times {
  try {
    return offlineTimes.parse(JSON.parse(localStorage.getItem(key) || ''))
  } catch {
    return { schema: 1, camera: 'Demo', seconds: {} }
  }
}
export function OfflineTimes({ close }: { close: () => void }) {
  const [plan, set] = useState(restore)
  const [slot, choose] = useState('1')
  const [camera, rename] = useState(plan.camera)
  const [warning, warn] = useState('')
  const [pending, review] = useState<Times>()
  const number = Number(slot)
  const value = plan.seconds[slot] ?? null
  const valid = offlineTimes.safeParse({
    ...plan,
    camera: camera.trim(),
  }).success
  function save(data: Times) {
    try {
      localStorage.setItem(key, JSON.stringify(data))
      set(data)
      rename(data.camera)
      review(undefined)
      warn('Saved on this computer.')
    } catch {
      warn('Could not save. Check local storage.')
    }
  }
  return (
    <Dialog title="Offline preset times" close={close}>
      <p>
        Plan destination times without a bridge. This draft stays separate from live presets. Use the exact
        camera ID for a handoff.
      </p>
      <div className="time-id">
        <label>
          Camera ID
          <input
            value={camera}
            maxLength={512}
            onChange={(e) => {
              rename(e.target.value)
              warn('')
            }}
          />
        </label>
        <button
          disabled={!valid || camera.trim() === plan.camera}
          onClick={() => save({ ...plan, camera: camera.trim() })}
        >
          Save ID
        </button>
      </div>
      <label>
        Destination preset
        <select
          value={slot}
          onChange={(e) => {
            choose(e.target.value)
            warn('')
          }}
        >
          {Array.from({ length: 100 }, (_, i) => (
            <option key={i} value={i + 1}>
              {String(i + 1).padStart(2, '0')} · {formatTime(plan.seconds[i + 1] ?? null)}
            </option>
          ))}
        </select>
      </label>
      <TimeEditor
        key={slot + '-' + value + '-' + plan.camera}
        offline
        slot={number}
        value={value}
        disabled={!valid}
        save={(seconds) => save(updatedTimes({ ...plan, camera: camera.trim() }, number, seconds))}
      />
      <div className="actions">
        <label className="time-file">
          Import JSON
          <input
            type="file"
            accept=".json,application/json"
            aria-label="Import preset times"
            onChange={async (e) => {
              const f = e.target.files?.[0]
              e.target.value = ''
              if (!f) return
              try {
                if (f.size > 16384) throw Error()
                review(offlineTimes.parse(JSON.parse(await f.text())))
                warn('')
              } catch {
                warn('Choose a valid preset-transitions.json file. The current draft is unchanged.')
              }
            }}
          />
        </label>
        <button
          disabled={camera.trim() !== plan.camera}
          onClick={async () => {
            try {
              if (await window.ptz.exportTimes(plan)) warn('Exported saved times.')
            } catch {
              warn('Choose a new .json filename in a writable folder.')
            }
          }}
        >
          Export JSON
        </button>
        <button onClick={close}>Done</button>
      </div>
      {pending && (
        <>
          <p>Replace the local draft with saved times for {pending.camera}?</p>
          <div className="actions">
            <button onClick={() => review(undefined)}>Cancel</button>
            <button
              onClick={() => {
                choose('1')
                save(pending)
              }}
            >
              Replace draft
            </button>
          </div>
        </>
      )}
      {warning && <small role="status">{warning}</small>}
    </Dialog>
  )
}
