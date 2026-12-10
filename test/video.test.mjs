// src/video.ts: which MP4 is played, where it may come from, and the disk cache (download once,
// shared downloads, pieces for the panel, least recently played evicted). Fake downloads only.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PIECE, createVideoCache, fileName, isVideoKey, isVideoUrl, pickVariant } from '../src/video.ts'

const V = 'https://video.twimg.com/ext_tw_video/7301/pu/vid/avc1/'
const mp4 = (bitrate, size) => ({ content_type: 'video/mp4', bitrate, url: `${V}${size}/clip.mp4?tag=12` })

test('variant: MP4 only, the best up to 720p that fits 200 MB for its length, else the lowest; never the m3u8', () => {
  const hls = { content_type: 'application/x-mpegURL', url: 'https://video.twimg.com/ext_tw_video/7301/pu/pl/clip.m3u8' }
  // The best up to 720p that fits 200 MB for its length: 720p for a normal clip, never 1080p, a lower one for a long video.
  const all = [hls, mp4(10368000, '1920x1080'), mp4(2176000, '1280x720'), mp4(832000, '640x360')]
  assert.equal(pickVariant(all, 50_000).bitrate, 2176000)
  assert.equal(pickVariant(all).bitrate, 2176000, 'no length: the best up to 720p')
  assert.equal(pickVariant(all, 20 * 60_000).bitrate, 832000, '20 min: 720p is too big')
  assert.equal(pickVariant([mp4(10368000, '1920x1080')], 60_000).bitrate, 10368000, 'only 1080p: the smallest there is')
  assert.equal(pickVariant([{ content_type: 'video/mp4', bitrate: 0, url: 'https://video.twimg.com/tweet_video/G1.mp4' }]).bitrate, 0)
  assert.equal(pickVariant([hls]), null)
  assert.equal(pickVariant([{ content_type: 'video/mp4', bitrate: 1, url: 'https://evil.example/clip.mp4' }]), null)
  assert.equal(pickVariant(null), null)
})

test('host: https video.twimg.com MP4 files only', () => {
  assert.ok(isVideoUrl(`${V}640x360/clip.mp4?tag=12`))
  for (const bad of ['http://video.twimg.com/a.mp4', 'https://video.twimg.com.evil.com/a.mp4', 'https://evilvideo.twimg.com/a.mp4', 'https://pbs.twimg.com/a.mp4', 'https://video.twimg.com:8443/a.mp4', 'https://u:p@video.twimg.com/a.mp4', 'https://video.twimg.com/a.m3u8', 'nonsense', 42])
    assert.equal(isVideoUrl(bad), false, String(bad))
  assert.ok(isVideoKey('7301-832000') && !isVideoKey('../x-1') && !isVideoKey('7301'))
})

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'x-orca-video-'))
/** A fake video server: `bytes` per URL, sent in chunks; every request is recorded. */
function server(files, { length = true, chunk = 100_000 } = {}) {
  const seen = []
  const fetch = async (url, init) => {
    seen.push({ url, init })
    const bytes = files[url]
    if (!bytes) return new Response('no', { status: 404 })
    let at = 0
    const body = new ReadableStream({
      async pull(c) {
        await new Promise((r) => setTimeout(r, 1))
        if (at >= bytes.length) return c.close()
        c.enqueue(bytes.subarray(at, at + chunk))
        at += chunk
      }
    })
    return new Response(body, { status: 200, headers: length ? { 'content-length': String(bytes.length), 'content-type': 'video/mp4' } : { 'content-type': 'video/mp4' } })
  }
  return { fetch, seen }
}
const bytes = (n, seed = 1) => Uint8Array.from({ length: n }, (_, i) => (i * 31 + seed) & 255)

