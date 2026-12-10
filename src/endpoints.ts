// Every X address the plugin calls, in one place. X's web app talks to GraphQL endpoints whose
// address holds a "query id" (`/i/api/graphql/<queryId>/<Operation>`) and a list of feature
// flags; X changes both now and then, and then the old ones answer 404 or 400.
//
// The query ids and flags come from rettiwt-api's request builders (bundled into dist/): a
// maintained library that follows X's changes, so most fixes are "update rettiwt-api, rebuild".
// When X is faster than the library, OVERRIDES below replaces a query id (or flags) by hand.
// See the README, "When X changes its site".
import { TweetRequests } from 'rettiwt-api/dist/requests/Tweet.js'
import { UserRequests } from 'rettiwt-api/dist/requests/User.js'
import type { Tab } from './protocol'

/** One HTTP call to X, ready to send. `params` go in the query string, `body` as JSON. */
export type Call = {
  /** The GraphQL operation (`HomeTimeline`) or a short name for REST calls; for logs and errors. */
  op: string
  method: 'GET' | 'POST'
  url: string
  params?: Record<string, string>
  body?: unknown
  /** A like, repost or bookmark: X refusing it alone does not end the session. */
  action?: boolean
}

/** Posts asked for per page: what x.com itself asks for. */
export const PAGE_SIZE = 20

/**
 * Hand-made fixes, by operation name. Example, when X moved HomeTimeline to a new query id that
 * rettiwt-api does not know yet (find it in x.com's dev tools, Network tab, filter "graphql"):
 *
 *   HomeTimeline: { queryId: 'AbCdEf123456' },
 *
 * `features` entries are merged over the library's flags. Empty when the library is current.
 */
export const OVERRIDES: Record<string, { queryId?: string; features?: Record<string, boolean> }> = {}

/** The public bearer token of X's own web app (the same for every visitor; not a secret). */
export const WEB_BEARER =
  'AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA'

/** A common desktop browser: Node's own "node" user agent would stand out. */
export const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36'

type AxiosLike = { method?: string; url?: string; params?: Record<string, unknown>; data?: unknown }

const GRAPHQL = /^(https:\/\/x\.com\/i\/api\/graphql\/)([^/]+)\/([A-Za-z]+)$/

/** A string as GraphQL wants it: objects as JSON, nothing for undefined. */
function str(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined
  return typeof v === 'string' ? v : JSON.stringify(v)
}

/** Applies OVERRIDES to a flags value (an object, or JSON text of one). */
function withFeatures(value: unknown, extra: Record<string, boolean> | undefined): unknown {
  if (!extra) return value
  const parsed = typeof value === 'string' ? (JSON.parse(value) as Record<string, unknown>) : ((value ?? {}) as Record<string, unknown>)
  const merged = { ...parsed, ...extra }
  return typeof value === 'string' ? JSON.stringify(merged) : merged
}

/** A library request config as a Call, with OVERRIDES applied. Exported for tests. */
export function toCall(config: AxiosLike): Call {
  const method = (config.method ?? 'get').toUpperCase() === 'POST' ? 'POST' : 'GET'
  let url = config.url ?? ''
  const m = GRAPHQL.exec(url)
  const op = m ? m[3] : url.replace(/^https:\/\/x\.com\/i\/api\//, '')
  const fix = m ? OVERRIDES[m[3]] : undefined
  if (m && fix?.queryId) url = `${m[1]}${fix.queryId}/${m[3]}`
  const call: Call = { op, method, url }
  if (config.params) {
    const params: Record<string, string> = {}
    for (const [k, v] of Object.entries(config.params)) {
      const s = str(k === 'features' ? withFeatures(v, fix?.features) : v)
      if (s !== undefined) params[k] = s
    }
    call.params = params
  }
  if (config.data !== undefined) {
    const data = { ...(config.data as Record<string, unknown>) }
    if ('features' in data) data.features = withFeatures(data.features, fix?.features)
    call.body = data
  }
  return call
}

const action = (config: AxiosLike): Call => ({ ...toCall(config), action: true })

export const endpoints = {
  /** Who the cookies belong to: X's cheapest signed-in call. */
  whoami: (): Call => ({
    op: 'verify_credentials',
    method: 'GET',
    url: 'https://x.com/i/api/1.1/account/verify_credentials.json',
    params: { include_entities: 'false', skip_status: 'true', include_email: 'false' }
  }),
  /** "For you" (HomeTimeline) or "Following" (HomeLatestTimeline). */
  home: (tab: Tab, cursor?: string): Call => toCall(tab === 'foryou' ? UserRequests.recommended(PAGE_SIZE, cursor) : UserRequests.followed(PAGE_SIZE, cursor)),
  /** A post with its thread and replies (TweetDetail). */
  detail: (id: string, cursor?: string): Call => toCall(TweetRequests.replies(id, cursor)),
  like: (id: string): Call => action(TweetRequests.like(id)),
  unlike: (id: string): Call => action(TweetRequests.unlike(id)),
  repost: (id: string): Call => action(TweetRequests.retweet(id)),
  unrepost: (id: string): Call => action(TweetRequests.unretweet(id)),
  bookmark: (id: string): Call => action(TweetRequests.bookmark(id)),
  unbookmark: (id: string): Call => action(TweetRequests.unbookmark(id))
}
