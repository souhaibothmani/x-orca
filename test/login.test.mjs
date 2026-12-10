// src/login.ts: Log in with X over a fake browser (a hand-made DevTools WebSocket server, no real
// browser), and the cookie picking. Invented cookie values only.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { LOGIN_URL, browserCandidates, browserLogin, clearOldProfiles, devtoolsAddress, profilesRoot, xCookies } from '../src/login.ts'

const TOKEN = 'a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0'
const GUEST_CT0 = '0123456789abcdef0123456789abcdef'
const CT0 = 'f00dfeedf00dfeedf00dfeedf00dfeedf00dfeedf00dfeedf00dfeedf00dfeed'
const c = (name, value, domain = '.x.com') => ({ name, value, domain })

test('xCookies: auth_token and ct0 of x.com only, both or nothing', () => {
  assert.deepEqual(xCookies([c('auth_token', TOKEN), c('ct0', CT0), c('guest_id', 'v1%3A1700000000000000')]), { authToken: TOKEN, ct0: CT0 })
  assert.deepEqual(xCookies([c('auth_token', TOKEN, 'x.com'), c('ct0', CT0, 'x.com')]), { authToken: TOKEN, ct0: CT0 })
  assert.equal(xCookies([c('ct0', CT0)]), null, 'not logged in yet: no auth_token')
  assert.equal(xCookies([c('auth_token', TOKEN, '.evil.com'), c('ct0', CT0)]), null)
  assert.equal(xCookies([c('auth_token', TOKEN, '.x.com.evil.com'), c('ct0', CT0)]), null)
  assert.equal(xCookies([c('auth_token', TOKEN, '.twitter.com'), c('ct0', CT0, '.twitter.com')]), null, 'the plugin talks to x.com: its cookies')
  assert.equal(xCookies([c('auth_token', TOKEN + '; evil=1'), c('ct0', CT0)]), null, 'a value that breaks the header')
  assert.equal(xCookies(null), null)
})

test('DevToolsActivePort: 127.0.0.1 and a browser path only', () => {
  assert.equal(devtoolsAddress('53817\n/devtools/browser/0a1b-2c\n'), 'ws://127.0.0.1:53817/devtools/browser/0a1b-2c')
  for (const bad of ['', '0\n/devtools/browser/a', '99999\n/devtools/browser/a', '9222\n/devtools/page/a', '9222\n/devtools/browser/a?x=1']) assert.equal(devtoolsAddress(bad), null, bad)
})

test('browsers: Chrome first, then Brave, Edge, Chromium, Arc, in /Applications and ~/Applications', () => {
  const mac = browserCandidates('darwin', '/Users/sam')
  assert.deepEqual([...new Set(mac.map((b) => b.name))], ['Google Chrome', 'Brave', 'Microsoft Edge', 'Chromium', 'Arc'])
  assert.equal(mac[0].path, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
  assert.equal(mac[1].path, '/Users/sam/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
  assert.deepEqual(browserCandidates('win32', 'C:\\'), [])
})

// ---------- the login, over a fake browser ----------

/** A WebSocket server, by hand (text frames only): enough for the DevTools JSON messages. */
function wsServer(onMessage) {
  const server = http.createServer()
  const sockets = new Set()
  server.on('upgrade', (req, socket) => {
    sockets.add(socket)
    socket.on('error', () => undefined)
    socket.on('close', () => sockets.delete(socket))
    const accept = crypto.createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
    const send = (obj) => {
      const data = Buffer.from(JSON.stringify(obj))
      let head
      if (data.length < 126) head = Buffer.from([0x81, data.length])
      else {
        head = Buffer.alloc(4)
        head[0] = 0x81
        head[1] = 126
        head.writeUInt16BE(data.length, 2)
      }
      if (!socket.destroyed) socket.write(Buffer.concat([head, data]))
    }
    let buf = Buffer.alloc(0)
    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk])
      for (;;) {
        if (buf.length < 2) return
        const op = buf[0] & 0x0f
        let len = buf[1] & 0x7f
        let off = 2
        if (len === 126) {
          if (buf.length < 4) return
          len = buf.readUInt16BE(2)
          off = 4
        }
        const masked = buf[1] & 0x80
        if (buf.length < off + (masked ? 4 : 0) + len) return
        const mask = masked ? buf.subarray(off, off + 4) : null
        if (masked) off += 4
        const payload = Buffer.from(buf.subarray(off, off + len))
        if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4]
        buf = buf.subarray(off + len)
        if (op === 8) return void socket.end(Buffer.from([0x88, 0]))
        if (op === 1) onMessage(JSON.parse(payload.toString()), send)
      }
    })
  })
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({
        port: server.address().port,
        close: () => {
          for (const s of sockets) s.destroy()
          return new Promise((r) => server.close(r))
        }
      })
    )
  )
}

