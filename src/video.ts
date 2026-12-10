// Videos and GIFs, played in the panel. X streams its videos (HLS, m3u8), which the panel cannot
// fetch (it has no network); every video also comes as plain MP4 files at a few sizes. The worker
// picks one, downloads it from video.twimg.com (public: no cookie and no X header goes there) into
// a cache folder on disk, and the panel reads it in pieces (an answer is capped at 1 MiB) into a
// Blob it plays from a blob: URL (the panel's CSP allows blob: media).
import { createHash } from 'node:crypto'
import { mkdir, open, readdir, rename, rm, stat, utimes } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** The MP4 picked is at most this (X's 720p is about 2.2 Mbps, its 1080p about 10). */
export const MAX_BITRATE = 2_500_000
/** A video bigger than this is not played here ("Open on X"). */
export const MAX_VIDEO_BYTES = 200 * 1024 * 1024
/** The cache folder stops at this: the least recently played go first. */
export const CACHE_MAX_BYTES = 5 * 1024 * 1024 * 1024
/** A video not played for this long is deleted (at start, after a download, and every hour). */
export const CACHE_MAX_AGE_MS = 12 * 3600_000
/** Room for the MP4's own data over bitrate × length, when the size is guessed. */
const OVERHEAD = 1.15
/** Bytes per piece the panel reads (base64 makes it 800 KiB: under Orca's 1 MiB answer). */
export const PIECE = 600 * 1024
/** A download that gets no bytes for this long is given up (a slow line still gets there). */
const IDLE_MS = 30_000
/** And one that has not finished in this time, whatever its speed. */
export const DOWNLOAD_MS = 20 * 60_000

export type Variant = { url: string; bitrate: number }

/** An address on X's public video server, over https: the only place videos are downloaded from. */
export function isVideoUrl(url: unknown): url is string {
  if (typeof url !== 'string' || url.length > 2000) return false
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return false
  }
  return u.protocol === 'https:' && u.hostname === 'video.twimg.com' && !u.port && !u.username && !u.password && /\.mp4$/i.test(u.pathname)
}

/**
 * The MP4 to play from X's `video_info.variants`: only video/mp4 on video.twimg.com (never the
 * m3u8 stream); the highest bitrate up to MAX_BITRATE (720p) whose size fits MAX_VIDEO_BYTES for
 * `durationMs`, else the lowest one. Null when none.
 */
export function pickVariant(variants: unknown, durationMs: unknown = 0): Variant | null {
  if (!Array.isArray(variants)) return null
  const mp4 = variants
    .filter((v) => v && v.content_type === 'video/mp4' && isVideoUrl(v.url))
    .map((v) => ({ url: String(v.url), bitrate: Number.isFinite(Number(v.bitrate)) ? Number(v.bitrate) : 0 }))
  if (!mp4.length) return null
  // The best up to 720p (MAX_BITRATE) that fits MAX_VIDEO_BYTES for this length; with no length,
  // the best up to 720p.
  const ms = Number(durationMs) > 0 ? Number(durationMs) : 0
  const fits = (v: Variant) => v.bitrate <= MAX_BITRATE && (!ms || (v.bitrate * ms * OVERHEAD) / 8000 <= MAX_VIDEO_BYTES)
  const best = mp4.filter(fits).sort((a, b) => b.bitrate - a.bitrate)
  return best[0] ?? mp4.sort((a, b) => a.bitrate - b.bitrate)[0]
}

/** A cache key the panel may send: the media id and the variant's bitrate (from parse.ts). */
export const isVideoKey = (v: unknown): v is string => typeof v === 'string' && /^[0-9]{1,25}-[0-9]{1,10}$/.test(v)

/** The cache file of a video: its key, and a short hash of the address (another file, another name). */
export function fileName(key: string, url: string): string {
  return `${key}-${createHash('sha256').update(url).digest('hex').slice(0, 12)}.mp4`
}

