import { useEffect, useRef, type ReactNode } from 'react'
import { X, Check, TriangleAlert, Info } from 'lucide-react'
export function Dialog({
  title,
  locked = false,
  close,
  children,
}: {
  title: string
  locked?: boolean
  close: () => void
  children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const d = ref.current!
    d.showModal()
    return () => d.close()
  }, [])
  return (
    <dialog
      ref={ref}
      onCancel={(e) => {
        e.preventDefault()
        if (!locked) close()
      }}
      aria-label={title}
    >
      <header>
        <h2>{title}</h2>
        <button className="icon" aria-label="Close" disabled={locked} onClick={close}>
          <X />
        </button>
      </header>
      {children}
    </dialog>
  )
}
export function Notice({
  tone = 'info',
  children,
}: {
  tone?: 'info' | 'good' | 'bad'
  children: ReactNode
}) {
  const I = tone === 'good' ? Check : tone === 'bad' ? TriangleAlert : Info
  return (
    <div className={'notice ' + tone} role={tone === 'bad' ? 'alert' : 'status'}>
      <I />
      <div>{children}</div>
    </div>
  )
}
export function Dot({ on }: { on?: boolean | null }) {
  return <span className={'dot ' + (on === true ? 'up' : on === false ? 'down' : '')} />
}
export function Data({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl>
      {items.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value ?? '—'}</dd>
        </div>
      ))}
    </dl>
  )
}
export const names: Record<string, string> = {
  pan_tilt: 'pan & tilt',
  focus: 'focus',
  zoom: 'zoom',
  one_push: 'one-push AF',
}
export const onOff = (v?: boolean | null) => (v == null ? 'Unknown' : v ? 'On' : 'Off')
