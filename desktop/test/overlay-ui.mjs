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
      window.events=[]
      window.ptz={previewDrive:async (data)=>{
        window.events.push(data)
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
      setInterval(()=>{
        ctx.fillStyle='rgb('+Math.floor(Math.random()*250)+',0,0)'
        ctx.fillRect(0,0,20,20)
        document.getElementById('card').src=canvas.toDataURL()
      },95)
      const root=createRoot(document.querySelector('#root'))
      window.draw=(live=true,enabled=true,wb=true,pair=null)=>{
        const s={armed:enabled,sony:{activity:{virtual_tally:true}},sony_control:{held:[],one_push_available:true,awb_available:wb,card_available:!wb,card_sample:pair}}
        root.render(<div className="studio"><div className="view-screen" style={{background:'linear-gradient(125deg,#063c45,#836947)'}}>
          <img id="card" data-ready="true" hidden/>
          <PreviewDrive thunderbolt={true} stamp="demo" s={s} live={live} enabled={enabled}/>
        </div></div>)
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
      const win=new BrowserWindow({width:820,height:760,webPreferences:{sandbox:true}})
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
  await p.getByText('On-screen controls').click()
  const pad = p.getByRole('group', { name: 'Drag to pan and tilt' })
  const b = await pad.boundingBox()
  await p.mouse.move(b.x + 150, b.y + b.height * 0.65)
  await p.mouse.down()
  assert.deepEqual(await events(), [])
  await p.mouse.move(b.x + 195, b.y + b.height * 0.65 - 48)
  await p.waitForFunction(() => window.events.some((e) => e.phase === 'hold'))
  await p.screenshot({ path: '.tmp/overlay.png' })
  await p.mouse.up()
  let list = await events()
  assert(list[0].x > 0 && list[0].y > 0 && list.at(-1).phase === 'end')
  for (const name of ['Zoom speed', 'Focus speed']) {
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
  await p.evaluate(()=>window.draw(true,true,false))
  await p.getByRole('button',{name:'Auto white balance'}).click()
  await p.getByText('Measure',{exact:true}).click()
  await p.getByText('Apply WB').waitFor()
  assert.equal((await events()).at(-1).channel,'meter')
  await p.getByText('Apply WB').click()
  const card=(await events()).at(-1)
  assert.equal(card.channel,'card')
  assert(card.proposal[0]<4000 && card.proposal[0]>=3400)
  assert(card.proposal[1]>0 && card.proposal[1]<=8)
  assert.deepEqual(await p.evaluate(()=>window.correct(3960,0,[128,128,128])),[3960,0])
  await assert.rejects(p.evaluate(()=>window.patch(new Uint8ClampedArray([250,243,248,255]))))
  await assert.rejects(p.evaluate(()=>window.patch(new Uint8ClampedArray([95,135,120,255,180,170,170,255]))))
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
