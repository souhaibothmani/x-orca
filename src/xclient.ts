// The one door to X's web API. It sends what x.com itself sends (the web app's bearer, the
// login cookies, the CSRF token, the transaction id), one request at a time with a pause between
// them, and turns X's refusals into clear errors:
//   401, 403            the cookies no longer work (or the account is locked): stop, ask again
//   429, error 88       slow down: no request at all until X's reset time
//   404 on GraphQL      a stale transaction id or query id: one new transaction id, then fail
import { ClientTransaction, fetchXDocument } from 'x-client-transaction-id'
import { USER_AGENT, WEB_BEARER } from './endpoints.ts'
import type { Call } from './endpoints.ts'

export type Cookies = { authToken: string; ct0: string }

/** A cookie value as X sets it: no spaces, quotes or separators (they would break the header). */
export const isCookieValue = (v: string) => /^[A-Za-z0-9%_\-.]{16,512}$/.test(v)

/** `kind`: why it failed, for the worker. `message` is for the person (English, short). */
export type XFail = Error & {
  kind: 'stopped' | 'rate_limited' | 'changed' | 'failed' | 'network'
  status?: number
  /** X's own error code (in the JSON body), when it sent one. */
  xcode?: number
  /** rate_limited: when X allows requests again (epoch ms). */
  until?: number
}

export function xfail(kind: XFail['kind'], message: string, extra: Partial<XFail> = {}): XFail {
  return Object.assign(new Error(message), { kind }, extra) as XFail
}

/** X codes that mean the session itself is gone or blocked, whatever the HTTP status. */
const STOP_CODES = new Set([32, 64, 89, 135, 215, 326, 353])
/** Not an error for the person: the post is already as asked (liked, reposted, bookmarked). */
export const ALREADY_CODES = new Set([139, 327, 405])

export type ClientOptions = {
  cookies: () => Promise<Cookies | null>
  log: (message: string) => void
  /** Minimum pause between two requests to X (ms). */
  gapMs?: number
  /** Makes the transaction id; null leaves the header out. Default: X's own algorithm. */
  transactionId?: (method: string, path: string) => Promise<string | null>
  now?: () => number
}

/** How long a transaction key (read from x.com's app page) is used before it is read again. */
const TRANSACTION_TTL_MS = 60 * 60_000
/** After a failed read of the app page, how long to go without the header before trying again. */
const TRANSACTION_RETRY_MS = 10 * 60_000
/** Reading x.com's app page for the transaction key: given up after this. */
const TRANSACTION_TIMEOUT_MS = 15_000
/** No limit header on a 429: wait this long. */
const DEFAULT_PAUSE_MS = 15 * 60_000

/** The default transaction id maker: x.com's app page is read once an hour, not per request. */
export function transactionMaker(log: (m: string) => void, now: () => number = Date.now) {
  let maker: { tx: ClientTransaction; at: number } | null = null
  let failedAt = 0
  let loading: Promise<void> | null = null
  const fn = async (method: string, path: string): Promise<string | null> => {
    if ((!maker || now() - maker.at > TRANSACTION_TTL_MS) && now() - failedAt > TRANSACTION_RETRY_MS) {
      loading ??= (async () => {
        try {
          // The library's own fetches have no time limit: the whole queue would wait on them.
          let timer: ReturnType<typeof setTimeout> | undefined
          const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error('x.com did not answer in 15 s')), TRANSACTION_TIMEOUT_MS)))
          try {
            const tx = await Promise.race([(async () => ClientTransaction.create(await fetchXDocument()))(), late])
            maker = { tx, at: now() }
          } finally {
            clearTimeout(timer)
          }
        } catch (e) {
          failedAt = now()
          log(`transaction id: ${(e as Error)?.name ?? 'Error'}: ${(e as Error)?.message ?? ''}`)
        }
      })().finally(() => (loading = null))
      await loading
    }
    if (!maker) return null
    try {
      return await maker.tx.generateTransactionId(method, path)
    } catch {
      return null
    }
  }
  /** Drop the key: the next request reads x.com's app page again. */
  fn.reset = () => {
    maker = null
    failedAt = 0
  }
  return fn
}

export type XClient = {
  call<T = unknown>(c: Call): Promise<T>
  /** X asked to slow down until then (epoch ms), else null. */
  pausedUntil(): number | null
  /** New cookies: a pause of the old session does not hold the new one back. */
  reset(): void
}

