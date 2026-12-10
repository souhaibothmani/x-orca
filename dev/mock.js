// Stand-in for Orca's frame shell and the plugin worker, for dev/check.mjs only (never shipped:
// the manifest's panel entry is panel/index.html). Every person, handle, post and picture here is
// invented; pictures are drawn here as SVG, nothing is fetched.
//   #setup    not connected          #expired  X refused the cookies
//   #light    Orca's light theme     #slow     X asked to slow down
//   #nobrowser  Log in with X finds no Chromium browser
// Log in with X waits until the check calls window.__finishLogin() (or __failLogin(text)).
// Videos: dev/media/*.mp4 (made with ffmpeg's test patterns), "downloaded" with progress, read in
// pieces as the worker serves them. window.__holdVideo = true stops a video (not a GIF) at 40 % until
// window.__releaseVideo(); window.__videoFail = 'too_large' (or 'action_failed') fails the next one.
const hash = location.hash
const light = hash.includes('light')
const root = document.documentElement
for (const [k, v] of Object.entries(
  light
    ? {
        '--orca-background': '#ffffff', '--orca-foreground': '#0f1419', '--orca-muted': '#f2f4f5',
        '--orca-muted-foreground': '#536471', '--orca-border': '#e3e7ea', '--orca-accent': '#f1f3f4',
        '--orca-popover': '#ffffff', '--orca-primary': '#1d9bf0', '--orca-destructive': '#e0245e', '--orca-radius': '8px'
      }
    : {
        '--orca-background': '#15181c', '--orca-foreground': '#e7e9ea', '--orca-muted': '#202327',
        '--orca-muted-foreground': '#8b98a5', '--orca-border': '#2f3336', '--orca-accent': '#1d1f23',
        '--orca-popover': '#202327', '--orca-primary': '#1d9bf0', '--orca-destructive': '#f4212e', '--orca-radius': '8px'
      }
)) root.style.setProperty(k, v)
root.classList.add(light ? 'light' : 'dark')

const now = Date.now()
const MIN = 60_000
const pbs = (path) => `https://pbs.twimg.com/${path}`
const person = (id, name, handle, verified = null) => ({ id, name, handle, avatar: pbs(`profile_images/${id}/${handle}_bigger.jpg`), verified, protected: false })
const P = {
  mara: person('501', 'Mara Quell', 'maraquell_dev', 'blue'),
  tobin: person('502', 'Tobin Ashford Workshop', 'tobin_builds', 'business'),
  lio: person('503', 'Lio Brandt', 'liobrandt'),
  nessa: person('504', 'Nessa Vohr', 'nessavohr'),
  city: person('505', 'Harbor City Office', 'harborcity_gov', 'government'),
  me: person('509', 'Sam Doe', 'samdoe_codes')
}
const T = (text) => ({ t: 'text', text })
const link = (text, href) => ({ t: 'link', text, href })
const at = (handle) => ({ t: 'mention', text: '@' + handle, handle })
const tag = (t) => ({ t: 'tag', text: '#' + t, tag: t })
const photo = (name, w = 1200, h = 800, alt = null) => ({ kind: 'photo', thumb: pbs(`media/${name}?format=jpg&name=small`), full: pbs(`media/${name}?format=jpg&name=medium`), width: w, height: h, alt, durationMs: null, video: null })
let n = 0
const post = (author, minsAgo, segments, x = {}) => {
  const id = String(1_900_000 + ++n)
  return {
    id, key: id, url: `https://x.com/${author.handle}/status/${id}`, author, createdAt: now - minsAgo * MIN, segments, lang: 'en', media: [],
    quoted: null, quotedUnavailable: false, replyingTo: [], inReplyToId: null, conversationId: id,
    replyCount: 3, repostCount: 5, likeCount: 48, quoteCount: 1, bookmarkCount: 2, viewCount: 2100,
    liked: false, reposted: false, bookmarked: false, repostedBy: null, thread: null, ...x
  }
}

