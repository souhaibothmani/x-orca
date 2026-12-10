// src/worker.ts's activate(orca) over a fake Orca host and a fake X behind fetch (the answers are
// the hand-written fixtures). Invented accounts and cookie values only.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, test } from 'node:test'
import activate, { CHECK_MIN_MS, LOGIN_MS, cut, deactivate, isCookieValue, useLogin, useTestClient, useVideoCache } from '../src/worker.ts'
import { endpoints, toCall } from '../src/endpoints.ts'

useTestClient(true)
const VIDEO_DIR = mkdtempSync(join(tmpdir(), 'x-orca-worker-video-'))
useVideoCache({ dir: VIDEO_DIR })
process.on('exit', () => rmSync(VIDEO_DIR, { recursive: true, force: true }))

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'))
const TOKEN = 'a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0'
const CT0 = 'f00dfeedf00dfeedf00dfeedf00dfeed'

let x
let calls
let clock

/** X behind fetch: answers by GraphQL operation; `x.next[op]` overrides the next answer. */
function fakeX() {
  calls = []
  x = { next: {}, cookies: `auth_token=${TOKEN}; ct0=${CT0}`, images: {} }
  globalThis.fetch = async (url, init = {}) => {
    const u = new URL(String(url))
    const headers = init.headers ?? {}
    const json = (v, status = 200, extra = {}) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json', ...extra } })
    if (u.hostname === 'video.twimg.com') {
      calls.push({ op: 'video', url: String(url), headers })
      const n = 700 * 1024
      return new Response(new Uint8Array(n).fill(7), { status: 200, headers: { 'content-type': 'video/mp4', 'content-length': String(n) } })
    }
    if (u.hostname === 'pbs.twimg.com') {
      calls.push({ op: 'image', url: String(url) })
      const img = x.images[u.pathname + u.search] ?? { bytes: 1000, type: 'image/jpeg' }
      if (img.status) return new Response('no', { status: img.status })
      return new Response(new Uint8Array(img.bytes), { status: 200, headers: { 'content-type': img.type } })
    }
    const op = u.pathname.split('/').pop().replace('.json', '')
    const body = init.body ? JSON.parse(init.body) : null
    const rawVars = u.searchParams.get('variables') ?? body?.variables
    const vars = typeof rawVars === 'string' ? JSON.parse(rawVars) : rawVars ?? null
    calls.push({ op, method: init.method, vars, headers })
    if (headers.cookie !== x.cookies || headers['x-csrf-token'] !== CT0) return json({ errors: [{ code: 32, message: 'Could not authenticate you.' }] }, 401)
    const next = x.next[op]
    if (next) {
      delete x.next[op]
      return typeof next === 'function' ? next() : json(next.body, next.status ?? 200, next.headers)
    }
    switch (op) {
      case 'verify_credentials':
        return json(fixture('whoami'))
      case 'HomeTimeline':
        return json(fixture(vars?.cursor === 'BOTTOM-CURSOR-1' ? 'foryou-page2' : vars?.cursor === 'TOP-CURSOR-1' ? 'foryou-newer' : 'foryou'))
      case 'HomeLatestTimeline':
        return json(fixture('following'))
      case 'TweetDetail':
        return json(fixture(vars?.cursor === 'DETAIL-BOTTOM-1' ? 'detail-more' : 'detail'))
      case 'FavoriteTweet':
        return json({ data: { favorite_tweet: 'Done' } })
      case 'UnfavoriteTweet':
        return json({ data: { unfavorite_tweet: 'Done' } })
      case 'CreateRetweet':
        return json({ data: { create_retweet: { retweet_results: { result: { rest_id: '9999', legacy: {} } } } } })
      case 'DeleteRetweet':
        return json({ data: { unretweet: { source_tweet_results: { result: { rest_id: '1004' } } } } })
      case 'CreateBookmark':
        return json({ data: { tweet_bookmark_put: 'Done' } })
      case 'DeleteBookmark':
        return json({ data: { tweet_bookmark_delete: 'Done' } })
    }
    return json({ errors: [{ message: 'no route ' + op }] }, 404)
  }
}