/**
 * A fake Chromium: a DevTools server, and a launch that writes DevToolsActivePort as Chrome does.
 * `state.cookies()` gives the browser's x.com cookies at each read (they change as the person logs in).
 */
async function fakeBrowser(state) {
  const seen = []
  let exit
  const exited = new Promise((r) => (exit = r))
  let gone = false
  const quit = () => {
    if (!gone) (gone = true), exit()
  }
  const server = await wsServer((msg, send) => {
    seen.push(msg)
    const reply = (result) => send({ id: msg.id, result, ...(msg.sessionId ? { sessionId: msg.sessionId } : {}) })
    if (msg.method === 'Target.getTargets')
      return reply({ targetInfos: [{ targetId: 'P0', type: 'page', url: 'https://evil.example/' }, { targetId: 'P1', type: 'page', url: state.url ?? 'https://x.com/i/flow/login' }] })
    if (msg.method === 'Target.attachToTarget') return reply({ sessionId: 'S-' + msg.params.targetId })
    if (msg.method === 'Network.getCookies') return reply({ cookies: state.cookies ? state.cookies() : [] })
    if (msg.method === 'Browser.close') {
      reply({})
      if (!state.ignoreClose) quit()
      return
    }
    send({ id: msg.id, error: { message: 'unknown' } })
  })
  const launched = []
  const launch = async (file, args) => {
    const dir = args.find((a) => a.startsWith('--user-data-dir=')).slice('--user-data-dir='.length)
    launched.push({ file, args, dir, dirMode: fs.statSync(dir).mode & 0o777 })
    fs.writeFileSync(path.join(dir, 'DevToolsActivePort'), `${server.port}\n/devtools/browser/fake-1\n`)
    if (state.windowClosesAfter) setTimeout(quit, state.windowClosesAfter)
    return { kill: (signal) => ((state.killed = (state.killed ?? []).concat(signal)), quit()), exited, gone: () => gone }
  }
  return { seen, launched, launch, close: server.close }
}

