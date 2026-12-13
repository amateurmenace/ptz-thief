import { contextBridge, ipcRenderer } from 'electron'
import type { API } from '../core/api.ts'
const call = (name: string, ...args: unknown[]) => ipcRenderer.invoke(name, ...args)
const api: API = {
  info: () => call('info'),
  read: () => call('read'),
  save: (data) => call('save', data),
  poll: () => call('poll'),
  adapters: () => call('adapters'),
  check: (plan) => call('check', plan),
  open: () => call('open'),
  export: (plan, kind) => call('export', plan, kind),
  dirty: (value) => ipcRenderer.send('dirty', value),
  notices: () => call('notices'),
}
contextBridge.exposeInMainWorld('ptz', api)
