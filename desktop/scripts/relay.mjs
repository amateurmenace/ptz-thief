import { build } from 'esbuild'
import validate from '@companion-module/base/generated/validate_manifest.js'
import { isBuiltin } from 'node:module'
import { gzipSync } from 'node:zlib'
import { mkdir, readFile, readdir, writeFile, rm, copyFile } from 'node:fs/promises'
import { join } from 'node:path'
import assert from 'node:assert/strict'
const root = '.tmp/companion'
const dir = join(root, 'pkg')
await rm(root, { recursive: true, force: true })
await mkdir(join(dir, 'companion'), { recursive: true })
const manifest = JSON.parse(await readFile('relay/manifest.json', 'utf8'))
const { version } = JSON.parse(await readFile('package.json', 'utf8'))
assert.equal(version, manifest.version)
assert(validate(manifest), JSON.stringify(validate.errors))
const result = await build({
  entryPoints: ['relay/main.cjs'],
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'cjs',
  outfile: join(dir, 'main.js'),
  metafile: true,
  minify: true,
  legalComments: 'none',
})
for (const output of Object.values(result.metafile.outputs)) {
  for (const dep of output.imports) assert(isBuiltin(dep.path), 'Unexpected module dependency ' + dep.path)
}
const names = new Set(
  Object.keys(result.metafile.inputs)
    .map((name) => name.match(/^node_modules\/((?:@[^/]+\/)?[^/]+)/)?.[1])
    .filter(Boolean),
)
let notices = (await readFile('LICENSE', 'utf8')) + '\nPTZ Thief · Optional Companion relay\n'
for (const name of [...names].sort()) {
  const base = 'node_modules/' + name
  const pkg = JSON.parse(await readFile(join(base, 'package.json')))
  assert(
    ['MIT', 'ISC', 'BSD-3-Clause', 'Apache-2.0', '0BSD'].includes(pkg.license),
    'Review ' + name + ' ' + pkg.license,
  )
  notices += '\n' + name + ' ' + pkg.version + ' · ' + pkg.license + '\n'
  if (name === '@companion-module/base') {
    assert.equal(pkg.version, manifest.runtime.apiVersion)
    assert.equal(pkg.license, 'MIT')
    const mit = await readFile('node_modules/mimic-fn/license', 'utf8')
    notices +=
      'Copyright Bitfocus Companion module base contributors · https://github.com/bitfocus/companion-module-base\n' +
      mit.slice(mit.indexOf('Permission is hereby granted')) +
      '\ndebounce-fn\n' +
      (await readFile(base + '/lib/debounce-fn/license', 'utf8'))
  } else {
    const file = (await readdir(base)).find((f) => /^licen[cs]e(\.(md|txt))?$/i.test(f))
    assert(file, 'License required for ' + name)
    notices += await readFile(join(base, file), 'utf8')
  }
}
await writeFile(
  join(dir, 'package.json'),
  JSON.stringify({
    name: manifest.name,
    version,
    license: manifest.license,
    type: 'commonjs',
    dependencies: {},
  }),
)
await writeFile(join(dir, 'companion/THIRD-PARTY.txt'), notices)
for (const file of ['manifest.json', 'HELP.md']) await copyFile('relay/' + file, join(dir, 'companion', file))
// Fixed USTAR metadata keeps local account names, permissions and build times
// out of the import package. Only these short, known regular files may ship.
const records = []
for (const name of [
  'main.js',
  'package.json',
  'companion/manifest.json',
  'companion/HELP.md',
  'companion/THIRD-PARTY.txt',
]) {
  const data = await readFile(join(dir, name))
  const header = Buffer.alloc(512)
  header.write('pkg/' + name)
  const octal = (field, length, value) => header.write(value.toString(8).padStart(length - 1, '0'), field)
  octal(100, 8, 0o644)
  octal(108, 8, 0)
  octal(116, 8, 0)
  octal(124, 12, data.length)
  octal(136, 12, 0)
  header.fill(32, 148, 156)
  header.write('0', 156)
  header.write('ustar', 257)
  header.write('00', 263)
  const checksum = header.reduce((sum, byte) => sum + byte, 0)
  octal(148, 7, checksum)
  header[154] = 0
  records.push(header, data, Buffer.alloc((512 - (data.length % 512)) % 512))
}
records.push(Buffer.alloc(1024))
await writeFile('.tmp/ptz-thief-relay.tgz', gzipSync(Buffer.concat(records), { level: 9 }))
console.log('Built optional Companion module with', names.size, 'dependency notices')