function fakeOrca({ keyring = true } = {}) {
  const handlers = {}
  const storage = new Map()
  const secrets = new Map()
  const posts = []
  const logs = []
  const orca = {
    host: { call: async (name) => (name === 'secrets.protection' ? { status: keyring ? 'os-keyring' : 'unavailable' } : null) },
    panels: { handle: (name, fn) => ((handlers[name] = fn), { dispose() {} }), post: (event, payload) => posts.push({ event, payload }) },
    storage: { get: async (k) => structuredClone(storage.get(k) ?? null), set: async (k, v) => void storage.set(k, structuredClone(v)), delete: async (k) => void storage.delete(k) },
    secrets: { get: async (k) => secrets.get(k) ?? null, set: async (k, v) => void secrets.set(k, v), delete: async (k) => void secrets.delete(k) },
    log: (m) => logs.push(m)
  }
  activate(orca)
  const ask = (name, input = {}) => handlers[name](input, { panel: { id: 'p1' }, signal: new AbortController().signal })
  return { orca, handlers, storage, secrets, posts, logs, ask }
}

async function connected() {
  const o = fakeOrca()
  await o.ask('auth.connect', { authToken: TOKEN, ct0: CT0 })
  calls.length = 0
  return o
}

const realNow = Date.now
beforeEach(() => {
  fakeX()
  clock = realNow()
  Date.now = () => clock
})

test('connect: checks the cookies with X, keeps them in secrets only, sends them as x.com does', async () => {
  const o = fakeOrca()
  await assert.rejects(o.ask('auth.connect', { authToken: '', ct0: CT0 }), { code: 'invalid_params' })
  await assert.rejects(o.ask('auth.connect', { authToken: TOKEN + '; evil=1', ct0: CT0 }), { code: 'invalid_params' })
  assert.equal(calls.length, 0)
  const status = await o.ask('auth.connect', { authToken: ` ${TOKEN} `, ct0: CT0 })
  assert.equal(status.connected, true)
  assert.equal(status.me.handle, 'maraquell_dev')
  assert.equal(o.secrets.get('x.auth_token'), TOKEN)
  assert.equal(o.secrets.get('x.ct0'), CT0)
  assert.ok(![...o.storage.values()].some((v) => JSON.stringify(v).includes(TOKEN) || JSON.stringify(v).includes(CT0)), 'no cookie in plain storage')
  const h = calls[0].headers
  assert.equal(calls[0].op, 'verify_credentials')
  assert.match(h.authorization, /^Bearer AAAA/)
  assert.equal(h['x-twitter-auth-type'], 'OAuth2Session')
  assert.match(h['user-agent'], /Mozilla/)
  assert.ok(o.posts.some((p) => p.event === 'auth.changed' && p.payload.connected))
  assert.ok(!o.logs.join('\n').includes(TOKEN) && !o.logs.join('\n').includes(CT0), 'no cookie in the log')
})

test('connect: cookies X refuses are not kept; no keychain, no connect', async () => {
  const o = fakeOrca()
  await assert.rejects(o.ask('auth.connect', { authToken: 'b'.repeat(40), ct0: CT0 }), (e) => e.code === 'not_permitted' && /did not accept/.test(e.message))
  assert.equal(o.secrets.size, 0)
  assert.equal((await o.ask('auth.status')).connected, false)
  const n = fakeOrca({ keyring: false })
  await assert.rejects(n.ask('auth.connect', { authToken: TOKEN, ct0: CT0 }), { code: 'not_permitted' })
  assert.equal(isCookieValue('abc def'), false)
})

