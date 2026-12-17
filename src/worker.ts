// The plugin's worker: the only part that talks to X (panel frames have no network). It keeps the
// two login cookies in Orca's secrets, the feeds in memory and (a short copy) in the plugin's
// storage, and answers the panel. It never polls on its own: the panel asks for a "new posts"
// check while it is visible, and the worker refuses checks closer than CHECK_MIN_MS.
import type { OrcaWorkerApi } from 'orca/worker'
import { USER_AGENT, endpoints } from './endpoints.ts'
import type { Call } from './endpoints.ts'
import { browserLogin, clearOldProfiles, findBrowser } from './login.ts'
import type { Browser, LoginOptions } from './login.ts'
import { focusedWorktree, openInOrca } from './notify.ts'
import { PIECE, createVideoCache, isVideoKey, isVideoUrl } from './video.ts'
import type { CacheOptions } from './video.ts'
import { parseTimeline, toMe } from './parse.ts'
import type { AuthStatus, Detail, Feed, Me, Post, Tab } from './protocol'
import { ALREADY_CODES, createClient, isCookieValue } from './xclient.ts'
import type { Cookies, XClient, XFail } from './xclient.ts'

const TOKEN_KEY = 'x.auth_token'
const CT0_KEY = 'x.ct0'
const ACCOUNT_KEY = 'account'
const STOPPED_KEY = 'stopped'
const FEED_KEY = (tab: Tab) => `feed.${tab}`

/** Log in with X waits this long for the person to log in in the browser. */
export const LOGIN_MS = 5 * 60_000
/** "New posts" checks: at most one per tab in this time, whatever the panel asks. */
export const CHECK_MIN_MS = 2 * 60_000
/** A refresh (pull, or the button) of the same tab: at most one in this time. */
export const REFRESH_MIN_MS = 20_000
/** Posts kept per tab: a sidebar feed, not an archive. Past this the list ends ("open X for more"). */
export const MAX_POSTS = 300
/** Posts per tab kept in the plugin's storage, so a panel switch or a restart starts where it was. */
export const STORED_POSTS = 60
/** Posts opened (their thread and replies) kept in memory, and for how long. */
const MAX_DETAILS = 20
const DETAIL_TTL_MS = 5 * 60_000
/** Pictures (data: URLs) kept in memory. */
const MAX_IMAGES = 200
/** An image bigger than this is asked again in the smaller size (the panel's answer cap is 1 MiB). */
const IMAGE_MAX_BYTES = 700_000
const IMAGE_HOST = /^https:\/\/pbs\.twimg\.com\/[A-Za-z0-9_\-./%]+(\?[A-Za-z0-9_=&\-.%]*)?$/
/** The worker's answers stay well under Orca's 1 MiB. */
const ANSWER_MAX_BYTES = 900_000
/** Replies kept per opened post ("Show more replies" stops there). */
const MAX_REPLIES = 300

const TABS: readonly Tab[] = ['foryou', 'following']
const isTab = (v: unknown): v is Tab => v === 'foryou' || v === 'following'
const isId = (v: unknown): v is string => typeof v === 'string' && /^\d{1,25}$/.test(v)
export { isCookieValue }

type Fail = Error & { code?: string }
function fail(code: string, message: string): Fail {
  return Object.assign(new Error(message), { code })
}

/** Orca checks answers as strict JSON: no `undefined` anywhere. */
export function jsonOnly<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T)
}

type FeedState = {
  posts: Post[]
  top: string | null
  bottom: string | null
  /** Where each loaded page ends in `posts`, with the cursor after it: a cut list keeps a right cursor. */
  pageEnds: { end: number; cursor: string }[]
  loadedAt: number
  pending: Post[]
  pendingTop: string | null
  checkedAt: number
  refreshedAt: number
  /** The list ended: MAX_POSTS reached, or X sent no further page. */
  ended: boolean
}

const emptyFeed = (): FeedState => ({ posts: [], top: null, bottom: null, pageEnds: [], loadedAt: 0, pending: [], pendingTop: null, checkedAt: 0, refreshedAt: 0, ended: false })

