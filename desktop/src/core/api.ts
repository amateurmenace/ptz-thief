import type { Adapter, Library, Plan, RouteCheck } from './profile.ts'
import type { Snapshot } from './status.ts'
export type API = {
  info: () => Promise<{ version: string; preview: boolean }>
  read: () => Promise<Library>
  save: (library: Library) => Promise<void>
  poll: () => Promise<Snapshot>
  adapters: () => Promise<Adapter[]>
  check: (plan: Plan) => Promise<RouteCheck[]>
  open: () => Promise<Plan | null>
  export: (plan: Plan, kind: 'plan' | 'handoff') => Promise<string | null>
  dirty: (value: boolean) => void
  notices: () => Promise<void>
}
declare global {
  interface Window {
    ptz: API
  }
}
