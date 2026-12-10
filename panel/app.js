// The X panel: plain DOM in Orca's sandboxed frame. It talks only to the plugin's own worker
// (`orca.plugin.request`), which is the part that calls X. Read and watch: the only things it
// changes on X are a like, a repost and a bookmark (save), each on a click.
// Screens: Set-up -> Feed (For you, Following), with a post's thread sliding over it, and a
// picture over everything.
import { flushKeptNow, keep, kept, loadKept } from './keep.js'
import { openLink } from './links.js'
import * as L from './logic.js'

/** A "new posts" check while the panel is visible, at most this often (the worker refuses < 2 min). */
const CHECK_MS = 3 * 60_000
/** Load the next page when the end of the list is closer than this (px). */
const MORE_PX = 1400
/** Pull down past the top by this much (wheel distance) to refresh. */
const PULL_PX = 140

// ---------- icons (Lucide 0.469 paths, ISC licence; the X mark is the plugin's own) ----------

const ICONS = {
  reply: '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>',
  repost: '<path d="m2 9 3-3 3 3"/><path d="M13 18H7a2 2 0 0 1-2-2V6"/><path d="m22 15-3 3-3-3"/><path d="M11 6h6a2 2 0 0 1 2 2v10"/>',
  like: '<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/>',
  views: '<path d="M3 3v16a2 2 0 0 0 2 2h16"/><path d="M18 17V9"/><path d="M13 17V5"/><path d="M8 17v-3"/>',
  bookmark: '<path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z"/>',
  share: '<path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/><polyline points="16 6 12 2 8 6"/><line x1="12" x2="12" y1="2" y2="15"/>',
  refresh: '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
  back: '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
  external: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h11"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
  close: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  left: '<path d="m15 18-6-6 6-6"/>',
  right: '<path d="m9 18 6-6-6-6"/>',
  play: '<polygon points="6 3 20 12 6 21 6 3"/>',
  warn: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/>',
  user: '<circle cx="12" cy="8" r="5"/><path d="M20 21a8 8 0 0 0-16 0"/>',
  xmark: '<path d="M4 4l16 16M20 4L4 20"/>',
  pause: '<rect x="14" y="4" width="4" height="16" rx="1"/><rect x="6" y="4" width="4" height="16" rx="1"/>',
  sound: '<path d="M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z"/><path d="M16 9a5 5 0 0 1 0 6"/><path d="M19.364 18.364a9 9 0 0 0 0-12.728"/>',
  muted: '<path d="M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z"/><line x1="22" x2="16" y1="9" y2="15"/><line x1="16" x2="22" y1="9" y2="15"/>',
  expand: '<path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M21 8V5a2 2 0 0 0-2-2h-3"/><path d="M3 16v3a2 2 0 0 0 2 2h3"/><path d="M16 21h3a2 2 0 0 0 2-2v-3"/>',
  shrink: '<path d="M8 3v3a2 2 0 0 1-2 2H3"/><path d="M21 8h-3a2 2 0 0 1-2-2V3"/><path d="M3 16h3a2 2 0 0 1 2 2v3"/><path d="M16 21v-3a2 2 0 0 1 2-2h3"/>'
}

function icon(name, size = 18, fill = false) {
  const span = document.createElement('span')
  span.innerHTML = `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="${fill ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`
  return span.firstChild
}

/** The verified mark: a disc with a check (the plugin's own drawing), in the account type's colour. */
function badge(kind) {
  if (!kind) return null
  const label = kind === 'business' ? 'Verified organization' : kind === 'government' ? 'Government account' : 'Verified account'
  const span = document.createElement('span')
  span.className = `badge ${kind}`
  span.title = label
  span.setAttribute('aria-label', label)
  span.innerHTML = '<svg width="15" height="15" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10" fill="currentColor"/><path d="m7.5 12.5 3 3 6-6.5" fill="none" stroke="var(--on-badge)" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>'
  return span
}

/** h('div', { class, onclick, ...attrs }, ...children) */
function h(tag, props, ...children) {
  const el = document.createElement(tag)
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue
    if (k === 'class') el.className = v
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v)
    else if (k === 'value') el.value = v
    else if (k === 'disabled') el.disabled = true
    else el.setAttribute(k, v === true ? '' : v)
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue
    el.append(c instanceof Node ? c : document.createTextNode(String(c)))
  }
  return el
}

// ---------- state ----------

const ask = (name, input, options) => orca.plugin.request(name, input === undefined ? {} : JSON.parse(JSON.stringify(input)), ...(options ? [options] : []))
/** Orca lets a plugin's panels make 120 calls per 10 s; past that it refuses the call before it
 *  runs (`rate_limited`, nothing done, so a like is safe to ask again): wait and ask again. */
async function request(name, input, options) {
  for (let tries = 0; ; tries++) {
    try {
      return await ask(name, input, options)
    } catch (e) {
      if (e?.code !== 'rate_limited' || tries >= 8) throw e
      await new Promise((r) => setTimeout(r, 1500))
    }
  }
}
const why = (e) => e?.message || 'Something went wrong.'

const emptyFeed = () => ({ posts: [], hasMore: false, newCount: 0, loadedAt: 0, loading: false, loadingMore: false, error: null, errorFrom: null, checkedAt: 0, loaded: false })

const S = {
  auth: null,
  /** busy: Connect (paste) is checking; opening: Log in with X asked, no browser named yet;
   *  other: the "Other ways" part is open. A login under way is S.auth.login (the browser's name). */
  setup: { busy: false, error: null, opening: null, other: false, closing: false },
  feeds: { foryou: emptyFeed(), following: emptyFeed() },
  /** The open post: its id, what came, and the loads. */
  detail: null,
  lightbox: null,
  menu: null,
  pull: 0
}

const tab = () => (kept('tab') === 'following' ? 'following' : 'foryou')
const feed = () => S.feeds[tab()]
const openId = () => (typeof kept('detail') === 'string' ? kept('detail') : null)
/** Every list of posts the panel holds (for a like on every copy). */
const allLists = () => [S.feeds.foryou.posts, S.feeds.following.posts, S.detail?.data ? [S.detail.data.post, ...S.detail.data.ancestors, ...S.detail.data.replies] : []]

let toastTimer = null
function toast(text) {
  document.querySelector('.toast')?.remove()
  const t = h('div', { class: 'toast', role: 'status' }, text)
  document.body.append(t)
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => t.remove(), 3500)
}

function open(url) {
  openLink(url, {
    inOrca: (u) => request('link.orca', { url: u }),
    outside: (u) => orca.shell?.openExternal(u),
    onError: (text) => toast(text)
  })
}

/**
 * Puts `text` on the clipboard. Orca's frame denies the clipboard API, so the copy goes through a
 * hidden field during the click (that needs no permission); the API is the fallback.
 */
function copyText(text) {
  const back = document.activeElement
  const field = h('textarea', { readonly: true, 'aria-hidden': 'true' })
  field.style.cssText = 'position:fixed;top:0;left:-9999px;opacity:0'
  field.value = text
  document.body.append(field)
  field.select()
  let done = false
  try {
    done = document.execCommand('copy')
  } catch {}
  field.remove()
  back?.focus?.({ preventScroll: true })
  if (!done) void navigator.clipboard?.writeText(text).then(() => toast('Link copied'), () => toast('Copy failed'))
  else toast('Link copied')
}

// ---------- pictures ----------

/** data: URLs by pbs.twimg.com address; 'error' when it did not load. */
const pics = new Map()
const asked = new Set()
let picsRunning = 0
const picsQueue = []

function pumpPics() {
  while (picsRunning < 4 && picsQueue.length) {
    const url = picsQueue.shift()
    picsRunning++
    request('media.get', { url })
      .then((r) => keepPic(url, r.dataUrl))
      .catch(() => {
        keepPic(url, 'error')
        // A failure may pass (the network): asked again when it is drawn again, a minute on.
        setTimeout(() => {
          if (pics.get(url) === 'error') pics.delete(url)
          asked.delete(url)
        }, 60_000)
      })
      .finally(() => {
        picsRunning--
        showPic(url)
        // The lightbox shows the small copy until the big one is in: then it draws again.
        const lb = S.lightbox
        if (lb && lb.photos[lb.at]?.full === url) render()
        pumpPics()
      })
  }
}

