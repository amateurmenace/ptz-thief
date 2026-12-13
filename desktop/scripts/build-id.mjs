import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

// Both slices of the stock Electron launcher have the same LC_UUID across
// unrelated apps. Assign build IDs only in our staged executable, after fuses
// and before code signing. Refuse unexpected layouts. See Apple TN3178/3179.
export function launcherIds(buf) {
  assert.equal(buf.readUInt32BE(0), 0xcafebabe)
  assert.equal(buf.readUInt32BE(4), 2)
  const fields = []
  const archs = new Set([0x01000007, 0x0100000c])
  const ranges = []
  for (const off of [8, 28]) {
    const cpu = buf.readUInt32BE(off)
    const pos = buf.readUInt32BE(off + 8)
    const end = pos + buf.readUInt32BE(off + 12)
    assert(archs.delete(cpu) && pos >= 48 && pos + 32 <= end && end <= buf.length)
    assert(!ranges.some(([lo, hi]) => pos < hi && end > lo))
    ranges.push([pos, end])
    assert.equal(buf.readUInt32LE(pos), 0xfeedfacf)
    assert.equal(buf.readUInt32LE(pos + 4), cpu)
    assert.equal(buf.readUInt32LE(pos + 12), 2)
    let cursor = pos + 32
    const limit = cursor + buf.readUInt32LE(pos + 20)
    assert(limit <= end)
    let uuid
    for (let i = 0; i < buf.readUInt32LE(pos + 16); i++) {
      assert(cursor + 8 <= limit)
      const size = buf.readUInt32LE(cursor + 4)
      assert(size >= 8 && size % 8 === 0 && cursor + size <= limit)
      if (buf.readUInt32LE(cursor) === 0x1b) {
        assert(!uuid && size === 24)
        uuid = buf.subarray(cursor + 8, cursor + 24)
      }
      cursor += size
    }
    assert(uuid && cursor === limit)
    fields.push(uuid)
  }
  return fields
}
export async function identifyLauncher(app, name, bundle, version) {
  const path = join(app, 'Contents/MacOS', name)
  const bytes = await readFile(path)
  const ids = launcherIds(bytes)
  const previous = ids.map((v) => v.toString('hex'))
  const appHash = createHash('sha256')
    .update(await readFile(join(app, 'Contents/Resources/app.asar')))
    .digest('hex')
  for (const v of ids) {
    const hash = createHash('sha256')
      .update(JSON.stringify([bundle, version, appHash, v.toString('hex')]))
      .digest()
    hash[6] = (hash[6] & 15) | 0x80
    hash[8] = (hash[8] & 63) | 0x80
    hash.copy(v, 0, 0, 16)
  }
  const expected = ids.map((v) => v.toString('hex'))
  assert.equal(new Set([...previous, ...expected]).size, 4)
  await writeFile(path, bytes)
  return async () => {
    const final = launcherIds(await readFile(path)).map((v) => v.toString('hex'))
    assert.deepEqual(final, expected)
    console.log('Verified distinct Mac launcher UUIDs', ...final)
  }
}