test('feed: one read, then from memory; refresh at most every 20 s; tabs apart', async () => {
  const o = await connected()
  const f = await o.ask('feed.get', { tab: 'foryou' })
  assert.equal(f.posts.length, 9)
  assert.equal(f.hasMore, true)
  assert.equal(f.newCount, 0)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].op, 'HomeTimeline')
  assert.equal(calls[0].vars.count, 20)
  assert.equal(calls[0].vars.includePromotedContent, false)
  await o.ask('feed.get', { tab: 'foryou' })
  await o.ask('feed.get', { tab: 'foryou', fresh: true })
  assert.equal(calls.length, 1, 'no new read within 20 s')
  clock += 21_000
  await o.ask('feed.get', { tab: 'foryou', fresh: true })
  assert.equal(calls.length, 2)
  const g = await o.ask('feed.get', { tab: 'following' })
  assert.deepEqual(g.posts.map((p) => p.id), ['1009', '1004'])
  assert.equal(calls.at(-1).op, 'HomeLatestTimeline')
})

test('feed: more pages by the bottom cursor, without twice the same post', async () => {
  const o = await connected()
  await o.ask('feed.get', { tab: 'foryou' })
  const more = await o.ask('feed.more', { tab: 'foryou' })
  assert.deepEqual(more.posts.map((p) => p.id), ['1101', '1102'])
  assert.equal(calls.at(-1).vars.cursor, 'BOTTOM-CURSOR-1')
  assert.equal(more.hasMore, true)
  const all = await o.ask('feed.get', { tab: 'foryou' })
  assert.equal(all.posts.length, 11)
})

test('new posts: no check before 2 minutes; then from the top cursor; shown on request', async () => {
  const o = await connected()
  await o.ask('feed.get', { tab: 'foryou' })
  calls.length = 0
  assert.deepEqual(await o.ask('feed.check', { tab: 'foryou' }), { newCount: 0 })
  assert.equal(calls.length, 0, 'too soon: no request')
  clock += CHECK_MIN_MS + 1
  assert.deepEqual(await o.ask('feed.check', { tab: 'foryou' }), { newCount: 1 })
  assert.equal(calls[0].vars.cursor, 'TOP-CURSOR-1')
  assert.equal((await o.ask('feed.get', { tab: 'foryou' })).newCount, 1)
  const shown = await o.ask('feed.showNew', { tab: 'foryou' })
  assert.equal(shown.posts[0].id, '2001')
  assert.equal(shown.newCount, 0)
  assert.equal(shown.posts.filter((p) => p.id === '1001').length, 1)
})

test('like, repost, bookmark: every kept copy changes (quotes too); "already done" is no error', async () => {
  const o = await connected()
  await o.ask('feed.get', { tab: 'foryou' })
  await o.ask('post.like', { id: '1001', on: false })
  assert.equal(calls.at(-1).op, 'UnfavoriteTweet')
  assert.equal(calls.at(-1).vars.tweet_id, '1001')
  let f = await o.ask('feed.get', { tab: 'foryou' })
  const p = f.posts.find((q) => q.id === '1001')
  assert.equal(p.liked, false)
  assert.equal(p.likeCount, 1519)
  assert.equal(f.posts.find((q) => q.key === '1005').quoted.liked, false, 'the quoted copy too')
  x.next.FavoriteTweet = { body: { errors: [{ code: 139, message: 'You have already favorited this post.' }] }, status: 403 }
  await o.ask('post.like', { id: '1001', on: true })
  f = await o.ask('feed.get', { tab: 'foryou' })
  assert.equal(f.posts.find((q) => q.id === '1001').liked, true)
  await o.ask('post.repost', { id: '1004', on: true })
  assert.equal(calls.at(-1).op, 'CreateRetweet')
  await o.ask('post.repost', { id: '1004', on: false })
  assert.equal(calls.at(-1).op, 'DeleteRetweet')
  assert.equal(calls.at(-1).vars.source_tweet_id, '1004')
  await o.ask('post.bookmark', { id: '1002', on: true })
  assert.equal(calls.at(-1).op, 'CreateBookmark')
  f = await o.ask('feed.get', { tab: 'foryou' })
  assert.equal(f.posts.find((q) => q.id === '1002').bookmarked, true)
  assert.equal(f.posts.find((q) => q.id === '1002').bookmarkCount, 2)
  await assert.rejects(o.ask('post.like', { id: 'abc', on: true }), { code: 'invalid_params' })
})

