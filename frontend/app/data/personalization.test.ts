import assert from 'node:assert/strict'
import test from 'node:test'
import type { TitleItem } from './catalog.ts'
import {
  balanceAnimeProviders,
  computeTasteProfile,
  emptyWatchPrefs,
  rankSimilarDetailTitles,
  rankTitlesByTaste,
  recordTitleWatch,
  resolveAdaptiveAnimeCadence,
} from './personalization.ts'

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

test('balanceAnimeProviders interleaves AnimeHeaven and LuciferDonghua at a 75/25 ratio', () => {
  const input = [
    makeAnimeTitle('ld_1', 'ld', 151),
    makeAnimeTitle('ld_2', 'ld', 150),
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
    ['ah_1', 'ah_2', 'ah_3', 'ld_1', 'ah_4', 'ah_5', 'ah_6', 'ld_2'],
  )

  const top8Ah = balanced.slice(0, 8).filter((x) => x.provider === 'ah').length
  const top8Ld = balanced.slice(0, 8).filter((x) => x.provider === 'ld').length
  assert.equal(top8Ah, 6)
  assert.equal(top8Ld, 2)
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
    ['ah_1', 'ah_2', 'ah_3', 'ld_1', 'ld_2'],
  )
})

test('rankTitlesByTaste preserves 75/25 provider balance instead of letting double-tagged LD dominate top slots', () => {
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
    ranked.slice(0, 4).map((x) => x.id),
    ['ah_2', 'ah_3', 'ah_1', 'ld_1'],
  )
  assert.equal(emptyWatchPrefs().genreCounts && ranked.length, 6)
})

test('balanceAnimeProviders adapts cadence to user donghua affinity once watch history grows', () => {
  assert.deepEqual(resolveAdaptiveAnimeCadence(null), ['ah', 'ah', 'ah', 'ld'])
  assert.deepEqual(resolveAdaptiveAnimeCadence(0.1), ['ah', 'ah', 'ah', 'ah', 'ah', 'ah', 'ah', 'ah', 'ah', 'ld'])
  assert.deepEqual(resolveAdaptiveAnimeCadence(0.55), ['ah', 'ld'])
  assert.deepEqual(resolveAdaptiveAnimeCadence(0.85), ['ld', 'ld', 'ld', 'ah'])

  let prefs = emptyWatchPrefs()
  const ldSample = makeAnimeTitle('ld_s', 'ld', 140)
  const ahSample = makeAnimeTitle('ah_s', 'ah', 140)
  for (let i = 0; i < 4; i++) prefs = recordTitleWatch(prefs, ldSample)
  prefs = recordTitleWatch(prefs, ahSample)

  const profile = computeTasteProfile([ldSample, ahSample], prefs, [], [], [])
  assert.equal(profile.signalStrength, 5)
  assert.equal(profile.donghuaAffinity, 0.8)

  const pool = [
    makeAnimeTitle('ah_1', 'ah', 145),
    makeAnimeTitle('ah_2', 'ah', 144),
    makeAnimeTitle('ld_1', 'ld', 140),
    makeAnimeTitle('ld_2', 'ld', 139),
    makeAnimeTitle('ld_3', 'ld', 138),
  ]
  const adapted = rankTitlesByTaste(pool, profile)
  assert.deepEqual(
    adapted.slice(0, 4).map((x) => x.id),
    ['ld_1', 'ld_2', 'ld_3', 'ah_1'],
  )
})

test('smooth movie age decay allows top-trending matched 2022 hit to outrank weak 2024 film', () => {
  const fav2022: ReturnType<typeof makeAnimeTitle> = {
    ...makeAnimeTitle('mov_2022', 'tmdb', 150, ['popular_today']),
    format: 'movie',
    origin: 'real',
    genres: ['Sci-Fi'],
    year: 2022,
  }
  const weak2024: ReturnType<typeof makeAnimeTitle> = {
    ...makeAnimeTitle('mov_2024', 'tmdb', 85, ['latest_release']),
    format: 'movie',
    origin: 'real',
    genres: ['Comedy'],
    year: 2024,
  }
  const ranked = rankTitlesByTaste([weak2024, fav2022], {
    topGenres: ['Sci-Fi'],
    topChannels: [],
    topLeagues: [],
    preferredOrigin: 'real',
    signalStrength: 8,
  })
  assert.equal(ranked[0].id, 'mov_2022')
})

test('rankSimilarDetailTitles prioritizes matching genres, format, and learned taste', () => {
  const target: ReturnType<typeof makeAnimeTitle> = {
    ...makeAnimeTitle('viu_series_1', 'tmdb', 90),
    provider: 'viu',
    format: 'series',
    origin: 'real',
    genres: ['Thriller', 'Sci-Fi'],
  }
  const mismatch: ReturnType<typeof makeAnimeTitle> = {
    ...makeAnimeTitle('doc_1', 'tmdb', 150, ['popular_today']),
    format: 'movie',
    origin: 'real',
    genres: ['Romance'],
  }
  const exactMatch: ReturnType<typeof makeAnimeTitle> = {
    ...makeAnimeTitle('ser_match', 'tmdb', 110),
    format: 'series',
    origin: 'real',
    genres: ['Sci-Fi', 'Thriller'],
  }
  const ranked = rankSimilarDetailTitles(target, [mismatch, exactMatch], {
    topGenres: ['Sci-Fi'],
    topChannels: [],
    topLeagues: [],
    preferredOrigin: 'real',
    signalStrength: 8,
  })
  assert.equal(ranked[0].id, 'ser_match')
})
