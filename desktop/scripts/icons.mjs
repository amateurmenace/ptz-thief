import { Resvg } from '@resvg/resvg-js'
import { readFile, writeFile } from 'node:fs/promises'
const mark = (await readFile('assets/mark.svg', 'utf8')).replace(/<svg [^>]+>|<\/svg>/g, '')
const art = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">
<defs><linearGradient id="bg" x2="0%" y2="100%"><stop stop-color="#313439"/><stop offset="1" stop-color="#0b0c0e"/></linearGradient></defs>
<rect x="7" y="7" width="114" height="114" rx="26" fill="url(#bg)" stroke="#515456" stroke-width="1"/>
<g transform="translate(17 17) scale(1.47)">${mark}</g>
</svg>`
const png = (size) => new Resvg(art, { fitTo: { mode: 'width', value: size } }).render().asPng()
function block(type, data) {
  const header = Buffer.alloc(8)
  header.write(type)
  header.writeUInt32BE(data.length + 8, 4)
  return Buffer.concat([header, data])
}
const icns = block(
  'icns',
  Buffer.concat(
    ['icp4', 'icp5', 'icp6', 'ic07', 'ic08', 'ic09', 'ic10'].map((type, i) =>
      block(type, png(16 * 2 ** i)),
    ),
  ),
)
await writeFile('.tmp/icon.icns', icns)
const parts = [16, 24, 32, 48, 64, 128, 256].map(png)
const header = Buffer.alloc(6 + 16 * parts.length)
header.writeUInt16LE(1, 2)
header.writeUInt16LE(parts.length, 4)
let offset = header.length
for (const [i, buf] of parts.entries()) {
  const at = 6 + i * 16
  header[at] = header[at + 1] = buf.readUInt32BE(16) % 256
  header.writeUInt16LE(1, at + 4)
  header.writeUInt16LE(32, at + 6)
  header.writeUInt32LE(buf.length, at + 8)
  header.writeUInt32LE(offset, at + 12)
  offset += buf.length
}
await writeFile('.tmp/icon.ico', Buffer.concat([header, ...parts]))
await writeFile('.tmp/icon.png', png(256))
