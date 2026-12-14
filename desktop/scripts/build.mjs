import { build } from 'esbuild'
import { mkdir, writeFile, copyFile, rm, readFile } from 'node:fs/promises'
import { rigArt } from './rig-art.mjs'
const read = (path) => readFile(path, 'utf8')
await rm('.build', { recursive: true, force: true })
await mkdir('.build/web', { recursive: true })
await mkdir('.tmp', { recursive: true })
const opts = {
  bundle: true,
  minify: true,
  legalComments: 'none',
  metafile: true,
  define: { 'process.env.NODE_ENV': '"production"' },
}
const builds = await Promise.all([
  build({
    ...opts,
    entryPoints: ['src/host/main.ts', 'src/host/preload.ts'],
    outdir: '.build',
    outExtension: { '.js': '.cjs' },
    platform: 'node',
    external: ['electron'],
    format: 'cjs',
  }),
  build({
    ...opts,
    entryPoints: ['src/ui/app.tsx'],
    outdir: '.build/web',
    platform: 'browser',
    loader: { '.woff2': 'file' },
    assetNames: '[name]',
  }),
])
await copyFile('src/ui/index.html', '.build/web/index.html')
await copyFile('assets/mark.svg', '.build/web/mark.svg')
await copyFile('assets/lookout/ptz-thief.svg', '.build/web/ptz-thief.svg')
await writeFile('.build/web/rig.svg', rigArt())
const pkg = JSON.parse(await read('package.json'))
await writeFile(
  '.build/package.json',
  JSON.stringify({
    name: pkg.name,
    productName: pkg.productName,
    version: pkg.version,
    description: pkg.description,
    author: pkg.author,
    main: 'main.cjs',
  }),
)
const packages = new Set(['electron'])
for (const result of builds)
  for (const path of Object.keys(result.metafile.inputs)) {
    const name = path.match(/^node_modules\/((?:@[^/]+\/)?[^/]+)/)?.[1]
    if (name) packages.add(name)
  }
let text =
  (await read('LICENSE')) +
  '\n\n' +
  'PTZ Thief   /   Third-party notices\n\nElectron includes Chromium. See LICENSES.chromium.html in the distribution for additional credits.\n'
for (const name of [...packages].sort()) {
  if (!pkg.devDependencies[name] && name !== 'scheduler') throw Error('Review new runtime dependency ' + name)
  const base = 'node_modules/' + name
  const { version } = JSON.parse(await read(base + '/package.json'))
  text += '\n\n----- ' + name + ' ' + version + ' -----\n\n' + (await read(base + '/LICENSE'))
}
await writeFile('.tmp/THIRD-PARTY-NOTICES.txt', text)
