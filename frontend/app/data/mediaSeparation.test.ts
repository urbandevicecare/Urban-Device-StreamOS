import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { TitleItem } from './catalog.ts'
import {
  deduplicateCatalogItems,
  interleaveAllSources,
  normalizeCatalogTitle,
  selectPopularConnectedForHome,
  selectRealMoviesForView,
  selectRealSeriesForView,
  sourceBucketKey,
} from './mediaSeparation.ts'

function mkItem(overrides: Partial<TitleItem> & { provider?: string; trendingScore?: number }): TitleItem {
  return {
    id: overrides.id ?? 'item_1',
    title: overrides.title ?? 'Sample Title',
    type: overrides.type ?? 'Movie',
    category: overrides.category ?? 'movies',
    format: overrides.format ?? 'movie',
    origin: overrides.origin ?? 'real',
    badge: overrides.badge ?? 'HD',
    genres: overrides.genres ?? ['Action'],
    rating: overrides.rating ?? 'PG-13',
    year: overrides.year ?? 2025,
    episodesCount: overrides.episodesCount ?? 1,
    studio: overrides.studio ?? 'Studio',
    quality: overrides.quality ?? '1080p',
    desc: overrides.desc ?? 'Sample description',
    poster: '',
    backdrop: '',
    ambient: 'rgba(0,0,0,0.4)',
    suggestions: [],
    ...(overrides.provider ? { provider: overrides.provider } : {}),
    ...(overrides.trendingScore ? { trendingScore: overrides.trendingScore } : {}),
  } as TitleItem
}

