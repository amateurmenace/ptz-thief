'use strict'
const net = require('node:net')
const path = require('node:path')
const { randomBytes, createHmac, timingSafeEqual } = require('node:crypto')
const fs = require('node:fs/promises')
const version = 'PTZT1'
const sign = (key, text) => createHmac('sha256', key).update(text).digest('hex')
const isHex = (s) => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s)
function validPort(n) {
  return Number.isInteger(n) && n >= 1 && n <= 65535
}
function framed(b) {
  return b.length >= 9 && b.length <= 24 && b.readUInt16BE(2) === b.length - 8
}
// Each response may only go to the requester and originating port.
class Filter {
  constructor(peer) {
    this.peer = peer
    this.pending = new Map()
  }
  input(bytes, from, t) {
    if (from?.address !== this.peer || !validPort(from.port) || !(bytes instanceof Uint8Array)) return
    const b = Buffer.from(bytes)
    if (!framed(b)) return
    const kind = b.readUInt16BE(0)
    if (
      ![0x100, 0x110, 0x120, 0x200].includes(kind) ||
      (kind === 0x200 && (b.length !== 9 || b[8] !== 1))
    )
      return
    const id = from.port + '/' + b.readUInt32BE(4)
    if (this.pending.size >= 128) this.pending.delete(this.pending.keys().next().value)
    this.pending.set(id, { t, kind, ack: false })
    return { t, p: from.port, d: b.toString('hex') }
  }
  output(msg, now) {
    if (!validPort(msg.p) || typeof msg.d !== 'string' || !/^([a-f0-9]{2}){9,24}$/.test(msg.d)) return
    const b = Buffer.from(msg.d, 'hex')
    if (!framed(b)) return
    const id = msg.p + '/' + b.readUInt32BE(4),
      req = this.pending.get(id)
    if (!req || now < req.t || now - req.t > 500) return
    const kind = b.readUInt16BE(0),
      body = b.subarray(8).toString('hex')
    if (kind === 0x111) {
      if (req.kind === 0x200 || !/^90(?:41|51|50(?:[0-9a-f]{2})*|6002|6141|6[12]05)ff$/.test(body))
        return
    } else if (kind === 0x201) {
      if (req.kind !== 0x200 || body !== '01') return
    } else if (kind !== 0x200 || !['0f01', '0f02'].includes(body)) return
    if (body === '9041ff') {
      if (req.ack || req.kind !== 0x100) return
      req.ack = true
    } else this.pending.delete(id)
    return [b, msg.p, this.peer]
  }
}

