import test from 'node:test'
import assert from 'node:assert/strict'
import { launcherIds } from '../scripts/build-id.mjs'
import { onSubnet, issue, checkMacPath, windowsInspection, inspectReply } from '../src/host/inspect.ts'
test('selects only two distinct LC_UUID fields in a universal launcher', () => {
  const buf = Buffer.alloc(176)
  buf.writeUInt32BE(0xcafebabe)
  buf.writeUInt32BE(2, 4)
  for (let i = 0; i < 2; i++) {
    const p = 48 + 64 * i
    const cpu = 0x01000000 + [7, 12][i]
    buf.writeUInt32BE(cpu, 8 + 20 * i)
    buf.writeUInt32BE(p, 16 + 20 * i)
    buf.writeUInt32BE(64, 20 + 20 * i)
    for (const [at, v] of [
      [0, 0xfeedfacf],
      [4, cpu],
      [12, 2],
      [16, 1],
      [20, 24],
      [32, 0x1b],
      [36, 24],
    ])
      buf.writeUInt32LE(v, p + at)
  }
  const ids = launcherIds(buf)
  assert.equal(ids.length, 2)
  ids[0].fill(1)
  ids[1].fill(2)
  assert.equal(buf[88], 1)
  assert.equal(buf[152], 2)
  for (const i of [0, 4, 8, 16, 20, 36, 48, 60, 64, 68, 80, 84, 144, 148]) {
    const invalid = Buffer.from(buf)
    invalid.writeUInt32BE(0xffffffff, i)
    assert.throws(() => launcherIds(invalid))
  }
})
test('permission diagnostics and route checks keep device failures distinct', () => {
  assert.match(issue(20), /Privacy & Security.*PTZ Thief/)
  assert.match(issue(6), /switcher/)
  assert.match(issue(9), /HDMI 6/)
  const eth = { address: '198.51.103.112', prefix: '22' }
  assert.ok(onSubnet(eth, '198.51.100.110'))
  for (const other of ['198.51.99.110', '198.51.103.255', '198.51.100.0', 'bad'])
    assert.ok(!onSubnet(eth, other))
  assert.ok(!onSubnet({ ...eth, prefix: '24' }, '198.51.100.110'))
})

test('a transient Local Network denial or missing path can recover on a fresh check', async () => {
  for (const code of [20, 21]) {
    const calls = []
    await checkMacPath(
      'atem',
      async () => {
        calls.push('path')
        if (calls.length === 1) throw Object.assign(Error(), { code })
      },
      async () => {
        calls.push('settle')
      },
    )
    assert.deepEqual(calls, ['path', 'settle', 'path'])
  }
})
test('Mac retries are bounded, preserve the latest reason and never retry unrelated failures', async () => {
  for (const [codes, match] of [
    [[20, 20, 20], /ATEM.*already allowed/],
    [[20, 20, 21], /ATEM.*path is still unavailable/],
    [[21, 21, 20], /ATEM.*Privacy & Security/],
    [['ENOENT'], /installed app/],
    [[4], /installed app/],
  ]) {
    let i = 0
    await assert.rejects(
      checkMacPath(
        'atem',
        async () => {
          throw Object.assign(Error(), { code: codes[i++] })
        },
        async () => {},
      ),
      match,
    )
    assert.equal(i, codes.length)
  }
  let count = 0
  await checkMacPath(
    'sony',
    async () => {
      count++
    },
    async () => assert.fail('no delay on success'),
  )
  assert.equal(count, 1)
})

test('Windows hardware inspection is isolated, read-only and accepts only verified HDMI 6 capability replies', () => {
  const cmd = windowsInspection('runtime', '192.0.2.6')
  assert.match(cmd.file, /python\.exe$/)
  assert.deepEqual(cmd.args.slice(-2), ['192.0.2.6', '--inspect'])
  assert.throws(() => windowsInspection('runtime', '--command'))
  for (const line of ['', 'READY 5', 'READY 6 AF\nEXTRA', 'READY 6 ADJUST'])
    assert.throws(() => inspectReply(line))
  assert.match(inspectReply('READY 6 AF CARD'), /one-push AF and manual color/)
  assert.doesNotMatch(inspectReply('READY 6'), /auto white balance/)
})