test('a refused action comes back as an error (the panel rolls back); a 403 on one post keeps the session', async () => {
  const o = await connected()
  x.next.FavoriteTweet = { body: { errors: [{ code: 144, message: 'No status found with that ID.' }] } }
  await assert.rejects(o.ask('post.like', { id: '1001', on: true }), (e) => e.code === 'action_failed' && /No status found/.test(e.message))
  x.next.FavoriteTweet = { body: { errors: [{ code: 136, message: 'You have been blocked from the author of this post.' }] }, status: 403 }
  await assert.rejects(o.ask('post.like', { id: '1001', on: true }), (e) => e.code === 'action_failed' && /blocked/.test(e.message))
  assert.equal((await o.ask('auth.status')).connected, true)
  assert.equal(o.secrets.size, 2)
  // A 403 on a read (HomeTimeline is a POST too) still stops.
  x.next.HomeTimeline = { body: { errors: [{ code: 200, message: 'Forbidden.' }] }, status: 403 }
  await assert.rejects(o.ask('feed.get', { tab: 'foryou' }), { code: 'not_permitted' })
  assert.equal(o.secrets.size, 0)
})

test('429: no request at all until X\'s reset time; the status says until when', async () => {
  const o = await connected()
  const reset = Math.floor(clock / 1000) + 600
  x.next.HomeTimeline = { body: { errors: [{ code: 88, message: 'Rate limit exceeded' }] }, status: 429, headers: { 'x-rate-limit-reset': String(reset) } }
  await assert.rejects(o.ask('feed.get', { tab: 'foryou' }), (e) => e.code === 'unavailable' && /slow down/.test(e.message))
  calls.length = 0
  await assert.rejects(o.ask('feed.get', { tab: 'following' }), { code: 'unavailable' })
  assert.equal(calls.length, 0, 'nothing sent while paused')
  assert.equal((await o.ask('auth.status')).pausedUntil, reset * 1000)
  assert.ok(o.posts.some((p) => p.event === 'auth.changed' && p.payload.pausedUntil === reset * 1000), 'the panel hears of the pause at once')
  clock = reset * 1000 + 1
  assert.equal((await o.ask('feed.get', { tab: 'following' })).posts.length, 2)
})

test('401: cookies gone, every kept post gone, the set-up shows why', async () => {
  const o = await connected()
  await o.ask('feed.get', { tab: 'foryou' })
  clock += 30_000
  x.cookies = 'other'
  await assert.rejects(o.ask('feed.get', { tab: 'foryou', fresh: true }), { code: 'not_permitted' })
  assert.equal(o.secrets.size, 0)
  const st = await o.ask('auth.status')
  assert.equal(st.connected, false)
  assert.match(st.stopped, /no longer accepts these cookies/)
  assert.ok(o.posts.some((p) => p.event === 'auth.changed' && !p.payload.connected && p.payload.stopped))
  // A new start of the worker still shows why.
  const again = fakeOrca()
  for (const [k, v] of o.storage) again.storage.set(k, v)
  assert.match((await again.ask('auth.status')).stopped, /cookies/)
})