export function createClient(opts: ClientOptions): XClient {
  const now = opts.now ?? Date.now
  const gap = opts.gapMs ?? 1500
  const tx = opts.transactionId ?? transactionMaker(opts.log, now)
  let queue: Promise<unknown> = Promise.resolve()
  let lastEnd = 0
  let paused = 0

  const clock = (ms: number) => new Date(ms).toTimeString().slice(0, 5)

  function slowDown(response: Response | null): XFail {
    const reset = Number(response?.headers.get('x-rate-limit-reset') ?? 0)
    // X gives the reset in seconds since 1970; a value in the past or absurd far off falls back.
    const until = reset * 1000 > now() && reset * 1000 < now() + 24 * 3600_000 ? reset * 1000 : now() + DEFAULT_PAUSE_MS
    paused = Math.max(paused, until)
    return xfail('rate_limited', `X asks to slow down. The plugin waits until ${clock(paused)}.`, { status: 429, until: paused })
  }

  async function once(c: Call, cookies: Cookies, retried: boolean): Promise<unknown> {
    const url = new URL(c.url)
    if (c.params) for (const [k, v] of Object.entries(c.params)) url.searchParams.set(k, v)
    const headers: Record<string, string> = {
      authorization: `Bearer ${WEB_BEARER}`,
      cookie: `auth_token=${cookies.authToken}; ct0=${cookies.ct0}`,
      'x-csrf-token': cookies.ct0,
      'x-twitter-auth-type': 'OAuth2Session',
      'x-twitter-active-user': 'yes',
      'x-twitter-client-language': 'en',
      'user-agent': USER_AGENT,
      accept: '*/*',
      origin: 'https://x.com',
      referer: 'https://x.com/home'
    }
    if (c.method === 'POST') headers['content-type'] = 'application/json'
    const id = await tx(c.method, url.pathname)
    if (id) headers['x-client-transaction-id'] = id
    let response: Response
    try {
      response = await fetch(url, { method: c.method, headers, body: c.method === 'POST' ? JSON.stringify(c.body ?? {}) : undefined, redirect: 'manual', signal: AbortSignal.timeout(25_000) })
    } catch (e) {
      opts.log(`network (${c.op}): ${(e as Error)?.name ?? 'Error'}: ${(e as Error)?.message ?? ''}`)
      throw xfail('network', (e as Error)?.name === 'TimeoutError' ? 'X did not answer in time.' : 'X cannot be reached. Check the connection.')
    }
    const text = await response.text().catch(() => '')
    let body: Record<string, unknown> | null = null
    try {
      body = text ? (JSON.parse(text) as Record<string, unknown>) : null
    } catch {}
    const errors = Array.isArray(body?.errors) ? (body!.errors as { code?: unknown; message?: unknown }[]) : []
    const codes = errors.map((e) => Number(e?.code)).filter((n) => Number.isFinite(n))
    const xmessage = errors.map((e) => (typeof e?.message === 'string' ? e.message : '')).find(Boolean) ?? ''
    // Only the operation and the status in the log: never the cookies, never the text.
    if (!response.ok) opts.log(`${c.op} -> ${response.status}${codes.length ? ` (code ${codes.join(',')})` : ''}`)

    if (response.status === 429 || codes.includes(88)) throw slowDown(response)
    if (codes.some((n) => ALREADY_CODES.has(n))) throw xfail('failed', xmessage || 'Already done.', { status: response.status, xcode: codes.find((n) => ALREADY_CODES.has(n)) })
    if (response.status === 401 || codes.some((n) => STOP_CODES.has(n)))
      throw xfail('stopped', codes.includes(326) || codes.includes(64) ? 'X says the account is locked or suspended. Open x.com in your browser to see why.' : 'X no longer accepts these cookies (signed out, or they expired). Copy new ones from x.com.', { status: response.status, xcode: codes[0] })
    // A like or bookmark X refuses for that post alone (a blocked or protected author) is no reason to sign out.
    if (response.status === 403 && c.action && codes.length) throw xfail('failed', `X refused it${xmessage ? `: ${xmessage.slice(0, 160)}` : ' (403)'}.`, { status: 403, xcode: codes[0] })
    if (response.status === 403) throw xfail('stopped', `X refused the session (403${codes.length ? `, code ${codes[0]}` : ''}). Copy new cookies from x.com.`, { status: 403, xcode: codes[0] })
    if (response.status >= 300 && response.status < 400) throw xfail('stopped', 'X sent the plugin to its sign-in page: the cookies no longer work. Copy new ones from x.com.', { status: response.status })
    if (response.status === 404 && /\/graphql\//.test(c.url)) {
      // A stale transaction key gives 404 too: one more try with a new one.
      if (!retried && 'reset' in tx && typeof tx.reset === 'function') {
        tx.reset()
        return once(c, cookies, true)
      }
      throw xfail('changed', `X no longer knows "${c.op}": it changed its site. The plugin needs an update (README: "When X changes its site").`, { status: 404 })
    }
    if (response.status === 400 && /\/graphql\//.test(c.url) && /feature|variable|query/i.test(xmessage))
      throw xfail('changed', `X refused "${c.op}" (${xmessage.slice(0, 120)}): it changed its site. The plugin needs an update (README: "When X changes its site").`, { status: 400 })
    if (!response.ok) throw xfail('failed', `X answered ${response.status}${xmessage ? `: ${xmessage.slice(0, 160)}` : ''}.`, { status: response.status, xcode: codes[0] })
    if (body === null) throw xfail('failed', 'X answered with something the plugin cannot read.')
    // GraphQL errors with no data at all: the call did nothing.
    const data = body.data
    if (errors.length && (data === undefined || data === null || (typeof data === 'object' && !Object.keys(data as object).length)))
      throw xfail('failed', xmessage ? `X: ${xmessage.slice(0, 200)}` : 'X refused the request.', { xcode: codes[0] })
    return body
  }

  async function run(c: Call): Promise<unknown> {
    if (paused > now()) throw xfail('rate_limited', `X asks to slow down. The plugin waits until ${clock(paused)}.`, { until: paused })
    const cookies = await opts.cookies()
    if (!cookies) throw xfail('stopped', 'Connect your X account first.')
    const wait = lastEnd + gap - now()
    if (wait > 0) await new Promise((r) => setTimeout(r, wait))
    try {
      return await once(c, cookies, false)
    } finally {
      lastEnd = now()
    }
  }

  return {
    call<T>(c: Call): Promise<T> {
      // One at a time: each call waits for the one before (its failure included).
      const p = queue.then(() => run(c))
      queue = p.catch(() => undefined)
      return p as Promise<T>
    },
    pausedUntil: () => (paused > now() ? paused : null),
    reset: () => {
      paused = 0
    }
  }
}