/** At most MAX_PICS pictures in memory: the oldest go (asked again if drawn again). */
const MAX_PICS = 400
function keepPic(url, value) {
  pics.delete(url)
  pics.set(url, value)
  while (pics.size > MAX_PICS) {
    const old = pics.keys().next().value
    pics.delete(old)
    asked.delete(old)
  }
}

function loadPic(url) {
  if (!url || pics.has(url) || asked.has(url)) return
  asked.add(url)
  picsQueue.push(url)
  pumpPics()
}

/** Every waiting <img> of this address gets the picture (no new render). */
function showPic(url) {
  const v = pics.get(url)
  for (const img of document.querySelectorAll('img[data-src]')) {
    if (img.dataset.src !== url) continue
    if (v && v !== 'error') {
      img.src = v
      img.classList.remove('wait')
    } else img.classList.add('failed')
  }
}

/** Pictures load when they come near the view, not all at once. */
const near = new IntersectionObserver(
  (entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue
      near.unobserve(e.target)
      loadPic(e.target.dataset.src)
    }
  },
  { rootMargin: '800px 0px' }
)

function pic(url, cls, alt = '') {
  const v = url ? pics.get(url) : null
  const img = h('img', { class: cls + (v && v !== 'error' ? '' : ' wait') + (v === 'error' ? ' failed' : ''), alt, 'data-src': url || '', draggable: 'false' })
  if (v && v !== 'error') img.src = v
  return img
}

function watchPics() {
  for (const img of document.querySelectorAll('img.wait[data-src]')) if (img.dataset.src && !pics.has(img.dataset.src)) near.observe(img)
}

function avatar(a, size = 'md') {
  return h('span', { class: `avatar ${size}`, 'data-letter': (a?.name || a?.handle || '?').trim().charAt(0).toUpperCase() }, a?.avatar ? pic(a.avatar, 'av', '') : null)
}

// ---------- videos and GIFs: the worker downloads them, the panel plays them from blob: URLs ----------

/** Playback speeds, in turn. */
const RATES = [1, 1.5, 2]
/** Loaded videos kept for an instant replay after their player went, and their total size cap. */
const SPARE_BLOBS = 12
const SPARE_BYTES = 300 * 1024 * 1024
/** Orca lets a panel send 120 messages per 10 s (PANEL_MESSAGE_RATE_LIMIT): pieces are read at
 *  most this often, so a video leaves room for the feed's own requests. */
const PIECE_GAP_MS = 150
/** A GIF must stay in view this long before it loads (posts scrolled past quickly load nothing). */
const GIF_DWELL_MS = 300

/** blob: URLs by video key: { url, size, refs }. Unused ones go past the caps (revoked). */
const blobs = new Map()
/** Loads under way by video key: { promise, loaded, total, got, pieces }. Shared by every player. */
const videoLoads = new Map()
/** Players by place (see mediaView); their elements live across renders, so playing goes on. */
const players = new Map()
/** The places drawn by the render under way (a player not drawn again is let go). */
let placed = new Set()

function bytesOf(b64) {
  const str = atob(b64)
  const out = new Uint8Array(str.length)
  for (let i = 0; i < str.length; i++) out[i] = str.charCodeAt(i)
  return out
}

function takeBlob(key) {
  const b = blobs.get(key)
  if (!b) return null
  b.refs++
  // The most recently used last (the spares go oldest first).
  blobs.delete(key)
  blobs.set(key, b)
  return b.url
}

function dropBlob(key) {
  const b = blobs.get(key)
  if (b) b.refs = Math.max(0, b.refs - 1)
  let spare = [...blobs.values()].filter((x) => !x.refs)
  let bytes = spare.reduce((n, x) => n + x.size, 0)
  for (const [k, x] of blobs) {
    if (spare.length <= SPARE_BLOBS && bytes <= SPARE_BYTES) break
    if (x.refs) continue
    URL.revokeObjectURL(x.url)
    blobs.delete(k)
    spare = spare.filter((y) => y !== x)
    bytes -= x.size
  }
}

/** One piece every PIECE_GAP_MS over all the videos loading at once (two videos share the pace). */
let nextPieceAt = 0
async function pacePiece() {
  const at = Math.max(Date.now(), nextPieceAt)
  nextPieceAt = at + PIECE_GAP_MS
  if (at > Date.now()) await new Promise((r) => setTimeout(r, at - Date.now()))
}

/** The video as a blob: URL (one download and one read per video, whoever asks). */
function loadVideo(v) {
  const kept = takeBlob(v.key)
  if (kept) return Promise.resolve(kept)
  let load = videoLoads.get(v.key)
  if (!load) {
    load = { loaded: 0, total: 0, got: 0, pieces: 0, promise: null }
    const l = load
    l.promise = (async () => {
      // Orca ends a panel request at 120 s; a 1080p video can take longer. The worker keeps
      // downloading, and asking again joins its download: so ask again until it is done (or 21
      // minutes, the worker's own limit).
      const until = Date.now() + 21 * 60_000
      let meta
      for (;;) {
        try {
          meta = await request('video.fetch', { key: v.key, url: v.url }, { timeoutMs: 110_000 })
          break
        } catch (e) {
          // Orca's own words for a request that ran out of time (the code is not documented).
          const late = e?.code === 'timeout' || e?.code === 'deadline_exceeded' || /time[sd]? ?out/i.test(String(e?.message ?? ''))
          if (!late || Date.now() > until) throw e
          await new Promise((r) => setTimeout(r, 1000))
        }
      }
      l.loaded = l.total = meta.size
      l.pieces = meta.pieces
      const parts = []
      for (let i = 0; i < meta.pieces; i++) {
        await pacePiece()
        parts.push(bytesOf((await request('video.piece', { name: meta.name, index: i })).data))
        l.got = i + 1
        showProgress(v.key)
      }
      blobs.set(v.key, { url: URL.createObjectURL(new Blob(parts, { type: 'video/mp4' })), size: meta.size, refs: 0 })
    })().finally(() => videoLoads.delete(v.key))
    videoLoads.set(v.key, l)
  }
  return load.promise.then(() => {
    const url = takeBlob(v.key)
    if (!url) throw new Error('The video is gone; play it again.')
    return url
  })
}

/** Download 0–90 %, the read into the panel the rest; null while the size is unknown. */
function percentOf(key) {
  const l = videoLoads.get(key)
  if (!l) return 0
  if (l.pieces) return 90 + Math.floor((l.got / l.pieces) * 10)
  return l.total ? Math.floor((l.loaded / l.total) * 90) : null
}

function showProgress(key) {
  const pct = percentOf(key)
  for (const p of players.values()) {
    if (p.m.video.key !== key || p.state !== 'loading') continue
    p.ring.style.setProperty('--p', String(pct ?? 0))
    p.ring.classList.toggle('unknown', pct === null)
    p.pct.textContent = pct === null ? L.size(videoLoads.get(key)?.loaded ?? 0) : `${pct}%`
  }
}

