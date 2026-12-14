import { inspect, macAccess } from './inspect.ts'
import { emptyPlan, ipv4, routes, routeKeys, type RouteKey } from '../core/profile.ts'
import { deskStart, deskRequest, checkDesk, examples } from '../core/multi.ts'
import { DeskPipe, configuration } from './multi.ts'
import { slot } from '../core/profile.ts'
import { registration, type Relay } from './relay.ts'
import { copyFile, constants, writeFile } from 'node:fs/promises'
import type { Display } from '../core/presenter.ts'
import { offlineTimes } from '../core/transitions.ts'
import { fetchInstaller } from './vendor.ts'
import { install, SetupError } from './packages.ts'
import { missing, sizeGB, type InstallStatus } from '../core/drivers.ts'
import { compatible } from '../core/studio.ts'
import { differences } from '../core/status.ts'
import { Studio } from './studio.ts'
import { Embedded, drivers, legacyRelay, lab } from './embedded.ts'
import { createHash } from 'node:crypto'
import { Engine, paths } from './engine.ts'
import { requestSchema, startSchema } from '../core/engine.ts'
import { isDeepStrictEqual } from 'node:util'
import { app, powerMonitor, BrowserWindow, dialog, ipcMain, Menu, protocol, session, shell } from 'electron'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { localPlanSchema, planSchema } from '../core/profile.ts'
import { readLibrary, saveLibrary, readPlan, exportFiles } from './storage.ts'
import { adapters, checkRoutes, poll } from './service.ts'

const smoke = process.argv.includes('--self-check')
const testing = !app.isPackaged && !!process.env.PTZ_TEST_HOME
if (testing) app.setPath('userData', process.env.PTZ_TEST_HOME!)
const runtime = app.isPackaged
  ? join(process.resourcesPath, 'runtime')
  : join(__dirname, '../.tmp/runtime-' + process.platform)