test('403 stops too; a 404 on GraphQL says X changed its site, and keeps the session', async () => {
  const o = await connected()
  x.next.HomeLatestTimeline = { body: { errors: [{ code: 404, message: 'not found' }] }, status: 404 }
  await assert.rejects(o.ask('feed.get', { tab: 'following' }), (e) => e.code === 'action_failed' && /changed its site/.test(e.message))
  assert.equal((await o.ask('auth.status')).connected, true)
  x.next.HomeTimeline = { body: { errors: [{ code: 353, message: 'This request requires a matching csrf cookie and header.' }] }, status: 403 }
  await assert.rejects(o.ask('feed.get', { tab: 'foryou' }), { code: 'not_permitted' })
  assert.equal((await o.ask('auth.status')).connected, false)
})

test('one post: thread, replies, more replies (read only)', async () => {
  const o = await connected()
  const d = await o.ask('post.detail', { id: '3001' })
  assert.equal(d.post.id, '3001')
  assert.deepEqual(d.ancestors.map((p) => p.id), ['3000'])
  assert.deepEqual(d.replies.map((p) => p.id), ['3002', '3003', '3004'])
  assert.equal(d.hasMore, true)
  assert.equal(calls[0].op, 'TweetDetail')
  assert.equal(calls[0].vars.focalTweetId, '3001')
  await o.ask('post.detail', { id: '3001' })
  assert.equal(calls.length, 1, 'kept for a while')
  const more = await o.ask('post.moreReplies', { id: '3001' })
  assert.deepEqual(more.replies.map((p) => p.id), ['3005'])
  assert.equal(more.hasMore, false)
  x.next.TweetDetail = { body: fixture('following') }
  await assert.rejects(o.ask('post.detail', { id: '7777' }), /unavailable/)
})

test('nothing that writes on X is offered except like, repost and bookmark', async () => {
  const o = await connected()
  assert.equal(o.handlers['post.create'], undefined)
  assert.deepEqual(Object.keys(endpoints).sort(), ['bookmark', 'detail', 'home', 'like', 'repost', 'unbookmark', 'unlike', 'unrepost', 'whoami'])
})

test('pictures: only from pbs.twimg.com, as data: URLs, kept; a big one comes in the small size', async () => {
  const o = await connected()
  await assert.rejects(o.ask('media.get', { url: 'https://example.com/a.jpg' }), { code: 'invalid_params' })
  await assert.rejects(o.ask('media.get', { url: 'http://pbs.twimg.com/media/a.jpg' }), { code: 'invalid_params' })
  const url = 'https://pbs.twimg.com/media/GfakePhoto1?format=jpg&name=small'
  const a = await o.ask('media.get', { url })
  assert.match(a.dataUrl, /^data:image\/jpeg;base64,/)
  await o.ask('media.get', { url })
  assert.equal(calls.filter((c) => c.op === 'image').length, 1)
  x.images['/media/Big?format=jpg&name=medium'] = { bytes: 900_000, type: 'image/jpeg' }
  const b = await o.ask('media.get', { url: 'https://pbs.twimg.com/media/Big?format=jpg&name=medium' })
  assert.ok(b.dataUrl.length < 10_000)
  assert.match(calls.at(-1).url, /name=small/)
  x.images['/media/Html?format=jpg&name=small'] = { bytes: 10, type: 'text/html' }
  await assert.rejects(o.ask('media.get', { url: 'https://pbs.twimg.com/media/Html?format=jpg&name=small' }), { code: 'action_failed' })
  // Cookies never go to the picture server.
  assert.ok(calls.filter((c) => c.op === 'image').every((c) => !c.headers))
})

test('the feed is kept in storage: a new worker starts where it was, with no read', async () => {
  const o = await connected()
  await o.ask('feed.get', { tab: 'foryou' })
  await deactivate()
  const again = fakeOrca()
  for (const [k, v] of o.storage) again.storage.set(k, v)
  for (const [k, v] of o.secrets) again.secrets.set(k, v)
  calls.length = 0
  const f = await again.ask('feed.get', { tab: 'foryou' })
  assert.equal(f.posts.length, 9)
  assert.equal(calls.length, 0)
  // Signing out deletes it.
  await again.ask('auth.signout')
  assert.equal(again.storage.get('feed.foryou'), undefined)
  assert.equal(again.secrets.size, 0)
})

