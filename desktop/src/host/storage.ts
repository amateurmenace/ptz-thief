import { readFile, rename, mkdir, writeFile, unlink, open } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join, dirname, basename } from 'node:path'
import { emptyLibrary, librarySchema, type Library, type Plan } from '../core/profile.ts'
import { handoff, parsePlan, toJSON } from '../core/handoff.ts'

export async function readLibrary(file: string): Promise<Library> {
  try {
    return librarySchema.parse(JSON.parse(await readFile(file, 'utf8')))
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
      if (basename(file) === 'rigs-v2.json') {
        try {
          const old = JSON.parse(await readFile(join(dirname(file), 'rigs-v1.json'), 'utf8'))
          if (old?.version !== 1) throw Error('Unsupported profile library')
          return librarySchema.parse({ ...old, version: 2 })
        } catch (previous) {
          if ((previous as NodeJS.ErrnoException).code !== 'ENOENT') throw previous
        }
      }
      return emptyLibrary
    }
    throw Error('Cannot read your saved rigs. The original file has been preserved.')
  }
}
export async function saveLibrary(file: string, data: Library) {
  const payload = toJSON(librarySchema.parse(data))
  const stage = file + '.' + randomUUID()
  try {
    await writeFile(stage, payload, { mode: 0o600, flag: 'wx', flush: true })
    await rename(stage, file)
  } finally {
    await unlink(stage).catch(() => {})
  }
}
export async function readPlan(file: string) {
  const handle = await open(file, 'r')
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size > 16384) throw Error('Expected a small profile')
    const bytes = Buffer.alloc(16385)
    const { bytesRead } = await handle.read(bytes)
    return parsePlan(bytes.subarray(0, bytesRead))
  } finally {
    await handle.close()
  }
}
export async function exportFiles(parent: string, p: Plan, kind: 'plan' | 'handoff') {
  const files = handoff(p)
  const name =
    'PTZ-Thief-' +
    new Date().toISOString().replace(/[-:.]/g, '').slice(0, 17) +
    '-' +
    randomUUID().slice(0, 6)
  const target = join(parent, name)
  if (kind === 'plan') {
    await writeFile(target + '.bigptz.json', files['rig.bigptz.json'], { mode: 0o600, flag: 'wx' })
    return name + '.bigptz.json'
  }
  await mkdir(target, { mode: 0o700 })
  for (const [k, v] of Object.entries(files))
    await writeFile(join(target, k), v, { mode: 0o600, flag: 'wx' })
  return name
}