const tmpRoot = () => fs.mkdtempSync(path.join(os.tmpdir(), 'x-orca-test-'))
const leftovers = (root) => fs.readdirSync(root)
const CHROME = { name: 'Google Chrome', path: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' }
const options = (fake, root, extra = {}) => ({
  browser: CHROME,
  timeoutMs: 5000,
  signal: new AbortController().signal,
  check: async () => true,
  launch: fake.launch,
  pollMs: 20,
  settleMs: 60,
  tmp: root,
  ...extra
})

test('login: a private profile at X\'s login page; waits for the new ct0, checks, closes the browser, deletes the profile', async () => {
  // Before the login: the guest ct0 only. Then auth_token comes with the guest ct0, and X swaps ct0 just after.
  let reads = 0
  const state = {
    cookies: () => {
      reads++
      if (reads < 3) return [c('ct0', GUEST_CT0), c('guest_id', 'v1%3A1700000000000000')]
      if (reads < 4) return [c('auth_token', TOKEN), c('ct0', GUEST_CT0)]
      return [c('auth_token', TOKEN), c('ct0', CT0), c('auth_token', 'b'.repeat(40), '.evil.com')]
    }
  }
  const fake = await fakeBrowser(state)
  const root = tmpRoot()
  const checked = []
  try {
    const cookies = await browserLogin(options(fake, root, { check: async (k) => (checked.push(k), true) }))
    assert.deepEqual(cookies, { authToken: TOKEN, ct0: CT0 })
    assert.deepEqual(checked, [{ authToken: TOKEN, ct0: CT0 }], 'checked once, with the refreshed ct0')
    const [run] = fake.launched
    assert.equal(run.file, CHROME.path)
    assert.ok(run.args.includes('--remote-debugging-port=0'))
    assert.ok(run.args.includes('--remote-debugging-address=127.0.0.1'))
    assert.equal(run.args.at(-1), LOGIN_URL)
    assert.equal(LOGIN_URL, 'https://x.com/i/flow/login')
    assert.equal(run.dirMode, 0o700)
    // Only the x.com tab, and only x.com's cookies are asked for.
    const reads2 = fake.seen.filter((m) => m.method === 'Network.getCookies')
    assert.ok(reads2.length >= 4)
    assert.ok(reads2.every((m) => m.sessionId === 'S-P1' && JSON.stringify(m.params) === JSON.stringify({ urls: ['https://x.com/'] })))
    assert.ok(!fake.seen.some((m) => m.method === 'Storage.getCookies' || m.method === 'Runtime.evaluate'), 'no other cookie or page read')
    assert.ok(fake.seen.some((m) => m.method === 'Browser.close'))
    assert.equal(state.killed, undefined)
    assert.deepEqual(leftovers(root), [])
  } finally {
    await fake.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('login: cookies X refuses are not asked about again until they change', async () => {
  let pair = [c('auth_token', TOKEN), c('ct0', GUEST_CT0)]
  const fake = await fakeBrowser({ cookies: () => pair })
  const root = tmpRoot()
  const checked = []
  try {
    const cookies = await browserLogin(
      options(fake, root, {
        check: async (k) => {
          checked.push(k.ct0)
          if (k.ct0 === GUEST_CT0) {
            setTimeout(() => (pair = [c('auth_token', TOKEN), c('ct0', CT0)]), 150)
            return false
          }
          return true
        }
      })
    )
    assert.equal(cookies.ct0, CT0)
    assert.deepEqual(checked, [GUEST_CT0, CT0])
  } finally {
    await fake.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('login: a check that throws (account locked) stops it at once; the browser closes and the profile goes', async () => {
  const fake = await fakeBrowser({ cookies: () => [c('auth_token', TOKEN), c('ct0', CT0)] })
  const root = tmpRoot()
  try {
    const refuse = async () => {
      throw Object.assign(new Error('X says the account is locked or suspended.'), { code: 'not_permitted' })
    }
    await assert.rejects(browserLogin(options(fake, root, { check: refuse })), (e) => e.code === 'not_permitted')
    assert.ok(fake.seen.some((m) => m.method === 'Browser.close'))
    assert.deepEqual(leftovers(root), [])
  } finally {
    await fake.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('login: no login in time is a timeout; a tab that is not x.com is never read', async () => {
  const fake = await fakeBrowser({ url: 'https://accounts.example/sso', cookies: () => [c('auth_token', TOKEN), c('ct0', CT0)] })
  const root = tmpRoot()
  try {
    await assert.rejects(browserLogin(options(fake, root, { timeoutMs: 300 })), (e) => e.code === 'timeout')
    assert.ok(!fake.seen.some((m) => m.method === 'Network.getCookies' || m.method === 'Target.attachToTarget'))
    assert.deepEqual(leftovers(root), [])
  } finally {
    await fake.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('login: cancel kills a browser that does not quit by itself, and deletes the profile', async () => {
  const state = { ignoreClose: true }
  const fake = await fakeBrowser(state)
  const root = tmpRoot()
  const abort = new AbortController()
  try {
    setTimeout(() => abort.abort(), 150)
    await assert.rejects(browserLogin(options(fake, root, { signal: abort.signal })), (e) => e.code === 'cancelled')
    assert.deepEqual(state.killed, ['SIGTERM'])
    assert.deepEqual(leftovers(root), [])
  } finally {
    await fake.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('login: a cancel during a check that does not answer closes the browser at once', async () => {
  const state = { cookies: () => [c('auth_token', TOKEN), c('ct0', CT0)], ignoreClose: true }
  const fake = await fakeBrowser(state)
  const root = tmpRoot()
  const abort = new AbortController()
  const t0 = Date.now()
  try {
    const hang = () => (setTimeout(() => abort.abort(), 50), new Promise(() => undefined))
    await assert.rejects(browserLogin(options(fake, root, { signal: abort.signal, check: hang })), (e) => e.code === 'cancelled')
    assert.ok(Date.now() - t0 < 3000, 'no wait for the check')
    assert.deepEqual(state.killed, ['SIGTERM'])
    assert.deepEqual(leftovers(root), [])
  } finally {
    await fake.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('login profiles live in the plugin cache folder, not /tmp', () => {
  assert.match(profilesRoot(), /x-orca[\/\\]login$/)
  assert.ok(!profilesRoot().startsWith(os.tmpdir()))
})

test('login: cancelled before the browser starts, none starts', async () => {
  const fake = await fakeBrowser({})
  const root = tmpRoot()
  const abort = new AbortController()
  abort.abort()
  try {
    await assert.rejects(browserLogin(options(fake, root, { signal: abort.signal })), (e) => e.code === 'cancelled')
    assert.equal(fake.launched.length, 0)
    assert.deepEqual(leftovers(root), [])
  } finally {
    await fake.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('login: the window closed by the person ends it', async () => {
  const fake = await fakeBrowser({ windowClosesAfter: 100 })
  const root = tmpRoot()
  try {
    await assert.rejects(browserLogin(options(fake, root)), (e) => e.code === 'cancelled' && /closed/.test(e.message))
    assert.deepEqual(leftovers(root), [])
  } finally {
    await fake.close()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('old login profiles are deleted at start; recent ones and other folders stay', async () => {
  const root = tmpRoot()
  try {
    for (const n of ['x-orca-login-old1', 'x-orca-login-new1', 'other-folder']) fs.mkdirSync(path.join(root, n))
    const old = (Date.now() - 60 * 60_000) / 1000
    fs.utimesSync(path.join(root, 'x-orca-login-old1'), old, old)
    fs.utimesSync(path.join(root, 'other-folder'), old, old)
    assert.equal(await clearOldProfiles(root), 1)
    assert.deepEqual(leftovers(root).sort(), ['other-folder', 'x-orca-login-new1'])
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})
