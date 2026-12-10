// src/parse.ts on hand-written X answers (test/fixtures, invented people and example.com links).
// The shapes follow the GraphQL answers x.com gets (HomeTimeline, HomeLatestTimeline, TweetDetail,
// verify_credentials) as rettiwt-api types them; they are not recordings of real accounts.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { parseTimeline, segmentsOf, sized, toMe, toPost, unescapeText } from '../src/parse.ts'

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'))
const text = (p) => p.segments.map((s) => s.text).join('')

test('For you: posts in order, promoted posts, tombstones and people modules left out, cursors kept', () => {
  const t = parseTimeline(fixture('foryou'))
  assert.deepEqual(
    t.posts.map((p) => p.key),
    ['1001', '1002', '1003', '1005', '1006', '1007', '1009', '1010', '1011']
  )
  assert.equal(t.top, 'TOP-CURSOR-1')
  assert.equal(t.bottom, 'BOTTOM-CURSOR-1')
  assert.equal(t.focal, -1)
})

test('a plain post: author (new user shape), text with &amp;, hashtag, mention, expanded link, counts, state', () => {
  const p = parseTimeline(fixture('foryou')).posts[0]
  assert.equal(p.id, '1001')
  assert.equal(p.url, 'https://x.com/maraquell_dev/status/1001')
  assert.deepEqual(p.author, {
    id: '501',
    handle: 'maraquell_dev',
    name: 'Mara Quell',
    avatar: 'https://pbs.twimg.com/profile_images/1000000000000000001/maraquell_dev_bigger.jpg',
    verified: 'blue',
    protected: false
  })
  assert.equal(text(p), 'Shipping the new parser today & it handles #edgecases. Thanks @tobin_builds! Notes: example.com/notes/parser')
  assert.deepEqual(
    p.segments.filter((s) => s.t !== 'text'),
    [
      { t: 'tag', text: '#edgecases', tag: 'edgecases' },
      { t: 'mention', text: '@tobin_builds', handle: 'tobin_builds' },
      { t: 'link', text: 'example.com/notes/parser', href: 'https://example.com/notes/parser' }
    ]
  )
  assert.equal(p.createdAt, Date.parse('2026-12-09T08:15:00Z'))
  assert.deepEqual([p.replyCount, p.repostCount, p.likeCount, p.quoteCount, p.bookmarkCount, p.viewCount], [4, 7, 1520, 2, 9, 12345])
  assert.deepEqual([p.liked, p.reposted, p.bookmarked], [true, false, false])
  assert.equal(p.repostedBy, null)
  assert.equal(p.quoted, null)
})

test('four photos: the media link is not in the text; small and medium sizes; old user shape, business mark', () => {
  const p = parseTimeline(fixture('foryou')).posts[1]
  assert.equal(text(p), 'Four views of the workshop')
  assert.equal(p.media.length, 4)
  assert.deepEqual(p.media[0], {
    kind: 'photo',
    thumb: 'https://pbs.twimg.com/media/GfakePhoto1?format=jpg&name=small',
    full: 'https://pbs.twimg.com/media/GfakePhoto1?format=jpg&name=medium',
    width: 1200,
    height: 800,
    alt: 'Workbench, view 1',
    durationMs: null,
    video: null
  })
  assert.equal(p.media[1].height, 1200)
  assert.equal(p.author.name, 'Tobin Ashford')
  assert.equal(p.author.verified, 'business')
  assert.equal(p.author.avatar, 'https://pbs.twimg.com/profile_images/1000000000000000001/tobin_builds_bigger.jpg')
})

test('a repost: the original post, with who reposted it; the key stays the repost', () => {
  const p = parseTimeline(fixture('foryou')).posts[2]
  assert.equal(p.key, '1003')
  assert.equal(p.id, '1004')
  assert.equal(p.author.handle, 'nessavohr')
  assert.equal(p.repostedBy.handle, 'liobrandt')
  assert.equal(text(p), 'Bench test, take two')
  assert.equal(p.media[0].kind, 'video')
  assert.equal(p.media[0].durationMs, 42500)
  assert.equal(p.media[0].thumb, 'https://pbs.twimg.com/amplify_video_thumb/7101/img/FakeVideoThumb?format=jpg&name=small')
  // The best MP4 (here 720p, the fixture's best), never the m3u8 stream; keyed by media id and bitrate.
  assert.deepEqual(p.media[0].video, { key: '7101-2176000', url: 'https://video.twimg.com/amplify_video/7101/vid/avc1/1280x720/fake720.mp4?tag=14' })
  assert.equal(p.likeCount, 210)
})

test('a quote: the quoted post as a card, its link out of the text', () => {
  const p = parseTimeline(fixture('foryou')).posts[3]
  assert.equal(text(p), 'This is the way')
  assert.equal(p.quoted.id, '1001')
  assert.equal(p.quoted.quoted, null)
  assert.equal(p.quotedUnavailable, false)
  assert.equal(text(p.quoted).startsWith('Shipping the new parser'), true)
})