test('cache: one download for two asks; progress; no cookie or X header; a second play reads the disk', async () => {
  const dir = tmp()
  const url = `${V}640x360/clip.mp4?tag=12`
  const data = bytes(PIECE + 12345)
  const s = server({ [url]: data })
  const cache = createVideoCache({ dir, fetch: s.fetch, userAgent: 'Mozilla/5.0 Test' })
  try {
    const progress = []
    const [a, b] = await Promise.all([cache.get('7301-832000', url, (l, t) => progress.push([l, t])), cache.get('7301-832000', url)])
    assert.equal(s.seen.length, 1, 'parallel asks share one download')
    assert.deepEqual(a, b)
    assert.equal(a.size, data.length)
    assert.equal(a.name, fileName('7301-832000', url))
    assert.ok(progress.length >= 2 && progress.at(-1)[0] === data.length && progress.at(-1)[1] === data.length)
    const h = s.seen[0].init.headers
    assert.deepEqual(Object.keys(h).sort(), ['accept', 'user-agent'], 'no cookie, no authorization, no csrf')
    assert.equal(s.seen[0].init.redirect, 'error')
    assert.equal(fs.statSync(path.join(dir, a.name)).mode & 0o777, 0o600)
    // Pieces: base64 of 600 KiB slices, the last one shorter.
    const p0 = await cache.piece(a.name, 0)
    const p1 = await cache.piece(a.name, 1)
    assert.equal(p0.last, false)
    assert.equal(p1.last, true)
    assert.deepEqual(Buffer.concat([Buffer.from(p0.data, 'base64'), Buffer.from(p1.data, 'base64')]), Buffer.from(data))
    await assert.rejects(cache.piece(a.name, 2), { code: 'invalid_params' })
    await assert.rejects(cache.piece('../../etc/passwd', 0), { code: 'invalid_params' })
    await assert.rejects(cache.piece('1-1-aaaaaaaaaaaa.mp4', 0), { code: 'conflict' })
    // Played again: from the disk, nothing downloaded.
    await cache.get('7301-832000', url)
    assert.equal(s.seen.length, 1)
    await assert.rejects(cache.get('7301-832000', 'https://evil.example/clip.mp4'), { code: 'invalid_params' })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('cache: too big (said by the size, or found while loading) is refused and nothing stays', async () => {
  const dir = tmp()
  const url = `${V}1280x720/big.mp4`
  try {
    const said = createVideoCache({ dir, fetch: server({ [url]: bytes(5000) }).fetch, maxFile: 4000 })
    await assert.rejects(said.get('7302-1', url), (e) => e.code === 'too_large' && /Too big/.test(e.message))
    const found = createVideoCache({ dir, fetch: server({ [url]: bytes(5000) }, { length: false, chunk: 1000 }).fetch, maxFile: 4000 })
    await assert.rejects(found.get('7302-1', url), { code: 'too_large' })
    assert.deepEqual(fs.readdirSync(dir), [])
    const missing = createVideoCache({ dir, fetch: server({}).fetch })
    await assert.rejects(missing.get('7302-1', url), { code: 'action_failed' })
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('cache: past its cap the least recently played go; a replayed one stays; start cleans half-written files', async () => {
  const dir = tmp()
  const urls = [1, 2, 3, 4].map((n) => `${V}v${n}.mp4`)
  const s = server(Object.fromEntries(urls.map((u, i) => [u, bytes(1000, i)])))
  const cache = createVideoCache({ dir, fetch: s.fetch, maxBytes: 2500 })
  const age = (name, minutes) => {
    const t = (Date.now() - minutes * 60_000) / 1000
    fs.utimesSync(path.join(dir, name), t, t)
  }
  try {
    const a = await cache.get('1-1', urls[0])
    const b = await cache.get('2-1', urls[1])
    age(a.name, 30)
    age(b.name, 20)
    // a is played again: the newest now.
    await cache.get('1-1', urls[0])
    const c = await cache.get('3-1', urls[2])
    assert.deepEqual(fs.readdirSync(dir).sort(), [a.name, c.name].sort(), 'b was the least recently played')
    // A file the panel is reading is not evicted.
    await cache.piece(a.name, 0)
    age(a.name, 60)
    const d = await cache.get('4-1', urls[3])
    assert.ok(fs.existsSync(path.join(dir, a.name)) && fs.existsSync(path.join(dir, d.name)) && !fs.existsSync(path.join(dir, c.name)))
    // Start: half-written files of an earlier worker go.
    fs.writeFileSync(path.join(dir, 'x.mp4.123.abc.part'), 'half')
    await createVideoCache({ dir, maxBytes: 2500 }).clean()
    assert.ok(!fs.readdirSync(dir).some((n) => n.endsWith('.part')))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('cache: a video not played for 12 hours goes even under the size cap; a recent one stays', async () => {
  const dir = tmp()
  const urls = [1, 2].map((n) => `${V}w${n}.mp4`)
  const s = server(Object.fromEntries(urls.map((u, i) => [u, bytes(1000, i)])))
  const cache = createVideoCache({ dir, fetch: s.fetch })
  const age = (name, hours) => {
    const t = (Date.now() - hours * 3600_000) / 1000
    fs.utimesSync(path.join(dir, name), t, t)
  }
  try {
    const a = await cache.get('5-1', urls[0])
    const b = await cache.get('6-1', urls[1])
    age(a.name, 13)
    age(b.name, 11)
    assert.equal(await cache.evict(), 1)
    assert.deepEqual(fs.readdirSync(dir), [b.name])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
