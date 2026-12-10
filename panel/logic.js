// The panel's pure parts: times, counts, links, and the same post across lists. No DOM here, so
// test/logic.test.mjs runs them in Node.

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** As x.com writes a post's age: "now", "42s", "5m", "3h", "Dec 8", "Dec 8, 2025". */
export function ago(ms, now = Date.now()) {
  if (!ms) return ''
  const s = Math.floor((now - ms) / 1000)
  if (s < 5) return 'now'
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m`
  if (s < 86400) return `${Math.floor(s / 3600)}h`
  const d = new Date(ms)
  const day = `${MONTHS[d.getMonth()]} ${d.getDate()}`
  return d.getFullYear() === new Date(now).getFullYear() ? day : `${day}, ${d.getFullYear()}`
}

/** "8:15 AM · Dec 9, 2026", as under a post opened on x.com. */
export function fullDate(ms) {
  if (!ms) return ''
  const d = new Date(ms)
  const h = d.getHours()
  const time = `${h % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`
  return `${time} · ${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`
}

/** 999, 1.2K, 12K, 123K, 1.2M, as x.com writes counts. 0 is shown as nothing. */
export function compact(n) {
  if (!n || n < 0) return ''
  const one = (v, unit) => {
    const r = v < 10 ? Math.floor(v * 10) / 10 : Math.floor(v)
    return `${String(r).replace(/\.0$/, '')}${unit}`
  }
  if (n < 1000) return String(n)
  if (n < 1_000_000) return one(n / 1000, 'K')
  if (n < 1_000_000_000) return one(n / 1_000_000, 'M')
  return one(n / 1_000_000_000, 'B')
}

/** A video's length: "0:42", "12:05", "1:02:09". */
export function duration(ms) {
  if (!ms || ms < 0) return ''
  const t = Math.round(ms / 1000)
  const h = Math.floor(t / 3600)
  const m = Math.floor((t % 3600) / 60)
  const s = String(t % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`
}

export const profileUrl = (handle) => `https://x.com/${encodeURIComponent(handle)}`
export const tagUrl = (tag) => `https://x.com/hashtag/${encodeURIComponent(tag)}`
export const cashUrl = (tag) => `https://x.com/search?q=${encodeURIComponent('$' + tag)}`

/** A size in bytes, short: "850 KB", "2.4 MB". */
export function size(bytes) {
  const n = Math.max(0, Number(bytes) || 0)
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`
  return `${(n / (1024 * 1024)).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`
}

/** "1 new post", "5 new posts", "99+ new posts". */
export function newPosts(n) {
  if (n <= 0) return ''
  return `${n > 99 ? '99+' : n} new post${n === 1 ? '' : 's'}`
}

/** A page added under a list, without a post twice (by `key`). */
export function appendPage(list, page) {
  const seen = new Set(list.map((p) => p.key))
  return list.concat(page.filter((p) => !seen.has(p.key)))
}

/** Which toggle a field is, and its count. */
export const TOGGLES = {
  like: { field: 'liked', count: 'likeCount', request: 'post.like' },
  repost: { field: 'reposted', count: 'repostCount', request: 'post.repost' },
  bookmark: { field: 'bookmarked', count: 'bookmarkCount', request: 'post.bookmark' }
}

/**
 * Sets a toggle on every copy of post `id` in `lists` (arrays of posts; quoted posts too), with
 * the count moved by one when the state changes. Returns how many copies changed.
 */
export function setToggle(lists, id, kind, on) {
  const t = TOGGLES[kind]
  let n = 0
  const one = (p) => {
    if (!p || p.id !== id || p[t.field] === on) return
    p[t.field] = on
    p[t.count] = Math.max(0, (p[t.count] || 0) + (on ? 1 : -1))
    n++
  }
  for (const list of lists) for (const p of list || []) {
    one(p)
    one(p.quoted)
  }
  return n
}

/** The first post whose card is at or below `top` (px from the list's top): the scroll anchor. */
export function anchorOf(cards, top) {
  for (const c of cards) if (c.bottom > top + 1) return { key: c.key, offset: Math.round(c.top - top) }
  return null
}
