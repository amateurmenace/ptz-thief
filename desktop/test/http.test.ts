import { createServer } from 'node:http'
import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { demo } from '../src/core/demo.ts'
import { poll } from '../src/host/service.ts'
test('GET only, no redirects, bounded responses, hard timeout and recovery', async (t) => {
  let mode = 'good'
  const hits: string[] = []
  const server = createServer((req, res) => {
    hits.push(req.method + ' ' + req.url)
    res.setHeader('Content-Type', 'application/json')
    if (mode === 'redirect') {
      res.writeHead(302, { Location: '/other' })
      return res.end()
    }
    if (mode === 'slow') {
      res.write(' ')
      return
    }
    if (mode === 'huge') return res.end(JSON.stringify({ ...demo(0), extra: 'x'.repeat(70000) }))
    if (mode === 'bad') return res.end('{}')
    if (mode === 'html') res.setHeader('Content-Type', 'text/html')
    res.end(JSON.stringify(demo(1)))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.closeAllConnections()
    server.close()
  })
  const port = (server.address() as AddressInfo).port
  for (mode of ['redirect', 'huge', 'bad', 'html'])
    assert.deepEqual(await poll(port), { error: 'invalid' })
  mode = 'slow'
  assert.deepEqual(await poll(port, 100), { error: 'timeout' })
  mode = 'good'
  const response = await poll(port)
  assert('status' in response)
  assert.deepEqual(response.status, demo(1))
  assert.deepEqual(hits, Array(6).fill('GET /status'))
  server.close()
  await once(server, 'close')
  assert.deepEqual(await poll(port), { error: 'offline' })
})