/** Keeps the first `max` posts; the cursor after them is the last page end that still fits. Exported for tests. */
export function cut(f: FeedState, max: number): void {
  if (f.posts.length <= max) return
  f.posts = f.posts.slice(0, max)
  const fits = f.pageEnds.filter((p) => p.end <= max)
  f.pageEnds = fits
  const last = fits[fits.length - 1]
  if (last && last.end === max) f.bottom = last.cursor
  else if (last) {
    // Cut inside a page: back to the end of the last whole page.
    f.posts = f.posts.slice(0, last.end)
    f.bottom = last.cursor
  } else {
    f.bottom = null
    f.ended = true
  }
}

let stopWorker: (() => Promise<void>) | null = null
/** Orca awaits it before the worker stops: the feeds still waiting are written first. */
export async function deactivate(): Promise<void> {
  const stop = stopWorker
  stopWorker = null
  await stop?.()
}

/** Tests: a fake browser and login, so no real browser starts. */
type LoginKit = { find: () => Promise<Browser | null>; login: (o: LoginOptions) => Promise<Cookies> }
const realLogin: LoginKit = { find: () => findBrowser(), login: browserLogin }
let loginKit: LoginKit = realLogin
export function useLogin(fake: LoginKit | null): void {
  loginKit = fake ?? realLogin
}

/** Tests: the video cache in a folder of their own, with a fake download. */
let videoOptions: CacheOptions = {}
export function useVideoCache(o: CacheOptions | null): void {
  videoOptions = o ?? {}
}

/** Tests: no pause between requests, no transaction id. */
let testing: { gapMs: number; transactionId: (m: string, p: string) => Promise<string | null> } | null = null
export function useTestClient(on: boolean): void {
  testing = on ? { gapMs: 0, transactionId: async () => null } : null
}