let engine: Engine | undefined
let studio: Studio | undefined
let desk: DeskPipe | undefined
async function disconnectDesk(current: DeskPipe) {
  try {
    await current.close()
  } finally {
    if (desk === current) desk = undefined
  }
}
function stopDesk() {
  const current = desk
  if (current) void current.send({ action: 'stop' }).catch(() => disconnectDesk(current).catch(() => {}))
}
const port = testing ? Number(process.env.PTZ_TEST_PORT || 1) : 8765
let connecting = false
let setup: InstallStatus | null = null
let cancellation: AbortController | undefined
const home = app.getPath('userData')
const file = join(home, 'rigs-v2.json')
const url = 'ptz://app/index.html'
let win: BrowserWindow
const outputs = new Map<Display, BrowserWindow>()
function closeOutputs() {
  for (const output of outputs.values()) output.destroy()
  outputs.clear()
}
async function showDisplay(view: Display) {
  if (view !== 'clock' && view !== 'prompter') throw Error()
  if (connecting) throw Error()
  const existing = outputs.get(view)
  if (existing) {
    if (existing.isMinimized()) existing.restore()
    if (!testing && !smoke) existing.show()
    return
  }
  // No preload in the presenter windows. Only the desk has access to IPC.
  const output = new BrowserWindow({
    show: false,
    width: 960,
    height: 580,
    minWidth: 320,
    minHeight: 220,
    backgroundColor: '#000000',
    autoHideMenuBar: true,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      devTools: !app.isPackaged,
      spellcheck: false,
      backgroundThrottling: false,
    },
  })
  outputs.set(view, output)
  output.on('closed', () => outputs.delete(view))
  output.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  output.webContents.on('will-navigate', (e) => e.preventDefault())
  output.webContents.on('before-input-event', (event, key) => {
    if (key.type !== 'keyDown' || key.isAutoRepeat || key.control || key.meta || key.alt) return
    if (key.key.toLowerCase() === 'f' || (key.key === 'Escape' && output.isFullScreen())) {
      event.preventDefault()
      output.setFullScreen(!output.isFullScreen())
    }
  })
  try {
    await output.loadURL(url + '#display-' + view)
    if (!testing && !smoke) output.show()
  } catch (error) {
    if (!output.isDestroyed()) output.destroy()
    throw error
  }
}
let dirty = false
let writable = false
let saving = false
let request: ReturnType<typeof poll> | undefined
const assetTypes: Record<string, string> = {
  html: 'text/html',
  js: 'text/javascript',
  css: 'text/css',
  woff2: 'font/woff2',
  svg: 'image/svg+xml',
}
protocol.registerSchemesAsPrivileged([{ scheme: 'ptz', privileges: { standard: true, secure: true } }])
function register() {
  const trusted = (event: Electron.IpcMainEvent | Electron.IpcMainInvokeEvent) =>
    event.sender === win.webContents &&
    event.senderFrame === win.webContents.mainFrame &&
    event.senderFrame.url === url
  ipcMain.on('dirty', (event, value) => {
    if (trusted(event)) dirty = value === true
  })
  function handle(name: string, action: (...args: any[]) => unknown) {
    ipcMain.handle(name, async (event, ...args) => {
      if (!trusted(event)) throw Error('Unavailable window')
      try {
        return await action(...args)
      } catch {
        throw Error('Could not complete ' + name)
      }
    })
  }
  let computing = false
  handle('lab', async (input) => {
    if (engine || desk || studio || connecting || smoke || computing) throw Error()
    computing = true
    try {
      return await lab(runtime, input)
    } finally {
      computing = false
    }
  })
  const foreground = () =>
    testing || (!win.isDestroyed() && win.isFocused() && win.isVisible() && !win.isMinimized())
  handle('startDesk', async (raw) => {
    if (desk || studio || engine || saving || dirty || connecting || computing || smoke || !foreground())
      return { error: 'Finish edits and disconnect other sessions first.' }
    connecting = true
    let pipe: DeskPipe | undefined
    try {
      const input = deskStart.parse(raw)
      const demo = input.mode !== 'hardware'
      if (!demo && testing) return { error: 'Hardware disabled in tests.' }
      const library = input.mode === 'example' ? null : await readLibrary(file)
      const ids = new Set(input.rigs.map((r) => r.id))
      const rigs = library ? library.rigs.filter((r) => ids.has(r.id)) : examples
      if (library && !isDeepStrictEqual(rigs, input.rigs))
        return { error: 'Saved rigs changed. Reopen the desk.' }
      const focus = library ? input.focus : examples[0].id
      const conflicts = checkDesk(rigs, focus)
      if (conflicts.length) return { error: conflicts.join(' ') }
      if (!demo) {
        if (focus && !(await drivers(runtime)).atem)
          return { error: 'Install ATEM Switchers software or turn off focus.' }
        const decision = await dialog.showMessageBox(win, {
          type: 'warning',
          title: 'PTZ Thief',
          message: 'Connect these rigs disarmed?',
          detail: [
            ...rigs.map(({ id, plan: p, marks }) =>
              [
                p.site +
                  ' · Sony ' +
                  slot(p) +
                  ' · ' +
                  p.sony_controller_ip +
                  ' → ' +
                  p.visca_bind_ip +
                  ':' +
                  p.visca_udp_port,
                p.wifi_label +
                  ' → ' +
                  p.raveneye_peer +
                  ' · ' +
                  p.lens +
                  ' · ' +
                  (marks ? 'Zoom ' + marks.wide + ' to ' + marks.tele : 'Zoom off'),
                focus === id ? 'Pocket 6K · ' + p.atem_ip + ' HDMI 6' : 'Focus off',
              ].join('\n'),
            ),
            'Experimental direct VISCA. Confirm all previous controllers and Ronin are closed, each link has its own adapter and network, and each listed mounting, range and focus route is verified. Keep every rig off air, in sight and within reach of a physical stop.',
          ].join('\n\n'),
          buttons: ['Cancel', 'Confirm and connect disarmed'],
          defaultId: 0,
          cancelId: 0,
        })
        if (decision.response !== 1) return { error: 'Connection cancelled.' }
      }
      const cfg = await configuration(
        demo ? home : join(home, 'Multi'),
        rigs,
        focus,
        demo ? null : await adapters(),
      )
      if (!foreground() || (library && !isDeepStrictEqual(await readLibrary(file), library)))
        return { error: 'Window or rig settings changed. Review the selected rigs.' }
      pipe = new DeskPipe(runtime)
      const state = await pipe.open(cfg)
      if (!foreground()) return { error: 'Window inactive. All sessions closed.' }
      desk = pipe
      pipe = undefined
      return { state }
    } catch (e) {
      return {
        error:
          e instanceof Error && e.message.length < 400 ? e.message : 'Check all selected rigs and routes.',
      }
    } finally {
      await pipe?.close().catch(() => {})
      connecting = false
    }
  })
  handle('desk', async (raw) => {
    const msg = deskRequest.parse(raw)
    const current = desk
    if (!current || current.token !== msg.token)
      return { closed: true, error: 'Desk closed. Inspect the rigs.' }
    try {
      if (msg.action === 'close') {
        await disconnectDesk(current)
        return { closed: true }
      }
      if (
        msg.action !== 'stop' &&
        msg.action !== 'poll' &&
        (!foreground() || Date.now() - msg.at > 300 || Date.now() - msg.at < -50)
      ) {
        return {
          state: await current.send({ action: 'stop' }),
          error: 'Inactive or expired command. Check all rigs.',
        }
      }
      return { state: await current.send(msg) }
    } catch (e) {
      await disconnectDesk(current).catch(() => {})
      return {
        closed: true,
        error:
          (e instanceof Error && e.message.length < 350 ? e.message : 'Desk unavailable.') +
          ' Check all rigs before reconnecting.',
      }
    }
  })
  handle('drivers', () => drivers(runtime))
  handle('installState', () => setup)
  handle('cancelInstall', () => {
    if (setup?.phase !== 'installing') cancellation?.abort()
  })
  handle('install', async (component) => {
    if (smoke || testing || studio || desk || engine || connecting || saving || computing || !win.isFocused())
      return 'Finish editing and disconnect all sessions first.'
    connecting = true
    const cancel = (cancellation = new AbortController())
    try {
      const p = missing(await drivers(runtime), component)
      if (!p) return 'Already detected or unavailable for this computer. No changes made.'
      const idle = async () => {
        const state = await poll(port, 650)
        return !engine && !studio && !win.isDestroyed() && 'error' in state && state.error === 'offline'
      }
      if (!(await idle())) return 'Stop the separate bridge before installing system software.'
      const confirm = await dialog.showMessageBox(win, {
        type: 'question',
        title: 'Blackmagic setup',
        message: 'Download and install ' + p.title + '?',
        detail:
          (dirty ? 'You have unsaved setup entries. Save before restarting this computer. ' : '') +
          'Download ' +
          sizeGB(p) +
          ' from Blackmagic Design for ' +
          (p.platform === 'Windows' ? 'Windows x64' : 'Mac') +
          '. The app will verify the package and open the official installer. Review its license and system prompts. Allow for downtime or a restart. Leave switcher firmware unchanged.',
        buttons: ['Cancel', 'Download and install'],
        defaultId: 0,
        cancelId: 0,
      })
      if (confirm.response !== 1 || cancel.signal.aborted) return 'Cancelled. No changes made.'
      setup = { component: p.component, phase: 'preparing' }
      await install(
        p,
        cancel.signal,
        (state) => {
          setup = state
        },
        fetchInstaller,
        async () => (await idle()) && !!missing(await drivers(runtime), p.component),
      )
      const after = await drivers(runtime)
      return after[p.component]
        ? 'Component detected. Recheck the connection after any requested restart.'
        : 'Installation not confirmed. Finish any system prompts or requested restart, then check again.'
    } catch (e) {
      if (cancel.signal.aborted) return 'Cancelled before installation.'
      return e instanceof SetupError
        ? e.message
        : 'Could not complete setup. Check your internet connection, available disk space and system approvals, or use Blackmagic Support.'
    } finally {
      setup = null
      cancellation = undefined
      connecting = false
    }
  })
  handle('aboutSite', async (site) => {
    if (testing || smoke || !win.isFocused()) return
    if (site === 'author') await shell.openExternal('https://weirdmachine.org/')
    if (site === 'big') await shell.openExternal('https://brooklineinteractive.org/')
    if (site === 'community') await shell.openExternal('https://communityai.studio/')
  })
  handle('vendor', async (which) => {
    if (testing || smoke || engine || desk || studio || connecting || !win.isFocused()) return
    if (which === 'atem')
      await shell.openExternal(
        'https://www.blackmagicdesign.com/support/family/atem-live-production-switchers',
      )
    if (which === 'video')
      await shell.openExternal('https://www.blackmagicdesign.com/support/family/capture-and-playback')
  })
  handle('integrate', async () => {
    const active = () => !win.isDestroyed() && win.isFocused() && win.isVisible() && !win.isMinimized()
    if (
      smoke ||
      (testing ? port === 8765 || port < 1024 : !active()) ||
      saving ||
      dirty ||
      connecting ||
      desk ||
      studio ||
      engine ||
      computing
    )
      return 'Finish editing and disconnect other sessions first.'
    connecting = true
    let pipe: Embedded | undefined
    try {
      const library = await readLibrary(file)
      const rig = library.rigs.find((r) => r.id === library.selected)
      const found = await poll(port, 1100)
      if ('status' in found) {
        if (!compatible(found.status))
          return 'A different service is running on the bridge port. Open Diagnostics to check it.'
        const mismatch = rig ? differences(rig.plan, found.status) : []
        if (mismatch.length)
          return 'Running bridge differs from this rig. Check ' + mismatch.join(', ') + ' in Rig setup.'
        if (!testing && !active()) return 'Return to Control and click Connect.'
        studio = new Studio(port, () => testing || active())
        return 'joined'
      }
      if (found.error !== 'offline')
        return 'The bridge port is busy or unresponsive. Check Diagnostics. No second bridge was started.'
      if (testing) return 'Finish editing and disconnect other sessions first.'
      if (!rig?.marks) return 'Open Guided setup to save this rig and its measured lens marks.'
      const { marks } = rig
      const plan = planSchema.parse(rig.plan)
      if (plan.sony_group !== 1 || plan.sony_slot !== 5 || plan.atem_input !== 6)
        return 'Studio supports Sony 01-05 and ATEM HDMI 6. Check Rig setup.'
      const check = await drivers(runtime)
      if (!check.sdk || !check.atem) return 'Check Blackmagic software in Setup check before opening Studio.'
      const identity = createHash('sha256')
        .update(JSON.stringify([rig.id, plan.raveneye_peer, plan.atem_ip, plan.lens, marks]))
        .digest('hex')
      const storage = join(home, 'Studio', rig.id, identity)
      const findRelay = async () => (await registration(account, plan)) ?? (await legacyRelay(storage, rig))
      const relay = await findRelay()
      const decision = await dialog.showMessageBox(win, {
        type: 'warning',
        title: 'PTZ Thief',
        message: 'Connect to ' + plan.site + ' with controls off?',
        detail: [
          'Sony 01-05 · ' +
            plan.sony_controller_ip +
            ' → ' +
            plan.visca_bind_ip +
            ' · ' +
            (relay ? 'Companion shared socket' : 'Direct VISCA'),
          'RavenEye ' +
            plan.raveneye_peer +
            ' · ' +
            plan.lens +
            ' · measured zoom ' +
            marks.wide +
            ' to ' +
            marks.tele,
          'ATEM Mini Extreme ISO G2 ' + plan.atem_ip + ' · HDMI 6',
          'Confirm Ronin is closed, this rig is free, this lens and its range are verified, and Camera 6 lens focus works through ATEM. Keep a physical stop within reach.',
        ].join('\n'),
        buttons: ['Cancel', 'Confirm and connect disarmed'],
        defaultId: 0,
        cancelId: 0,
      })
      if (decision.response !== 1) return 'Connection cancelled.'
      const recheck = await poll(port, 650)
      if (!('error' in recheck) || recheck.error !== 'offline')
        return 'The bridge changed while you were confirming. Click Connect again.'
      const routes = await paths(plan, true, await adapters(), undefined, true)
      if (!active() || !isDeepStrictEqual(relay, await findRelay()))
        return 'Connection changed. Check the rig and retry.'
      await macAccess(runtime, 'atem', plan.atem_ip)
      if (!active()) return 'Return to PTZ Thief and click Connect again. Controls are off.'
      const refreshed = await paths(plan, true, await adapters(), undefined, true)
      if (!isDeepStrictEqual(routes, refreshed) || !isDeepStrictEqual(relay, await findRelay()) || !active())
        return 'Network or relay changed during the check. Click Connect again.'
      pipe = new Embedded(runtime)
      await pipe.start({
        plan,
        routes,
        marks,
        storage,
        identity,
        relay,
        input: relay ? 'companion' : 'direct',
        handoff: true,
        baseline: true,
        zoomChecked: true,
      })
      if (!active()) return 'Window inactive. Studio stopped.'
      studio = new Studio(
        port,
        active,
        pipe,
        () => !win.isDestroyed() && win.isVisible() && !win.isMinimized(),
      )
      pipe = undefined
      return ''
    } catch (e) {
      return e instanceof Error && e.message.length < 350
        ? e.message
        : 'Check all three routes, lens marks and Blackmagic software.'
    } finally {
      await pipe?.close()
      connecting = false
    }
  })
  handle('detach', async () => {
    const active = studio
    const result = await active?.close()
    if (active === studio) studio = undefined
    return result || {}
  })
  handle(
    'studioStatus',
    () =>
      studio?.status() ?? {
        sample: { error: 'offline' },
        owned: false,
        warning: 'Reconnect to the running bridge.',
        stamp: '',
      },
  )
  handle('studioAction', (data) => studio?.act(data) ?? { error: 'Connect to the bridge first.' })
  handle('stopSession', async () => {
    if (desk) {
      const active = desk
      try {
        await active.send({ action: 'stop' })
      } catch {
        await disconnectDesk(active)
        throw Error()
      }
    } else if (studio) {
      const result = await studio.stop()
      if (result.error) throw Error()
    } else if (engine) engine.stop()
    else throw Error()
  })
  handle('studioStop', () => studio?.stop() ?? { error: 'Stop at the bridge.' })
  handle('studioInterrupt', (scope) =>
    scope === 'tab'
      ? studio?.leaveTab()
      : studio?.interrupt('Supervision interrupted. Confirm the rig has stopped.'),
  )
  handle('previewDrive', (data) => studio?.previewDrive(data) ?? { error: 'Connect the built-in bridge.' })
  handle('studioBeat', () => studio?.beat())
  handle('picture', (id) => studio?.picture(id) ?? null)
  const account = testing ? home : app.getPath('home')
  handle('relay', async () => {
    if (desk || studio || smoke || engine || connecting) return 'invalid'
    try {
      const lib = await readLibrary(file)
      const rig = lib.rigs.find((r) => r.id === lib.selected)
      return rig && (await registration(account, rig.plan)) ? 'companion' : 'direct'
    } catch {
      return 'invalid'
    }
  })
  handle('saveModule', async () => {
    if (desk || studio || smoke || engine || connecting) return false
    const result = await dialog.showOpenDialog(win, {
      title: 'Choose where to save the Companion module',
      properties: ['openDirectory', 'createDirectory', 'dontAddToRecent'],
    })
    if (result.canceled) return false
    const name = 'ptz-thief-relay.tgz'
    await copyFile(
      join(app.isPackaged ? process.resourcesPath : join(__dirname, '../.tmp'), name),
      join(result.filePaths[0], name),
      constants.COPYFILE_EXCL,
    )
    return true
  })
  handle('connect', async (data) => {
    if (desk || studio || engine || connecting || saving || dirty || smoke)
      return { error: 'Finish editing or disconnect first.' }
    connecting = true
    try {
      const input = startSchema.parse(data)
      let relay: Relay | null = null
      if (input.mode !== 'bench') {
        if (testing || !win.isFocused()) return { error: 'Hardware requires the active control window.' }
        const library = await readLibrary(file)
        const rig = library.rigs.find((r) => r.id === library.selected)
        if (!rig || !isDeepStrictEqual(rig, input.rig))
          return {
            error: 'Profile changed. Reopen PTZ Thief and check the selected rig.',
          }
        const { plan, marks } = rig
        if (input.mode === 'joystick') {
          relay = await registration(account, plan)
          if ((input.input === 'companion') !== !!relay)
            return {
              error: 'The Sony route changed. Review the input and confirm again.',
            }
        }
        const decision = await dialog.showMessageBox(win, {
          type: 'warning',
          title: 'PTZ Thief',
          message: 'Take exclusive control of ' + plan.site + '?',
          detail: [
            'Experimental hardware session · ' + plan.lens,
            'RavenEye ' + plan.raveneye_peer + ' via ' + plan.wifi_label,
            input.mode === 'joystick'
              ? (relay ? 'Shared via Companion · ' : 'Dedicated Sony input · ') +
                plan.sony_controller_ip +
                ' → ' +
                plan.visca_bind_ip +
                ' · UDP ' +
                plan.visca_udp_port
              : 'Manual steps',
            input.zoomChecked
              ? 'Physical zoom enabled · ' + marks?.wide + ' to ' + marks?.tele
              : 'Pan and tilt only',
            'Confirm the previous operator has released the rig. Stay clear and keep a physical stop within reach. Connecting starts disarmed.',
          ].join('\n'),
          buttons: ['Cancel', 'Connect disarmed'],
          defaultId: 0,
          cancelId: 0,
        })
        if (decision.response !== 1) return { error: 'Connection cancelled.' }
        try {
          await paths(plan, input.mode === 'joystick', await adapters())
          await macAccess(runtime, 'raveneye', plan.raveneye_peer)
        } catch (e) {
          return {
            error: e instanceof Error ? e.message : 'Check network permissions.',
          }
        }
        if (input.mode === 'joystick' && !isDeepStrictEqual(await registration(account, plan), relay))
          return {
            error: 'The Sony route changed. Review the input and confirm again.',
          }
      }
      const session = (engine = new Engine(runtime, !testing && !smoke))
      const result = await session.open(
        input,
        () => !win.isDestroyed() && (input.mode === 'bench' || win.isFocused()),
        relay,
      )
      if (!result.status || engine !== session) {
        await session.close()
        if (engine === session) engine = undefined
        return { error: result.error || 'Session closed.' }
      }
      return result
    } finally {
      connecting = false
    }
  })
  handle('engine', async (data) => {
    const active = engine
    if (!active) return { closed: true, error: 'No active session.' }
    const msg = requestSchema.parse(data)
    if (!testing && !win.isFocused() && !['poll', 'stop', 'close'].includes(msg.action)) {
      await active.close()
      if (engine === active) engine = undefined
      return {
        closed: true,
        error: 'Control window lost focus. Reconnect when ready.',
      }
    }
    const result = await active.request(msg)
    if (!result.status) {
      await active.close()
      if (engine === active) engine = undefined
      return { ...result, closed: true }
    }
    return result
  })
  handle('info', () => ({ version: app.getVersion(), preview: smoke, multi: !testing && !smoke }))
  handle('display', showDisplay)
  handle('exportTimes', async (input) => {
    if (desk || studio || engine || connecting || smoke) throw Error()
    const profile = offlineTimes.parse(input)
    const { filePath, canceled } = await dialog.showSaveDialog(win, {
      title: 'Export offline preset times',
      defaultPath: 'preset-transitions.json',
      filters: [{ name: 'Transition times', extensions: ['json'] }],
      properties: ['dontAddToRecent'],
    })
    if (canceled) return false
    if (!filePath?.toLowerCase().endsWith('.json')) throw Error()
    await writeFile(filePath, JSON.stringify(profile, null, 2) + '\n', {
      mode: 0o600,
      flag: 'wx',
    })
    return true
  })
  handle('saveLog', async (text) => {
    if (smoke || typeof text !== 'string' || text.length > 600000) throw Error()
    const now = new Date().toISOString().replace(/[:.]/g, '-')
    const result = testing
      ? { canceled: false, filePath: join(app.getPath('userData'), 'test-diagnostics.txt') }
      : await dialog.showSaveDialog(win, {
          title: 'Export diagnostics log',
          defaultPath: 'PTZ-Thief-' + now + '.txt',
          filters: [{ name: 'Diagnostic log', extensions: ['txt'] }],
          properties: ['dontAddToRecent', 'showOverwriteConfirmation'],
        })
    if (result.canceled) return false
    if (!result.filePath?.toLowerCase().endsWith('.txt')) throw Error()
    await writeFile(
      result.filePath,
      'PTZ Thief ' +
        app.getVersion() +
        ' · ' +
        process.platform +
        ' ' +
        process.arch +
        ' · ' +
        now +
        ' UTC\n' +
        text,
      { mode: 0o600 },
    )
    return true
  })
  handle('saveText', async (text) => {
    if (connecting || smoke || typeof text !== 'string' || text.length > 60000) throw Error()
    const result = await dialog.showSaveDialog(win, {
      title: 'Save prompter script',
      defaultPath: 'Script.txt',
      filters: [{ name: 'Plain text', extensions: ['txt'] }],
      properties: ['dontAddToRecent', 'showOverwriteConfirmation'],
    })
    if (result.canceled) return false
    if (!result.filePath?.toLowerCase().endsWith('.txt')) throw Error()
    await writeFile(result.filePath, text, { mode: 0o600 })
    return true
  })
  handle('read', async () => {
    const data = smoke ? { version: 2, rigs: [], selected: null } : await readLibrary(file)
    writable = true
    return data
  })
  handle('save', async (data) => {
    if (desk || studio || engine || connecting || saving || !writable || smoke) throw Error()
    saving = true
    try {
      await saveLibrary(file, data)
    } finally {
      saving = false
    }
  })
  handle('poll', () => {
    if (desk || studio || smoke || engine || connecting) return { error: 'offline' }
    // The test override only exists for unpackaged development builds.
    return (request ??= poll(port).finally(() => {
      request = undefined
    }))
  })
  handle('revealApp', () => {
    if (
      process.platform !== 'darwin' ||
      !app.isPackaged ||
      smoke ||
      testing ||
      engine ||
      studio ||
      connecting ||
      !win.isFocused()
    )
      return
    const bundle = join(app.getPath('exe'), '..', '..', '..')
    if (bundle.endsWith('.app')) shell.showItemInFolder(bundle)
  })
  handle('networkSettings', async () => {
    if (
      process.platform === 'darwin' &&
      !smoke &&
      !testing &&
      !engine &&
      !desk &&
      !studio &&
      !connecting &&
      win.isFocused()
    )
      await shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_LocalNetwork')
  })
  handle('inspect', async (key: RouteKey, p) => {
    if (
      !routeKeys.includes(key) ||
      desk ||
      studio ||
      engine ||
      smoke ||
      testing ||
      connecting ||
      saving ||
      computing ||
      !win.isFocused()
    )
      return {
        ok: false,
        message: 'Disconnect the current session and return to setup.',
      }
    connecting = true
    try {
      const { label, ip } = routes[key]
      if (!ipv4.safeParse(p?.[ip]).success || typeof p[label] !== 'string' || !p[label].trim())
        return {
          ok: false,
          message: 'Enter a device IPv4 and select its adapter.',
        }
      const plan = {
        ...emptyPlan,
        [ip]: p[ip],
        [label]: p[label],
        visca_bind_ip: p.visca_bind_ip,
        atem_input: p.atem_input,
      }
      if (key === 'atem') {
        const state = await poll(port, 650)
        if (!('error' in state) || state.error !== 'offline')
          return {
            ok: false,
            message: 'Stop the separate bridge before checking ATEM.',
          }
      }
      return { ok: true, message: await inspect(runtime, key, plan) }
    } catch (e) {
      return {
        ok: false,
        message: e instanceof Error ? e.message.slice(0, 320) : 'Check this network path.',
      }
    } finally {
      connecting = false
    }
  })
  handle('adapters', () => (testing ? [] : adapters()))
  handle('check', (data) => (testing ? [] : checkRoutes(localPlanSchema.parse(data))))
  handle('open', async () => {
    const { filePaths, canceled } = await dialog.showOpenDialog(win, {
      title: 'Open a rig profile',
      filters: [{ name: 'Rig profile', extensions: ['json'] }],
      properties: ['openFile'],
    })
    if (!canceled) return readPlan(filePaths[0])
    return null
  })
  handle('export', async (data, kind) => {
    const plan = planSchema.parse(data)
    if (kind !== 'plan' && kind !== 'handoff') throw Error()
    const { filePaths, canceled } = await dialog.showOpenDialog(win, {
      title: 'Choose a private destination',
      buttonLabel: 'Export here',
      properties: ['openDirectory', 'createDirectory', 'dontAddToRecent'],
    })
    if (canceled) return null
    return exportFiles(filePaths[0], plan, kind)
  })
  handle('notices', async () => {
    if (
      await shell.openPath(
        join(app.isPackaged ? process.resourcesPath : join(__dirname, '../.tmp'), 'THIRD-PARTY-NOTICES.txt'),
      )
    )
      throw Error()
  })
}
async function launch() {
  // Only the Studio window may use a video input. Never grant audio or display capture.
  const viewer = (wc: Electron.WebContents | null) =>
    !!studio && !!win && !win.isDestroyed() && wc === win.webContents && wc.getURL() === url
  session.defaultSession.setPermissionRequestHandler((wc, p, cb, details) =>
    cb(
      viewer(wc) &&
        p === 'media' &&
        'mediaTypes' in details &&
        details.mediaTypes?.length === 1 &&
        details.mediaTypes[0] === 'video',
    ),
  )
  session.defaultSession.setPermissionCheckHandler(
    (wc, p, _origin, details) => viewer(wc) && p === 'media' && details.mediaType === 'video',
  )
  session.defaultSession.on('will-download', (event) => event.preventDefault())
  protocol.handle('ptz', async (req) => {
    const match = /^ptz:\/\/app\/([a-zA-Z0-9_-]+\.([a-z0-9]+))$/.exec(
      req.url.replace(/#display-(prompter|clock)$/, ''),
    )
    if (match && Object.hasOwn(assetTypes, match[2])) {
      try {
        return new Response(await readFile(join(__dirname, 'web', match[1])), {
          headers: {
            'content-type': assetTypes[match[2]],
            'X-Content-Type-Options': 'nosniff',
          },
        })
      } catch {
        /* 404 */
      }
    }
    return new Response('Missing asset', { status: 404 })
  })
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      ...(process.platform === 'darwin' ? [{ role: 'appMenu' as const }] : []),
      { role: 'fileMenu' },
      { role: 'editMenu' },
      {
        label: 'View',
        submenu: [
          { role: 'resetZoom' },
          { role: 'zoomIn' },
          { role: 'zoomOut' },
          { role: 'togglefullscreen' },
        ],
      },
      { role: 'windowMenu' },
    ]),
  )
  win = new BrowserWindow({
    width: 1340,
    height: 884,
    minWidth: 960,
    minHeight: 680,
    backgroundColor: '#101113',
    title: 'PTZ Thief',
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      backgroundThrottling: false,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      devTools: !app.isPackaged,
      spellcheck: false,
    },
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event) => event.preventDefault())
  win.webContents.on('will-attach-webview', (event) => event.preventDefault())
  win.on('blur', () => {
    stopDesk()
    engine?.stop()
    void studio?.blur()
  })
  const stopHidden = () => {
    stopDesk()
    void studio?.interrupt('Control window hidden. Verify the stop.')
  }
  win.on('hide', stopHidden)
  win.on('minimize', stopHidden)
  win.webContents.on('before-input-event', (_event, key) => {
    if (key.type === 'keyDown' && key.key === 'Escape') {
      stopDesk()
      engine?.stop()
      void studio?.interrupt('Escape pressed. Confirm the rig has stopped.')
    }
  })
  const end = () => {
    if (setup?.phase !== 'installing') cancellation?.abort()
    if (desk) void disconnectDesk(desk).catch(() => {})
    void engine?.close()
    void studio?.interrupt('Control interrupted. Check the rig.')
  }
  win.webContents.on('render-process-gone', end)
  win.webContents.on('render-process-gone', closeOutputs)
  win.on('closed', closeOutputs)
  win.webContents.on('unresponsive', end)
  powerMonitor.on('suspend', end)
  powerMonitor.on('lock-screen', end)
  win.on('close', (event) => {
    if (cancellation) {
      event.preventDefault()
      if (setup?.phase !== 'installing') cancellation.abort()
      else
        dialog.showMessageBoxSync(win, {
          message: 'Finish or cancel the Blackmagic installer, then close PTZ Thief.',
        })
      return
    }
    if (desk) {
      event.preventDefault()
      void disconnectDesk(desk)
        .catch(() => {
          if (!testing) dialog.showErrorBox('PTZ Thief', 'Stop unconfirmed. Check every rig in person.')
        })
        .finally(() => {
          if (!win.isDestroyed()) win.close()
        })
      return
    }
    if (studio) {
      event.preventDefault()
      const active = studio
      void active.close().then(() => {
        if (studio === active) {
          studio = undefined
          win.close()
        }
      })
      return
    }
    if (engine) {
      event.preventDefault()
      const active = engine
      void active.close().then(() => {
        if (engine === active) {
          engine = undefined
          win.close()
        }
      })
      return
    }
    if (saving) {
      event.preventDefault()
      return
    }
    if (
      dirty &&
      dialog.showMessageBoxSync(win, {
        type: 'warning',
        buttons: ['Keep editing', 'Discard and close'],
        cancelId: 0,
        defaultId: 0,
        message: 'Discard unsaved changes?',
        detail: 'Your saved profiles and the bridge will stay unchanged.',
      }) !== 1
    )
      event.preventDefault()
  })
  register()
  if (!smoke && !testing) win.once('ready-to-show', () => win.show())
  if (smoke) setTimeout(() => app.exit(2), 35000).unref()
  await win.loadURL(url)
  if (smoke) {
    const ok = await win.webContents.executeJavaScript(`new Promise(resolve=>{
    const tick=setInterval(()=>{if(document.querySelector('[data-demo="true"]')&&document.querySelector('svg[data-ruler]')&&document.querySelector('img')?.naturalWidth){
    clearInterval(tick);document.fonts.ready.then(()=>resolve(true))}},100)
  })`)
    const bridgeScreen = await win.webContents.executeJavaScript(`new Promise(resolve=>{
       document.querySelector('nav button')?.click()
       const tick=setInterval(()=>{
         if(document.querySelector('button.connect-bridge')?.textContent.includes('Connect')){
           clearInterval(tick)
           resolve(typeof window.ptz.studioStatus==='function' && typeof window.ptz.picture==='function')
         }
       },100)
    })`)
    if (!bridgeScreen) throw Error('Bridge screen unavailable')
    console.log('Packaged bridge entry point and isolated preview API passed')
    for (const view of ['prompter', 'clock'] as const) {
      const tab = await win.webContents.executeJavaScript(`new Promise(resolve=>{
        Array.from(document.querySelectorAll('nav button')).find(b=>b.textContent==='Tool Suite')?.click()
        const choose=setInterval(()=>{const target=document.querySelector('[data-tool="${view}"]')
          if(target){clearInterval(choose);target.click()}},80)
        const timer=setInterval(()=>{if(document.querySelector('.presenter .${view === 'prompter' ? 'reading-copy' : 'time-face'}')){
          clearInterval(timer);resolve(true)
        }},100)
      })`)
      if (!tab) throw Error('Missing presenter controls')
      await showDisplay(view)
      const output = outputs.get(view)!
      const ok = await output.webContents.executeJavaScript(`new Promise(resolve=>{
        const timer=setInterval(()=>{if(document.querySelector('.external .${view === 'prompter' ? 'reading-copy' : 'time-face'}')){
          clearInterval(timer); resolve(!window.ptz && !window.require)
        }},100)
      })`)
      if (!ok) throw Error('Missing isolated output')
    }
    closeOutputs()
    console.log('Packaged Prompter, Clock and both isolated display windows passed')
    const installed = await drivers(runtime)
    if (!installed.sdk) throw Error('Missing SDK files')
    const guard = new Embedded(runtime)
    let refused = false
    try {
      await guard.start({ input: 'direct', plan: {}, handoff: false })
    } catch (e) {
      refused = e instanceof Error && /handoff/.test(e.message)
    } finally {
      await guard.close()
    }
    if (!refused) throw Error('Studio did not enforce the handoff')
    console.log('Packaged Studio worker and SDK files passed offline')
    const multi = new DeskPipe(runtime)
    try {
      const state = await multi.open(await configuration(home, examples, examples[0].id, null))
      if (!state.demo || state.rigs.length !== 2 || state.rigs.some((r) => r.armed))
        throw Error('Multi preview failed')
    } finally {
      await multi.close()
    }
    console.log('Packaged multi-rig desk opened two disarmed synthetic rigs and closed')
    const probe = new Engine(runtime, false)
    const result = await probe.open({ mode: 'bench' })
    const closed = await probe.close()
    if (!result.status || result.status.armed || result.status.mode !== 'simulation' || closed.error)
      throw Error('Embedded runtime failed')
    if (ok) console.log('PTZ Thief self-check passed', process.arch)
    // Exercise the regular last-window close path, including the native
    // Chromium shutdown sequence, in the packaged test.
    if (!ok) throw Error('Offline test unavailable')
    win.close()
  }
}
app.setAppUserModelId('studio.ptzthief.desktop')
if (!app.requestSingleInstanceLock()) app.exit(smoke ? 1 : 0)
else {
  app.on('second-instance', () => {
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore()
      win.focus()
    }
  })
  app.on('window-all-closed', () => app.quit())
  app
    .whenReady()
    .then(async () => {
      // Run checks under the installed app's own identity. Only the saved
      // profile is accepted. No engine, actuators, VISCA socket or camera writes.
      if (
        !smoke &&
        !testing &&
        ['darwin', 'win32'].includes(process.platform) &&
        process.argv.includes('--verify-rig')
      ) {
        try {
          const lib = await readLibrary(file)
          const plan = planSchema.parse(lib.rigs.find((r) => r.id === lib.selected)?.plan)
          const state = await poll(port, 650)
          if (!('error' in state) || state.error !== 'offline') throw Error('Another bridge is running.')
          const summary = [
            'PTZ Thief ' + app.getVersion() + ' · ' + process.platform + ' ' + process.arch,
            new Date().toISOString(),
            'Disarmed inspection only. Sony and RavenEye are route checks.',
          ]
          let passed = true
          for (const key of routeKeys) {
            try {
              const result = await inspect(runtime, key, plan)
              summary.push(
                key + ' · ' + (key === 'atem' ? result.split(' · ').slice(2).join(' · ') : 'Route verified'),
              )
              console.log(key, result)
            } catch (err) {
              passed = false
              summary.push(key + ' · Check failed. Open Guided setup for details.')
              console.error(key, err instanceof Error ? err.message : 'Verification failed')
            }
          }
          if (process.platform === 'win32')
            await writeFile(
              join(app.getPath('userData'), 'Hardware-check.txt'),
              summary.join('\r\n') + '\r\n',
              { mode: 0o600 },
            )
          app.exit(passed ? 0 : 1)
        } catch (e) {
          console.error(e instanceof Error ? e.message : 'Profile verification failed')
          app.exit(1)
        }
        return
      }
      await launch()
    })
    .catch(() => {
      if (!smoke && !testing)
        dialog.showErrorBox('PTZ Thief', 'Could not open the app. Reinstall it and try again.')
      app.exit(1)
    })
}