async function serve({ home, peer, port, shared, update }) {
  if (!net.isIPv4(peer) || !validPort(port)) throw Error('Check the controller address and port')
  const folder = path.join(home, '.ptz-thief'),
    file = path.join(folder, peer + '-' + port + '.json')
  await fs.mkdir(folder, { recursive: true, mode: 0o700 })
  const dir = await fs.lstat(folder)
  if (
    !dir.isDirectory() ||
    (process.platform !== 'win32' && (dir.uid !== process.getuid() || dir.mode & 0o077))
  )
    throw Error('Insecure local directory')
  const key = randomBytes(32),
    nonce = () => randomBytes(32).toString('hex')
  let owner,
    armed = false,
    closed = false,
    record
  const pending = new Set()
  const server = net.createServer({ allowHalfOpen: false }, (conn) => {
    const challenge = nonce(),
      filter = new Filter(peer)
    let input = '',
      state = 'hello',
      udp,
      seen = Date.now(),
      bound = false
    pending.add(conn)
    conn.setNoDelay(true)
    const fail = () => conn.destroy()
    const send = (msg) => {
      if (!conn.destroyed && !conn.write(JSON.stringify(msg) + '\n')) fail()
    }
    const timer = setInterval(() => {
      if (Date.now() - seen > (state === 'active' ? 850 : 5500)) fail()
      else if (state === 'active') send({ ping: Date.now() })
    }, 200)
    const receive = (data, addr) => {
      if (state !== 'active' || conn.destroyed) return
      const line = filter.input(data, addr, Date.now())
      if (line) send(line)
    }
    function read(msg) {
      if (state === 'hello') {
        if (owner || closed || !isHex(msg.c) || !isHex(msg.mac)) return fail()
        const context = [version, peer, port, challenge, msg.c].join('/')
        if (!timingSafeEqual(Buffer.from(msg.mac), Buffer.from(sign(key, 'client/' + context))))
          return fail()
        owner = conn
        state = 'reserved'
        return send({ mac: sign(key, 'module/' + context) })
      }
      if (state === 'reserved' && msg.join === true) {
        state = 'joining'
        udp = shared(receive)
        udp.on('error', fail)
        udp.on('close', fail)
        udp.bind(port, '', () => {
          bound = true
          if (conn.destroyed || owner !== conn) {
            try {
              udp.close()
            } catch {}
            return
          }
          state = 'active'
          seen = Date.now()
          send({ ready: true })
          update('linked')
        })
        return
      }
      if (state !== 'active') return fail()
      if (
        typeof msg.armed === 'boolean' &&
        Number.isSafeInteger(msg.pong) &&
        Date.now() >= msg.pong &&
        Date.now() - msg.pong < 700
      ) {
        seen = Date.now()
        if (armed !== msg.armed) {
          armed = msg.armed
          update(armed ? 'armed' : 'linked')
        }
        return
      }
      const packet = filter.output(msg, Date.now())
      if (packet) udp.send(...packet)
      else fail()
    }
    conn.on('data', (chunk) => {
      try {
        input += chunk.toString('ascii')
        if (input.length > 16384) return fail()
        while (!conn.destroyed && input.includes('\n')) {
          const i = input.indexOf('\n')
          if (i > 256) return fail()
          const line = input.slice(0, i)
          input = input.slice(i + 1)
          read(JSON.parse(line))
        }
        if (input.length > 256) fail()
      } catch {
        fail()
      }
    })
    conn.on('error', fail)
    conn.on('close', () => {
      pending.delete(conn)
      clearInterval(timer)
      if (bound) {
        try {
          udp.close()
        } catch {}
      }
      if (owner === conn) {
        owner = null
        armed = false
        if (!closed) update('waiting')
      }
    })
    send({ version, challenge })
  })
  server.maxConnections = 4
  await new Promise((ok, fail) => {
    server.once('error', fail)
    server.listen(0, '127.0.0.1', ok)
  })
  const descriptor = {
    version,
    peer,
    port,
    local: server.address().port,
    pid: process.pid,
    key: key.toString('hex'),
  }
  async function cleanup() {
    closed = true
    for (const c of pending) c.destroy()
    server.close()
    if (record) {
      try {
        const current = await fs.lstat(file)
        if (current.ino === record.ino && current.dev === record.dev) await fs.unlink(file)
      } catch {}
    }
  }
  try {
    // A second module must never silently replace an active registration.
    // Reclaim only this module's own stale pointer after a process crash.
    try {
      const old = await fs.lstat(file)
      if (
        !old.isFile() ||
        old.size > 512 ||
        (process.platform !== 'win32' && (old.uid !== process.getuid() || old.mode & 0o077))
      )
        throw Error('Unexpected registration')
      const previous = JSON.parse(await fs.readFile(file, 'utf8'))
      if (
        previous.version === version &&
        previous.peer === peer &&
        previous.port === port &&
        Number.isSafeInteger(previous.pid) &&
        previous.pid > 0 &&
        isHex(previous.key)
      ) {
        try {
          process.kill(previous.pid, 0)
        } catch (e) {
          if (e.code === 'ESRCH') {
            const check = await fs.lstat(file)
            if (check.ino === old.ino && check.dev === old.dev) await fs.unlink(file)
          }
        }
      }
    } catch (e) {
      if (e.code !== 'ENOENT') throw e
    }
    const handle = await fs.open(file, 'wx', 0o600)
    try {
      record = await handle.stat()
      await handle.writeFile(JSON.stringify(descriptor))
    } finally {
      await handle.close()
    }
    update('waiting')
  } catch (e) {
    await cleanup()
    throw e
  }
  return {
    close: cleanup,
    stop() {
      if (owner && !owner.destroyed) owner.write('{"stop":true}\n')
    },
  }
}
module.exports = { Filter, serve }