describe('mediaSeparation & Trakt-prioritized Viu/SkyCast routing', () => {
  const animeMovie = mkItem({
    id: 'ah_97wef',
    title: 'Blue Lock The Movie - Episode Nagi',
    format: 'movie',
    origin: 'anime',
    provider: 'ah',
    genres: ['Anime', 'Sports'],
  })
  const animeSeries = mkItem({
    id: 'ah_mv1ee',
    title: 'Blue Lock',
    format: 'series',
    origin: 'anime',
    provider: 'ah',
    genres: ['Anime', 'Action'],
  })
  const traktMovie1 = mkItem({
    id: 'tmdb_dune2',
    title: 'Dune: Part Two',
    format: 'movie',
    origin: 'real',
    genres: ['Sci-Fi', 'Action'],
    trendingScore: 95,
  })
  const traktMovie2 = mkItem({
    id: 'tmdb_alien',
    title: 'Alien: Romulus',
    format: 'movie',
    origin: 'real',
    genres: ['Sci-Fi', 'Thriller'],
    trendingScore: 70,
  })
  const traktSeries = mkItem({
    id: 'tmdb_severance',
    title: 'Severance',
    format: 'series',
    origin: 'real',
    genres: ['Sci-Fi', 'Thriller'],
    trendingScore: 92,
  })

  it('excludes anime movies & anime series from Movies and Series views when disconnected', () => {
    const resM = selectRealMoviesForView([animeMovie, animeSeries, traktMovie1, traktMovie2], [], false)
    assert.equal(resM.mode, 'trakt_preview')
    assert.deepEqual(
      resM.items.map((i) => i.id),
      ['tmdb_dune2', 'tmdb_alien'],
    )

    const resS = selectRealSeriesForView([animeMovie, animeSeries, traktSeries], [], false)
    assert.equal(resS.mode, 'trakt_preview')
    assert.deepEqual(
      resS.items.map((i) => i.id),
      ['tmdb_severance'],
    )
  })

  it('populates real connected Viu/SkyCast items and boosts Trakt trending matches first', () => {
    const privateOther = mkItem({
      id: 'iptv_vod_xt_101',
      title: 'IR - Unknown Regional Film (2020)',
      format: 'movie',
      origin: 'real',
      provider: 'iptv',
    })
    const privateTraktMatch = mkItem({
      id: 'iptv_vod_xt_202',
      title: '4K-TOP - Dune: Part Two (2024)',
      format: 'movie',
      origin: 'real',
      provider: 'iptv',
    })
    const privateSeriesMatch = mkItem({
      id: 'iptv_series_xt_303',
      title: '4K-NF - Severance (2025) (US)',
      format: 'series',
      origin: 'real',
      provider: 'iptv',
    })
    const privateSeriesOther = mkItem({
      id: 'viu_series_404',
      title: 'Local Drama',
      format: 'series',
      origin: 'real',
      provider: 'iptv',
    })

    const resM = selectRealMoviesForView([traktMovie1, traktMovie2, animeMovie], [privateOther, privateTraktMatch], true)
    assert.equal(resM.mode, 'connected')
    assert.deepEqual(
      resM.items.map((i) => i.id),
      ['iptv_vod_xt_202', 'iptv_vod_xt_101'],
    )

    const resS = selectRealSeriesForView(
      [traktSeries, animeSeries],
      [privateSeriesOther, privateSeriesMatch],
      true,
    )
    assert.equal(resS.mode, 'connected')
    assert.deepEqual(
      resS.items.map((i) => i.id),
      ['iptv_series_xt_303', 'viu_series_404'],
    )
  })

  it('interleaveAllSources pulls from every active source bucket for Explore by Genre', () => {
    const pool = [
      mkItem({ id: 'ah_1', origin: 'anime', provider: 'ah' }),
      mkItem({ id: 'ah_2', origin: 'anime', provider: 'ah' }),
      mkItem({ id: 'ld_1', origin: 'anime', provider: 'ld' }),
      mkItem({ id: 'ha_1', origin: 'anime', provider: 'ha' }),
      mkItem({ id: 'trakt_1', origin: 'real' }),
      mkItem({ id: 'iptv_1', origin: 'real', provider: 'iptv' }),
    ]
    const mixed = interleaveAllSources(pool)
    const firstFiveBuckets = mixed.slice(0, 5).map(sourceBucketKey)
    assert.deepEqual(new Set(firstFiveBuckets), new Set(['ah', 'ld', 'ha', 'trakt_real', 'iptv']))
  })

  it('deduplicates Spiderman / Spiderman 4K / Spider Man variants into one item with merged servers and picks popular home hero', () => {
    assert.equal(normalizeCatalogTitle('Spider-Man'), 'spiderman')
    assert.equal(normalizeCatalogTitle('Spider Man 4K'), 'spiderman')
    assert.equal(normalizeCatalogTitle('IR - Spiderman (2021)'), 'spiderman')

    const v1 = {
      ...mkItem({ id: 'viu_movie_1', title: 'Spiderman', format: 'movie', provider: 'iptv' }),
      sources: [{ id: 's1', mediaItemId: 'viu_movie_1', season: 1, episode: 1, episodeTitle: 'Spiderman', sourceType: 'direct_url' as const, url: '/api/v1/user/viu/play?kind=movie&code=1', label: 'Viu', quality: 'HD' }],
    }
    const v2 = {
      ...mkItem({ id: 'viu_movie_2', title: 'Spider Man 4K', format: 'movie', provider: 'iptv' }),
      sources: [{ id: 's2', mediaItemId: 'viu_movie_2', season: 1, episode: 1, episodeTitle: 'Spider Man 4K', sourceType: 'direct_url' as const, url: '/api/v1/user/viu/play?kind=movie&code=2', label: 'Viu 4K', quality: '4K' }],
    }
    const merged = deduplicateCatalogItems([v1, v2])
    assert.equal(merged.length, 1)
    assert.equal(merged[0].sources?.length, 2)

    const homePick = selectPopularConnectedForHome([traktMovie1, traktSeries], [v1, v2, mkItem({ id: 'viu_movie_3', title: 'Dune: Part Two', format: 'movie', provider: 'iptv' })])
    assert.equal(homePick.popularMovies[0].id, 'viu_movie_3')
    assert.equal(homePick.heroCandidate?.id, 'viu_movie_3')
  })

  it('ranks connected items by actual trendingScore instead of reference array index and matches leading article variants', () => {
    const lowerEarlierRef = mkItem({
      id: 'trakt_older',
      title: 'Alien: Romulus',
      format: 'movie',
      origin: 'real',
      trendingScore: 60,
    })
    const higherLaterRef = mkItem({
      id: 'trakt_hotter',
      title: 'The Gladiator II',
      format: 'movie',
      origin: 'real',
      trendingScore: 98,
    })
    const privateLower = mkItem({
      id: 'viu_older',
      title: 'Alien: Romulus',
      format: 'movie',
      provider: 'iptv',
    })
    const privateHigher = mkItem({
      id: 'viu_hotter',
      title: 'Gladiator II',
      format: 'movie',
      provider: 'iptv',
    })

    const homePick = selectPopularConnectedForHome([lowerEarlierRef, higherLaterRef], [privateLower, privateHigher])
    assert.deepEqual(
      homePick.popularMovies.map((m) => m.id),
      ['viu_hotter', 'viu_older'],
    )
    assert.equal(homePick.heroCandidate?.id, 'viu_hotter')
  })
})
