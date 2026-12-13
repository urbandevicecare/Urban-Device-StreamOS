import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { isAfricanSpotlightItem, selectAfricanItemsForHome } from './mediaSeparation.ts'
import {
  buildRotatingSpotlightPool,
  computeRemainingSpotlightDelayMs,
  getRotationEpoch,
  rotateWindowSlice,
  stepSpotlightIndex,
} from './spotlightCarousel.ts'
import type { ApiMediaItem } from './apiClient.ts'

function makeItem(id: string, title: string, overrides: Partial<ApiMediaItem> = {}): ApiMediaItem {
  return {
    id,
    title,
    type: overrides.type ?? 'Series',
    category: overrides.category ?? 'series',
    format: overrides.format ?? 'series',
    origin: overrides.origin ?? 'real',
    badge: overrides.badge ?? 'TRENDING',
    genres: overrides.genres ?? ['Drama'],
    rating: 'HD',
    year: 2026,
    episodesCount: 10,
    studio: 'Studio',
    quality: '4K',
    desc: 'Desc',
    poster: `https://img.example/${id}.jpg`,
    backdrop: `https://img.example/${id}-bg.jpg`,
    ambient: '#111',
    suggestions: [],
    ...overrides,
  }
}

describe('Rotating spotlight carousel & Kenyan/South African regional picks', () => {
  it('interleaves categories cleanly without duplicates and steps indices modulo total', () => {
    const seriesPool = [
      makeItem('s1', 'Severance'),
      makeItem('s2', 'Shaka iLembe', { isAfrican: true, originCountry: 'KE/ZA' }),
    ]
    const moviePool = [
      makeItem('m1', 'Dune: Part Two', { format: 'movie', category: 'movies' }),
      makeItem('m2', 'Severance'), // duplicate normalized title -> skipped
    ]
    const animePool = [makeItem('a1', 'Solo Leveling', { origin: 'anime', category: 'anime' })]

    const pool = buildRotatingSpotlightPool([seriesPool, moviePool, animePool], 6)
    assert.deepEqual(
      pool.map((x) => x.id),
      ['s1', 'm1', 'a1', 's2'],
    )

    assert.equal(stepSpotlightIndex(0, 4, 1), 1)
    assert.equal(stepSpotlightIndex(3, 4, 1), 0)
    assert.equal(stepSpotlightIndex(0, 4, -1), 3)
    assert.equal(stepSpotlightIndex(0, 0, 1), 0)
  })

  it('detects Kenya, South Africa, and African titles and prioritizes playable accounts over previews', () => {
    const previewKe = makeItem('trakt_series_901', 'Country Queen', {
      provider: 'trakt_preview',
      isAfrican: true,
      originCountry: 'KE',
      badge: 'POPULAR LOCALLY',
      genres: ['African', 'Kenya & SA'],
    })
    const playableZa = makeItem('viu_series_101', 'Blood & Water', {
      provider: 'iptv',
      originCountry: 'ZA',
      genres: ['African', 'South Africa'],
    })
    const globalItem = makeItem('trakt_movie_1', 'Gladiator II', {
      format: 'movie',
      provider: 'trakt_preview',
      genres: ['Action'],
    })

    assert.equal(isAfricanSpotlightItem(previewKe), true)
    assert.equal(isAfricanSpotlightItem(playableZa), true)
    assert.equal(isAfricanSpotlightItem(globalItem), false)

    const picked = selectAfricanItemsForHome([previewKe, globalItem, playableZa])
    assert.deepEqual(
      picked.map((x) => x.id),
      ['viu_series_101', 'trakt_series_901'],
    )
  })

  it('cycles candidate pools across time windows while keeping top hits pinned when requested', () => {
    const items = ['t1', 't2', 't3', 't4', 't5', 't6', 't7', 't8']
    assert.deepEqual(rotateWindowSlice(items, 0, 2, 2, 6), ['t1', 't2', 't3', 't4', 't5', 't6', 't7', 't8'])
    assert.deepEqual(rotateWindowSlice(items, 1, 2, 2, 6), ['t1', 't2', 't5', 't6', 't3', 't4', 't7', 't8'])
    assert.deepEqual(rotateWindowSlice(items, 1, 0, 3, 6), ['t4', 't5', 't6', 't1', 't2', 't3', 't7', 't8'])
    assert.equal(getRotationEpoch(12 * 60 * 60 * 1000, 6 * 60 * 60 * 1000), 2)
  })

  it('enforces full spotlight slide interval before advancing again', () => {
    assert.equal(computeRemainingSpotlightDelayMs(10000, 12000, 7500), 5500)
    assert.equal(computeRemainingSpotlightDelayMs(10000, 17450, 7500), 0)
    assert.equal(computeRemainingSpotlightDelayMs(10000, 19000, 7500), 0)
    assert.equal(computeRemainingSpotlightDelayMs(0, 19000, 7500), 7500)
  })
})
