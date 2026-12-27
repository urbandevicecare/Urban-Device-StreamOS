import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { ApiMediaItem } from './apiClient.ts'
import {
  preloadTvArtwork,
  readTvSpaCache,
  resetTvSpaCacheForTest,
  TV_SPA_CACHE_TTL_MS,
  writeTvSpaCache,
} from './tvSpaCache.ts'

describe('tvSpaCache SWR store & artwork preloader', () => {
  it('persists, merges partial updates, slims catalog items, and expires cleanly', () => {
    const store = new Map<string, string>()
    const origLS = (globalThis as { localStorage?: Storage }).localStorage
    ;(globalThis as { localStorage?: Storage }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v)
      },
      removeItem: (k: string) => {
        store.delete(k)
      },
      clear: () => store.clear(),
      key: () => null,
      length: 0,
    } as Storage

    try {
      resetTvSpaCacheForTest()
      const t0 = 1_700_000_000_000
      const item: ApiMediaItem = {
        id: 'ah_test',
        title: 'Test Anime',
        format: 'series',
        type: 'Series',
        category: 'anime',
        origin: 'anime',
        badge: 'ANIME',
        year: 2025,
        rating: 'PG-13',
        quality: 'HD',
        studio: 'Studio',
        genres: ['Action'],
        ambient: '#111',
        poster: 'https://img.example/p.jpg',
        backdrop: 'https://img.example/b.jpg',
        desc: 'A'.repeat(340),
        suggestions: [],
        provider: 'ah',
        detailUrl: 'https://animeheaven.me/anime.php?test',
        episodesCount: 12,
        sources: [
          { id: 's1', mediaItemId: 'ah_test', season: 1, episode: 1, episodeTitle: 'Ep 1', sourceType: 'iframe', url: 'https://e/1', label: 'S1', quality: 'HD' },
        ],
      }
      writeTvSpaCache({ catalog: [item] }, t0)
      writeTvSpaCache({ replayLeagues: ['EPL', 'UCL'] }, t0 + 1000)

      const hit = readTvSpaCache(t0 + 2000)
      assert.ok(hit)
      assert.equal(hit.catalog.length, 1)
      assert.equal(hit.catalog[0].sources, undefined)
      assert.ok(hit.catalog[0].desc.length <= 280)
      assert.deepEqual(hit.replayLeagues, ['EPL', 'UCL'])

      // Expired cache returns null and removes storage entry
      assert.equal(readTvSpaCache(t0 + 1000 + TV_SPA_CACHE_TTL_MS + 1), null)
      assert.equal(store.size, 0)
    } finally {
      ;(globalThis as { localStorage?: Storage }).localStorage = origLS
      resetTvSpaCacheForTest()
    }
  })

  it('deduplicates preloadTvArtwork URLs and bounds concurrent Image loads', () => {
    const origImage = (globalThis as { Image?: typeof Image }).Image
    const started: Array<{ src: string; onload: (() => void) | null; onerror: (() => void) | null }> = []
    class FakeImage {
      decoding = ''
      onload: (() => void) | null = null
      onerror: (() => void) | null = null
      private _src = ''
      get src() {
        return this._src
      }
      set src(val: string) {
        this._src = val
        started.push(this)
      }
    }
    ;(globalThis as { Image?: unknown }).Image = FakeImage
    try {
      resetTvSpaCacheForTest()
      const q = preloadTvArtwork(
        [
          'https://img.example/1.jpg',
          'https://img.example/1.jpg',
          'https://img.example/2.jpg',
          'https://img.example/3.jpg',
          '',
          'javascript:alert(1)',
        ],
        2,
      )
      assert.equal(q, 3)
      assert.equal(started.length, 2)
      started[0].onload?.()
      assert.equal(started.length, 3)
      // Already queued URLs are skipped on subsequent calls
      assert.equal(preloadTvArtwork(['https://img.example/1.jpg', 'https://img.example/2.jpg'], 2), 0)
    } finally {
      ;(globalThis as { Image?: unknown }).Image = origImage
      resetTvSpaCacheForTest()
    }
  })
})