const quoted = post(P.mara, 300, [T('Shipping the new parser today & it handles '), tag('edgecases'), T('. Notes: '), link('example.com/notes/parser', 'https://example.com/notes/parser')], { likeCount: 1520, viewCount: 12345 })
const longText = 'Notes from the field, part three.\n\nWe moved the whole bench to the north wall so the afternoon light stops hitting the screens. The cable runs are shorter now, and the small parts drawer finally has a home. '.repeat(3).trim()
const foryou = [
  post(P.mara, 2, [T('Shipping the new parser today & it handles '), tag('edgecases'), T('. Thanks '), at('tobin_builds'), T('! Notes: '), link('example.com/notes/parser', 'https://example.com/notes/parser')], { liked: true, likeCount: 1520, viewCount: 12345, replyCount: 14 }),
  post(P.tobin, 25, [T('Four views of the workshop')], { media: [photo('bench1', 1200, 800, 'A wooden bench with tools'), photo('bench2', 800, 1200), photo('bench3'), photo('bench4')], viewCount: 48211, likeCount: 3120 }),
  post(P.nessa, 70, [T('Bench test, take two')], { repostedBy: P.lio, key: 'rp-1', media: [{ kind: 'video', thumb: pbs('amplify_video_thumb/7101/img/vid?format=jpg&name=small'), full: pbs('amplify_video_thumb/7101/img/vid?format=jpg&name=medium'), width: 1280, height: 720, alt: null, durationMs: 4000, video: { key: '7101-832000', url: 'https://video.twimg.com/amplify_video/7101/vid/avc1/640x360/clip.mp4' } }], repostCount: 40 }),
  post(P.lio, 95, [T('This is the way')], { quoted }),
  post(P.nessa, 130, [T(longText + ' '), tag('longread')], { bookmarked: true, bookmarkCount: 31 }),
  post(P.mara, 160, [T('Thread: how the cache works (1/2)')], { thread: 'c1' }),
  post(P.mara, 159, [T('It keeps the last page and nothing else (2/2)')], { thread: 'c1', replyingTo: ['maraquell_dev'] }),
  post(P.city, 220, [T('The harbor walkway reopens on Saturday. Details: '), link('example.org/walkway', 'https://example.org/walkway')], { media: [photo('walkway', 1600, 900)] }),
  post(P.lio, 260, [T('Me, every Monday')], { media: [{ kind: 'gif', thumb: pbs('tweet_video_thumb/gif1?format=jpg&name=small'), full: pbs('tweet_video_thumb/gif1?format=jpg&name=medium'), width: 480, height: 270, alt: null, durationMs: null, video: { key: '7201-0', url: 'https://video.twimg.com/tweet_video/gif1.mp4' } }], viewCount: null }),
  post(P.tobin, 300, [T('Agreed, the cache helps')], { replyingTo: ['maraquell_dev', 'liobrandt'] }),
  post(P.nessa, 340, [T('Two pictures, side by side')], { media: [photo('pair1'), photo('pair2')] }),
  post(P.lio, 400, [T('It quotes something that is gone')], { quotedUnavailable: true })
]
const following = [foryou[0], foryou[5], foryou[6], foryou[4], post(P.tobin, 500, [T('Older one from the people you follow')])]
const older = () => Array.from({ length: 6 }, (_, i) => post([P.mara, P.lio, P.nessa, P.tobin][i % 4], 600 + i * 40, [T(`An older post, number ${i + 1}, to scroll through.`)]))

const state = {
  connected: !hash.includes('setup') && !hash.includes('expired'),
  stopped: hash.includes('expired') ? 'X no longer accepts these cookies (signed out, or they expired). Copy new ones from x.com.' : null,
  pausedUntil: hash.includes('slow') ? now + 9 * MIN : null,
  // Kept across a reload, as the worker keeps it across a panel switch.
  login: sessionStorage.getItem('mock.login'),
  feeds: { foryou: { posts: foryou.slice(), more: 2, pending: [post(P.city, 0.2, [T('Fresh from the office: the walkway opens early.')])] }, following: { posts: following.slice(), more: 1, pending: [] } }
}
const auth = () => ({ connected: state.connected, me: state.connected ? P.me : null, canStore: true, stopped: state.connected ? null : state.stopped, pausedUntil: state.pausedUntil, login: state.login })
const fail = (code, message) => Object.assign(new Error(message), { code })
const allPosts = () => [...state.feeds.foryou.posts, ...state.feeds.following.posts, quoted]
const find = (id) => allPosts().find((p) => p.id === id)