/** The OS's place for caches (not the plugin folder, which an update replaces). */
export function cacheRoot(): string {
  const home = homedir()
  if (process.platform === 'darwin') return join(home, 'Library', 'Caches', 'x-orca', 'videos')
  if (process.platform === 'win32') return join(process.env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'x-orca', 'videos')
  return join(process.env.XDG_CACHE_HOME || join(home, '.cache'), 'x-orca', 'videos')
}

type Fail = Error & { code?: string }
const fail = (code: string, message: string): Fail => Object.assign(new Error(message), { code })

export type Progress = (loaded: number, total: number) => void
export type Cached = { name: string; size: number }

export type CacheOptions = {
  dir?: string
  maxBytes?: number
  maxFile?: number
  maxAgeMs?: number
  fetch?: typeof fetch
  userAgent?: string
}

/**
 * The video cache on disk: one file per video, the least recently played deleted past maxBytes,
 * and any not played for maxAgeMs.
 * Two asks for the same video share one download.
 */
export function createVideoCache(o: CacheOptions = {}) {
  const dir = o.dir ?? cacheRoot()
  const maxBytes = o.maxBytes ?? CACHE_MAX_BYTES
  const maxFile = o.maxFile ?? MAX_VIDEO_BYTES
  const maxAge = o.maxAgeMs ?? CACHE_MAX_AGE_MS
  const doFetch = o.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a))
  const loading = new Map<string, { done: Promise<Cached>; listeners: Set<Progress> }>()
  /** Files the panel read in the last minute (it reads the next piece now): eviction leaves them. */
  const inUse = new Map<string, ReturnType<typeof setTimeout>>()
  let ready: Promise<void> | null = null

  const prepare = () => (ready ??= mkdir(dir, { recursive: true, mode: 0o700 }).then(() => undefined))

  /** Deletes the files not played for maxAge, then the least recently used until the folder fits; `keep` stays. */
  async function evict(keep?: string): Promise<number> {
    const files: { name: string; size: number; at: number }[] = []
    for (const name of await readdir(dir).catch(() => [] as string[])) {
      if (!name.endsWith('.mp4')) continue
      const info = await stat(join(dir, name)).catch(() => null)
      if (info?.isFile()) files.push({ name, size: info.size, at: info.mtimeMs })
    }
    let total = files.reduce((n, f) => n + f.size, 0)
    let removed = 0
    const old = Date.now() - maxAge
    for (const f of files.sort((a, b) => a.at - b.at)) {
      if (total <= maxBytes && f.at >= old) break
      if (f.name === keep || inUse.has(f.name) || loading.has(f.name)) continue
      await rm(join(dir, f.name), { force: true }).then(
        () => ((total -= f.size), removed++),
        () => undefined
      )
    }
    return removed
  }

  async function download(name: string, url: string): Promise<Cached> {
    await prepare()
    const path = join(dir, name)
    const have = await stat(path).catch(() => null)
    if (have?.isFile() && have.size > 0) {
      // Played now: the newest for the eviction.
      const now = new Date()
      await utimes(path, now, now).catch(() => undefined)
      return { name, size: have.size }
    }
    let response: Response
    // Stopped after IDLE_MS with no byte (the timer starts again at each piece), or at DOWNLOAD_MS.
    const stop = new AbortController()
    let idle = setTimeout(() => stop.abort(), IDLE_MS)
    const alive = () => {
      clearTimeout(idle)
      idle = setTimeout(() => stop.abort(), IDLE_MS)
    }
    const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(DOWNLOAD_MS)])
    try {
      // Public files: no cookie, no X header, and no redirect to anywhere else.
      response = await doFetch(url, { redirect: 'error', signal, headers: { accept: 'video/mp4,*/*', ...(o.userAgent ? { 'user-agent': o.userAgent } : {}) } })
    } catch {
      clearTimeout(idle)
      throw fail('unavailable', 'The video did not load. Check the connection.')
    }
    alive()
    if (!response.ok || !response.body) {
      clearTimeout(idle)
      throw fail('action_failed', `The video did not load (${response.status}).`)
    }
    const total = Number(response.headers.get('content-length') ?? 0)
    if (total > maxFile) {
      clearTimeout(idle)
      await response.body.cancel().catch(() => undefined)
      throw fail('too_large', 'Too big to play here.')
    }
    const part = `${path}.${process.pid}.${Date.now().toString(36)}.part`
    let file: Awaited<ReturnType<typeof open>>
    try {
      file = await open(part, 'w', 0o600)
    } catch {
      clearTimeout(idle)
      await response.body.cancel().catch(() => undefined)
      throw fail('action_failed', 'The video cannot be saved (is the disk full?).')
    }
    let loaded = 0
    let ok = false
    try {
      const reader = response.body.getReader()
      for (;;) {
        let chunk: ReadableStreamReadResult<Uint8Array>
        try {
          chunk = await reader.read()
        } catch {
          throw fail('unavailable', 'The video stopped loading. Try again.')
        }
        if (chunk.done) break
        alive()
        loaded += chunk.value.length
        if (loaded > maxFile) {
          await reader.cancel().catch(() => undefined)
          throw fail('too_large', 'Too big to play here.')
        }
        await file.write(chunk.value)
        for (const l of loading.get(name)?.listeners ?? []) l(loaded, total || 0)
      }
      if (!loaded || (total && loaded !== total)) throw fail('unavailable', 'The video stopped loading. Try again.')
      ok = true
    } finally {
      clearTimeout(idle)
      await file.close().catch(() => undefined)
      if (!ok) await rm(part, { force: true }).catch(() => undefined)
    }
    await rename(part, path)
    await evict(name).catch(() => 0)
    return { name, size: loaded }
  }

  return {
    dir,
    /** The video on disk (downloaded once; a second ask for it waits for the same download). */
    get(key: string, url: string, onProgress?: Progress): Promise<Cached> {
      if (!isVideoKey(key)) return Promise.reject(fail('invalid_params', 'Unknown video.'))
      if (!isVideoUrl(url)) return Promise.reject(fail('invalid_params', 'Not an X video.'))
      const name = fileName(key, url)
      let run = loading.get(name)
      if (!run) {
        const listeners = new Set<Progress>()
        const done = download(name, url).finally(() => loading.delete(name))
        run = { done, listeners }
        loading.set(name, run)
      }
      if (onProgress) run.listeners.add(onProgress)
      return run.done
    },
    /** One piece of a cached file, as base64 (index from 0). */
    async piece(name: string, index: number): Promise<{ data: string; last: boolean }> {
      if (!/^[0-9]{1,25}-[0-9]{1,10}-[0-9a-f]{12}\.mp4$/.test(name) || !Number.isInteger(index) || index < 0) throw fail('invalid_params', 'Unknown video.')
      const use = () => {
        clearTimeout(inUse.get(name))
        const timer = setTimeout(() => inUse.delete(name), 60_000)
        ;(timer as { unref?: () => void }).unref?.()
        inUse.set(name, timer)
      }
      use()
      let handle
      try {
        handle = await open(join(dir, name), 'r')
      } catch {
        clearTimeout(inUse.get(name))
        inUse.delete(name)
        throw fail('conflict', 'The video is gone from the cache; play it again.')
      }
      try {
        const { size } = await handle.stat()
        if (index * PIECE >= size) throw fail('invalid_params', 'No such piece.')
        const buf = Buffer.alloc(Math.min(PIECE, size - index * PIECE))
        const { bytesRead } = await handle.read(buf, 0, buf.length, index * PIECE)
        const last = (index + 1) * PIECE >= size
        return { data: buf.subarray(0, bytesRead).toString('base64'), last }
      } finally {
        await handle.close().catch(() => undefined)
      }
    },
    /** At start: half-written files of an earlier worker go, then the folder is brought under its cap. */
    async clean(): Promise<void> {
      for (const name of await readdir(dir).catch(() => [] as string[])) if (name.endsWith('.part') && ![...loading.keys()].some((k) => name.startsWith(k))) await rm(join(dir, name), { force: true }).catch(() => undefined)
      await evict()
    },
    evict
  }
}

export type VideoCache = ReturnType<typeof createVideoCache>