test('many new posts on top: the stored copy still has a cursor after a restart', async () => {
  const o = await connected()
  await o.ask('feed.get', { tab: 'foryou' })
  const many = fixture('foryou-newer')
  const entries = many.data.home.home_timeline_urt.instructions[0].entries
  const tpl = entries[0]
  const extra = Array.from({ length: 70 }, (_, i) => {
    const e = structuredClone(tpl)
    e.entryId = `tweet-${5000 + i}`
    e.content.itemContent.tweet_results.result.rest_id = String(5000 + i)
    return e
  })
  entries.splice(0, 1, ...extra)
  x.next.HomeTimeline = { body: many }
  clock += CHECK_MIN_MS + 1
  assert.equal((await o.ask('feed.check', { tab: 'foryou' })).newCount, 70)
  await o.ask('feed.showNew', { tab: 'foryou' })
  await deactivate()
  const stored = o.storage.get('feed.foryou')
  assert.ok(stored.posts.length >= 79 && stored.bottom === 'BOTTOM-CURSOR-1' && stored.ended === false, `stored ${stored.posts.length} ${stored.bottom} ${stored.ended}`)
})

test('a cut list keeps the cursor of its last whole page', () => {
  const posts = Array.from({ length: 50 }, (_, i) => ({ key: String(i) }))
  const f = { posts, bottom: 'c3', pageEnds: [{ end: 20, cursor: 'c1' }, { end: 40, cursor: 'c2' }, { end: 50, cursor: 'c3' }], ended: false }
  cut(f, 45)
  assert.equal(f.posts.length, 40)
  assert.equal(f.bottom, 'c2')
  const g = { posts: posts.slice(), bottom: 'c1', pageEnds: [{ end: 50, cursor: 'c1' }], ended: false }
  cut(g, 10)
  assert.equal(g.posts.length, 10)
  assert.equal(g.bottom, null)
  assert.equal(g.ended, true)
})

test('endpoints: query ids from the library, overrides by operation name', () => {
  const c = endpoints.home('foryou', 'CUR')
  assert.equal(c.op, 'HomeTimeline')
  assert.equal(c.method, 'POST')
  assert.match(c.url, /^https:\/\/x\.com\/i\/api\/graphql\/[^/]+\/HomeTimeline$/)
  assert.equal(c.body.variables.cursor, 'CUR')
  const d = endpoints.detail('42')
  assert.equal(d.method, 'GET')
  assert.equal(JSON.parse(d.params.variables).focalTweetId, '42')
  assert.ok(!('cursor' in JSON.parse(d.params.variables)))
  const g = toCall({ method: 'get', url: 'https://x.com/i/api/graphql/OLD/Thing', params: { variables: '{}', features: { a: true }, skip: undefined } })
  assert.deepEqual(g.params, { variables: '{}', features: '{"a":true}' })
})

// ---------- Log in with X (the browser is faked: src/login.ts has its own tests) ----------

const CHROME = { name: 'Google Chrome', path: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' }
const until = async (cond) => {
  for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 5))
  assert.ok(cond(), 'waited too long')
}
const loginEnd = (o) => o.posts.filter((p) => p.event === 'login.state').map((p) => p.payload)
/** A login that waits for `go()`, then runs `steps(o)` the way browserLogin would (check, then the cookies). */
function fakeLogin(steps) {
  const seen = []
  let go
  const ready = new Promise((r) => (go = r))
  useLogin({
    find: async () => CHROME,
    login: async (o) => {
      seen.push(o)
      await Promise.race([ready, new Promise((_, reject) => o.signal.addEventListener('abort', () => reject(Object.assign(new Error('The login was cancelled.'), { code: 'cancelled' }))))])
      return steps(o)
    }
  })
  return { seen, go: () => go() }
}

