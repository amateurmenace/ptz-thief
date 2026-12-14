import type { Component, Check, InstallStatus } from './drivers.ts'
import type { DeskRequest, DeskResult, DeskStart } from './multi.ts'
import type { Adapter, Library, Plan, RouteCheck } from './profile.ts'
import type { Snapshot } from './status.ts'
import type { Start, Request, Result } from './engine.ts'
import type { Command, StudioFrame, Outcome } from './studio.ts'
import type { Display } from './presenter.ts'
export type API = {
  stopSession: () => Promise<void>
  aboutSite: (site: 'author' | 'big' | 'community') => Promise<void>
  startDesk: (input: DeskStart) => Promise<DeskResult>
  desk: (input: DeskRequest) => Promise<DeskResult>
  display: (view: Display) => Promise<void>
  saveLog: (text: string) => Promise<boolean>
  saveText: (text: string) => Promise<boolean>
  exportTimes: (times: import('./transitions.ts').Times) => Promise<boolean>
  integrate: () => Promise<string>
  drivers: () => Promise<Check>
  install: (component: Component) => Promise<string>
  installState: () => Promise<InstallStatus | null>
  cancelInstall: () => Promise<void>
  vendor: (which: 'atem' | 'video') => Promise<void>
  lab: (input: unknown) => Promise<{
    minimum: number
    total: number
    limited: boolean
    curve: number[]
    axis: number[][]
    tests: null | {
      tracked: { within: number; count: number }
      fixed: { within: number; count: number }
    }
  }>
  detach: () => Promise<Outcome>
  studioStatus: () => Promise<StudioFrame>
  studioAction: (input: { command: Command; stamp: string; at: number }) => Promise<Outcome>
  studioStop: () => Promise<Outcome>
  studioInterrupt: (scope?: 'tab') => Promise<void>
  previewDrive: (input: import('./studio.ts').PreviewInput) => Promise<Outcome>
  studioBeat: () => Promise<void>
  picture: (id: number | 'live') => Promise<Uint8Array | null>
  relay: () => Promise<'direct' | 'companion' | 'invalid'>
  saveModule: () => Promise<boolean>
  connect: (input: Start) => Promise<Result>
  engine: (input: Request) => Promise<Result>
  info: () => Promise<{ version: string; preview: boolean; multi: boolean }>
  read: () => Promise<Library>
  save: (library: Library) => Promise<void>
  poll: () => Promise<Snapshot>
  inspect: (key: import('./profile.ts').RouteKey, plan: Plan) => Promise<{ ok: boolean; message: string }>
  revealApp: () => Promise<void>
  networkSettings: () => Promise<void>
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