const detailOf = (id) => {
  const p = find(id)
  if (!p) throw fail('action_failed', 'This post is unavailable (deleted, or from a protected account).')
  const ancestor = post(P.lio, 400, [T('Which cache do you use?')])
  const replies = [
    post(P.tobin, 1, [T('Same here, works well.')], { replyingTo: [p.author.handle], thread: 'r1' }),
    post(p.author, 0.5, [T('Glad to hear it.')], { replyingTo: ['tobin_builds'], thread: 'r1' }),
    post(P.nessa, 3, [T('Disk is underrated.')], { replyingTo: [p.author.handle] })
  ]
  return { post: p, ancestors: p.replyingTo.length ? [ancestor] : [], replies, hasMore: true, loadedAt: now }
}

const field = { like: ['liked', 'likeCount'], repost: ['reposted', 'repostCount'], bookmark: ['bookmarked', 'bookmarkCount'] }
const toggle = (kind) => ({ id, on }) => {
  if (window.__failNext === kind) {
    window.__failNext = null
    throw fail('action_failed', 'X answered 500.')
  }
  const [f, c] = field[kind]
  for (const p of allPosts()) for (const q of [p, p.quoted]) if (q && q.id === id && q[f] !== on) ((q[f] = on), (q[c] += on ? 1 : -1))
  return { ok: true }
}