test('login: the browser\'s cookies are checked with X (not yet, then yes), kept like pasted ones, the feed can load', async () => {
  const o = fakeOrca()
  const f = fakeLogin(async (l) => {
    // Before X swapped ct0: refused, the login keeps waiting.
    assert.equal(await l.check({ authToken: TOKEN, ct0: 'guest0guest0guest0guest0guest0gu' }), false)
    assert.equal(await l.check({ authToken: TOKEN, ct0: CT0 }), true)
    return { authToken: TOKEN, ct0: CT0 }
  })
  try {
    assert.deepEqual(await o.ask('auth.login'), { browser: 'Google Chrome' })
    assert.equal(f.seen[0].timeoutMs, LOGIN_MS)
    assert.equal(f.seen[0].browser, CHROME)
    assert.equal((await o.ask('auth.status')).login, 'Google Chrome', 'a panel opened now sees the login under way')
    assert.ok(o.posts.some((p) => p.event === 'auth.changed' && p.payload.login === 'Google Chrome'))
    await assert.rejects(o.ask('auth.login'), { code: 'conflict' })
    f.go()
    await until(() => loginEnd(o).length)
    assert.deepEqual(loginEnd(o), [{ state: 'done' }])
    assert.equal(o.secrets.get('x.auth_token'), TOKEN)
    assert.equal(o.secrets.get('x.ct0'), CT0)
    const st = await o.ask('auth.status')
    assert.equal(st.connected, true)
    assert.equal(st.login, null)
    assert.equal(st.me.handle, 'maraquell_dev')
    assert.ok(![...o.storage.values()].some((v) => JSON.stringify(v).includes(TOKEN) || JSON.stringify(v).includes(CT0)), 'no cookie in plain storage')
    assert.ok(!o.logs.join('\n').includes(TOKEN) && !o.logs.join('\n').includes(CT0) && !o.logs.join('\n').includes('guest0'), 'no cookie in the log')
    assert.equal((await o.ask('feed.get', { tab: 'foryou' })).posts.length > 0, true)
    await assert.rejects(o.ask('auth.login'), (e) => e.code === 'conflict' && /already connected/.test(e.message))
  } finally {
    useLogin(null)
  }
})

test('login: no browser, no keychain, a cancel, a timeout, a locked account', async () => {
  try {
    useLogin({ find: async () => null, login: async () => assert.fail('no browser, no login') })
    const o = fakeOrca()
    await assert.rejects(o.ask('auth.login'), (e) => e.code === 'not_found' && /No Chrome/.test(e.message))
    assert.equal((await o.ask('auth.status')).login, null)
    const plain = fakeOrca({ keyring: false })
    await assert.rejects(plain.ask('auth.login'), (e) => e.code === 'not_permitted' && /keychain/.test(e.message))

    // Cancel: the browser closes, and it is no error.
    fakeLogin(async () => assert.fail('cancelled'))
    const c = fakeOrca()
    assert.deepEqual(await c.ask('auth.cancelLogin'), { ok: true, closing: false }, 'nothing open: nothing to wait for')
    await c.ask('auth.login')
    assert.deepEqual(await c.ask('auth.cancelLogin'), { ok: true, closing: true })
    await until(() => loginEnd(c).length)
    assert.deepEqual(loginEnd(c), [{ state: 'cancelled' }])
    assert.equal(c.secrets.size, 0)

    // Time is up: failed, with the 5 minutes said.
    const t = fakeLogin(async () => {
      throw Object.assign(new Error('No login within the time allowed.'), { code: 'timeout' })
    })
    const tt = fakeOrca()
    await tt.ask('auth.login')
    t.go()
    await until(() => loginEnd(tt).length)
    assert.equal(loginEnd(tt)[0].state, 'failed')
    assert.match(loginEnd(tt)[0].error, /5 minutes/)

    // A locked account ends the login at once, with X's reason.
    x.next.verify_credentials = { status: 403, body: { errors: [{ code: 326, message: 'To protect our users from spam...' }] } }
    const l = fakeLogin(async (lo) => {
      await lo.check({ authToken: TOKEN, ct0: CT0 })
      return { authToken: TOKEN, ct0: CT0 }
    })
    const lk = fakeOrca()
    await lk.ask('auth.login')
    l.go()
    await until(() => loginEnd(lk).length)
    assert.equal(loginEnd(lk)[0].state, 'failed')
    assert.match(loginEnd(lk)[0].error, /locked or suspended/)
    assert.equal(lk.secrets.size, 0)
  } finally {
    useLogin(null)
  }
})

