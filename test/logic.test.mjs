// panel/logic.js: the panel's pure parts.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as L from '../panel/logic.js'

test('ages as x.com writes them', () => {
  const now = Date.parse('2026-12-10T12:00:00Z')
  assert.equal(L.ago(now - 2000, now), 'now')
  assert.equal(L.ago(now - 42_000, now), '42s')
  assert.equal(L.ago(now - 5 * 60_000, now), '5m')
  assert.equal(L.ago(now - 3 * 3600_000, now), '3h')
  assert.match(L.ago(Date.parse('2026-12-08T12:00:00Z'), now), /^Dec [78]$/)
  assert.match(L.ago(Date.parse('2025-06-02T12:00:00Z'), now), /^Jun [12], 2025$/)
  assert.equal(L.ago(0, now), '')
  assert.match(L.fullDate(Date.parse('2026-12-09T08:15:00Z')), /^\d{1,2}:15 [AP]M · Dec (8|9|10), 2026$/)
})

test('counts as x.com writes them', () => {
  assert.equal(L.compact(0), '')
  assert.equal(L.compact(999), '999')
  assert.equal(L.compact(1000), '1K')
  assert.equal(L.compact(1520), '1.5K')
  assert.equal(L.compact(1999), '1.9K')
  assert.equal(L.compact(12_345), '12K')
  assert.equal(L.compact(123_456), '123K')
  assert.equal(L.compact(2_340_000), '2.3M')
  assert.equal(L.duration(42_500), '0:43')
  assert.equal(L.duration(3_729_000), '1:02:09')
  assert.equal(L.newPosts(1), '1 new post')
  assert.equal(L.newPosts(5), '5 new posts')
  assert.equal(L.newPosts(140), '99+ new posts')
  assert.equal(L.newPosts(0), '')
})

test('links', () => {
  assert.equal(L.profileUrl('sam_doe'), 'https://x.com/sam_doe')
  assert.equal(L.tagUrl('édition'), 'https://x.com/hashtag/%C3%A9dition')
  assert.equal(L.cashUrl('ABC'), 'https://x.com/search?q=%24ABC')
})

test('a like changes every copy, quotes too, and counts once per copy', () => {
  const a = { id: '1', key: '1', liked: false, likeCount: 3 }
  const repost = { id: '1', key: 'r9', liked: false, likeCount: 3 }
  const quoting = { id: '2', key: '2', liked: false, likeCount: 0, quoted: { id: '1', liked: false, likeCount: 3 } }
  assert.equal(L.setToggle([[a, quoting], [repost]], '1', 'like', true), 3)
  assert.deepEqual([a.liked, a.likeCount, repost.likeCount, quoting.quoted.likeCount, quoting.likeCount], [true, 4, 4, 4, 0])
  assert.equal(L.setToggle([[a]], '1', 'like', true), 0, 'already liked: nothing moves')
  L.setToggle([[a]], '1', 'like', false)
  assert.equal(a.likeCount, 3)
  const b = { id: '5', bookmarked: false, bookmarkCount: 0 }
  L.setToggle([[b]], '5', 'bookmark', false)
  assert.equal(b.bookmarkCount, 0, 'never below zero')
})

test('pages without a post twice; the scroll anchor', () => {
  assert.deepEqual(L.appendPage([{ key: 'a' }, { key: 'b' }], [{ key: 'b' }, { key: 'c' }]).map((p) => p.key), ['a', 'b', 'c'])
  const cards = [{ key: 'a', top: 0, bottom: 100 }, { key: 'b', top: 100, bottom: 250 }, { key: 'c', top: 250, bottom: 400 }]
  assert.deepEqual(L.anchorOf(cards, 120), { key: 'b', offset: -20 })
  assert.equal(L.anchorOf(cards, 500), null)
})

test('sizes for a video loading without a known size', () => {
  assert.equal(L.size(0), '1 KB')
  assert.equal(L.size(850 * 1024), '850 KB')
  assert.equal(L.size(2.44 * 1024 * 1024), '2.4 MB')
  assert.equal(L.size(42 * 1024 * 1024), '42 MB')
})