export default function activate(orca: OrcaWorkerApi): void {
  // A login profile left by an earlier worker (Orca stopped it mid-cleanup) is deleted.
  void clearOldProfiles().catch(() => undefined)
  // Videos: half-written files go, and the cache is brought under its cap.
  const videos = createVideoCache({ userAgent: USER_AGENT, ...videoOptions })
  void videos.clean().catch(() => undefined)
  // Videos not played for 12 hours go while Orca stays open too.
  const videoSweep = setInterval(() => void videos.evict().catch(() => 0), 3600_000)
  ;(videoSweep as { unref?: () => void }).unref?.()
  const serve = ((name: string, fn: (input: never) => unknown) =>
    orca.panels.handle(name as never, (async (input: never) => {
      try {
        return jsonOnly(await fn((input ?? {}) as never))
      } catch (error) {
        throw await panelError(error)
      }
    }) as never)) as (name: string, fn: (input: Record<string, unknown>) => unknown) => void

  /** Grows on connect and sign-out: an answer for the old account is not kept. */
  let epoch = 0
  /** Cookies being checked by Connect (not stored yet). */
  let candidate: Cookies | null = null
  let me: Me | null = null
  let meLoaded = false
  let stopped: string | null = null
  const feeds = new Map<Tab, FeedState>()
  const feedLoads = new Map<Tab, Promise<FeedState>>()
  const details = new Map<string, Detail & { bottom: string | null }>()
  const images = new Map<string, string>()
  const inFlight = new Map<string, Promise<unknown>>()
  /** Log in with X under way (one at most): its browser closes on cancel, sign-out and worker stop. */
  let login: { abort: AbortController; done: Promise<void>; browser: string } | null = null

  async function storedCookies(): Promise<Cookies | null> {
    try {
      const [authToken, ct0] = await Promise.all([orca.secrets.get(TOKEN_KEY), orca.secrets.get(CT0_KEY)])
      return authToken && ct0 ? { authToken, ct0 } : null
    } catch {
      return null
    }
  }

  const client: XClient = createClient({
    cookies: async () => candidate ?? (await storedCookies()),
    log: (m) => orca.log(m),
    ...(testing ?? {})
  })

  async function canStore(): Promise<boolean> {
    try {
      const { status } = await orca.host.call('secrets.protection')
      return status === 'os-keyring'
    } catch {
      return false
    }
  }

  async function loadAccount(): Promise<void> {
    if (meLoaded) return
    try {
      const [a, st] = await Promise.all([orca.storage.get(ACCOUNT_KEY), orca.storage.get(STOPPED_KEY)])
      me = toStoredMe(a)
      stopped = typeof st === 'string' && st ? st : null
    } catch {}
    meLoaded = true
  }

  async function status(): Promise<AuthStatus> {
    await loadAccount()
    const cookies = await storedCookies()
    return { connected: !!cookies && !!me, me: cookies ? me : null, canStore: await canStore(), stopped: cookies ? null : stopped, pausedUntil: client.pausedUntil(), login: login?.browser || null }
  }

  /** Signs out here (never on X): the cookies, the account and every kept post go. */
  async function forget(reason: string | null): Promise<void> {
    epoch++
    candidate = null
    me = null
    stopped = reason
    feeds.clear()
    feedLoads.clear()
    details.clear()
    images.clear()
    inFlight.clear()
    client.reset()
    try {
      await orca.secrets.delete(TOKEN_KEY)
      await orca.secrets.delete(CT0_KEY)
    } catch {}
    try {
      await orca.storage.delete(ACCOUNT_KEY)
      for (const tab of TABS) await orca.storage.delete(FEED_KEY(tab))
      if (reason) await orca.storage.set(STOPPED_KEY, reason)
      else await orca.storage.delete(STOPPED_KEY)
    } catch {}
  }

  /** X's refusal as the panel sees it; a refused session signs out and shows the set-up again. */
  async function panelError(error: unknown): Promise<Fail> {
    const e = error as XFail & { code?: string }
    if (e?.code && !e.kind) return e
    switch (e?.kind) {
      case 'stopped': {
        // Only for the session the request was for, and only once.
        if ((await storedCookies()) && !candidate) {
          orca.log('stopped: X refused the session')
          await forget(e.message)
          orca.panels.post('auth.changed', await status())
        }
        return fail('not_permitted', e.message)
      }
      case 'rate_limited':
        // The panel shows until when (its banner reads the status).
        orca.panels.post('auth.changed', await status())
        return fail('unavailable', e.message)
      case 'network':
        return fail('unavailable', e.message)
      default:
        return fail('action_failed', e?.message || 'Something went wrong.')
    }
  }

  /** Two asks for the same thing share one request. */
  function once<T>(name: string, load: () => Promise<T>): Promise<T> {
    const key = `${epoch}|${name}`
    const running = inFlight.get(key)
    if (running) return running as Promise<T>
    const p = load().finally(() => inFlight.delete(key))
    inFlight.set(key, p)
    return p
  }

  // ---------- feeds ----------

  async function feedState(tab: Tab): Promise<FeedState> {
    const kept = feeds.get(tab)
    if (kept) return kept
    let loading = feedLoads.get(tab)
    if (!loading) {
      const started = epoch
      loading = (async () => {
        const f = emptyFeed()
        try {
          const v = (await orca.storage.get(FEED_KEY(tab))) as Record<string, unknown> | null
          if (v && me && v.account === me.id && Array.isArray(v.posts)) {
            f.posts = v.posts as Post[]
            f.top = typeof v.top === 'string' ? v.top : null
            f.bottom = typeof v.bottom === 'string' ? v.bottom : null
            f.pageEnds = Array.isArray(v.pageEnds) ? (v.pageEnds as FeedState['pageEnds']) : []
            f.loadedAt = typeof v.loadedAt === 'number' ? v.loadedAt : 0
            f.ended = v.ended === true
          }
        } catch {}
        if (started === epoch && !feeds.has(tab)) feeds.set(tab, f)
        return feeds.get(tab) ?? f
      })().finally(() => feedLoads.delete(tab))
      feedLoads.set(tab, loading)
    }
    return loading
  }

  const saveTimers = new Map<Tab, { timer: ReturnType<typeof setTimeout>; epoch: number }>()
  /** The first posts of a tab, in storage, a moment after the last change. */
  function save(tab: Tab): void {
    clearTimeout(saveTimers.get(tab)?.timer)
    const started = epoch
    const timer = setTimeout(() => void writeFeed(tab, started), 1500)
    ;(timer as { unref?: () => void }).unref?.()
    saveTimers.set(tab, { timer, epoch: started })
  }
  function writeFeed(tab: Tab, started: number): Promise<void> {
    saveTimers.delete(tab)
    const f = feeds.get(tab)
    if (!f || !me || started !== epoch) return Promise.resolve()
    const copy: FeedState = { ...f }
    // At least to the first page end: a copy with no cursor would end the list after a restart.
    cut(copy, Math.max(STORED_POSTS, f.pageEnds[0]?.end ?? 0))
    return Promise.resolve(orca.storage.set(FEED_KEY(tab), jsonOnly({ account: me.id, posts: copy.posts, top: copy.top, bottom: copy.bottom, pageEnds: copy.pageEnds, loadedAt: copy.loadedAt, ended: copy.ended }) as never)).then(
      () => undefined,
      (e: Error) => orca.log(`feed not kept: ${e?.message ?? e}`)
    )
  }

  function feedOut(tab: Tab, f: FeedState): Feed {
    let posts = f.posts
    // Answers stay under Orca's cap even with very long posts.
    while (posts.length > 20 && Buffer.byteLength(JSON.stringify(posts)) > ANSWER_MAX_BYTES) posts = posts.slice(0, Math.floor(posts.length * 0.8))
    return { tab, posts, hasMore: !!f.bottom && !f.ended && posts.length === f.posts.length, newCount: f.pending.length, loadedAt: f.loadedAt }
  }

  async function firstPage(tab: Tab): Promise<FeedState> {
    return once('first|' + tab, async () => {
      const started = epoch
      const t = parseTimeline(await client.call(endpoints.home(tab)))
      const f = await feedState(tab)
      if (started !== epoch) return f
      f.posts = t.posts
      f.top = t.top
      f.bottom = t.bottom
      f.pageEnds = t.bottom ? [{ end: t.posts.length, cursor: t.bottom }] : []
      f.loadedAt = Date.now()
      f.refreshedAt = Date.now()
      f.pending = []
      f.pendingTop = null
      f.checkedAt = Date.now()
      f.ended = !t.bottom
      cut(f, MAX_POSTS)
      save(tab)
      return f
    })
  }

  serve('feed.get', async (input) => {
    if (!isTab(input.tab)) throw fail('invalid_params', 'Unknown tab.')
    await loadAccount()
    const f = await feedState(input.tab)
    const fresh = input.fresh === true && Date.now() - f.refreshedAt > REFRESH_MIN_MS
    if (fresh || !f.posts.length) return feedOut(input.tab, await firstPage(input.tab))
    return feedOut(input.tab, f)
  })

  serve('feed.more', async (input) => {
    const tab = input.tab
    if (!isTab(tab)) throw fail('invalid_params', 'Unknown tab.')
    const f = await feedState(tab)
    if (!f.bottom || f.ended) return { posts: [], hasMore: false }
    return once('more|' + tab + '|' + f.bottom, async () => {
      const started = epoch
      const cursor = f.bottom!
      const t = parseTimeline(await client.call(endpoints.home(tab, cursor)))
      if (started !== epoch || f.bottom !== cursor) return { posts: [], hasMore: !!f.bottom && !f.ended }
      const seen = new Set(f.posts.map((p) => p.key))
      const added = t.posts.filter((p) => !seen.has(p.key))
      f.posts = f.posts.concat(added)
      // No next cursor, the same cursor back, or an empty page: the end.
      f.ended = !t.bottom || t.bottom === cursor || (!added.length && !t.posts.length)
      f.bottom = t.bottom
      if (t.bottom) f.pageEnds.push({ end: f.posts.length, cursor: t.bottom })
      if (f.posts.length >= MAX_POSTS) {
        cut(f, MAX_POSTS)
        f.ended = true
      }
      save(tab)
      return { posts: added.filter((p) => f.posts.includes(p)), hasMore: !!f.bottom && !f.ended }
    })
  })

  serve('feed.check', async (input) => {
    const tab = input.tab
    if (!isTab(tab)) throw fail('invalid_params', 'Unknown tab.')
    const f = await feedState(tab)
    if (!f.posts.length || Date.now() - f.checkedAt < CHECK_MIN_MS || client.pausedUntil()) return { newCount: f.pending.length }
    return once('check|' + tab, async () => {
      const started = epoch
      f.checkedAt = Date.now()
      // From the top cursor: only what is newer. Without one, the first page.
      const t = parseTimeline(await client.call(endpoints.home(tab, f.pendingTop ?? f.top ?? undefined)))
      if (started !== epoch) return { newCount: 0 }
      const seen = new Set([...f.posts, ...f.pending].map((p) => p.key))
      const fresh = t.posts.filter((p) => !seen.has(p.key))
      f.pending = fresh.concat(f.pending).slice(0, 100)
      if (t.top) f.pendingTop = t.top
      return { newCount: f.pending.length }
    })
  })

  serve('feed.showNew', async (input) => {
    const tab = input.tab
    if (!isTab(tab)) throw fail('invalid_params', 'Unknown tab.')
    const f = await feedState(tab)
    if (!f.pending.length) return feedOut(tab, f)
    const before = f.posts.length
    const keys = new Set(f.pending.map((p) => p.key))
    f.posts = f.pending.concat(f.posts.filter((p) => !keys.has(p.key)))
    // Page ends move by what really came on top (a new post that was further down moved up).
    const n = f.posts.length - before
    f.pageEnds = f.pageEnds.map((p) => ({ ...p, end: p.end + n }))
    if (f.pendingTop) f.top = f.pendingTop
    f.pending = []
    f.pendingTop = null
    cut(f, MAX_POSTS)
    save(tab)
    return feedOut(tab, f)
  })

  // ---------- one post ----------

  function rememberDetail(id: string, d: Detail & { bottom: string | null }): void {
    details.delete(id)
    details.set(id, d)
    while (details.size > MAX_DETAILS) details.delete(details.keys().next().value as string)
  }

  const detailOut = (d: Detail & { bottom: string | null }): Detail => ({ post: d.post, ancestors: d.ancestors, replies: d.replies, hasMore: d.hasMore, loadedAt: d.loadedAt })

  serve('post.detail', async (input) => {
    const id = input.id
    if (!isId(id)) throw fail('invalid_params', 'Unknown post.')
    const kept = details.get(id)
    if (kept && input.fresh !== true && Date.now() - kept.loadedAt < DETAIL_TTL_MS) return detailOut(kept)
    return once('detail|' + id, async () => {
      const started = epoch
      const t = parseTimeline(await client.call(endpoints.detail(id)), id)
      if (t.focal < 0) throw fail('action_failed', 'This post is unavailable (deleted, or from a protected account).')
      const d = { post: t.posts[t.focal], ancestors: t.posts.slice(0, t.focal), replies: t.posts.slice(t.focal + 1), hasMore: !!t.bottom, bottom: t.bottom, loadedAt: Date.now() }
      if (started === epoch) rememberDetail(id, d)
      return detailOut(d)
    })
  })

  serve('post.moreReplies', async (input) => {
    const id = input.id
    if (!isId(id)) throw fail('invalid_params', 'Unknown post.')
    const d = details.get(id)
    if (!d?.bottom) return { replies: [], hasMore: false }
    const cursor = d.bottom
    return once('replies|' + id + '|' + cursor, async () => {
      const t = parseTimeline(await client.call(endpoints.detail(id, cursor)), id)
      // Refreshed (a new copy) or moved on meanwhile: this page belongs to nothing shown.
      if (details.get(id) !== d || d.bottom !== cursor) return { replies: [], hasMore: d.hasMore }
      const seen = new Set([d.post, ...d.ancestors, ...d.replies].map((p) => p.key))
      const added = t.posts.filter((p) => !seen.has(p.key) && p.id !== id)
      d.replies = d.replies.concat(added)
      d.bottom = t.bottom && t.bottom !== cursor && d.replies.length < MAX_REPLIES ? t.bottom : null
      d.hasMore = !!d.bottom
      return { replies: added, hasMore: d.hasMore }
    })
  })

  /** Every kept copy of a post (feeds, new posts, opened posts, quotes), changed by `fn`. */
  function eachCopy(id: string, fn: (p: Post) => void): void {
    const visit = (p: Post) => {
      if (p.id === id) fn(p)
      if (p.quoted?.id === id) fn(p.quoted)
    }
    for (const [tab, f] of feeds) {
      let hit = false
      for (const p of [...f.posts, ...f.pending]) {
        if (p.id === id || p.quoted?.id === id) hit = true
        visit(p)
      }
      if (hit) save(tab)
    }
    for (const d of details.values()) for (const p of [d.post, ...d.ancestors, ...d.replies]) visit(p)
  }

  type Toggle = { field: 'liked' | 'reposted' | 'bookmarked'; count: 'likeCount' | 'repostCount' | 'bookmarkCount'; on: (id: string) => Call; off: (id: string) => Call }
  const toggles: Record<string, Toggle> = {
    'post.like': { field: 'liked', count: 'likeCount', on: endpoints.like, off: endpoints.unlike },
    'post.repost': { field: 'reposted', count: 'repostCount', on: endpoints.repost, off: endpoints.unrepost },
    'post.bookmark': { field: 'bookmarked', count: 'bookmarkCount', on: endpoints.bookmark, off: endpoints.unbookmark }
  }
  for (const [name, t] of Object.entries(toggles)) {
    serve(name, async (input) => {
      const id = input.id
      if (!isId(id) || typeof input.on !== 'boolean') throw fail('invalid_params', 'Unknown post.')
      const on = input.on
      try {
        await client.call((on ? t.on : t.off)(id))
      } catch (error) {
        // Already as asked (another device did it): not an error for the person.
        const e = error as XFail
        if (!(e?.kind === 'failed' && e.xcode !== undefined && ALREADY_CODES.has(e.xcode)) && !(e?.kind === 'failed' && /already|not found in list/i.test(e.message) && t.field === 'bookmarked')) throw error
      }
      eachCopy(id, (p) => {
        if (p[t.field] !== on) p[t.count] = Math.max(0, p[t.count] + (on ? 1 : -1))
        p[t.field] = on
      })
      return { ok: true as const }
    })
  }

  // ---------- pictures ----------

  let fetching = 0
  const waiting: (() => void)[] = []
  async function slot<T>(fn: () => Promise<T>): Promise<T> {
    // A few pictures at a time: they come from X's picture server, not its API.
    while (fetching >= 4) await new Promise<void>((r) => waiting.push(r))
    fetching++
    try {
      return await fn()
    } finally {
      fetching--
      waiting.shift()?.()
    }
  }

  async function fetchImage(url: string): Promise<{ bytes: Uint8Array; type: string }> {
    let response: Response
    try {
      response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(20_000), headers: { accept: 'image/*' } })
    } catch {
      throw fail('unavailable', 'The picture did not load.')
    }
    const type = (response.headers.get('content-type') ?? '').split(';')[0].trim()
    if (!response.ok || !type.startsWith('image/')) throw fail('action_failed', `The picture did not load (${response.status}).`)
    const bytes = new Uint8Array(await response.arrayBuffer())
    return { bytes, type }
  }

  serve('media.get', async (input) => {
    const url = input.url
    if (typeof url !== 'string' || !IMAGE_HOST.test(url)) throw fail('invalid_params', 'Not an X picture.')
    const kept = images.get(url)
    if (kept) return { dataUrl: kept }
    return once('img|' + url, () =>
      slot(async () => {
        let got = await fetchImage(url)
        if (got.bytes.length > IMAGE_MAX_BYTES && /name=(medium|large|orig)/.test(url)) got = await fetchImage(url.replace(/name=(medium|large|orig)/, 'name=small'))
        if (got.bytes.length > IMAGE_MAX_BYTES) throw fail('too_large', 'The picture is too big to show here.')
        const dataUrl = `data:${got.type};base64,${Buffer.from(got.bytes).toString('base64')}`
        images.set(url, dataUrl)
        while (images.size > MAX_IMAGES) images.delete(images.keys().next().value as string)
        return { dataUrl }
      })
    )
  })

  // ---------- the account ----------

  serve('auth.status', () => status())

  /** Asks X who these cookies are, before they are kept. A newer ask (epoch) makes this one stale. */
  async function verify(cookies: Cookies): Promise<{ who: Me | null; started: number }> {
    const started = ++epoch
    candidate = cookies
    client.reset()
    try {
      return { who: toMe(await client.call(endpoints.whoami())), started }
    } finally {
      if (started === epoch) candidate = null
    }
  }

  /** Keeps checked cookies in Orca's secrets and the account in storage: the paste form and the login both end here. */
  async function keepCookies(cookies: Cookies, checked: { who: Me | null; started: number }): Promise<AuthStatus> {
    if (checked.started !== epoch) throw fail('action_failed', 'Connect was replaced by another one.')
    if (!checked.who) throw fail('action_failed', 'X answered, but without the account. Try again in a minute.')
    await forget(null)
    const mine = epoch
    await orca.secrets.set(TOKEN_KEY, cookies.authToken)
    await orca.secrets.set(CT0_KEY, cookies.ct0)
    // Signed out or connected again while they were written: these are not kept.
    if (mine !== epoch) {
      const kept = await storedCookies()
      if (!me && kept?.authToken === cookies.authToken && kept.ct0 === cookies.ct0) {
        await orca.secrets.delete(TOKEN_KEY).catch(() => undefined)
        await orca.secrets.delete(CT0_KEY).catch(() => undefined)
      }
      throw fail('cancelled', 'Connect was replaced by another one.')
    }
    me = checked.who
    meLoaded = true
    await orca.storage.set(ACCOUNT_KEY, checked.who as never)
    const result = await status()
    orca.panels.post('auth.changed', result)
    return result
  }

  serve('auth.connect', async (input) => {
    const authToken = typeof input.authToken === 'string' ? input.authToken.trim() : ''
    const ct0 = typeof input.ct0 === 'string' ? input.ct0.trim() : ''
    if (!authToken || !ct0) throw fail('invalid_params', 'Paste both cookies: auth_token and ct0.')
    if (!isCookieValue(authToken) || !isCookieValue(ct0)) throw fail('invalid_params', 'That does not look like a cookie value: copy only the Value column, without spaces or quotes.')
    if (!(await canStore())) throw fail('not_permitted', 'Orca cannot keep secrets on this computer (no system keychain), so the cookies cannot be stored safely.')
    // Pasted cookies win over a browser login under way: its browser closes.
    login?.abort.abort()
    let checked: { who: Me | null; started: number }
    try {
      checked = await verify({ authToken, ct0 })
    } catch (error) {
      const e = error as XFail
      if (e?.kind === 'stopped') throw fail('not_permitted', 'X did not accept these cookies. Copy them again from x.com while signed in (both from the same browser).')
      throw error
    }
    const result = await keepCookies({ authToken, ct0 }, checked)
    orca.log('connected')
    return result
  })

  /**
   * Log in with X: a Chromium browser opens on X's login page (src/login.ts); the answer comes at
   * once with the browser's name ('' when cancelled before it opened), the end as login.state.
   */
  serve('auth.login', async () => {
    if (!(await canStore())) throw fail('not_permitted', 'Orca cannot keep secrets on this computer (no system keychain), so the cookies cannot be stored safely.')
    if ((await status()).connected) throw fail('conflict', 'X is already connected. Sign out first to log in as someone else.')
    if (login) throw fail('conflict', 'A login is already open. Finish it in the browser or cancel it first.')
    // The place is taken before any wait, so a second request from another panel is refused.
    const abort = new AbortController()
    const slot = { abort, done: Promise.resolve(), browser: '' }
    login = slot
    const free = () => {
      if (login === slot) login = null
    }
    let browser: Browser | null
    try {
      browser = await loginKit.find()
    } catch (error) {
      free()
      throw error
    }
    if (!browser || abort.signal.aborted) {
      free()
      if (!browser) throw fail('not_found', 'No Chrome, Brave, Edge, Chromium or Arc was found, so the login cannot open. Paste the two cookies instead (below).')
      // Cancelled before a browser opened: not an error; browser '' says nothing waits.
      orca.panels.post('login.state', { state: 'cancelled' })
      return { browser: '' }
    }
    const found = browser
    slot.browser = found.name
    // Every open panel shows the login under way (a panel opened later reads it from auth.status).
    orca.panels.post('auth.changed', await status())
    let last: { who: Me | null; started: number } | null = null
    /** One "who am I" with the browser's cookies: true they work; false not (yet), so the login waits. */
    const check = async (cookies: Cookies): Promise<boolean> => {
      try {
        last = await verify(cookies)
        return !!last.who
      } catch (error) {
        if (abort.signal.aborted) throw fail('cancelled', 'The login was cancelled.')
        const e = error as XFail
        // Locked or suspended: no later cookie changes that.
        if (e?.kind === 'stopped' && (e.xcode === 326 || e.xcode === 64)) throw fail('not_permitted', e.message)
        // Not logged in all the way yet, or a network hiccup: look again.
        if (e?.kind === 'stopped' || e?.kind === 'network') return false
        throw fail(e?.kind === 'rate_limited' ? 'unavailable' : 'action_failed', e?.message || 'X did not answer as expected.')
      }
    }
    slot.done = (async () => {
      try {
        const cookies = await loginKit.login({ browser: found, timeoutMs: LOGIN_MS, signal: abort.signal, check })
        if (abort.signal.aborted || !last) throw fail('cancelled', 'The login was cancelled.')
        await keepCookies(cookies, last)
        orca.panels.post('login.state', { state: 'done' })
        orca.log('connected (browser login)')
      } catch (error) {
        const e = error as Fail
        // A cancel during the check fails that call: it is still a cancel, not an error.
        const cancelled = e?.code === 'cancelled' || abort.signal.aborted
        const text = e?.code === 'timeout' ? `${e.message} (5 minutes). Try again.` : e?.message || 'The login failed.'
        orca.panels.post('login.state', cancelled ? { state: 'cancelled' } : { state: 'failed', error: text })
        orca.log(`browser login ended: ${e?.code ?? 'error'}`)
      } finally {
        free()
      }
    })()
    return { browser: found.name }
  })

  serve('auth.cancelLogin', async () => {
    const open = !!login
    login?.abort.abort()
    // closing: its browser is being closed; login.state says when it is done.
    return { ok: true as const, closing: open }
  })

  serve('auth.signout', async () => {
    login?.abort.abort()
    await forget(null)
    orca.log('signed out')
    const result = await status()
    orca.panels.post('auth.changed', result)
    return result
  })

  // ---------- videos and GIFs (src/video.ts) ----------

  serve('video.fetch', async (input) => {
    const { key, url } = input
    if (!isVideoKey(key) || !isVideoUrl(url)) throw fail('invalid_params', 'Not an X video.')
    // Progress at most every 150 ms per ask (each panel draws its own ring).
    let last = 0
    const got = await videos.get(key, url, (loaded, total) => {
      const now = Date.now()
      if (now - last < 150 && loaded !== total) return
      last = now
      orca.panels.post('video.progress', { key, loaded, total })
    })
    return { name: got.name, size: got.size, pieces: Math.ceil(got.size / PIECE), type: 'video/mp4' as const }
  })

  serve('video.piece', async (input) => {
    const index = input.index
    if (typeof input.name !== 'string' || typeof index !== 'number') throw fail('invalid_params', 'Unknown video.')
    const { data } = await videos.piece(input.name, index)
    return { data }
  })

  serve('link.orca', async (input) => {
    if (typeof input.url !== 'string') throw fail('invalid_params', 'Not a web address.')
    try {
      await openInOrca(input.url, undefined, await focusedWorktree(() => orca.host.call('workspace.readContext')))
    } catch (error) {
      throw fail('unavailable', (error as Error).message)
    }
    return { ok: true as const }
  })

  stopWorker = async () => {
    clearInterval(videoSweep)
    // The login's browser is closed and its temporary profile deleted before the worker goes
    // (browserLogin's cleanup takes at most about 7 s).
    const open = login
    if (open) {
      open.abort.abort()
      await Promise.race([open.done, new Promise((r) => setTimeout(r, 12_000))])
    }
    // Changes still waiting are written now: the worker is about to stop.
    const writes: Promise<void>[] = []
    for (const [tab, { timer, epoch: started }] of [...saveTimers]) {
      clearTimeout(timer)
      writes.push(writeFeed(tab, started))
    }
    await Promise.all(writes)
  }
}

function toStoredMe(v: unknown): Me | null {
  if (!v || typeof v !== 'object') return null
  const o = v as Record<string, unknown>
  if (typeof o.id !== 'string' || typeof o.handle !== 'string') return null
  return { id: o.id, handle: o.handle, name: typeof o.name === 'string' ? o.name : o.handle, avatar: typeof o.avatar === 'string' ? o.avatar : null }
}
