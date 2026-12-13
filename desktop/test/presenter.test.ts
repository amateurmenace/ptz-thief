import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import {
  changeSpeed,
  clockState,
  elapsed,
  freshDesk,
  lengthSec,
  seek,
  stopped,
} from '../src/core/presenter.ts'
import { offlineTimes, parseTime, updatedTimes } from '../src/core/transitions.ts'

test('changing prompter speed preserves reading position and restarting clears playback and cues', () => {
  const desk = freshDesk()
  desk.script = { ...desk.script, text: 'word '.repeat(120), wpm: 120, ...seek(0, true, 1000) }
  const next = changeSpeed(desk.script, 90, 31000)
  assert.equal(elapsed(next, 31000) / lengthSec(next), 0.5)
  assert.equal(elapsed(next, 35000), 44)
  assert.equal(elapsed({ ...next, ...seek(44) }, 100000), 44)
  const restored = stopped({ ...desk, clock: { ...desk.clock, ...seek(3, true) }, cue: 'Test' })
  assert.equal(restored.script.start, 0)
  assert.equal(restored.clock.start, 0)
  assert.equal(restored.cue, '')
  assert.equal(restored.script.text, desk.script.text)
})
test('countdown, last thirty seconds, overtime, stopwatch and hour boundaries', () => {
  const clock = { ...freshDesk().clock, limit: 60, ...seek(0, true, 1000) }
  assert.equal(clockState(clock, 1001).digits, '01:00')
  assert.equal(clockState(clock, 31000).tone, 'warn')
  assert.equal(clockState(clock, 60999).digits, '00:01')
  assert.equal(clockState(clock, 61000).tone, 'over')
  assert.equal(clockState(clock, 63500).digits, '+00:02')
  assert.equal(clockState({ ...clock, mode: 'up' }, 3601000).digits, '01:00:00')
})
test('offline transition files validate slot names, range, precision and omit Auto', () => {
  const p = offlineTimes.parse({ schema: 1, camera: 'Demo', seconds: { '1': 5 } })
  assert.equal(parseTime('0.1'), 0.1)
  assert.equal(parseTime('120.0'), 120)
  assert.equal(parseTime('2,8'), 2.8)
  for (const str of ['', '0', '1e1', '5.55', '120.1', '-4']) assert.equal(parseTime(str), undefined)
  for (const record of [{ 1: null }, { '01': 3 }, { 101: 1 }, { 0: 2 }, { 1: 1.01 }, { 1: '3' }])
    assert(!offlineTimes.safeParse({ ...p, seconds: record }).success)
  assert.deepEqual(updatedTimes(updatedTimes(p, 100, 3.4), 1, null).seconds, { 100: 3.4 })
})
test('offline draft round-trips through the current bridge transition module in isolated storage', () => {
  const dir = mkdtempSync(resolve('.tmp/time-draft-'))
  try {
    const file = join(dir, 'preset-transitions.json')
    writeFileSync(
      file,
      JSON.stringify(offlineTimes.parse({ schema: 1, camera: 'Demo', seconds: { 1: 5, 2: 120 } })),
    )
    const exe = resolve(
      '.tmp/runtime-' + process.platform,
      process.platform === 'win32' ? 'python.exe' : 'ptz-worker',
    )
    execFileSync(
      exe,
      [
        '-I',
        '-B',
        '-S',
        '-X',
        'utf8',
        '-c',
        `from pathlib import Path
import sys, importlib.util
spec=importlib.util.spec_from_file_location('bigptz.transitions',sys.argv[1])
module=importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
TransitionTimes=module.TransitionTimes
p=Path('preset-transitions.json')
book={'1':{},'2':{},'3':{}}
t=TransitionTimes(p,'Demo')
assert t.status(book)['transition_seconds']=={'1':5,'2':120,'3':None}
assert not t.status(book)['timed_recall_available']
t.set(1,None,book)
t.set(3,0.1,book)
assert TransitionTimes(p,'Other').error
`,
        resolve('test/transition-contract.py'),
      ],
      { cwd: dir, timeout: 15000 },
    )
    assert.deepEqual(offlineTimes.parse(JSON.parse(readFileSync(file, 'utf8'))).seconds, {
      2: 120,
      3: 0.1,
    })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
