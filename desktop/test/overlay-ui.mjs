// Isolated renderer, synthetic preview and in-memory input log. No hardware or API.
import { build } from 'esbuild'
import { _electron } from 'playwright-core'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
const folder = await mkdtemp(resolve('.tmp/preview-ui-'))
let app
try {
  await build({
    stdin: {
      contents: `
      import React from 'react'
      import { createRoot } from 'react-dom/client'
      import { PreviewDrive, cardPatch, correction } from './src/ui/PreviewDrive.tsx'
      import './src/ui/app.css'
      import './src/ui/studio.css'
      import './src/ui/workspace.css'
      import {scenePatch} from './src/ui/Scene.ts'
      window.scene=scenePatch
      window.exposure=exposureSuggestion
      import {exposureSuggestion} from './src/ui/Scene.ts'
      window.fields={iris:[.4],db:[12],duration:[16667],color:[.12,1],lift:[0,0,0,0],wb:[3960,0],detail:[1],contrast:[.5,1]}
      window.events=[]
      window.ptz={previewDrive:async (data)=>{
        window.events.push(data)
        if(data.channel==='image_read')window.draw(true,true,false,null,[data.id,window.fields])
        if(data.channel==='image_set'){
          window.fields[data.setting][data.component]=data.value
          window.draw(true,true,false,null,null,{image_set:data.id,sdk_accepted:true})
        }
        if(data.channel==='meter')window.draw(true,true,false,[data.id,4000,0,1])
        return {}
      }}
      window.patch=cardPatch
      window.correct=correction
      const canvas=document.createElement('canvas')
      canvas.width=320;canvas.height=180
      const ctx=canvas.getContext('2d')
      ctx.fillStyle='rgb(160,155,140)'
      ctx.fillRect(0,0,320,180)
      window.gradient=()=>{
        for(let i=0;i<320;i++){
          const n=60+i/6
          ctx.fillStyle='rgb('+(n+9)+','+n+','+(n-3)+')'
          ctx.fillRect(i,0,1,180)
        }
      }
      setInterval(()=>{
        ctx.fillStyle='rgb('+Math.floor(Math.random()*250)+',0,0)'
        ctx.fillRect(0,0,20,20)
        document.getElementById('card').src=canvas.toDataURL()
      },95)
      const root=createRoot(document.querySelector('#root'))
      window.draw=(live=true,enabled=true,wb=true,pair=null,image_sample=null,last_atem_command=null)=>{
        const s={last_atem_command,channels:{focus:{available:true}},armed:enabled&&!window.readOnly,sony:{activity:{virtual_tally:true}},sony_control:{image_sample,held:[],one_push_available:true,awb_available:wb,card_available:!wb,card_sample:pair}}
        root.render(<div className="studio" style={{display:"grid",gridTemplateColumns:"1fr 370px",gap:12}}><div className="view-screen" style={{background:'linear-gradient(125deg,#063c45,#836947)'}}>
          <img id="card" data-ready="true" hidden/>
          <PreviewDrive thunderbolt={true} stamp="demo" s={s} live={live} enabled={enabled}/>
        </div><div className="studio-side"><div className="image-slot"/><div className="commands">Commands</div><div className="connections">Connections</div></div></div>)
      }
      window.draw()
    `,
      loader: 'tsx',
      resolveDir: process.cwd(),
    },
    bundle: true,
    jsx: 'automatic',
    outfile: folder + '/sample.js',
    loader: { '.woff2': 'file' },
  })
  await writeFile(
    folder + '/test.html',
    '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="sample.css"><div id="root"></div><script src="sample.js"></script>',
  )
  await writeFile(
    folder + '/main.cjs',
    `
    const {app,BrowserWindow}=require('electron')
    app.setPath('userData',__dirname)
    app.whenReady().then(()=>{
      const win=new BrowserWindow({width:1200,height:780,webPreferences:{sandbox:true}})
      win.loadFile(__dirname+'/test.html')
    })`,
  )
  app = await _electron.launch({ args: [folder + '/main.cjs'] })
  const p = await app.firstWindow()
  p.setDefaultTimeout(3500)
  p.on('pageerror', (e) => console.log(e.message))
  await p.bringToFront()
  await p.waitForLoadState('load')

  const events = () => p.evaluate(() => window.events)
  await p.evaluate(() => {
    window.readOnly = true
    window.draw()
  })
  await p.getByText('Image', { exact: true }).click()
  await p.getByText('Read only · Arm controls to edit.').waitFor()
  await p.getByText('Sensor gain', { exact: true }).waitFor()
  assert(await p.getByLabel('Sensor gain slider').isDisabled())
  assert(await p.getByLabel('Shutter slider').isVisible())
  assert(await p.getByLabel('Iris · open slider').isVisible())
  assert(!(await p.getByText('Commands', { exact: true }).isVisible()))
  const screen = await p.locator('.view-screen').boundingBox()
  const drawer = await p.locator('.image-slot').boundingBox()
  assert(drawer.x >= screen.x + screen.width - 1)
  assert.deepEqual(
    (await events()).map((e) => e.channel),
    ['image_read'],
  )
  await p.getByLabel('Close image settings').click()
  await p.evaluate(() => {
    window.readOnly = false
    window.events = []
    window.draw()
  })
  await p.getByText('On-screen controls').click()
  const pad = p.getByRole('group', { name: 'Drag to pan and tilt' })
  await p.getByText('Click & drag the picture').waitFor()
  const b = await pad.boundingBox()
  await p.mouse.move(b.x + 150, b.y + b.height * 0.65)
  await p.mouse.down()
  assert.deepEqual(await events(), [])
  await p.mouse.move(b.x + 195, b.y + b.height * 0.65 - 48)
  await p.waitForFunction(() => window.events.some((e) => e.phase === 'hold'))
  await p.screenshot({ path: '.tmp/overlay.png' })
  await p.mouse.up()
  assert.equal(await p.getByText('Click & drag the picture').count(), 0)
  let list = await events()
  assert(list[0].x > 0 && list[0].y > 0 && list.at(-1).phase === 'end')
  const wheel = p.getByLabel('Focus wheel')
  await wheel.focus()
  await p.keyboard.press('ArrowLeft')
  assert.equal((await events()).at(-1).x, -1 / 32)
  await p.waitForTimeout(140)
  const area = await wheel.boundingBox()
  await p.mouse.move(area.x + 20, area.y + 11)
  await p.mouse.down()
  await p.mouse.move(area.x + 62, area.y + 11)
  const count = (await events()).length
  assert((await events()).at(-1).x > 1 / 32)
  await p.waitForTimeout(250)
  await p.mouse.up()
  assert.equal((await events()).length, count)
  assert.equal(await p.getByLabel('Focus method').count(), 0)
  await p.getByLabel('Focus assist').click()
  await p.waitForFunction(() => {
    const layer = document.querySelector('.focus-peaking')
    if (!layer) return false
    const pixels = layer.getContext('2d').getImageData(0, 0, 320, 180).data
    return pixels.some((v, i) => i % 4 === 3 && v > 0 && pixels[i - 3] === 255 && pixels[i - 2] === 0)
  })
  await p.getByLabel('Focus assist').click()
  assert.equal(await p.locator('.focus-peaking').count(), 0)
  for (const name of ['Zoom speed']) {
    const r = await p.getByRole('slider', { name }).boundingBox()
    await p.mouse.move(r.x + r.width * 0.26, r.y + 8)
    await p.mouse.down()
    await p.mouse.up()
    list = await events()
    assert(list.at(-2).x < 0 && list.at(-2).channel === name.split(' ')[0].toLowerCase())
    assert.equal(list.at(-1).phase, 'end')
  }
  await p.getByRole('button', { name: 'One-push autofocus' }).click()
  await p.getByRole('button', { name: 'Auto white balance' }).click()
  assert.equal((await events()).at(-1).channel, 'af')
  await p.getByText('Set WB').click()
  assert.equal((await events()).at(-1).channel, 'awb')
  await p.evaluate(() => window.draw(true, true, false))
  await p.getByRole('button', { name: 'Auto white balance' }).click()
  await p.getByText('Measure', { exact: true }).click()
  await p.getByText('Apply WB').waitFor()
  assert.equal((await events()).at(-1).channel, 'meter')
  await p.getByText('Apply WB').click()
  const card = (await events()).at(-1)
  assert.equal(card.channel, 'card')
  assert(card.proposal[0] < 4000 && card.proposal[0] >= 3400)
  assert(card.proposal[1] > 0 && card.proposal[1] <= 8)
  assert.deepEqual(await p.evaluate(() => window.correct(3960, 0, [128, 128, 128])), [3960, 0])
  await assert.rejects(p.evaluate(() => window.patch(new Uint8ClampedArray([250, 243, 248, 255]))))
  await assert.rejects(
    p.evaluate(() => window.patch(new Uint8ClampedArray([95, 135, 120, 255, 180, 170, 170, 255]))),
  )
  await p.getByRole('button', { name: 'Auto white balance' }).click()
  await p.locator('.pick-spot').click({ position: { x: 115, y: 93 } })
  assert((await p.locator('.card-target').boundingBox()).x < 150)
  await p.getByLabel('White balance method').selectOption('manual')
  await p.getByLabel('Color temperature').fill('3199')
  assert(await p.getByText('Apply K').isDisabled())
  await p.getByLabel('Color temperature').fill('5600')
  await p.getByText('Apply K').click()
  assert.equal((await events()).at(-1).kelvin, 5600)
  await assert.rejects(p.evaluate(() => window.scene(new Uint8ClampedArray(128 * 72 * 4), 128)))
  await p.evaluate(() => window.gradient())
  await p.getByRole('button', { name: 'Auto white balance' }).click()
  await p.getByLabel('White balance method').selectOption('scene')
  await p.getByText('Measure', { exact: true }).click()
  await p.getByText('Apply WB').waitFor()
  await p.getByText('Cancel', { exact: true }).click()
  await p.getByRole('button', { name: 'Image', exact: true }).click()
  const byName = (name) => p.getByRole('button', { name, exact: true })
  await byName('Auto exposure · once').click()
  await p.getByText(/Apply iris/).waitFor()
  assert.equal((await events()).at(-1).channel, 'image_read')
  await p.screenshot({ path: '.tmp/exposure.png' })
  await p.getByText(/Apply iris/).click()
  assert.equal((await events()).at(-1).setting, 'iris')
  assert((await events()).at(-1).value > 0.4 && (await events()).at(-1).value <= 0.461)
  await p.getByText('ISO via gain · estimated').click()
  await p.getByLabel('Current ISO').fill('400')
  await byName('Set reference').click()
  await p.getByLabel('Target ISO').fill('800')
  assert.equal((await events()).at(-1).channel, 'image_read')
  await byName('Apply 18 dB').click()
  assert.equal((await events()).at(-1).value, 18)
  await byName('Color').click()
  await p.getByText('Saturation', { exact: true }).click()
  await p.getByLabel('Saturation value').fill('212')
  assert(await byName('Apply').isDisabled())
  await p.getByLabel('Saturation value').fill('125')
  await p.screenshot({ path: '.tmp/color.png' })
  await byName('Apply').click()
  assert.equal((await events()).at(-1).component, 1)
  assert.equal((await events()).at(-1).value, 1.25)
  await p.getByText('125%', { exact: true }).waitFor()
  await byName('Reset Saturation').click()
  await p.getByText('100%', { exact: true }).first().waitFor()
  assert.equal(await p.evaluate(() => window.fields.color[1]), 1)
  for (const [name, value] of [
    ['Saturation', '130'],
    ['Hue', '-2'],
  ]) {
    await p.getByText(name, { exact: true }).click()
    await p.getByLabel(name + ' value').fill(value)
    await byName('Apply').click()
    await p.getByText(value + '%', { exact: true }).waitFor()
  }
  await byName('Reset all').click()
  await byName('Confirm reset').click()
  await p.waitForFunction(() => window.fields.color[1] === 1 && window.fields.color[0] === 0.12)
  await p.getByText('Saturation', { exact: true }).waitFor()
  assert.equal(await p.evaluate(() => window.fields.db[0]), 18)
  await byName('Grade').click()
  await p.getByText('Luma', { exact: true }).click()
  await p.getByLabel('Luma value').fill('0.004')
  await byName('Apply').click()
  assert.equal((await events()).at(-1).component, 3)
  await byName('Close image settings').click()
  await p.getByText('Commands', { exact: true }).waitFor()
  await assert.rejects(
    p.evaluate(() =>
      window.exposure(
        [
          [50, 98, 0],
          [150, 167, 0],
          [130, 149, 0],
        ],
        0.5,
      ),
    ),
  )
  await pad.focus()
  await p.keyboard.down('ArrowRight')
  await p.evaluate(() => window.draw(false))
  await p.waitForFunction(() => window.events.at(-1).phase === 'end')
  await p.keyboard.up('ArrowRight')
  await p.evaluate(() => window.draw(true, false, false))
  await p.getByText('Arm controls to move').waitFor()
  assert(await p.getByRole('button', { name: 'Auto white balance' }).isDisabled())
  console.log(
    'Preview passed · capture, drag, holds, sliders, autofocus, WB confirmation, picture loss, disarmed',
  )
} finally {
  await app?.close()
  await rm(folder, { recursive: true, force: true })
}