test('a long post comes whole from note_tweet, with its own entities', () => {
  const p = parseTimeline(fixture('foryou')).posts[4]
  assert.ok(text(p).length > 400, 'whole text')
  assert.ok(text(p).endsWith('#longread ends here.'))
  assert.deepEqual(p.segments.find((s) => s.t === 'tag'), { t: 'tag', text: '#longread', tag: 'longread' })
  assert.ok(!text(p).includes('x.com/i/web'), 'no "show more" link')
})

test('a reply: the leading mentions become "Replying to"', () => {
  const p = parseTimeline(fixture('foryou')).posts[5]
  assert.deepEqual(p.replyingTo, ['maraquell_dev', 'liobrandt'])
  assert.equal(text(p), 'Agreed, the cache helps')
  assert.equal(p.inReplyToId, '1001')
  assert.equal(p.conversationId, '1001')
})

test('a conversation module: its posts are joined; a single post is not', () => {
  const posts = parseTimeline(fixture('foryou')).posts
  assert.equal(posts[6].thread, 'home-conversation-1009')
  assert.equal(posts[7].thread, 'home-conversation-1009')
  assert.equal(text(posts[7]), 'It keeps the last page (2/2)')
  assert.equal(posts[0].thread, null)
})

test('a post behind visibility results; a GIF; no view count', () => {
  const p = parseTimeline(fixture('foryou')).posts[8]
  assert.equal(p.id, '1011')
  assert.equal(p.media[0].kind, 'gif')
  assert.deepEqual(p.media[0].video, { key: '7201-0', url: 'https://video.twimg.com/tweet_video/FakeGif1.mp4' })
  assert.equal(p.viewCount, null)
  assert.equal(text(p), 'Me today')
})

test('Following, with other instructions around the entries', () => {
  const t = parseTimeline(fixture('following'))
  assert.deepEqual(t.posts.map((p) => p.id), ['1009', '1004'])
  assert.equal(t.top, 'F-TOP')
  assert.equal(t.bottom, 'F-BOTTOM')
})

test('TweetDetail: ancestors, the post, replies (threads joined), the next-page cursor; no cursor from inside a module', () => {
  const t = parseTimeline(fixture('detail'), '3001')
  assert.deepEqual(t.posts.map((p) => p.id), ['3000', '3001', '3002', '3003', '3004'])
  assert.equal(t.focal, 1)
  assert.equal(t.bottom, 'DETAIL-BOTTOM-1')
  assert.equal(t.posts[2].thread, 'conversationthread-3002')
  assert.equal(t.posts[4].thread, null)
  assert.deepEqual(t.posts[1].replyingTo, ['liobrandt'])
  assert.equal(text(t.posts[1]), 'A small one, kept on disk')
})

test('verify_credentials answer', () => {
  assert.deepEqual(toMe(fixture('whoami')), {
    id: '501',
    handle: 'maraquell_dev',
    name: 'Mara Quell',
    avatar: 'https://pbs.twimg.com/profile_images/1000000000000000001/maraquell_dev_bigger.jpg'
  })
  assert.equal(toMe({}), null)
})

test('broken or unknown pieces leave the post out, never throw', () => {
  assert.equal(toPost(null), null)
  assert.equal(toPost({ __typename: 'TweetTombstone' }), null)
  assert.equal(toPost({ __typename: 'Tweet', rest_id: '1', legacy: { full_text: 'x' } }), null, 'no author')
  assert.deepEqual(parseTimeline({}).posts, [])
  assert.deepEqual(parseTimeline({ data: { home: { home_timeline_urt: { instructions: [{ entries: [null, {}, { content: 5 }] }] } } } }).posts, [])
  // Instructions somewhere X has not put them before.
  const moved = { data: { viewer: { timeline: { timeline: { instructions: fixture('following').data.home.home_timeline_urt.instructions } } } } }
  assert.equal(parseTimeline(moved).posts.length, 2)
})

test('text pieces: wrong indices, emoji before entities, a mention that is part of a longer word', () => {
  assert.equal(unescapeText('a &amp; b &lt;3 &gt; c &quot;q&quot; &#39;s'), 'a & b <3 > c "q" \'s')
  const segs = segmentsOf('😀😀 hi @sam and @samuel #go', { user_mentions: [{ screen_name: 'sam', indices: [6, 10] }, { screen_name: 'samuel', indices: [15, 22] }], hashtags: [{ text: 'go', indices: [99, 102] }] }, new Set())
  assert.deepEqual(
    segs.filter((s) => s.t !== 'text').map((s) => s.text),
    ['@sam', '@samuel', '#go']
  )
  assert.equal(segs.map((s) => s.text).join(''), '😀😀 hi @sam and @samuel #go')
  // A mention entity whose text only appears inside a longer handle is not linked there.
  const only = segmentsOf('hello @samuel', { user_mentions: [{ screen_name: 'sam', indices: [6, 10] }] }, new Set())
  assert.deepEqual(only, [{ t: 'text', text: 'hello @samuel' }])
  assert.equal(sized('https://pbs.twimg.com/media/Abc.png', 'small'), 'https://pbs.twimg.com/media/Abc?format=png&name=small')
  assert.equal(sized('https://pbs.twimg.com/media/Abc?format=jpg&name=small', 'medium'), 'https://pbs.twimg.com/media/Abc?format=jpg&name=small')
})
