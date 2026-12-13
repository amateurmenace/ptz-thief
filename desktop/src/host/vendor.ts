import { BrowserWindow, session } from 'electron'
import { randomUUID } from 'node:crypto'
import { downloadPage, matchesDownload } from '../core/drivers.ts'
import { SetupError, type Download } from './packages.ts'

// Temporary, isolated vendor page. No preload, saved cookies, private rig data,
// registration, policy checkbox edits, license acceptance or persistent session.
export const fetchInstaller: Download = async (p, path, signal, update) => {
  signal.throwIfAborted()
  const ses = session.fromPartition('bmd-' + randomUUID(), { cache: false })
  ses.setPermissionCheckHandler(() => false)
  ses.setPermissionRequestHandler((_w, _kind, cb) => cb(false))
  const panel = new BrowserWindow({
    show: false,
    webPreferences: {
      session: ses,
      sandbox: true,
      nodeIntegration: false,
      contextIsolation: true,
      backgroundThrottling: false,
      webSecurity: true,
      devTools: false,
    },
  })
  const address = downloadPage(p)
  const wc = panel.webContents
  wc.setWindowOpenHandler(() => ({ action: 'deny' }))
  wc.on('will-attach-webview', (ev) => ev.preventDefault())
  const bad = 'The official download changed or is unavailable. Open Blackmagic Support to continue.'
  try {
    await new Promise<void>((resolve, reject) => {
      let finished = false,
        requested = false
      let active: Electron.DownloadItem | undefined
      const end = (failure?: string) => {
        if (finished) return
        finished = true
        clearTimeout(timeout)
        signal.removeEventListener('abort', abort)
        ses.removeListener('will-download', receive)
        if (failure) {
          if (active) active.cancel()
          reject(new SetupError(failure))
        } else resolve()
      }
      const abort = () => end('Download cancelled.')
      let timeout = setTimeout(() => end(bad), 45000)
      const receive = (
        event: Electron.Event,
        item: Electron.DownloadItem,
        source: Electron.WebContents,
      ) => {
        if (
          !requested ||
          active ||
          source !== wc ||
          !matchesDownload(p, item.getFilename(), item.getTotalBytes(), item.getURLChain())
        ) {
          event.preventDefault()
          return end(bad)
        }
        active = item
        clearTimeout(timeout)
        timeout = setTimeout(() => end('The download timed out.'), 3600000)
        update({ component: p.component, phase: 'downloading', percent: 0 })
        item.setSavePath(path)
        item.on('updated', (_, state) => {
          if (finished) return
          if (state === 'interrupted' || item.getReceivedBytes() > p.bytes)
            return end('Download interrupted. Please retry.')
          update({
            component: p.component,
            phase: 'downloading',
            percent: Math.floor((100 * item.getReceivedBytes()) / p.bytes),
          })
        })
        item.once('done', (_, state) => {
          active = undefined
          end(
            state === 'completed' && item.getReceivedBytes() === p.bytes
              ? undefined
              : 'Download interrupted. Please retry.',
          )
        })
      }
      ses.on('will-download', receive)
      signal.addEventListener('abort', abort, { once: true })
      wc.once('render-process-gone', () => end(bad))
      void (async () => {
        await panel.loadURL(address)
        while (!finished && !requested) {
          if (wc.getURL() !== address) return end(bad)
          // Only the public Download Only action for the exact reviewed release.
          // If the vendor adds a registration or changes the UI, stop here.
          const code = `(()=>{const modal=document.querySelector('.download-start-modal');
         const label=modal?.querySelector('.pop-header h1')?.textContent?.trim()
         const button=modal?.querySelector('a.btn-download[ng-click="downloadNow()"]')
         if(location.href!==${JSON.stringify(address)}||label!==${JSON.stringify(p.title)}||button?.innerText?.trim()!=="Download Only"||!button.getClientRects().length)return false
         button.click()
         return true
       })()`
          requested = await wc.executeJavaScript(code)
          if (!requested) await new Promise((done) => setTimeout(done, 300))
        }
      })().catch(() => end(bad))
    })
  } finally {
    if (!panel.isDestroyed()) panel.destroy()
    await ses.clearStorageData().catch(() => {})
  }
}