const clock = (sec) => {
  const t = Math.max(0, Math.floor(Number.isFinite(sec) ? sec : 0))
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`
}

function setIcon(button, name, label) {
  button.replaceChildren(icon(name, name === 'play' || name === 'pause' ? 18 : 17, name === 'play' || name === 'pause'))
  button.setAttribute('aria-label', label)
  button.title = label
}

/** Pause when the card leaves the view; a GIF goes on when it comes back. */
const inView = new IntersectionObserver(
  (entries) => {
    for (const e of entries) {
      const p = [...players.values()].find((x) => x.el === e.target)
      if (!p) continue
      // Known while it loads too: a video that finishes loading out of view does not start.
      p.visible = e.intersectionRatio >= 0.25
      if (p.state !== 'ready') continue
      if (!p.visible) {
        if (!p.video.paused) {
          p.video.pause()
          p.outOfView = true
        }
      } else if (p.gif && p.outOfView) {
        p.outOfView = false
        void p.video.play().catch(() => undefined)
      }
    }
  },
  { threshold: [0, 0.25] }
)

function makePlayer(slot, post, m) {
  const gif = m.kind === 'gif'
  const video = h('video', { class: 'vid', playsinline: true, preload: 'auto', disablepictureinpicture: true, 'aria-label': m.alt || (gif ? 'GIF' : 'Video') })
  video.muted = gif || kept('videoMuted') === true
  if (gif) video.loop = true
  const pct = h('span', { class: 'pct' }, '0%')
  const ring = h('div', { class: 'vload', role: 'progressbar', 'aria-label': 'Loading the video' }, h('span', { class: 'ring' }), pct)
  const center = h('button', { type: 'button', class: 'vplay', 'aria-label': 'Play' }, icon('play', 24, true))
  const err = h('div', { class: 'verr', role: 'alert' })
  const p = { slot, post, m, gif, state: 'idle', el: null, video, ring, pct, center, err, rate: 1, outOfView: false, blobKey: null }
  const kids = [pic(m.thumb, 'mpic poster', ''), video, ring, center, err]
  if (!gif) {
    const scrub = h('input', { class: 'scrub', type: 'range', min: '0', max: '1000', step: '1', value: '0', 'aria-label': 'Seek' })
    const play = h('button', { type: 'button', class: 'vbtn' })
    const time = h('span', { class: 'vtime' }, '0:00 / ' + clock((m.durationMs ?? 0) / 1000))
    const rate = h('button', { type: 'button', class: 'vbtn rate', 'aria-label': 'Speed 1×', title: 'Speed' }, '1×')
    const mute = h('button', { type: 'button', class: 'vbtn' })
    const big = h('button', { type: 'button', class: 'vbtn' })
    setIcon(play, 'play', 'Play')
    setIcon(mute, video.muted ? 'muted' : 'sound', video.muted ? 'Unmute' : 'Mute')
    setIcon(big, 'expand', 'Full size')
    let seeking = false
    scrub.addEventListener('input', () => {
      seeking = true
      if (Number.isFinite(video.duration)) video.currentTime = (Number(scrub.value) / 1000) * video.duration
    })
    scrub.addEventListener('change', () => (seeking = false))
    const tick = () => {
      const d = Number.isFinite(video.duration) ? video.duration : (m.durationMs ?? 0) / 1000
      if (!seeking && d) scrub.value = String(Math.round((video.currentTime / d) * 1000))
      scrub.style.setProperty('--v', `${d ? (video.currentTime / d) * 100 : 0}%`)
      time.textContent = `${clock(video.currentTime)} / ${clock(d)}`
    }
    video.addEventListener('timeupdate', tick)
    video.addEventListener('loadedmetadata', tick)
    play.addEventListener('click', () => toggleVideo(p))
    rate.addEventListener('click', () => {
      p.rate = RATES[(RATES.indexOf(p.rate) + 1) % RATES.length]
      video.playbackRate = p.rate
      rate.textContent = `${p.rate}×`
      rate.setAttribute('aria-label', `Speed ${p.rate}×`)
    })
    mute.addEventListener('click', () => {
      video.muted = !video.muted
      keep('videoMuted', video.muted || undefined)
    })
    video.addEventListener('volumechange', () => setIcon(mute, video.muted ? 'muted' : 'sound', video.muted ? 'Unmute' : 'Mute'))
    big.addEventListener('click', () => (S.lightbox?.player === p ? closeLightbox() : openVideoBig(p)))
    p.bigBtn = big
    video.addEventListener('play', () => setIcon(play, 'pause', 'Pause'))
    video.addEventListener('pause', () => setIcon(play, 'play', 'Play'))
    kids.push(h('div', { class: 'vctl' }, scrub, h('div', { class: 'vrow' }, play, time, h('span', { class: 'grow' }), rate, mute, big)))
  }
  p.el = h('div', { class: `cell player${gif ? ' gif' : ''} paused`, tabindex: gif ? null : '0', role: 'group', 'aria-label': gif ? 'GIF' : 'Video player' }, kids)
  // Nothing in the player opens the post.
  p.el.addEventListener('click', (e) => {
    e.stopPropagation()
    if (e.target === video || e.target === p.el || e.target.closest('.vplay')) toggleVideo(p)
  })
  p.el.addEventListener('keydown', (e) => {
    if (e.target.closest('input')) return
    if (e.key === ' ' || e.key === 'k' || e.key === 'K') {
      e.preventDefault()
      e.stopPropagation()
      toggleVideo(p)
    }
  })
  video.addEventListener('play', () => {
    p.el.classList.remove('paused', 'ended')
    p.outOfView = false
    // One video at a time (GIFs loop on their own, muted).
    if (!gif) for (const o of players.values()) if (o !== p && !o.gif && !o.video.paused) o.video.pause()
  })
  video.addEventListener('pause', () => p.el.classList.add('paused'))
  video.addEventListener('ended', () => p.el.classList.add('ended'))
  video.addEventListener('error', () => p.state === 'ready' && playerError(p, 'Cannot play'))
  players.set(slot, p)
  inView.observe(p.el)
  return p
}

function playerError(p, text) {
  // A blob that would not play goes back, and is not kept as a spare (a try again reads it anew).
  if (p.blobKey) {
    p.video.removeAttribute('src')
    p.video.load()
    dropBlob(p.blobKey)
    const b = blobs.get(p.blobKey)
    if (b && !b.refs) {
      URL.revokeObjectURL(b.url)
      blobs.delete(p.blobKey)
    }
    p.blobKey = null
  }
  p.state = 'error'
  p.el.classList.remove('loading', 'ready')
  p.el.classList.add('failed')
  p.err.replaceChildren(
    h('span', null, `${text}:`),
    h('button', { type: 'button', class: 'link-btn', onclick: (e) => (e.stopPropagation(), open(p.post.url)) }, 'Open on X')
  )
}

/** A click on a poster (or a GIF coming into view): the player takes the cell, the video loads, then plays. */
function startPlayer(slot, post, m, cell) {
  let p = players.get(slot)
  if (!p) p = makePlayer(slot, post, m)
  if (cell?.isConnected) {
    cell.replaceWith(p.el)
    placed.add(slot)
    if (!p.gif) p.el.focus({ preventScroll: true })
  }
  if (p.state === 'ready') return toggleVideo(p)
  if (p.state === 'loading') return
  p.state = 'loading'
  p.el.classList.remove('failed')
  p.el.classList.add('loading')
  p.err.replaceChildren()
  showProgress(m.video.key)
  loadVideo(m.video).then(
    (url) => {
      // Let go meanwhile: the blob goes back.
      if (players.get(slot) !== p) return dropBlob(m.video.key)
      p.blobKey = m.video.key
      p.state = 'ready'
      p.el.classList.remove('loading')
      p.el.classList.add('ready')
      p.video.src = url
      p.video.playbackRate = p.rate
      // A play the person asked for, if the card is still in view (else it waits, paused).
      if (p.el.isConnected && p.visible !== false) void playNow(p)
      else p.outOfView = true
    },
    (e) => {
      if (players.get(slot) !== p) return
      p.tooBig = e?.code === 'too_large'
      // The reason, for `orca plugin logs` and the console.
      console.warn('x-orca video:', e?.code ?? '', e?.message ?? e)
      playerError(p, p.tooBig ? 'Too big to play here' : 'Cannot play')
    }
  )
}

/** Plays; if the frame refuses sound without a fresh click, it plays muted (the button turns sound on). */
async function playNow(p) {
  try {
    await p.video.play()
  } catch (e) {
    if (e?.name !== 'NotAllowedError' || p.video.muted) return
    p.video.muted = true
    await p.video.play().catch(() => undefined)
  }
}

function toggleVideo(p) {
  // A failed load is tried again on a click (a video too big for the panel is not).
  if (p.state === 'error') return p.tooBig ? undefined : startPlayer(p.slot, p.post, p.m, null)
  if (p.state !== 'ready') return startPlayer(p.slot, p.post, p.m, null)
  if (p.video.paused || p.video.ended) void playNow(p)
  else p.video.pause()
}

function openVideoBig(p) {
  S.lightbox = { photos: [], at: 0, player: p }
  lightboxOpener = p.el
  p.el.classList.add('big')
  p.el.style.aspectRatio = String(Math.min(Math.max(p.m.width / p.m.height, 0.5), 2.4))
  setIcon(p.bigBtn, 'shrink', 'Back to the post')
  render()
  p.el.focus({ preventScroll: true })
}

/** Pauses the videos (not GIFs), or only those of the feed: the panel hides, or a post opens over it. */
function pauseVideos(feedOnly = false) {
  for (const p of players.values()) if (!p.gif && !p.video.paused && (!feedOnly || p.slot.startsWith('f'))) p.video.pause()
}

/** After a render: players not drawn are let go (their video stops, their blob goes back). */
function sweepPlayers() {
  for (const [slot, p] of players) {
    if (placed.has(slot) || S.lightbox?.player === p) continue
    p.video.pause()
    p.video.removeAttribute('src')
    p.video.load()
    inView.unobserve(p.el)
    players.delete(slot)
    if (p.blobKey) dropBlob(p.blobKey)
  }
}

/** GIFs load once their card has been in view a moment, never for a card scrolled past. */
const gifTimers = new Map()
const gifWatch = new IntersectionObserver(
  (entries) => {
    for (const e of entries) {
      const slot = e.target.dataset.gifSlot
      if (!slot) continue
      if (!e.isIntersecting) {
        clearTimeout(gifTimers.get(slot))
        gifTimers.delete(slot)
        continue
      }
      if (gifTimers.has(slot)) continue
      gifTimers.set(
        slot,
        setTimeout(() => {
          gifTimers.delete(slot)
          const cell = document.querySelector(`[data-gif-slot="${CSS.escape(slot)}"]`)
          const found = cell && findMedia(slot)
          if (found) startPlayer(slot, found.post, found.m, cell)
        }, GIF_DWELL_MS)
      )
    }
  },
  { threshold: 0.5 }
)

/** The post and media of a place (`f|key|i`, `d|key|i`, `fq<key>|key|i`). */
function findMedia(slot) {
  const [, key, i] = slot.split('|')
  for (const list of allLists())
    for (const p of list)
      for (const q of [p, p.quoted]) if (q && q.key === key && q.media[Number(i)]?.video) return { post: q, m: q.media[Number(i)] }
  return null
}

function watchVideos() {
  gifWatch.disconnect()
  for (const cell of document.querySelectorAll('[data-gif-slot]')) gifWatch.observe(cell)
}

// ---------- loading ----------

async function loadAuth() {
  try {
    S.auth = await request('auth.status')
  } catch (e) {
    S.auth = { connected: false, me: null, canStore: true, stopped: null, pausedUntil: null, login: null }
    S.setup.error = why(e)
  }
}

async function loadFeed(t = tab(), fresh = false) {
  const f = S.feeds[t]
  if (f.loading) return
  f.loading = true
  f.error = null
  render()
  let after = null
  try {
    const r = await request('feed.get', { tab: t, fresh })
    Object.assign(f, { posts: r.posts, hasMore: r.hasMore, newCount: r.newCount, loadedAt: r.loadedAt, loaded: true })
    if (!f.checkedAt) f.checkedAt = Date.now()
    if (t === tab()) after = fresh ? 'top' : restored ? null : 'restore'
  } catch (e) {
    f.error = why(e)
    f.errorFrom = 'refresh'
    if (f.posts.length) toast(f.error)
  } finally {
    f.loading = false
    render()
  }
  // After the render: the cards must be in the page to find the kept one.
  if (after === 'top') scrollTop()
  else if (after === 'restore') restoreScroll()
}

async function loadMore() {
  const t = tab()
  const f = S.feeds[t]
  if (f.loadingMore || f.loading || !f.hasMore || f.error) return
  f.loadingMore = true
  render()
  try {
    const r = await request('feed.more', { tab: t })
    f.posts = L.appendPage(f.posts, r.posts)
    f.hasMore = r.hasMore
  } catch (e) {
    f.error = why(e)
    f.errorFrom = 'more'
  } finally {
    f.loadingMore = false
    render()
  }
}

async function checkNew() {
  const t = tab()
  const f = S.feeds[t]
  if (!S.auth?.connected || !f.loaded || f.loading || document.visibilityState !== 'visible') return
  if (Date.now() - f.checkedAt < CHECK_MS) return
  f.checkedAt = Date.now()
  try {
    const r = await request('feed.check', { tab: t })
    if (r.newCount !== f.newCount) {
      f.newCount = r.newCount
      render()
    }
  } catch {
    // A failed check says nothing: the next one (or a refresh) shows the error.
  }
}

async function showNew() {
  const t = tab()
  const f = S.feeds[t]
  try {
    const r = await request('feed.showNew', { tab: t })
    Object.assign(f, { posts: r.posts, hasMore: r.hasMore, newCount: r.newCount, loadedAt: r.loadedAt })
    render()
    scrollTop()
  } catch (e) {
    toast(why(e))
  }
}

/** Refresh (the button, or a pull at the top): newer posts a check found come on top; else X is read again. */
function refresh() {
  const f = S.feeds[tab()]
  f.checkedAt = Date.now()
  if (f.newCount > 0 && !f.error) void showNew()
  else void loadFeed(tab(), true)
}

function switchTab(t) {
  if (t === tab()) {
    // As on x.com: the current tab again goes to the top.
    scrollTop()
    return
  }
  saveScroll()
  keep('tab', t)
  restored = false
  render()
  if (!S.feeds[t].loaded) void loadFeed(t)
  else restoreScroll()
}

// ---------- one post ----------

async function openDetail(id) {
  saveScroll()
  // The feed's video stops under the post that opens over it.
  pauseVideos(true)
  keep('detail', id)
  S.detail = { id, data: null, loading: true, error: null, loadingMore: false, enter: true }
  S.menu = null
  render()
  await loadDetail(id)
}

async function loadDetail(id, fresh = false) {
  if (!S.detail || S.detail.id !== id) S.detail = { id, data: null, loading: true, error: null, loadingMore: false }
  S.detail.loading = true
  S.detail.error = null
  render()
  try {
    const d = await request('post.detail', { id, fresh })
    if (S.detail?.id !== id) return
    S.detail.data = d
  } catch (e) {
    if (S.detail?.id === id) S.detail.error = why(e)
  } finally {
    if (S.detail?.id === id) S.detail.loading = false
    render()
    // The post itself in view, under its thread.
    if (S.detail?.id === id && S.detail.data && !S.detail.placed) {
      S.detail.placed = true
      const focal = document.querySelector('.detail .focal')
      const body = document.querySelector('.detail .dbody')
      if (focal && body && S.detail.data.ancestors.length) body.scrollTop = focal.offsetTop - body.offsetTop - 8
    }
  }
}

async function moreReplies() {
  const d = S.detail
  if (!d?.data || d.loadingMore) return
  d.loadingMore = true
  render()
  try {
    const r = await request('post.moreReplies', { id: d.id })
    if (S.detail !== d) return
    d.data.replies = L.appendPage(d.data.replies, r.replies)
    d.data.hasMore = r.hasMore
  } catch (e) {
    toast(why(e))
  } finally {
    d.loadingMore = false
    render()
  }
}

function closeDetail() {
  keep('detail', undefined)
  S.detail = null
  S.menu = null
  render()
}

// ---------- like, repost, bookmark ----------

const busyToggles = new Set()

/** Optimistic: every copy changes now; on an error they go back and a note says why. */
async function toggle(post, kind) {
  const t = L.TOGGLES[kind]
  const key = `${kind}|${post.id}`
  if (busyToggles.has(key)) return
  const on = !post[t.field]
  busyToggles.add(key)
  L.setToggle(allLists(), post.id, kind, on)
  S.menu = null
  render()
  try {
    await request(t.request, { id: post.id, on })
  } catch (e) {
    L.setToggle(allLists(), post.id, kind, !on)
    render()
    toast(why(e))
  } finally {
    busyToggles.delete(key)
  }
}

// ---------- menus ----------

function openMenu(e, kind, post) {
  e.stopPropagation()
  const r = e.currentTarget.getBoundingClientRect()
  // `at`: the list's scroll when it opened; a real scroll (not the render putting it back) closes it.
  const at = document.getElementById('feed')?.scrollTop ?? 0
  const dat = document.querySelector('.detail .dbody')?.scrollTop ?? 0
  S.menu = S.menu?.kind === kind && S.menu?.key === post?.key ? null : { kind, key: post?.key ?? null, post, x: r.right, y: r.bottom, top: r.top, at, dat }
  render()
  document.querySelector('.menu button')?.focus()
}

function menuView() {
  const m = S.menu
  if (!m) return null
  const item = (ic, text, fn) =>
    h('button', { type: 'button', role: 'menuitem', onclick: (e) => (e.stopPropagation(), (S.menu = null), render(), fn()) }, icon(ic, 16), h('span', null, text))
  let items = []
  if (m.kind === 'share') items = [item('link', 'Copy link', () => copyText(m.post.url)), item('external', 'Open on X', () => open(m.post.url))]
  else if (m.kind === 'repost') items = [item('repost', m.post.reposted ? 'Undo repost' : 'Repost', () => void toggle(m.post, 'repost')), item('external', 'Open on X', () => open(m.post.url))]
  else if (m.kind === 'me')
    items = [
      h('div', { class: 'menu-who' }, S.auth?.me?.name ?? '', h('span', { class: 'muted' }, ' @', S.auth?.me?.handle ?? '')),
      item('user', 'Open your profile on X', () => open(L.profileUrl(S.auth.me.handle))),
      item('logout', 'Sign out', () => void signOut())
    ]
  const el = h('div', { class: 'menu', role: 'menu', onclick: (e) => e.stopPropagation() }, items)
  // Placed after it is in the page: under the button, kept inside the panel.
  requestAnimationFrame(() => {
    const w = el.offsetWidth
    const hgt = el.offsetHeight
    el.style.left = `${Math.max(8, Math.min(m.x - w, innerWidth - w - 8))}px`
    el.style.top = `${m.y + hgt + 8 > innerHeight ? Math.max(8, m.top - hgt - 4) : m.y + 4}px`
  })
  return el
}

// ---------- set-up ----------

async function connect(e) {
  e.preventDefault()
  const authToken = document.getElementById('auth_token')?.value ?? ''
  const ct0 = document.getElementById('ct0')?.value ?? ''
  S.setup = { ...S.setup, busy: true, error: null }
  render()
  try {
    S.auth = await request('auth.connect', { authToken, ct0 })
    S.setup = { busy: false, error: null, opening: null, other: false }
    S.feeds = { foryou: emptyFeed(), following: emptyFeed() }
    keep('scroll', undefined)
    keep('detail', undefined)
    render()
    void loadFeed()
  } catch (err) {
    S.setup = { ...S.setup, busy: false, error: why(err) }
    render()
    // The values stay in the fields to fix them.
    const a = document.getElementById('auth_token')
    const c = document.getElementById('ct0')
    if (a) a.value = authToken
    if (c) c.value = ct0
  }
}

/** Log in with X: the worker opens a browser on x.com and takes the login from it (login.state ends it). */
async function startLogin() {
  if (S.setup.opening || S.auth?.login) return
  const ask = {}
  S.setup = { ...S.setup, opening: ask, error: null }
  render()
  try {
    const { browser } = await request('auth.login')
    // The end (login.state) may come before this answer: then nothing waits any more.
    if (S.setup.opening !== ask) return
    S.setup = { ...S.setup, opening: null }
    if (browser && S.auth && !S.auth.connected) S.auth = { ...S.auth, login: browser }
  } catch (err) {
    if (S.setup.opening !== ask) return
    // No Chromium browser: the paste form opens.
    S.setup = { ...S.setup, opening: null, error: why(err), other: S.setup.other || err?.code === 'not_found' }
  }
  render()
}

function cancelLogin() {
  // Until the worker says the browser is closed (login.state), a new login waits.
  S.setup = { ...S.setup, opening: null, closing: true }
  if (S.auth) S.auth = { ...S.auth, login: null }
  render()
  request('auth.cancelLogin').then(
    (r) => {
      if (!r?.closing && S.setup.closing) ((S.setup = { ...S.setup, closing: false }), render())
    },
    () => ((S.setup = { ...S.setup, closing: false }), render())
  )
}

async function signOut() {
  try {
    S.auth = await request('auth.signout')
  } catch (e) {
    toast(why(e))
  }
  resetAll()
  render()
}

function resetAll() {
  S.feeds = { foryou: emptyFeed(), following: emptyFeed() }
  S.detail = null
  S.lightbox = null
  S.menu = null
  keep('detail', undefined)
  keep('scroll', undefined)
}

function setupScreen() {
  const a = S.auth
  const noStore = a && !a.canStore
  const waiting = a?.login || null
  const busy = Boolean(S.setup.opening || waiting)
  return h(
    'div',
    { class: 'setup' },
    h('div', { class: 'setup-head' }, h('span', { class: 'logo' }, icon('xmark', 22)), h('h1', null, 'Connect X')),
    a?.stopped ? h('div', { class: 'callout danger', role: 'alert' }, icon('warn', 16), h('span', null, a.stopped)) : null,
    h('p', { class: 'risk' }, icon('warn', 14), h('span', null, 'Unofficial: this uses x.com’s own web API with your login cookies. X does not allow it and can lock the account, or change its site and break the plugin.')),
    busy
      ? h(
          'div',
          { class: 'login-wait', role: 'status' },
          h('span', { class: 'spinner' }),
          h('div', { class: 'grow' }, waiting ? [h('b', null, `Log in to X in the ${waiting} window that opened.`), h('div', { class: 'muted small' }, 'It closes by itself once you are in. X may ask for a code or a check first: finish it there.')] : 'Opening a browser…'),
          h('button', { class: 'btn small', type: 'button', onclick: cancelLogin }, 'Cancel')
        )
      : h(
          'div',
          { class: 'login' },
          h('button', { class: 'btn primary big', type: 'button', onclick: () => void startLogin(), disabled: noStore || S.setup.busy || S.setup.closing }, icon('xmark', 16), S.setup.closing ? 'Closing the browser…' : 'Log in with X'),
          h('p', { class: 'muted small' }, 'A browser window opens on x.com. Log in as usual; the panel takes the login from it and closes the window. Your own browser profile is not touched.')
        ),
    S.setup.error && !S.setup.other ? h('div', { class: 'error', role: 'alert' }, S.setup.error) : null,
    noStore ? h('div', { class: 'error' }, 'Orca cannot keep secrets on this computer (no system keychain): the cookies cannot be stored safely.') : null,
    h(
      'details',
      { class: 'other', open: S.setup.other, ontoggle: (e) => (S.setup.other = e.currentTarget.open) },
      h('summary', null, 'Other ways: paste the cookies'),
      h(
        'ol',
        { class: 'steps' },
        h('li', null, 'Open ', h('b', null, 'x.com'), ' in your browser and sign in.'),
        h(
          'li',
          null,
          'Open the cookies of x.com:',
          h('div', { class: 'how' }, h('b', null, 'Chrome, Edge, Arc: '), 'View → Developer → Developer Tools → ', h('b', null, 'Application'), ' → Storage → Cookies → https://x.com'),
          h('div', { class: 'how' }, h('b', null, 'Safari: '), 'Develop → Show Web Inspector → ', h('b', null, 'Storage'), ' → Cookies → x.com (no Develop menu? Settings → Advanced → Show features for web developers)'),
          h('div', { class: 'how' }, h('b', null, 'Firefox: '), 'Tools → Browser Tools → Web Developer Tools → ', h('b', null, 'Storage'), ' → Cookies → https://x.com')
        ),
        h('li', null, 'Copy the ', h('b', null, 'Value'), ' of ', h('code', null, 'auth_token'), ' and of ', h('code', null, 'ct0'), ' into the fields below.')
      ),
      h(
        'form',
        { class: 'fields', onsubmit: connect },
        h('label', { for: 'auth_token' }, 'auth_token'),
        h('input', { id: 'auth_token', type: 'password', autocomplete: 'off', spellcheck: 'false', placeholder: 'about 40 letters and digits', disabled: S.setup.busy }),
        h('label', { for: 'ct0' }, 'ct0'),
        h('input', { id: 'ct0', type: 'password', autocomplete: 'off', spellcheck: 'false', placeholder: 'a longer string of letters and digits', disabled: S.setup.busy }),
        S.setup.error && S.setup.other ? h('div', { class: 'error', role: 'alert' }, S.setup.error) : null,
        h('button', { class: 'btn primary', type: 'submit', disabled: S.setup.busy || noStore }, S.setup.busy ? 'Checking with X…' : 'Connect')
      )
    ),
    h('p', { class: 'muted small' }, 'The cookies are kept in Orca’s encrypted secrets on this computer and sent only to x.com. Signing out on x.com ends them; Sign out here forgets them.')
  )
}

// ---------- a post ----------

function textView(post) {
  return h(
    'div',
    { class: 'text', dir: 'auto', lang: post.lang && post.lang !== 'und' && post.lang !== 'zxx' ? post.lang : null },
    post.segments.map((s) => {
      if (s.t === 'text') return s.text
      const href = s.t === 'link' ? s.href : s.t === 'mention' ? L.profileUrl(s.handle) : s.t === 'tag' ? L.tagUrl(s.tag) : L.cashUrl(s.tag)
      return h('a', { href, class: s.t, title: s.t === 'link' ? s.href : null, onclick: (e) => (e.preventDefault(), e.stopPropagation(), open(href)) }, s.text)
    })
  )
}

/**
 * The pictures, videos and GIFs of a post. `place` tells copies of one post apart (feed, the open
 * post, a quote): each has its own player, whose element lives across renders.
 */
function mediaView(post, small = false, place = 'f') {
  const n = post.media.length
  if (!n) return null
  const one = n === 1 ? post.media[0] : null
  // One picture keeps its shape (within limits); several share X's grid.
  const ratio = one ? Math.min(Math.max(one.width / one.height, 0.75), 2.2) : 16 / 9
  return h(
    'div',
    { class: `media n${n}${small ? ' small' : ''}`, style: `aspect-ratio: ${ratio}` },
    post.media.map((m, i) => {
      const moving = m.kind !== 'photo'
      const slot = `${place}|${post.key}|${i}`
      const playable = moving && m.video
      const player = playable ? players.get(slot) : null
      if (player && !placed.has(slot)) {
        placed.add(slot)
        // Shown big in the lightbox: here only its poster until it comes back.
        if (S.lightbox?.player !== player) return player.el
      }
      return h(
        'button',
        {
          type: 'button',
          class: 'cell',
          'data-gif-slot': playable && m.kind === 'gif' && !player ? slot : null,
          'aria-label': playable ? (m.kind === 'gif' ? 'GIF: play' : 'Video: play') : moving ? (m.kind === 'gif' ? 'GIF: open the post on X' : 'Video: open the post on X') : m.alt ? `Picture: ${m.alt}` : 'Picture: open it larger',
          onclick: (e) => {
            e.stopPropagation()
            if (playable) startPlayer(slot, post, m, e.currentTarget)
            else if (moving) open(post.url)
            else openLightbox(post, i, e.currentTarget)
          }
        },
        pic(m.thumb, 'mpic', m.alt ?? ''),
        moving ? h('span', { class: 'play' }, icon('play', 22, true)) : null,
        m.kind === 'gif' ? h('span', { class: 'tag-gif' }, 'GIF') : m.kind === 'video' && m.durationMs ? h('span', { class: 'tag-gif' }, L.duration(m.durationMs)) : null,
        m.alt && !moving ? h('span', { class: 'tag-alt', title: m.alt }, 'ALT') : null
      )
    })
  )
}

function quoteView(post, place = 'f') {
  if (post.quoted) {
    const q = post.quoted
    return h(
      'div',
      { class: 'quote', role: 'link', tabindex: '0', onclick: (e) => (e.stopPropagation(), clickedPost(e, q)), onkeydown: (e) => e.key === 'Enter' && (e.stopPropagation(), void openDetail(q.id)) },
      h('div', { class: 'qhead' }, avatar(q.author, 'xs'), h('span', { class: 'name' }, q.author.name), badge(q.author.verified), h('span', { class: 'muted handle' }, '@' + q.author.handle), h('span', { class: 'muted' }, ' · ', L.ago(q.createdAt))),
      q.segments.length ? textView(q) : null,
      mediaView(q, true, `${place}q${post.key}`)
    )
  }
  if (post.quotedUnavailable) return h('div', { class: 'quote gone' }, 'This post is unavailable.')
  return null
}

/** A click on the card (not on a link, a button or selected text) opens the post. */
function clickedPost(e, post) {
  if (e.target.closest('a, button, .menu, .player')) return
  if (String(document.getSelection?.() ?? '').length) return
  void openDetail(post.id)
}

function actionsView(post, big = false) {
  const btn = (kind, ic, count, on, label, fn) =>
    h('button', { type: 'button', class: `act ${kind}${on ? ' on' : ''}`, 'aria-label': label, 'aria-pressed': on === undefined ? null : String(on), title: label, onclick: (e) => (e.stopPropagation(), fn(e)) }, icon(ic, big ? 19 : 17, on && kind !== 'repost'), big ? null : h('span', { class: 'n' }, L.compact(count)))
  return h(
    'div',
    { class: 'actions' + (big ? ' big' : '') },
    btn('reply', 'reply', post.replyCount, undefined, `${post.replyCount} replies: open the post`, () => void openDetail(post.id)),
    btn('repost', 'repost', post.repostCount, post.reposted, post.reposted ? 'Reposted: undo' : 'Repost', (e) => openMenu(e, 'repost', post)),
    btn('like', 'like', post.likeCount, post.liked, post.liked ? 'Liked: unlike' : 'Like', () => void toggle(post, 'like')),
    big ? null : h('span', { class: 'act views', title: `${post.viewCount ?? 0} views` }, icon('views', 17), h('span', { class: 'n' }, L.compact(post.viewCount ?? 0))),
    btn('bookmark', 'bookmark', post.bookmarkCount, post.bookmarked, post.bookmarked ? 'Saved: remove from bookmarks' : 'Save to bookmarks', () => void toggle(post, 'bookmark')),
    btn('share', 'share', 0, undefined, 'Share: copy link, open on X', (e) => openMenu(e, 'share', post))
  )
}

function postView(post, opts = {}) {
  const a = post.author
  const head = h(
    'div',
    { class: 'head' },
    h('a', { class: 'name', href: L.profileUrl(a.handle), onclick: (e) => (e.preventDefault(), e.stopPropagation(), open(L.profileUrl(a.handle))) }, a.name),
    badge(a.verified),
    h('span', { class: 'muted handle' }, '@' + a.handle),
    opts.focal ? null : h('span', { class: 'muted dot' }, '·'),
    opts.focal ? null : h('span', { class: 'muted time', title: L.fullDate(post.createdAt) }, L.ago(post.createdAt))
  )
  const body = [
    post.replyingTo.length && !opts.inThread
      ? h('div', { class: 'muted replying' }, 'Replying to ', post.replyingTo.map((x, i) => [i ? ' ' : '', h('a', { class: 'mention', href: L.profileUrl(x), onclick: (e) => (e.preventDefault(), e.stopPropagation(), open(L.profileUrl(x))) }, '@' + x)]))
      : null,
    post.segments.length ? textView(post) : null,
    mediaView(post, false, opts.place || 'f'),
    quoteView(post, opts.place || 'f'),
    opts.focal
      ? h(
          'div',
          { class: 'focal-meta muted' },
          h('span', null, L.fullDate(post.createdAt)),
          post.viewCount !== null ? h('span', null, ' · ', h('b', null, L.compact(post.viewCount) || '0'), ' Views') : null
        )
      : null,
    opts.focal
      ? h(
          'div',
          { class: 'focal-counts' },
          [
            [post.repostCount, 'Repost'],
            [post.quoteCount, 'Quote'],
            [post.likeCount, 'Like'],
            [post.bookmarkCount, 'Bookmark']
          ]
            .filter(([n]) => n > 0)
            .map(([n, label]) => h('span', null, h('b', null, L.compact(n)), ' ', n === 1 ? label : label + 's'))
        )
      : null,
    actionsView(post, opts.focal)
  ]
  const cls = `post${opts.focal ? ' focal' : ''}${opts.lineAbove ? ' line-above' : ''}${opts.lineBelow ? ' line-below' : ''}`
  return h(
    'article',
    { class: cls, 'data-key': post.key, 'data-id': post.id, tabindex: opts.focal ? null : '0', onclick: opts.focal ? null : (e) => clickedPost(e, post), onkeydown: opts.focal ? null : (e) => e.key === 'Enter' && e.target === e.currentTarget && void openDetail(post.id) },
    post.repostedBy
      ? h('div', { class: 'reposted muted' }, icon('repost', 13), h('a', { href: L.profileUrl(post.repostedBy.handle), onclick: (e) => (e.preventDefault(), e.stopPropagation(), open(L.profileUrl(post.repostedBy.handle))) }, post.repostedBy.name), ' reposted')
      : null,
    opts.focal
      ? h('div', { class: 'row' }, h('div', { class: 'gutter' }, avatar(a)), h('div', { class: 'main' }, head))
      : null,
    opts.focal ? h('div', { class: 'focal-body' }, body) : h('div', { class: 'row' }, h('div', { class: 'gutter' }, avatar(a), opts.lineBelow ? h('span', { class: 'thread-line' }) : null), h('div', { class: 'main' }, head, body))
  )
}

/** Posts in a list, joined by a line when they are one conversation (same `thread`). */
function postList(posts, extra = {}) {
  return posts.map((p, i) => {
    const prev = posts[i - 1]
    const next = posts[i + 1]
    const above = !!p.thread && prev?.thread === p.thread
    const below = !!p.thread && next?.thread === p.thread
    return postView(p, { ...extra, lineAbove: above, lineBelow: below, inThread: above })
  })
}

// ---------- screens ----------

function header() {
  const me = S.auth?.me
  const f = feed()
  return h(
    'header',
    { class: 'top' },
    h('button', { type: 'button', class: 'me', title: me ? `@${me.handle}` : 'Account', 'aria-label': 'Account menu', onclick: (e) => openMenu(e, 'me', null) }, avatar(me, 'sm')),
    h(
      'div',
      { class: 'tabs', role: 'tablist' },
      [
        ['foryou', 'For you'],
        ['following', 'Following']
      ].map(([t, label]) => h('button', { type: 'button', role: 'tab', class: 'tab' + (tab() === t ? ' on' : ''), 'aria-selected': String(tab() === t), onclick: () => switchTab(t) }, h('span', null, label)))
    ),
    h(
      'button',
      { type: 'button', class: 'icon-btn refresh' + (f.loading ? ' spin' : ''), title: f.newCount > 0 ? `${L.newPosts(f.newCount)}: refresh` : 'Refresh', 'aria-label': f.newCount > 0 ? `${L.newPosts(f.newCount)}: refresh` : 'Refresh', disabled: f.loading, onclick: refresh },
      icon('refresh', 17),
      // Newer posts are there: a small dot, nothing over the feed.
      f.newCount > 0 ? h('span', { class: 'new-dot', 'aria-hidden': 'true' }) : null
    )
  )
}

function pausedBanner() {
  const until = S.auth?.pausedUntil
  if (!until || until < Date.now()) return null
  return h('div', { class: 'callout warn' }, icon('warn', 15), h('span', null, `X asked to slow down: the plugin waits until ${new Date(until).toTimeString().slice(0, 5)}.`))
}

function feedView() {
  const f = feed()
  const body = []
  if (S.pull > 0) body.push(h('div', { class: 'pull', style: `height: ${Math.min(S.pull, PULL_PX) / 2}px` }, S.pull >= PULL_PX ? 'Release to refresh' : 'Pull to refresh'))
  if (f.loading && !f.posts.length) body.push(h('div', { class: 'loading' }, h('span', { class: 'spinner' }), 'Loading posts…'))
  if (f.error && !f.posts.length) body.push(h('div', { class: 'callout danger' }, icon('warn', 15), h('span', null, f.error), h('button', { type: 'button', class: 'btn small', onclick: () => ((f.error = null), void loadFeed()) }, 'Try again')))
  if (!f.loading && f.loaded && !f.posts.length && !f.error) body.push(h('div', { class: 'empty muted' }, tab() === 'following' ? 'Nothing here yet: posts from the people you follow show here.' : 'No posts yet.'))
  body.push(postList(f.posts, { place: 'f' }))
  if (f.posts.length) {
    if (f.error && !f.loadingMore)
      body.push(h('div', { class: 'callout danger' }, icon('warn', 15), h('span', null, f.error), h('button', { type: 'button', class: 'btn small', onclick: () => ((f.error = null), f.errorFrom === 'refresh' ? refresh() : void loadMore()) }, 'Try again')))
    else if (f.loadingMore) body.push(h('div', { class: 'loading' }, h('span', { class: 'spinner' }), 'Loading more…'))
    else if (!f.hasMore && f.loaded)
      body.push(h('div', { class: 'end muted' }, 'That is as far as the panel goes. ', h('a', { href: 'https://x.com/home', onclick: (e) => (e.preventDefault(), open('https://x.com/home')) }, 'Open X'), ' for more.'))
  }
  return h('div', { class: 'feed', id: 'feed', onscroll: onFeedScroll, onwheel: onFeedWheel }, body)
}

function detailView() {
  const d = S.detail
  const post = d?.data?.post
  const body = []
  if (d?.loading && !d.data) body.push(h('div', { class: 'loading' }, h('span', { class: 'spinner' }), 'Loading the post…'))
  if (d?.error) body.push(h('div', { class: 'callout danger' }, icon('warn', 15), h('span', null, d.error), h('button', { type: 'button', class: 'btn small', onclick: () => void loadDetail(d.id, true) }, 'Try again')))
  if (d?.data) {
    const anc = d.data.ancestors
    body.push(anc.map((p, i) => postView(p, { lineAbove: i > 0, lineBelow: true, inThread: i > 0, place: 'd' })))
    body.push(postView(post, { focal: true, place: 'd' }))
    body.push(h('div', { class: 'replies-h muted' }, d.data.replies.length ? 'Replies' : 'No replies yet.'))
    body.push(postList(d.data.replies, { place: 'd' }))
    if (d.data.hasMore) body.push(h('button', { type: 'button', class: 'btn more', disabled: d.loadingMore, onclick: () => void moreReplies() }, d.loadingMore ? 'Loading…' : 'Show more replies'))
  }
  return h(
    'section',
    { class: 'detail' + (d?.enter ? ' enter' : ''), 'aria-label': 'Post' },
    h(
      'header',
      { class: 'top' },
      h('button', { type: 'button', class: 'icon-btn', title: 'Back (Esc)', 'aria-label': 'Back', onclick: closeDetail }, icon('back', 18)),
      h('div', { class: 'title' }, 'Post'),
      h('button', { type: 'button', class: 'icon-btn' + (d?.loading ? ' spin' : ''), title: 'Refresh', 'aria-label': 'Refresh the post', disabled: d?.loading, onclick: () => void loadDetail(d.id, true) }, icon('refresh', 17)),
      post ? h('button', { type: 'button', class: 'icon-btn', title: 'Share', 'aria-label': 'Share', onclick: (e) => openMenu(e, 'share', post) }, icon('share', 17)) : null
    ),
    h('div', { class: 'dbody', onscroll: (e) => S.menu && Math.abs(e.currentTarget.scrollTop - (S.menu.dat ?? 0)) > 8 && ((S.menu = null), document.querySelector('.menu')?.remove()) }, body)
  )
}

// ---------- the picture over everything ----------

let lightboxOpener = null

function openLightbox(post, index, opener) {
  lightboxOpener = opener ?? null
  const photos = post.media.filter((m) => m.kind === 'photo')
  const at = Math.max(0, photos.indexOf(post.media[index]))
  S.lightbox = { photos, at }
  render()
  for (const m of photos) loadPic(m.full)
  document.querySelector('.lightbox .close')?.focus()
}

function closeLightbox() {
  const p = S.lightbox?.player
  if (p) {
    p.el.classList.remove('big')
    p.el.style.aspectRatio = ''
    setIcon(p.bigBtn, 'expand', 'Full size')
  }
  S.lightbox = null
  render()
  if (lightboxOpener?.isConnected) lightboxOpener.focus()
  lightboxOpener = null
}

function stepLightbox(by) {
  const lb = S.lightbox
  if (lb?.player) return
  if (!lb || lb.photos.length < 2) return
  lb.at = (lb.at + by + lb.photos.length) % lb.photos.length
  render()
}

function lightboxView() {
  const lb = S.lightbox
  if (lb.player)
    return h(
      'div',
      { class: 'lightbox video', role: 'dialog', 'aria-label': 'Video', onclick: (e) => e.target === e.currentTarget && closeLightbox() },
      h('button', { type: 'button', class: 'close icon-btn', 'aria-label': 'Close (Esc)', title: 'Close (Esc)', onclick: closeLightbox }, icon('close', 20)),
      lb.player.el
    )
  const m = lb.photos[lb.at]
  const full = pics.get(m.full)
  // The small copy shows until the big one is in.
  const src = full && full !== 'error' ? m.full : m.thumb
  return h(
    'div',
    { class: 'lightbox', role: 'dialog', 'aria-label': 'Picture', onclick: (e) => e.target === e.currentTarget && closeLightbox() },
    h('button', { type: 'button', class: 'close icon-btn', 'aria-label': 'Close (Esc)', title: 'Close (Esc)', onclick: closeLightbox }, icon('close', 20)),
    lb.photos.length > 1 ? h('button', { type: 'button', class: 'nav prev icon-btn', 'aria-label': 'Previous picture', onclick: () => stepLightbox(-1) }, icon('left', 22)) : null,
    pic(src, 'big', m.alt ?? ''),
    lb.photos.length > 1 ? h('button', { type: 'button', class: 'nav next icon-btn', 'aria-label': 'Next picture', onclick: () => stepLightbox(1) }, icon('right', 22)) : null,
    m.alt ? h('div', { class: 'alt' }, m.alt) : lb.photos.length > 1 ? h('div', { class: 'alt' }, `${lb.at + 1} / ${lb.photos.length}`) : null
  )
}

// ---------- scroll ----------

/** The scroll of the shown tab came back (once per tab and panel run). */
let restored = false

function cards() {
  const list = document.getElementById('feed')
  if (!list) return { list: null, items: [] }
  const top = list.getBoundingClientRect().top
  return { list, items: [...list.querySelectorAll(':scope > article.post')].map((el) => ({ el, key: el.dataset.key, top: el.getBoundingClientRect().top - top, bottom: el.getBoundingClientRect().bottom - top })) }
}

/** The first card in view and how far it sits from the top: kept per tab (keep.js). */
function saveScroll() {
  const { list, items } = cards()
  if (!list || !items.length) return
  const a = L.anchorOf(items, 0)
  const all = { ...(kept('scroll') || {}) }
  all[tab()] = list.scrollTop < 4 ? { key: null, offset: 0 } : a
  keep('scroll', all)
}

function restoreScroll() {
  const list = document.getElementById('feed')
  if (!list || !feed().posts.length) return
  restored = true
  const a = (kept('scroll') || {})[tab()]
  if (!a?.key) return void (list.scrollTop = 0)
  const el = [...list.querySelectorAll(':scope > article.post')].find((x) => x.dataset.key === a.key)
  if (el) list.scrollTop = el.offsetTop - list.offsetTop - a.offset
}

function scrollTop() {
  const list = document.getElementById('feed')
  if (list) list.scrollTop = 0
  const all = { ...(kept('scroll') || {}) }
  all[tab()] = { key: null, offset: 0 }
  keep('scroll', all)
}

let scrollTimer = null
function onFeedScroll(e) {
  const el = e.currentTarget
  if (el.scrollHeight - el.scrollTop - el.clientHeight < MORE_PX) void loadMore()
  clearTimeout(scrollTimer)
  scrollTimer = setTimeout(saveScroll, 200)
  if (S.menu && Math.abs(el.scrollTop - S.menu.at) > 8) {
    S.menu = null
    document.querySelector('.menu')?.remove()
  }
}

let pullTimer = null
/** Pull to refresh: wheel up past the top of the list, then let go. */
function onFeedWheel(e) {
  const el = e.currentTarget
  if (el.scrollTop > 0 || e.deltaY >= 0 || feed().loading) return
  S.pull += -e.deltaY
  clearTimeout(pullTimer)
  pullTimer = setTimeout(() => {
    const go = S.pull >= PULL_PX
    S.pull = 0
    render()
    if (go) refresh()
  }, 350)
  const p = el.querySelector('.pull')
  if (!p) return render()
  p.style.height = `${Math.min(S.pull, PULL_PX) / 2}px`
  p.textContent = S.pull >= PULL_PX ? 'Release to refresh' : 'Pull to refresh'
}

// ---------- render ----------

const root = document.getElementById('root')

function render() {
  const list = document.getElementById('feed')
  const feedScroll = list?.scrollTop ?? null
  const dbody = document.querySelector('.detail .dbody')
  const detailScroll = dbody?.scrollTop ?? null
  const focusKey = document.activeElement?.closest?.('article.post')?.dataset.key ?? null
  const focusLabel = document.activeElement?.getAttribute?.('aria-label') ?? null
  // A focused player keeps the focus (its element moves into the new screen).
  const focusPlayer = [...players.values()].find((p) => p.el.contains(document.activeElement))
  placed = new Set()
  root.replaceChildren()
  if (!S.auth) {
    root.append(h('div', { class: 'loading full' }, h('span', { class: 'spinner' })))
    sweepPlayers()
    return
  }
  if (!S.auth.connected) {
    root.append(setupScreen())
    sweepPlayers()
    return
  }
  const f = feed()
  root.append(
    h(
      'div',
      { class: 'app' + (S.detail ? ' covered' : '') },
      header(),
      pausedBanner(),
      h('div', { class: 'feed-wrap' }, feedView())
    ),
    S.detail ? detailView() : null,
    S.lightbox ? lightboxView() : null,
    menuView()
  )
  const nlist = document.getElementById('feed')
  if (nlist && feedScroll !== null) nlist.scrollTop = feedScroll
  const nd = document.querySelector('.detail .dbody')
  if (nd && detailScroll !== null) nd.scrollTop = detailScroll
  if (S.detail?.enter) {
    const el = document.querySelector('.detail')
    S.detail.enter = false
    requestAnimationFrame(() => requestAnimationFrame(() => el?.classList.remove('enter')))
  }
  // The focus stays on the same post's same button across a new render.
  if (focusKey && !S.menu) {
    const card = document.querySelector(`article.post[data-key="${CSS.escape(focusKey)}"]`)
    const target = (focusLabel && [...(card?.querySelectorAll('[aria-label]') ?? [])].find((x) => x.getAttribute('aria-label') === focusLabel)) || card
    target?.focus({ preventScroll: true })
  }
  if (focusPlayer?.el.isConnected) focusPlayer.el.focus({ preventScroll: true })
  sweepPlayers()
  watchPics()
  watchVideos()
}

// ---------- start ----------

// A video download under way (any panel's ask): its players' rings move.
orca.plugin.on('video.progress', ({ key, loaded, total }) => {
  const l = videoLoads.get(key)
  if (!l || l.pieces) return
  l.loaded = loaded
  l.total = total
  showProgress(key)
})

// A Log in with X ended (on done, auth.changed came first).
orca.plugin.on('login.state', ({ state, error }) => {
  S.setup = { ...S.setup, opening: null, closing: false, ...(state === 'failed' ? { error: error || 'The login failed.' } : {}) }
  if (S.auth) S.auth = { ...S.auth, login: null }
  render()
})

orca.plugin.on('auth.changed', (auth) => {
  const was = S.auth?.connected
  S.auth = auth
  if (!auth?.connected) resetAll()
  render()
  if (auth?.connected && !was) void loadFeed()
})

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (S.menu) return void ((S.menu = null), render())
    if (S.lightbox) return closeLightbox()
    if (S.detail) return closeDetail()
  }
  if (S.lightbox && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) stepLightbox(e.key === 'ArrowLeft' ? -1 : 1)
})
document.addEventListener('click', () => {
  if (S.menu) {
    S.menu = null
    render()
  }
})
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') void checkNew()
  else {
    saveScroll()
    pauseVideos()
  }
})
window.addEventListener('pagehide', () => {
  saveScroll()
  flushKeptNow()
})
// "New posts" while the panel is visible: the clock ticks, checkNew decides (every 3 min at most).
setInterval(() => void checkNew(), 30_000)
// Times ("5m") move with the clock; and a pause of X ends.
setInterval(() => {
  if (document.visibilityState !== 'visible' || !S.auth?.connected || S.lightbox || S.menu) return
  for (const el of document.querySelectorAll('article.post .time')) {
    const key = el.closest('article.post')?.dataset.key
    const p = feed().posts.find((x) => x.key === key)
    if (p) el.textContent = L.ago(p.createdAt)
  }
  if (S.auth.pausedUntil && S.auth.pausedUntil < Date.now()) {
    S.auth.pausedUntil = null
    render()
  }
}, 60_000)

await loadKept()
await loadAuth()
render()
if (S.auth?.connected) {
  await loadFeed()
  if (openId()) {
    S.detail = { id: openId(), data: null, loading: true, error: null, loadingMore: false }
    void loadDetail(openId())
  }
  // An old list: look for newer posts now (the dot on Refresh), never replace it unasked.
  const f = feed()
  if (f.loadedAt && Date.now() - f.loadedAt > CHECK_MS) {
    f.checkedAt = 0
    void checkNew()
  }
}
