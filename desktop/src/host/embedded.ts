import { spawn, execFile, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'
import { join } from 'node:path'
import { access, lstat, readFile } from 'node:fs/promises'
import { z } from 'zod'
import { statusSchema, type Snapshot } from '../core/status.ts'
import { seconds } from '../core/transitions.ts'
import type { Rig } from '../core/profile.ts'

const env = { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, LANG: 'en_US.UTF-8' }
const executable = (root: string) => join(root, process.platform === 'win32' ? 'python.exe' : 'ptz-worker')
const args = (root: string, file: string) => ['-I', '-B', '-S', '-X', 'utf8', join(root, 'engine', file)]
const exists = (p: string) =>
  access(p).then(
    () => true,
    () => false,
  )
export async function drivers(root: string) {
  const mac = process.platform === 'darwin'
  const vendor =
    '/Library/Application Support/Blackmagic Design/Switchers/BMDSwitcherAPI.bundle/Contents/MacOS/BMDSwitcherAPI'
  const registered = () =>
    new Promise<boolean>((resolve) =>
      execFile(
        join(process.env.SystemRoot!, 'System32', 'reg.exe'),
        ['query', 'HKCR\\CLSID\\{A9CDC765-3787-409D-A1E5-29F4F034A599}\\InprocServer32', '/ve', '/reg:64'],
        { windowsHide: true, timeout: 2500 },
        (err) => resolve(!err),
      ),
    )
  const sdk = await Promise.all(
    [
      'BMDSwitcherAPI.h',
      'BMDSwitcherAPIDispatch.cpp',
      'BMDSwitcherAPI.idl',
      mac ? 'atem-focus' : 'engine/bigptz/win_focus.py',
      'engine/bridge.py',
    ].map((f) => exists(join(root, f))),
  )
  return {
    mac,
    sdk: sdk.every(Boolean),
    atem: mac ? await exists(vendor) : await registered(),
    video: mac && (await exists('/Library/Frameworks/DeckLinkAPI.framework/DeckLinkAPI')),
    preview:
      mac &&
      Number(process.getSystemVersion().split('.')[0]) >= 14 &&
      (await exists(join(root, 'PTZ Thief Frame Check.app/Contents/MacOS/FrameCheck'))),
  }
}

// An existing Mac installation may opt one saved rig into its private Unix relay.
// Require a private local directory, same user, exact rig, peer and bind address.
export async function legacyRelay(folder: string, rig: Rig) {
  if (process.platform !== 'darwin') return null
  const file = join(folder, 'legacy-relay.json')
  if (!(await exists(file))) return null
  const spec = z
    .strictObject({ folder: z.string(), peer: z.string(), source: z.string(), rig: z.uuid() })
    .parse(JSON.parse(await readFile(file, 'utf8')))
  const dir = await lstat(spec.folder)
  if (
    !dir.isDirectory() ||
    dir.uid !== process.getuid?.() ||
    (dir.mode & 0o077) !== 0 ||
    !spec.folder.startsWith('/') ||
    rig.id !== spec.rig ||
    spec.peer !== rig.plan.sony_controller_ip ||
    spec.source !== rig.plan.visca_bind_ip ||
    rig.plan.visca_udp_port !== 52381
  )
    throw Error('Legacy relay settings changed. Check the saved profile.')
  return { version: 'BIGPTZ/1', folder: spec.folder }
}

const trial = z.strictObject({
  delta: z.tuple([z.int().min(-96).max(96), z.int().min(-100).max(100), z.int().min(-560).max(560)]),
  profile: z.enum(['Gentle', 'Standard', 'Brisk']),
  seconds: seconds.nullable(),
  overlap: z.boolean(),
})
export async function lab(root: string, raw: unknown) {
  const request = trial.parse(raw)
  if (!request.delta.some(Boolean) || Math.abs(request.delta[0]) + Math.abs(request.delta[1]) > 154)
    throw Error('Out of range')
  return new Promise((resolve, reject) => {
    const child = execFile(
      executable(root),
      args(root, 'lab.py'),
      { cwd: root, env, windowsHide: true, timeout: 90000, maxBuffer: 1048576 },
      (error, out) => {
        if (error) return reject(error)
        try {
          resolve(JSON.parse(out))
        } catch (e) {
          reject(e)
        }
      },
    )
    child.stdin?.on('error', reject)
    child.stdin?.end(JSON.stringify(request) + '\n')
  })
}

const lost = 'Studio connection lost. Check that the rig stopped before reconnecting.'
export class WorkerPipe {
  protected acknowledged = false
  private child: ChildProcessWithoutNullStreams
  private pending = new Map<number, (e: string, value?: any) => void>()
  private sequence = 0
  private exited: Promise<void>
  private reason = ''
  get failure() {
    return this.reason
  }
  private closed = false
  constructor(root: string, script: 'bridge.py' | 'multi.py') {
    const child = (this.child = spawn(executable(root), args(root, script), {
      cwd: root,
      windowsHide: true,
      env,
    }))
    child.stderr.resume()
    child.stdin.on('error', () => this.fail())
    this.exited = new Promise<void>((done) =>
      child.once('close', () => {
        this.fail()
        done()
      }),
    )
    child.on('error', () => this.fail())
    createInterface({ input: child.stdout }).on('line', (line) => {
      try {
        if (line.length > 1600000) throw Error()
        const msg = JSON.parse(line)
        if (msg.closed === true) this.acknowledged = true
        if (msg.fatal) return this.fail(String(msg.fatal).slice(0, 300))
        this.pending.get(msg.id)?.(msg.error || '', msg.value)
      } catch {
        this.fail()
      }
    })
  }
  private fail(reason = lost) {
    this.reason ||= reason
    for (const resolve of this.pending.values()) resolve(this.reason)
    this.child.stdin.destroy()
  }
  protected ask(data: object, ms: number): Promise<any> {
    if (this.reason || this.closed || this.pending.size >= 12)
      return Promise.reject(Error(this.reason || lost))
    const id = ++this.sequence
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(Error(lost))
      }, ms)
      this.pending.set(id, (e, value) => {
        clearTimeout(timer)
        this.pending.delete(id)
        if (e) reject(Error(e))
        else resolve(value)
      })
      this.child.stdin.write(JSON.stringify({ ...data, id, at: Date.now() }) + '\n')
    })
  }
  async close() {
    if (!this.closed) {
      this.closed = true
      this.child.stdin.end('{"action":"close"}\n')
    }
    const kill = setTimeout(() => this.child.kill(), 2500)
    await this.exited
    clearTimeout(kill)
  }
}

export class Embedded extends WorkerPipe {
  constructor(root: string) {
    super(root, 'bridge.py')
  }
  async start(config: object) {
    const state = statusSchema.parse(await this.ask({ ...config, action: 'open' }, 18500))
    if (state.armed || state.mode !== 'hardware') throw Error('Expected a disarmed hardware session.')
  }
  async poll(ms: number): Promise<Snapshot> {
    const at = Date.now()
    try {
      const status = statusSchema.parse(await this.ask({ action: 'request', path: '/status', body: {} }, ms))
      return { at: Date.now(), status, ms: Date.now() - at }
    } catch {
      return { error: 'offline' }
    }
  }
  async send(path: string, body: object | null, ms: number) {
    const at = Date.now()
    const message = await this.ask({ action: 'request', path, body }, ms)
    if (body !== null) return Buffer.from(JSON.stringify(message))
    const image = Buffer.from(message.image, 'base64')
    if (
      image.length < 4 ||
      image.length > 1048576 ||
      image.readUInt16BE(0) !== 65496 ||
      image.readUInt16BE(image.length - 2) !== 65497 ||
      (path.endsWith('live.jpg') && Date.now() - at > 100)
    )
      throw Error('No fresh frame')
    return image
  }
}