test('login: pasted cookies or a sign-out close the login under way', async () => {
  try {
    fakeLogin(async () => assert.fail('cancelled'))
    const o = fakeOrca()
    await o.ask('auth.login')
    const st = await o.ask('auth.connect', { authToken: TOKEN, ct0: CT0 })
    assert.equal(st.connected, true)
    await until(() => loginEnd(o).length)
    assert.deepEqual(loginEnd(o), [{ state: 'cancelled' }])
    assert.equal(o.secrets.get('x.auth_token'), TOKEN)

    fakeLogin(async () => assert.fail('cancelled'))
    const s = fakeOrca()
    await s.ask('auth.login')
    await s.ask('auth.signout')
    await until(() => loginEnd(s).length)
    assert.deepEqual(loginEnd(s), [{ state: 'cancelled' }])
  } finally {
    useLogin(null)
  }
})

test('login: Orca stopping the worker closes the login\'s browser first', async () => {
  let closed = false
  try {
    useLogin({
      find: async () => CHROME,
      login: (o) =>
        new Promise((_, reject) =>
          o.signal.addEventListener('abort', () => setTimeout(() => ((closed = true), reject(Object.assign(new Error('cancelled'), { code: 'cancelled' }))), 30))
        )
    })
    const o = fakeOrca()
    await o.ask('auth.login')
    await deactivate()
    assert.equal(closed, true)
  } finally {
    useLogin(null)
  }
})

test('video: only video.twimg.com, downloaded without cookies, progress posted, read back in pieces', async () => {
  const o = await connected()
  const url = 'https://video.twimg.com/amplify_video/7101/vid/avc1/640x360/fake360.mp4?tag=14'
  await assert.rejects(o.ask('video.fetch', { key: '7101-832000', url: 'https://pbs.twimg.com/media/a.mp4' }), { code: 'invalid_params' })
  await assert.rejects(o.ask('video.fetch', { key: '../7101', url }), { code: 'invalid_params' })
  const meta = await o.ask('video.fetch', { key: '7101-832000', url })
  assert.equal(meta.size, 700 * 1024)
  assert.equal(meta.pieces, 2)
  assert.equal(meta.type, 'video/mp4')
  const v = calls.filter((c) => c.op === 'video')
  assert.equal(v.length, 1)
  assert.ok(!JSON.stringify(v[0].headers).includes(TOKEN) && !JSON.stringify(v[0].headers).includes(CT0) && !('authorization' in v[0].headers), 'no cookie or bearer to the video server')
  assert.ok(o.posts.some((p) => p.event === 'video.progress' && p.payload.key === '7101-832000' && p.payload.loaded === meta.size))
  const a = await o.ask('video.piece', { name: meta.name, index: 0 })
  const b = await o.ask('video.piece', { name: meta.name, index: 1 })
  assert.equal(Buffer.from(a.data, 'base64').length + Buffer.from(b.data, 'base64').length, meta.size)
  assert.ok(a.data.length < 1024 * 1024, 'a piece stays under the 1 MiB answer cap')
  await o.ask('video.fetch', { key: '7101-832000', url })
  assert.equal(calls.filter((c) => c.op === 'video').length, 1, 'the second play comes from the cache')
})
