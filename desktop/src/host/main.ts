import { app, BrowserWindow, dialog, ipcMain, Menu, protocol, session, shell } from 'electron'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { planSchema } from '../core/profile.ts'
import { readLibrary, saveLibrary, readPlan, exportFiles } from './storage.ts'
import { adapters, checkRoutes, poll } from './service.ts'

const smoke = process.argv.includes('--self-check')
const testing = !app.isPackaged && !!process.env.PTZ_TEST_HOME
if (testing) app.setPath('userData', process.env.PTZ_TEST_HOME!)
const home = app.getPath('userData')
const file = join(home, 'rigs-v1.json')
const url = 'ptz://app/index.html'
let win: BrowserWindow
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
  handle('info', () => ({ version: app.getVersion(), preview: smoke }))
  handle('read', async () => {
    const data = smoke ? { version: 1, rigs: [], selected: null } : await readLibrary(file)
    writable = true
    return data
  })
  handle('save', async (data) => {
    if (saving || !writable || smoke) throw Error()
    saving = true
    try {
      await saveLibrary(file, data)
    } finally {
      saving = false
    }
  })
  handle('poll', () => {
    if (smoke) return { error: 'offline' }
    // The test override only exists for unpackaged development builds.
    const port = testing ? Number(process.env.PTZ_TEST_PORT || 1) : 8765
    return (request ??= poll(port).finally(() => {
      request = undefined
    }))
  })
  handle('adapters', () => (testing ? [] : adapters()))
  handle('check', (data) => (testing ? [] : checkRoutes(planSchema.parse(data))))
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
        join(
          app.isPackaged ? process.resourcesPath : join(__dirname, '../.tmp'),
          'THIRD-PARTY-NOTICES.txt',
        ),
      )
    )
      throw Error()
  })
}
async function launch() {
  session.defaultSession.setPermissionRequestHandler((_wc, _p, cb) => cb(false))
  session.defaultSession.setPermissionCheckHandler(() => false)
  session.defaultSession.on('will-download', (event) => event.preventDefault())
  protocol.handle('ptz', async (req) => {
    const match = /^ptz:\/\/app\/([a-zA-Z0-9_-]+\.([a-z0-9]+))$/.exec(req.url)
    if (match && Object.hasOwn(assetTypes, match[2])) {
      try {
        return new Response(await readFile(join(__dirname, 'web', match[1])), {
          headers: { 'content-type': assetTypes[match[2]], 'X-Content-Type-Options': 'nosniff' },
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
  win.on('close', (event) => {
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
  if (smoke) setTimeout(() => app.exit(2), 15000).unref()
  await win.loadURL(url)
  if (smoke) {
    const ok = await win.webContents.executeJavaScript(`new Promise(resolve=>{
    const tick=setInterval(()=>{if(document.querySelector('[data-demo="true"]')&&document.querySelector('svg[data-ruler]')&&document.querySelector('img')?.naturalWidth){
    clearInterval(tick);document.fonts.ready.then(()=>resolve(true))}},100)
  })`)
    if (ok) console.log('PTZ Thief self-check passed', process.arch)
    app.exit(ok ? 0 : 1)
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
    .then(launch)
    .catch(() => {
      if (!smoke && !testing)
        dialog.showErrorBox('PTZ Thief', 'Could not open the app. Reinstall it and try again.')
      app.exit(1)
    })
}