const answers = {
  'auth.status': () => auth(),
  'auth.connect': ({ authToken, ct0 }) => {
    if (authToken !== 'a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0' || !ct0) throw fail('not_permitted', 'X did not accept these cookies. Copy them again from x.com while signed in (both from the same browser).')
    state.connected = true
    state.stopped = null
    return auth()
  },
  'auth.login': () => {
    if (hash.includes('nobrowser')) throw fail('not_found', 'No Chrome, Brave, Edge, Chromium or Arc was found, so the login cannot open. Paste the two cookies instead (below).')
    if (state.login) throw fail('conflict', 'A login is already open. Finish it in the browser or cancel it first.')
    state.login = 'Google Chrome'
    sessionStorage.setItem('mock.login', state.login)
    return { browser: state.login }
  },
  'auth.cancelLogin': () => {
    const closing = !!state.login
    // The browser takes a moment to close.
    if (closing) setTimeout(() => window.__emit('login.state', { state: 'cancelled' }), 400)
    state.login = null
    sessionStorage.removeItem('mock.login')
    return { ok: true, closing }
  },
  'auth.signout': () => ((state.connected = false), auth()),
  'feed.get': ({ tab, fresh }) => {
    if (!state.connected) throw fail('not_permitted', 'Connect your X account first.')
    const f = state.feeds[tab]
    if (fresh) f.posts = f.posts.slice()
    return { tab, posts: f.posts, hasMore: f.more > 0, newCount: f.pending.length, loadedAt: now }
  },
  'feed.more': ({ tab }) => {
    const f = state.feeds[tab]
    if (f.more <= 0) return { posts: [], hasMore: false }
    f.more--
    const page = older()
    f.posts = f.posts.concat(page)
    return { posts: page, hasMore: f.more > 0 }
  },
  'feed.check': ({ tab }) => ({ newCount: state.feeds[tab].pending.length }),
  'feed.showNew': ({ tab }) => {
    const f = state.feeds[tab]
    f.posts = f.pending.concat(f.posts)
    f.pending = []
    return { tab, posts: f.posts, hasMore: f.more > 0, newCount: 0, loadedAt: Date.now() }
  },
  'post.detail': ({ id }) => detailOf(id),
  'post.moreReplies': () => ({ replies: [post(P.lio, 6, [T('A late reply, loaded with "Show more replies".')])], hasMore: false }),
  'post.like': toggle('like'),
  'post.repost': toggle('repost'),
  'post.bookmark': toggle('bookmark'),
  'media.get': ({ url }) => ({ dataUrl: picture(url) }),
  'link.orca': ({ url }) => ((window.__orcaOpened = (window.__orcaOpened || []).concat([url])), { ok: true }),
  'video.fetch': async ({ key, url }) => {
    if (!/^https:\/\/video\.twimg\.com\//.test(url)) throw fail('invalid_params', 'Not an X video.')
    if (window.__videoFail) {
      const code = window.__videoFail
      window.__videoFail = null
      throw fail(code, code === 'too_large' ? 'Too big to play here.' : 'The video did not load (500).')
    }
    const name = `${key}-${url.includes('gif') ? 'gif' : 'clip'}`
    const bytes = new Uint8Array(await (await fetch(url.includes('gif') ? 'media/gif.mp4' : 'media/clip.mp4')).arrayBuffer())
    // The download, in steps, as the worker reports it.
    for (let i = 1; i <= 10; i++) {
      if (i === 5 && window.__holdVideo && !url.includes('gif')) await new Promise((r) => (window.__releaseVideo = r))
      await new Promise((r) => setTimeout(r, url.includes('gif') ? 5 : 40))
      window.__emit('video.progress', { key, loaded: Math.round((bytes.length * (i - 1)) / 10), total: bytes.length })
    }
    videoFiles[name] = bytes
    return { name, size: bytes.length, pieces: Math.ceil(bytes.length / PIECE), type: 'video/mp4' }
  },
  'video.piece': ({ name, index }) => {
    const bytes = videoFiles[name]
    if (!bytes) throw fail('conflict', 'The video is gone from the cache; play it again.')
    let bin = ''
    for (const b of bytes.subarray(index * PIECE, (index + 1) * PIECE)) bin += String.fromCharCode(b)
    return { data: btoa(bin) }
  }
}
/** Small pieces here, so the read shows too (the worker's are 600 KiB). */
const PIECE = 20 * 1024
const videoFiles = {}

/** An invented picture for an address: a gradient, with a circle for profile pictures. */
function picture(url) {
  let hsh = 0
  for (const ch of url) hsh = (hsh * 31 + ch.charCodeAt(0)) >>> 0
  const a = hsh % 360
  const b = (a + 50) % 360
  const face = url.includes('profile_images')
  const svg = face
    ? `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"><rect width="80" height="80" fill="hsl(${a},45%,45%)"/><circle cx="40" cy="32" r="14" fill="hsl(${b},60%,80%)"/><rect x="16" y="52" width="48" height="30" rx="15" fill="hsl(${b},60%,80%)"/></svg>`
    : `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${a},55%,55%)"/><stop offset="1" stop-color="hsl(${b},55%,30%)"/></linearGradient></defs><rect width="1200" height="800" fill="url(#g)"/><circle cx="900" cy="230" r="110" fill="hsl(${b},70%,85%)" opacity=".8"/><path d="M0 640 L300 420 L560 600 L820 380 L1200 640 L1200 800 L0 800 Z" fill="hsl(${a},40%,20%)" opacity=".7"/></svg>`
  return 'data:image/svg+xml;base64,' + btoa(svg)
}

const handlers = {}
window.__calls = []
window.orca = {
  plugin: {
    request: async (name, input) => {
      window.__calls.push({ name, input: structuredClone(input ?? null) })
      await new Promise((r) => setTimeout(r, name === 'media.get' ? 5 : 30))
      if (!answers[name]) throw fail('unknown_method', name)
      return structuredClone(await answers[name](input ?? {}))
    },
    on: (e, fn) => ((handlers[e] ||= []).push(fn), { dispose() {} })
  },
  storage: {
    get: async (k) => JSON.parse(sessionStorage.getItem('orca.' + k) ?? 'null'),
    set: async (k, v) => sessionStorage.setItem('orca.' + k, JSON.stringify(v)),
    delete: async (k) => sessionStorage.removeItem('orca.' + k)
  },
  shell: { openExternal: async (url) => ((window.__opened = (window.__opened || []).concat([url])), { opened: true }) }
}
window.__emit = (e, payload) => (handlers[e] || []).forEach((fn) => fn(payload))
/** The person finished logging in in the browser: the worker posts auth.changed, then login.state. */
window.__finishLogin = () => {
  state.login = null
  sessionStorage.removeItem('mock.login')
  state.connected = true
  state.stopped = null
  window.__emit('auth.changed', auth())
  window.__emit('login.state', { state: 'done' })
}
window.__failLogin = (error) => {
  state.login = null
  sessionStorage.removeItem('mock.login')
  window.__emit('login.state', { state: 'failed', error })
}
