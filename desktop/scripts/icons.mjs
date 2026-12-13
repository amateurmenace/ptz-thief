import assert from 'node:assert/strict'

// Both Electron Packager and NSIS embed the approved ICO's PNG frames as
// individual resources. Their ordering can differ between executables.
export function checkWindowsIcons(icon, binary, name) {
  const sizes = [16, 24, 32, 48, 64, 128, 256]
  assert.equal(icon.readUInt32LE(0), 0x10000)
  assert.equal(icon.readUInt16LE(4), sizes.length)
  for (const [i, size] of sizes.entries()) {
    const entry = 6 + i * 16
    const offset = icon.readUInt32LE(entry + 12)
    const length = icon.readUInt32LE(entry + 8)
    const png = icon.subarray(offset, offset + length)
    assert.equal(png.length, length)
    assert.equal(png.readUInt32BE(0), 0x89504e47)
    assert.equal(png.readUInt32BE(16), size)
    assert.equal(png.readUInt32BE(20), size)
    assert(binary.includes(png), name + ' is missing the ' + size + ' px Lookout icon')
  }
}
