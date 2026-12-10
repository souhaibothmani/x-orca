// What the worker and the panel say to each other. The panel never talks to X: the worker reads
// X's web API, keeps only what the panel draws, and answers in these shapes.

/** The two home tabs, as on x.com. */
export type Tab = 'foryou' | 'following'

export type Verified = 'blue' | 'business' | 'government' | null

export type Author = {
  id: string
  name: string
  handle: string
  /** pbs.twimg.com address of the profile picture (73 px), or null. */
  avatar: string | null
  verified: Verified
  protected: boolean
}

/** A piece of a post's text: plain, a link (t.co already expanded), a mention, a hashtag or a cashtag. */
export type Segment =
  | { t: 'text'; text: string }
  | { t: 'link'; text: string; href: string }
  | { t: 'mention'; text: string; handle: string }
  | { t: 'tag'; text: string; tag: string }
  | { t: 'cash'; text: string; tag: string }

export type Media = {
  kind: 'photo' | 'video' | 'gif'
  /** pbs.twimg.com, small size (up to 680 px): the card. For a video or GIF, its poster. */
  thumb: string
  /** pbs.twimg.com, medium size (up to 1200 px): the lightbox. */
  full: string
  width: number
  height: number
  alt: string | null
  durationMs: number | null
  /** Video and GIF: the MP4 the panel plays (src/video.ts pickVariant), and its cache key; else null. */
  video: { key: string; url: string } | null
}

export type Post = {
  /** The post's own id (for a repost: the original post's id). */
  id: string
  /** Unique in a list: the repost's id for a repost, else the post's id. */
  key: string
  url: string
  author: Author
  /** Epoch ms. */
  createdAt: number
  segments: Segment[]
  lang: string | null
  media: Media[]
  /** The quoted post (its own quote is not kept), or null. */
  quoted: Post | null
  /** It quotes a post that X does not show (deleted, protected...). */
  quotedUnavailable: boolean
  /** Handles this post replies to (shown as "Replying to @a"); empty for a post that is no reply. */
  replyingTo: string[]
  inReplyToId: string | null
  conversationId: string | null
  replyCount: number
  repostCount: number
  likeCount: number
  quoteCount: number
  bookmarkCount: number
  viewCount: number | null
  liked: boolean
  reposted: boolean
  bookmarked: boolean
  /** Set when the timeline entry was a repost: who reposted it (the post is the original). */
  repostedBy: Author | null
  /** Posts of one conversation shown together on the home timeline share this; else null. */
  thread: string | null
}

export type Me = { id: string; name: string; handle: string; avatar: string | null }

export type AuthStatus = {
  connected: boolean
  me: Me | null
  /** False when Orca cannot keep secrets on this computer (no OS keychain): Connect is refused. */
  canStore: boolean
  /** Why the plugin stopped and asks for cookies again (X refused them), else null. */
  stopped: string | null
  /** X asked to slow down until then (epoch ms), else null. */
  pausedUntil: number | null
  /** The browser of a Log in with X under way (e.g. "Google Chrome"), else null. */
  login: string | null
}

export type Feed = {
  tab: Tab
  posts: Post[]
  hasMore: boolean
  /** Newer posts found by the last check, not shown yet ("N new posts"). */
  newCount: number
  /** When the list was read from X (epoch ms); 0 for never. */
  loadedAt: number
}

export type Detail = {
  post: Post
  /** The posts above it in its thread, oldest first. */
  ancestors: Post[]
  replies: Post[]
  hasMore: boolean
  loadedAt: number
}

/** Panel → worker requests (inputs and outputs). */
export type Requests = {
  'auth.status': { input: Record<string, never>; output: AuthStatus }
  'auth.connect': { input: { authToken: string; ct0: string }; output: AuthStatus }
  /** Opens a browser on X's login page; the answer names it ('' when cancelled first), the end comes as login.state. */
  'auth.login': { input: Record<string, never>; output: { browser: string } }
  /** Stops a login under way (its browser closes). */
  'auth.cancelLogin': { input: Record<string, never>; output: { ok: true; closing: boolean } }
  'auth.signout': { input: Record<string, never>; output: AuthStatus }
  'feed.get': { input: { tab: Tab; fresh?: boolean }; output: Feed }
  'feed.more': { input: { tab: Tab }; output: { posts: Post[]; hasMore: boolean } }
  'feed.check': { input: { tab: Tab }; output: { newCount: number } }
  'feed.showNew': { input: { tab: Tab }; output: Feed }
  'post.detail': { input: { id: string; fresh?: boolean }; output: Detail }
  'post.moreReplies': { input: { id: string }; output: { replies: Post[]; hasMore: boolean } }
  'post.like': { input: { id: string; on: boolean }; output: { ok: true } }
  'post.repost': { input: { id: string; on: boolean }; output: { ok: true } }
  'post.bookmark': { input: { id: string; on: boolean }; output: { ok: true } }
  'media.get': { input: { url: string }; output: { dataUrl: string } }
  'link.orca': { input: { url: string }; output: { ok: true } }
  /** Downloads a video or GIF into the disk cache (progress comes as video.progress); `name` is read with video.piece. */
  'video.fetch': { input: { key: string; url: string }; output: { name: string; size: number; pieces: number; type: 'video/mp4' } }
  /** One piece (600 KiB, base64) of a cached video. */
  'video.piece': { input: { name: string; index: number }; output: { data: string } }
}

/** Worker → panel events. */
export type Events = {
  'auth.changed': AuthStatus
  /** A Log in with X ended: `done` (auth.changed came first), `failed` with why, or `cancelled`. */
  'login.state': { state: 'done' | 'failed' | 'cancelled'; error?: string }
  /** A video download under way: bytes so far, and the size (0 when X did not say). */
  'video.progress': { key: string; loaded: number; total: number }
}
