import assert from 'node:assert/strict'
import test from 'node:test'
import type { TitleItem } from './catalog.ts'
import { balanceAnimeProviders, emptyWatchPrefs, rankTitlesByTaste } from './personalization.ts'

function makeAnimeTitle(
  id: string,
  provider: 'ah' | 'ld' | 'tmdb',
  trendingScore: number,
  priorityTags: string[] = [],
): TitleItem & { provider: string; trendingScore: number; priorityTags: string[] } {
  return {
    id,
    title: id,
    type: provider === 'ld' ? 'Donghua' : provider === 'ah' ? 'Anime' : 'Series',
    category: 'anime',
    format: 'series',
    origin: provider === 'tmdb' ? 'real' : 'anime',
    provider,
    genres: ['Action'],
    rating: 'TV-14',
    year: 2025,
    episodesCount: 12,
    studio: provider === 'ah' ? 'AnimeHeaven' : provider === 'ld' ? 'LuciferDonghua' : 'HBO',
    quality: 'HD',
    desc: '',
    poster: '',
    backdrop: '',
    ambient: '',
    suggestions: [],
    trendingScore,
    priorityTags,
  }
}

test('balanceAnimeProviders interleaves AnimeHeaven and LuciferDonghua at a 60/40 ratio', () => {
  const input = [
    makeAnimeTitle('ld_1', 'ld', 151),
    makeAnimeTitle('ld_2', 'ld', 150),
    makeAnimeTitle('ld_3', 'ld', 149),
    makeAnimeTitle('ld_4', 'ld', 148),
    makeAnimeTitle('ah_1', 'ah', 147),
    makeAnimeTitle('ah_2', 'ah', 146),
    makeAnimeTitle('ah_3', 'ah', 145),
    makeAnimeTitle('ah_4', 'ah', 144),
    makeAnimeTitle('ah_5', 'ah', 143),
    makeAnimeTitle('ah_6', 'ah', 142),
  ]

  const balanced = balanceAnimeProviders(input)
  assert.deepEqual(
    balanced.map((x) => x.id),
    ['ah_1', 'ah_2', 'ld_1', 'ah_3', 'ld_2', 'ah_4', 'ah_5', 'ld_3', 'ah_6', 'ld_4'],
  )

  const top10Ah = balanced.slice(0, 10).filter((x) => x.provider === 'ah').length
  const top10Ld = balanced.slice(0, 10).filter((x) => x.provider === 'ld').length
  assert.equal(top10Ah, 6)
  assert.equal(top10Ld, 4)
})

test('balanceAnimeProviders keeps non-anime positions intact while balancing anime slots', () => {
  const input = [
    makeAnimeTitle('real_1', 'tmdb', 160),
    makeAnimeTitle('ld_1', 'ld', 151),
    makeAnimeTitle('ld_2', 'ld', 150),
    makeAnimeTitle('real_2', 'tmdb', 149),
    makeAnimeTitle('ah_1', 'ah', 140),
    makeAnimeTitle('ah_2', 'ah', 139),
    makeAnimeTitle('ah_3', 'ah', 138),
  ]

  const balanced = balanceAnimeProviders(input)
  assert.equal(balanced[0].id, 'real_1')
  assert.equal(balanced[3].id, 'real_2')
  assert.deepEqual(
    balanced.filter((x) => x.origin === 'anime').map((x) => x.id),
    ['ah_1', 'ah_2', 'ld_1', 'ah_3', 'ld_2'],
  )
})

test('rankTitlesByTaste preserves 60/40 provider balance instead of letting double-tagged LD dominate top slots', () => {
  const input = [
    makeAnimeTitle('ld_1', 'ld', 151, ['popular_today', 'latest_release']),
    makeAnimeTitle('ld_2', 'ld', 150, ['popular_today', 'latest_release']),
    makeAnimeTitle('ld_3', 'ld', 149, ['popular_today', 'latest_release']),
    makeAnimeTitle('ah_1', 'ah', 138, ['latest_release']),
    makeAnimeTitle('ah_2', 'ah', 137, ['popular_today']),
    makeAnimeTitle('ah_3', 'ah', 136, ['popular_today']),
  ]

  const ranked = rankTitlesByTaste(input, {
    topGenres: [],
    topChannels: [],
    topLeagues: [],
    preferredOrigin: null,
  })
  assert.deepEqual(
    ranked.slice(0, 5).map((x) => x.id),
    ['ah_2', 'ah_3', 'ld_1', 'ah_1', 'ld_2'],
  )
  assert.equal(emptyWatchPrefs().genreCounts && ranked.length, 6)
})
