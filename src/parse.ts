// X's GraphQL answers to the panel's shapes (read only: the plugin never posts). X nests a post several levels deep and moved some
// fields over the years (a user's name from `legacy` to `core`, the picture to `avatar`), so every
// read here is defensive: a missing piece leaves the post out or the field empty, never a throw.
// Pure functions, tested on hand-written answers in test/fixtures (invented people only).
import type { Author, Media, Me, Post, Segment, Verified } from './protocol'
import { pickVariant } from './video.ts'

// X's JSON is deep and loosely typed; `any` here is read with optional chaining everywhere.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Raw = any

const isObj = (v: unknown): boolean => !!v && typeof v === 'object' && !Array.isArray(v)
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : 0)
const s = (v: unknown): string | null => (typeof v === 'string' && v ? v : null)

/** X escapes &, < and > in a post's text (and only those, plus quotes in old posts). */
export function unescapeText(text: string): string {
  return text.replace(/&(amp|lt|gt|quot|#39);/g, (_, e: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" })[e] ?? _)
}

/** A post result as X wraps it: plain, "with visibility results", or a tombstone (null). */
export function unwrapTweet(result: Raw): Raw | null {
  if (!isObj(result)) return null
  if (result.__typename === 'TweetWithVisibilityResults') return isObj(result.tweet) && isObj(result.tweet.legacy) ? result.tweet : null
  if (result.__typename && result.__typename !== 'Tweet') return null
  return isObj(result.legacy) && typeof result.rest_id === 'string' ? result : null
}

/** The 73 px picture instead of the 48 px one (`_normal`): sharp at 40 px on a Retina screen. */
export function biggerAvatar(url: string | null): string | null {
  return url ? url.replace(/_normal(\.[a-z]+)$/i, '_bigger$1') : null
}

export function toAuthor(user: Raw): Author | null {
  if (!isObj(user)) return null
  const u: Raw = user.__typename === 'UserUnavailable' ? null : user
  if (!u) return null
  const legacy: Raw = u.legacy ?? {}
  const id = s(u.rest_id) ?? s(legacy.id_str)
  const handle = s(u.core?.screen_name) ?? s(legacy.screen_name)
  if (!id || !handle) return null
  const type = s(legacy.verified_type) ?? s(u.verification?.verified_type)
  const verified: Verified = type === 'Business' ? 'business' : type === 'Government' ? 'government' : u.is_blue_verified === true || legacy.verified === true || u.verification?.verified === true ? 'blue' : null
  return {
    id,
    handle,
    name: s(u.core?.name) ?? s(legacy.name) ?? handle,
    avatar: biggerAvatar(s(u.avatar?.image_url) ?? s(legacy.profile_image_url_https)),
    verified,
    protected: u.privacy?.protected === true || legacy.protected === true
  }
}

/** verify_credentials (REST, v1.1 shape) to the signed-in account. */
export function toMe(user: Raw): Me | null {
  if (!isObj(user)) return null
  const id = s(user.id_str)
  const handle = s(user.screen_name)
  if (!id || !handle) return null
  return { id, handle, name: s(user.name) ?? handle, avatar: biggerAvatar(s(user.profile_image_url_https)) }
}

/** pbs.twimg.com addresses take a size: `?format=jpg&name=small`. Other addresses stay as they are. */
export function sized(url: string, name: 'small' | 'medium'): string {
  const m = /^(https:\/\/pbs\.twimg\.com\/[^?#]+)\.(jpe?g|png|webp)(?:[?#].*)?$/i.exec(url)
  return m ? `${m[1]}?format=${m[2].toLowerCase() === 'jpeg' ? 'jpg' : m[2].toLowerCase()}&name=${name}` : url
}

export function toMedia(list: Raw): Media[] {
  if (!Array.isArray(list)) return []
  const out: Media[] = []
  for (const m of list) {
    const src = s(m?.media_url_https)
    if (!src) continue
    const kind = m.type === 'video' ? 'video' : m.type === 'animated_gif' ? 'gif' : 'photo'
    const w = num(m.original_info?.width) || num(m.sizes?.large?.w) || 1
    const h = num(m.original_info?.height) || num(m.sizes?.large?.h) || 1
    const variant = kind === 'photo' ? null : pickVariant(m.video_info?.variants, m.video_info?.duration_millis)
    const id = s(m.id_str)
    const video = variant && id && /^[0-9]{1,25}$/.test(id) ? { key: `${id}-${Math.max(0, Math.floor(variant.bitrate))}`, url: variant.url } : null
    out.push({ kind, thumb: sized(src, 'small'), full: sized(src, 'medium'), width: w, height: h, alt: s(m.ext_alt_text), durationMs: num(m.video_info?.duration_millis) || null, video })
  }
  return out.slice(0, 4)
}

type Token = { at: number; find: string; seg: Segment | null }

/**
 * The text cut into segments. X gives each entity's place as code-point indices; those are not
 * always right (escaped `&amp;`, edits), so each entity is looked for by its text from the
 * expected place on, in order. `hide` holds t.co links to drop (media, the quoted post).
 */
export function segmentsOf(text: string, entities: Raw, hide: Set<string>, shift = 0): Segment[] {
  const tokens: Token[] = []
  // `shift`: code points cut from the front (the "Replying to" mentions); entities there are gone.
  const at = (e: Raw) => num(e?.indices?.[0] ?? e?.from_index) - shift
  for (const u of entities?.urls ?? []) {
    const short = s(u?.url)
    if (!short) continue
    const href = s(u.expanded_url) ?? short
    tokens.push({ at: at(u), find: short, seg: hide.has(short) ? null : { t: 'link', text: s(u.display_url) ?? href.replace(/^https?:\/\//, ''), href } })
  }
  for (const m of entities?.media ?? []) {
    const short = s(m?.url)
    if (short) tokens.push({ at: at(m), find: short, seg: null })
  }
  for (const m of entities?.user_mentions ?? []) {
    const handle = s(m?.screen_name)
    if (handle) tokens.push({ at: at(m), find: '@' + handle, seg: { t: 'mention', text: '@' + handle, handle } })
  }
  for (const tag of entities?.hashtags ?? []) {
    const t = s(tag?.text)
    if (t) tokens.push({ at: at(tag), find: '#' + t, seg: { t: 'tag', text: '#' + t, tag: t } })
  }
  for (const sym of entities?.symbols ?? []) {
    const t = s(sym?.text)
    if (t) tokens.push({ at: at(sym), find: '$' + t, seg: { t: 'cash', text: '$' + t, tag: t } })
  }
  for (const short of hide) if (!tokens.some((t) => t.find === short)) tokens.push({ at: Number.MAX_SAFE_INTEGER, find: short, seg: null })
  tokens.sort((a, b) => a.at - b.at)
  while (shift > 0 && tokens.length && tokens[0].at < 0) tokens.shift()

  const out: Segment[] = []
  const lower = text.toLowerCase()
  let pos = 0
  const plain = (to: number) => {
    if (to > pos) out.push({ t: 'text', text: text.slice(pos, to) })
  }
  for (const tok of tokens) {
    // The expected place in UTF-16 units (indices count code points), then the text from there.
    const guess = Math.max(pos, Array.from(text).slice(0, Math.min(tok.at, text.length)).join('').length)
    let i = lower.indexOf(tok.find.toLowerCase(), guess)
    if (i < 0) i = lower.indexOf(tok.find.toLowerCase(), pos)
    if (i < 0) continue
    // A mention or tag must not be the middle of a longer word ("@sam" inside "@samuel").
    const end = i + tok.find.length
    if (tok.seg && tok.seg.t !== 'link' && /[\p{L}\p{N}_]/u.test(text.charAt(end))) continue
    plain(i)
    if (tok.seg) out.push({ ...tok.seg, text: tok.seg.t === 'link' ? tok.seg.text : text.slice(i, end) } as Segment)
    pos = end
  }
  plain(text.length)
  // Trailing spaces left by a dropped media link.
  const last = out[out.length - 1]
  if (last?.t === 'text') {
    last.text = last.text.replace(/\s+$/, '')
    if (!last.text) out.pop()
  }
  return out
}

/** The address of a post on x.com. */
export const postUrl = (handle: string, id: string) => `https://x.com/${handle}/status/${id}`

const QUOTE_LINK = /^https?:\/\/(?:mobile\.)?(?:x|twitter)\.com\/[^/]+\/status\/(\d+)/i

/** One post (already unwrapped). `depth` 1 parses a quoted post (its own quote is dropped). */
export function toPost(tweet: Raw, depth = 0): Post | null {
  const t = unwrapTweet(tweet)
  if (!t) return null
  const legacy: Raw = t.legacy
  const author = toAuthor(t.core?.user_results?.result)
  if (!author) return null

  // A repost: the original, with who reposted it.
  const original = depth === 0 ? unwrapTweet(legacy.retweeted_status_result?.result) : null
  if (original) {
    const inner = toPost(original, 0)
    if (inner) return { ...inner, key: t.rest_id, repostedBy: author, thread: null }
  }

  const quotedRaw = depth === 0 ? unwrapTweet(t.quoted_status_result?.result) : null
  const quoted = quotedRaw ? toPost(quotedRaw, 1) : null
  const quotedId = quoted?.id ?? s(legacy.quoted_status_id_str)

  // Long posts ("note tweets") come whole in note_tweet; full_text is then cut at 280.
  const note: Raw = t.note_tweet?.note_tweet_results?.result
  let text = unescapeText(s(note?.text) ?? s(legacy.full_text) ?? '')
  const entities: Raw = note?.text ? { ...note.entity_set, media: legacy.entities?.media } : legacy.entities

  // Replies start with the people replied to; x.com shows them as "Replying to" instead.
  const replyingTo: string[] = []
  const start = num(legacy.display_text_range?.[0])
  let shift = 0
  if (s(legacy.in_reply_to_status_id_str) && start > 0) {
    const chars = Array.from(text)
    const head = chars.slice(0, start).join('')
    if (/^(\s*@\w{1,15})+\s*$/.test(head)) {
      for (const m of head.matchAll(/@(\w{1,15})/g)) replyingTo.push(m[1])
      text = chars.slice(start).join('')
      shift = start
    }
  }

  // Links to drop from the text: media, and the link to the quoted post (shown as a card).
  const hide = new Set<string>()
  for (const m of legacy.extended_entities?.media ?? legacy.entities?.media ?? []) if (s(m?.url)) hide.add(m.url)
  for (const u of entities?.urls ?? []) {
    const q = QUOTE_LINK.exec(s(u?.expanded_url) ?? '')
    if (q && quotedId && q[1] === quotedId && s(u.url)) hide.add(u.url)
  }
  const permalink = s(legacy.quoted_status_permalink?.url)
  if (permalink && quotedId) hide.add(permalink)

  const views = t.views?.count
  const createdAt = Date.parse(s(legacy.created_at) ?? '')
  return {
    id: t.rest_id,
    key: t.rest_id,
    url: postUrl(author.handle, t.rest_id),
    author,
    createdAt: Number.isFinite(createdAt) ? createdAt : 0,
    segments: segmentsOf(text, entities, hide, shift),
    lang: s(legacy.lang),
    media: toMedia(legacy.extended_entities?.media ?? legacy.entities?.media),
    quoted,
    quotedUnavailable: depth === 0 && !quoted && legacy.is_quote_status === true,
    replyingTo,
    inReplyToId: s(legacy.in_reply_to_status_id_str),
    conversationId: s(legacy.conversation_id_str),
    replyCount: num(legacy.reply_count),
    repostCount: num(legacy.retweet_count),
    likeCount: num(legacy.favorite_count),
    quoteCount: num(legacy.quote_count),
    bookmarkCount: num(legacy.bookmark_count),
    viewCount: views === undefined || views === null || views === '' ? null : num(views),
    liked: legacy.favorited === true,
    reposted: legacy.retweeted === true,
    bookmarked: legacy.bookmarked === true,
    repostedBy: null,
    thread: null
  }
}

// ---------- timelines ----------

export type Timeline = {
  /** In order. Promoted posts and tombstones are left out. */
  posts: Post[]
  top: string | null
  bottom: string | null
  /** TweetDetail: the focal post's place in `posts`, or -1. */
  focal: number
}

/** The first `instructions` array in an answer (home, Following and TweetDetail keep it in different places). */
export function findInstructions(json: Raw): Raw[] {
  const known = [json?.data?.home?.home_timeline_urt?.instructions, json?.data?.threaded_conversation_with_injections_v2?.instructions]
  for (const k of known) if (Array.isArray(k)) return k
  // Somewhere else: a breadth-first look, a few levels deep.
  let level: Raw[] = [json?.data]
  for (let depth = 0; depth < 5 && level.length; depth++) {
    const next: Raw[] = []
    for (const node of level) {
      if (!isObj(node)) continue
      if (Array.isArray(node.instructions)) return node.instructions as Raw[]
      for (const v of Object.values(node)) if (isObj(v)) next.push(v)
    }
    level = next
  }
  return []
}

const promoted = (entryId: string, item: Raw) => entryId.startsWith('promoted') || isObj(item?.promotedMetadata) || entryId.includes('-promoted-')

/**
 * A timeline answer to posts and cursors. `focalId` (TweetDetail) marks where the post itself is.
 */
export function parseTimeline(json: Raw, focalId: string | null = null): Timeline {
  const out: Timeline = { posts: [], top: null, bottom: null, focal: -1 }
  const seen = new Set<string>()
  let showMore: string | null = null

  const cursor = (c: Raw) => {
    const value = s(c?.value)
    if (!value) return
    if (c.cursorType === 'Top') out.top = value
    else if (c.cursorType === 'Bottom') out.bottom = value
    else if (c.cursorType === 'ShowMoreThreads' || c.cursorType === 'ShowMoreThreadsPrompt') showMore ??= value
  }
  const tweetItem = (item: Raw, entryId: string, thread: string | null) => {
    if (!isObj(item)) return
    if (item.__typename === 'TimelineTimelineCursor' || item.itemType === 'TimelineTimelineCursor') return void (thread === null && cursor(item))
    if (item.__typename !== 'TimelineTweet' && item.itemType !== 'TimelineTweet') return
    if (promoted(entryId, item)) return
    const post = toPost(item.tweet_results?.result)
    if (!post || seen.has(post.key)) return
    seen.add(post.key)
    if (focalId && post.id === focalId && out.focal < 0) out.focal = out.posts.length
    out.posts.push(thread ? { ...post, thread } : post)
  }
  const entry = (e: Raw) => {
    const entryId = s(e?.entryId) ?? ''
    const content: Raw = e?.content
    if (!isObj(content)) return
    const type = content.entryType ?? content.__typename
    if (type === 'TimelineTimelineCursor') return cursor(content)
    if (type === 'TimelineTimelineItem') return tweetItem(content.itemContent, entryId, null)
    if (type === 'TimelineTimelineModule') {
      const items: Raw[] = Array.isArray(content.items) ? content.items : []
      // A module of posts is one conversation: they are drawn joined (other modules, such as
      // "who to follow", hold no posts and add nothing).
      const tweets = items.filter((i) => i?.item?.itemContent?.__typename === 'TimelineTweet' || i?.item?.itemContent?.itemType === 'TimelineTweet')
      for (const i of items) tweetItem(i?.item?.itemContent, s(i?.entryId) ?? entryId, tweets.length > 1 ? entryId : null)
    }
  }
  for (const ins of findInstructions(json)) {
    if (!isObj(ins)) continue
    if (Array.isArray(ins.entries)) for (const e of ins.entries) entry(e)
    if (isObj(ins.entry)) entry(ins.entry)
    if (Array.isArray(ins.moduleItems)) for (const i of ins.moduleItems) tweetItem(i?.item?.itemContent, s(i?.entryId) ?? '', s(ins.moduleEntryId))
  }
  // TweetDetail: hidden replies ("Show more replies") when there is no plain next page.
  out.bottom ??= showMore
  return out
}
