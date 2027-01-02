import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { ApiMediaItem, LiveChannelDTO } from './apiClient.ts'
import type { TitleItem } from './catalog.ts'
import { dedupeSameChannelVariants } from './sportsSearch.ts'
import {
  classifyLiveChannelFamily,
  classifyLiveChannelTabCategory,
  dedupeChannelsByFamily,
  dedupeLiveHighlightsByFamily,
  deduplicateCatalogItems,
  findBestPlayableSearchMatch,
  interleaveAllSources,
  isLocalLiveChannel,
  isNonEnglishBroadcastChannel,
  matchesNavSearchFilter,
  normalizeCatalogTitle,
  rankAllChannelsWithPriority,
  rankDirectoryChannels,
  resolveNavSearchConfig,
  selectAfricanItemsForHome,
  selectEpgChannelsWithPinnedPriority,
  selectNetflixTopRatedForHome,
  selectPinnedHomeChannels,
  selectPopularConnectedForHome,
  selectRealMoviesForView,
  selectRealSeriesForView,
  selectRecentChannels,
  sourceBucketKey,
} from './mediaSeparation.ts'

function mkItem(overrides: Partial<TitleItem> & { provider?: string; trendingScore?: number; originCountry?: string }): TitleItem {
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
    ...(overrides.originCountry ? { originCountry: overrides.originCountry } : {}),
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

  it('adapts connected selection as user watch history builds while preserving cold-start order', () => {
    const refA = mkItem({ id: 'trakt_a', title: 'Action Hit', format: 'movie', genres: ['Action'], trendingScore: 95 })
    const refB = mkItem({ id: 'trakt_b', title: 'Sci-Fi Gem', format: 'movie', genres: ['Sci-Fi'], trendingScore: 84 })
    const vodA = mkItem({ id: 'viu_a', title: 'Action Hit', format: 'movie', genres: ['Action'], provider: 'iptv' })
    const vodB = mkItem({ id: 'viu_b', title: 'Sci-Fi Gem', format: 'movie', genres: ['Sci-Fi'], provider: 'iptv' })

    const coldStart = selectPopularConnectedForHome([refA, refB], [vodA, vodB], {
      topGenres: ['Sci-Fi'],
      topChannels: [],
      topLeagues: [],
      preferredOrigin: 'real',
      signalStrength: 1,
    })
    assert.equal(coldStart.popularMovies[0].id, 'viu_a')

    const adapted = selectPopularConnectedForHome([refA, refB], [vodA, vodB], {
      topGenres: ['Sci-Fi'],
      topChannels: [],
      topLeagues: [],
      preferredOrigin: 'real',
      signalStrength: 14,
    })
    assert.equal(adapted.popularMovies[0].id, 'viu_b')
  })

  it('enforces 70/30 local-origin vs watch-region mix and excludes Global Top 5 from regional watch slice', () => {
    const origin1 = { ...mkItem({ id: 'ke_1', title: '40 Sticks', originCountry: 'KE', trendingScore: 99 }), isAfrican: true, isLocalOrigin: true }
    const origin2 = { ...mkItem({ id: 'za_1', title: 'Blood & Water', originCountry: 'ZA', trendingScore: 98 }), isAfrican: true, isLocalOrigin: true }
    const origin3 = { ...mkItem({ id: 'ke_2', title: 'Crime and Justice', originCountry: 'KE', trendingScore: 97 }), isAfrican: true, isLocalOrigin: true }
    const watchGlobalTop = { ...mkItem({ id: 'ke_watch_dup', title: 'Stranger Things', format: 'series', originCountry: 'US', trendingScore: 140 }), isAfrican: true, isLocalOrigin: false }
    const watchLocal = { ...mkItem({ id: 'ke_watch_ok', title: 'Shogun', format: 'series', originCountry: 'US', trendingScore: 110 }), isAfrican: true, isLocalOrigin: false }

    assert.equal(normalizeCatalogTitle('S01E05 - 40 Sticks Multi-Sub (2025)'), '40sticks')

    const excludeTop = new Set(['series:strangerthings'])
    const picked = selectAfricanItemsForHome([watchGlobalTop, watchLocal, origin1, origin2, origin3], 4, excludeTop)
    assert.equal(picked.some((x) => x.id === 'ke_watch_dup'), false)
    assert.deepEqual(
      picked.map((x) => x.id),
      ['ke_1', 'za_1', 'ke_watch_ok', 'ke_2'],
    )
  })

  it('selects Netflix Top Rated items, surfaces connected playable matches first, and ranks by top-rated status + taste', () => {
    const nfTopPreview = {
      ...mkItem({ id: 'trakt_series_501', title: 'Dark', format: 'series', trendingScore: 95 }),
      provider: 'trakt_preview',
      isNetflix: true,
      isNetflixTopRated: true,
    }
    const nfPopularPreview = {
      ...mkItem({ id: 'trakt_movie_602', title: 'Carry-On', format: 'movie', trendingScore: 98 }),
      provider: 'trakt_preview',
      isNetflix: true,
      isNetflixTopRated: false,
    }
    const nfConnectedPlayable = {
      ...mkItem({ id: 'viu_series_99', title: 'Dark', format: 'series', provider: 'iptv', genres: ['Sci-Fi'] }),
    }
    const nonNetflix = mkItem({ id: 'trakt_movie_700', title: 'Non Netflix Film', format: 'movie', trendingScore: 120 })

    const selected = selectNetflixTopRatedForHome([nfPopularPreview, nonNetflix, nfTopPreview, nfConnectedPlayable], 10)
    assert.deepEqual(
      selected.map((x) => x.id),
      ['viu_series_99', 'trakt_movie_602'],
    )
  })

  it('selectNetflixTopRatedForHome balances live-action movies & series, excludes anime, and caps animation', () => {
    const pool = [
      ...Array.from({ length: 6 }, (_, i) => ({
        ...mkItem({
          id: `nf_anim_${i}`,
          title: `Netflix Toon ${i}`,
          format: 'series',
          genres: ['Animation', 'Comedy'],
          provider: 'iptv',
          trendingScore: 150 - i,
        }),
        isNetflixTopRated: true,
      })),
      ...Array.from({ length: 4 }, (_, i) => ({
        ...mkItem({
          id: `nf_anime_${i}`,
          title: `Netflix Anime ${i}`,
          format: 'series',
          origin: 'anime',
          category: 'anime',
          genres: ['Anime', 'Action'],
          provider: 'iptv',
          trendingScore: 160 - i,
        }),
        isNetflixTopRated: true,
      })),
      ...Array.from({ length: 4 }, (_, i) => ({
        ...mkItem({
          id: `nf_live_m_${i}`,
          title: `Live Movie ${i}`,
          format: 'movie',
          genres: ['Thriller', 'Drama'],
          provider: 'iptv',
          trendingScore: 90 - i,
        }),
        isNetflixTopRated: true,
      })),
      ...Array.from({ length: 4 }, (_, i) => ({
        ...mkItem({
          id: `nf_live_s_${i}`,
          title: `Live Series ${i}`,
          format: 'series',
          genres: ['Crime', 'Drama'],
          provider: 'iptv',
          trendingScore: 95 - i,
        }),
        isNetflixTopRated: true,
      })),
    ]

    const picked = selectNetflixTopRatedForHome(pool, 10)
    assert.equal(picked.length, 10)
    assert.equal(picked.some((it) => it.id.startsWith('nf_anime_')), false, 'Pure anime must be excluded from Netflix Top Rated')
    const animCount = picked.filter((it) => it.id.startsWith('nf_anim_')).length
    assert.equal(animCount, 2, 'Animation must be capped at 20% (2 of 10)')
    assert.deepEqual(
      picked.slice(0, 8).map((it) => it.id),
      ['nf_live_s_0', 'nf_live_m_0', 'nf_live_s_1', 'nf_live_m_1', 'nf_live_s_2', 'nf_live_m_2', 'nf_live_s_3', 'nf_live_m_3'],
    )
  })

  it('enriches connected Viu and SkyCast items with Trakt reference descriptions and genres', () => {
    const traktHit = mkItem({
      id: 'trakt_dune',
      title: 'Dune: Part Two',
      format: 'movie',
      genres: ['Sci-Fi', 'Adventure'],
      desc: 'Paul Atreides unites with Chani and the Fremen while seeking revenge.',
      trendingScore: 99,
    })
    const rawConnected = mkItem({
      id: 'viu_movie_999',
      title: 'Dune: Part Two (2024)',
      format: 'movie',
      provider: 'iptv',
      genres: ['Viu Movies', 'Movie'],
      desc: '',
    })
    const homePick = selectPopularConnectedForHome([traktHit], [rawConnected])
    assert.equal(homePick.popularMovies[0].desc, traktHit.desc)
    assert.deepEqual(homePick.popularMovies[0].genres, ['Sci-Fi', 'Adventure'])
  })

  it('hides homepage My Channels when user has no pinned channels and preserves all pinned items for horizontal scroll', () => {
    const channels = Array.from({ length: 12 }, (_, idx) => ({ id: `ch_${idx + 1}`, name: `Channel ${idx + 1}` }))
    assert.deepEqual(selectPinnedHomeChannels(channels, []), [])
    assert.deepEqual(selectPinnedHomeChannels(channels, ['missing_ch']), [])

    const tenPinned = channels.slice(0, 10).map((c) => c.id)
    const selected = selectPinnedHomeChannels(channels, tenPinned)
    assert.equal(selected.length, 10)
    assert.deepEqual(
      selected.map((c) => c.id),
      tenPinned,
    )
  })

  it('selects 10 local-first popular EPG channels by default and replaces defaults 1-for-1 when favourited', () => {
    const pool = [
      { id: 'us_1', name: 'CNN International', category: 'News', popular: true, popularityScore: 95 },
      { id: 'uk_1', name: 'BBC World News', category: 'News', popular: true, popularityScore: 92 },
      { id: 'ke_1', name: 'Citizen TV Kenya', category: 'Entertainment', popular: true, popularityScore: 80 },
      { id: 'ke_2', name: 'NTV Kenya', category: 'News', popular: true, popularityScore: 78 },
      { id: 'za_1', name: 'SuperSport PSL', category: 'Sports', popular: true, popularityScore: 90 },
      ...Array.from({ length: 12 }, (_, idx) => ({
        id: `global_${idx + 1}`,
        name: `Global Channel ${idx + 1}`,
        category: 'Entertainment',
        popular: true,
        popularityScore: 85 - idx,
      })),
    ]

    assert.equal(isLocalLiveChannel(pool[2]), true)
    assert.equal(isLocalLiveChannel(pool[0]), false)

    // 0 pinned -> 10 channels, local channels prioritized first
    const defaultEpg = selectEpgChannelsWithPinnedPriority(pool, [], [], 10)
    assert.equal(defaultEpg.length, 10)
    assert.deepEqual(
      defaultEpg.slice(0, 3).map((c) => c.id),
      ['za_1', 'ke_1', 'ke_2'],
    )

    // 2 pinned global channels -> replace 2 defaults first while keeping 10 total
    const twoPinned = selectEpgChannelsWithPinnedPriority(pool, ['global_8', 'us_1'], [], 10)
    assert.equal(twoPinned.length, 10)
    assert.deepEqual(
      twoPinned.slice(0, 4).map((c) => c.id),
      ['global_8', 'us_1', 'za_1', 'ke_1'],
    )
    assert.equal(twoPinned.filter((c) => c.id === 'us_1').length, 1)

    // All Channels directory ranks pinned first, then local, then popular (supports 10..30 slicing)
    const dirRanked = rankDirectoryChannels(pool, ['global_8'])
    assert.equal(dirRanked[0].id, 'global_8')
    assert.equal(dirRanked[1].id, 'za_1')
  })

  it('normalizes leading "The " and picks matching playable private VOD hits for Trakt cards', () => {
    assert.equal(normalizeCatalogTitle('The Polygamist'), 'polygamist')
    assert.equal(normalizeCatalogTitle('Polygamist (2024)'), 'polygamist')
    assert.equal(normalizeCatalogTitle('KE - The Polygamist (2024)'), 'polygamist')

    const deduped = deduplicateCatalogItems<ApiMediaItem>([
      mkItem({ id: 'trakt_series_1', title: 'The Polygamist', format: 'series', provider: 'trakt_preview' }) as ApiMediaItem,
      {
        ...mkItem({ id: 'viu_series_38379', title: 'Polygamist', format: 'series', provider: 'iptv' }),
        sources: [{ id: 's1', label: 'Viu', quality: 'HD', sourceType: 'direct_url', url: '/api/v1/user/viu/play?kind=series&code=38379' }],
      } as ApiMediaItem,
    ])
    assert.equal(deduped.length, 1)
    assert.equal(deduped[0].id, 'viu_series_38379')
    assert.equal(deduped[0].provider, 'iptv')

    const match = findBestPlayableSearchMatch('The Polygamist', 'series', [
      { id: 'viu_series_101', name: 'From Pole to Pole', format: 'series' },
      { id: 'viu_movie_202', name: 'The Polygamist', format: 'movie' },
      { id: 'viu_series_38379', name: 'Polygamist', format: 'series' },
    ])
    assert.equal(match?.id, 'viu_series_38379')

    const noMatch = findBestPlayableSearchMatch('Nonexistent Show XYZ', 'series', [
      { id: 'viu_series_101', name: 'From Pole to Pole', format: 'series' },
    ])
    assert.equal(noMatch, undefined)
  })

  it('keeps US and UK editions separate while collapsing US state affiliates and within-region clones', () => {
    assert.equal(classifyLiveChannelFamily('BBC News US'), 'news:bbcnews:us')
    assert.equal(classifyLiveChannelFamily('UK: BBC News HD'), 'news:bbcnews:uk')
    assert.notEqual(classifyLiveChannelFamily('Cartoon Network US'), classifyLiveChannelFamily('Cartoon Network UK'))

    for (const aff of ['CBS Florida', 'CBS Alaska', 'CBS Washington', 'CBS Miami']) {
      assert.equal(classifyLiveChannelFamily(aff), 'net:cbs:us')
    }
    assert.notEqual(classifyLiveChannelFamily('CBS Sports Network'), 'net:cbs:us')

    for (const name of ['UK: BBC News 1', 'UK: BBC News 2', 'UK: BBC News HD']) {
      assert.equal(classifyLiveChannelFamily(name), 'news:bbcnews:uk')
    }
    assert.notEqual(classifyLiveChannelFamily('BBC One London'), classifyLiveChannelFamily('BBC Two HD'))

    const channels = [
      { id: 'bbc_2', name: 'UK: BBC News 2', popularityScore: 60, popular: false, hasLiveEpg: true },
      { id: 'bbc_uk', name: 'UK: BBC News HD', popularityScore: 95, popular: true, tracked: true, hasLiveEpg: true },
      { id: 'cnn_intl', name: 'CNN International', popularityScore: 88, popular: true, hasLiveEpg: true },
    ]
    const chMap = new Map(channels.map((c) => [c.id, c]))

    const highlights = [
      { channelId: 'bbc_2', channelName: 'UK: BBC News 2', title: 'World News', isLiveNow: true, popularity: 80 },
      { channelId: 'bbc_uk', channelName: 'UK: BBC News HD', title: 'World News', isLiveNow: true, popularity: 80 },
      { channelId: 'cnn_intl', channelName: 'CNN International', title: 'Global Desk', isLiveNow: true, popularity: 79 },
    ]
    const deduped = dedupeLiveHighlightsByFamily(highlights, chMap)
    assert.equal(deduped.length, 2)
    assert.equal(deduped[0].channelId, 'bbc_uk')
    assert.equal(deduped[1].channelId, 'cnn_intl')

    const guidePicks = selectEpgChannelsWithPinnedPriority(channels, [], [], 10)
    assert.deepEqual(
      guidePicks.map((c) => c.id),
      ['bbc_uk', 'cnn_intl'],
    )
  })

  it('populates Live TV tabs accurately and prioritizes Entertainment, Sports, and News in All Channels', () => {
    assert.equal(classifyLiveChannelTabCategory({ name: 'UK: Sky Cinema Premiere', category: 'Movies' }), 'Movies')
    assert.equal(classifyLiveChannelTabCategory({ name: 'UK: MTV 90s', category: 'Live' }), 'Music')
    assert.equal(classifyLiveChannelTabCategory({ name: 'Cartoon Network HD', category: 'Children' }), 'Kids')
    assert.equal(classifyLiveChannelTabCategory({ name: 'France 24 English', category: 'World' }), 'News')
    assert.equal(classifyLiveChannelTabCategory({ name: 'Discovery Channel', category: 'Docs' }), 'Documentary')
    assert.equal(classifyLiveChannelTabCategory({ name: 'discovery+', category: 'Live' }), 'Sports')
    assert.equal(classifyLiveChannelTabCategory({ name: 'CNN International', category: 'Kids & Family' }), 'News')
    assert.equal(classifyLiveChannelTabCategory({ name: 'HBO East', category: 'Drama & Series' }), 'Entertainment')

    const pool = [
      { id: 'sp1', name: 'Sky Sports Premier League', category: 'Sports', popular: true, popularityScore: 220 },
      { id: 'sp2', name: 'TNT Sports 1', category: 'Sports', popular: true, popularityScore: 215 },
      { id: 'sp3', name: 'ESPN', category: 'Sports', popular: true, popularityScore: 210 },
      { id: 'sp4', name: 'beIN Sports 1', category: 'Sports', popular: true, popularityScore: 205 },
      { id: 'ent1', name: 'BBC One', category: 'Entertainment', popular: true, popularityScore: 150 },
      { id: 'ent2', name: 'ITV 1', category: 'Entertainment', popular: true, popularityScore: 148 },
      { id: 'ent3', name: 'FX', category: 'Entertainment', popular: true, popularityScore: 145 },
      { id: 'ent4', name: 'AMC', category: 'Entertainment', popular: true, popularityScore: 142 },
      { id: 'ent5', name: 'HBO', category: 'Movies', popular: true, popularityScore: 140 },
      { id: 'news1', name: 'CNN', category: 'News', popular: true, popularityScore: 138 },
      { id: 'news2', name: 'BBC News', category: 'News', popular: true, popularityScore: 136 },
      { id: 'kid1', name: 'Cartoon Network', category: 'Kids', popular: true, popularityScore: 132 },
    ]
    const allRanked = rankAllChannelsWithPriority(pool, [], [])
    const top10Cats = allRanked.slice(0, 10).map((c) => classifyLiveChannelTabCategory(c))
    const entCount = top10Cats.filter((c) => c === 'Entertainment' || c === 'Movies').length
    const spCount = top10Cats.filter((c) => c === 'Sports').length
    const newsCount = top10Cats.filter((c) => c === 'News').length
    assert.ok(entCount > spCount && spCount >= newsCount && newsCount >= 1, `unexpected mix: ${top10Cats.join(',')}`)

    const recent = selectRecentChannels(pool, ['kid1'], ['news2'])
    assert.equal(recent[0].id, 'kid1')
    assert.equal(recent[1].id, 'news2')
  })

  it('findBestPlayableSearchMatch requires exact title match and rejects sequels', () => {
    const cands = [
      { id: 'viu_1', name: 'Avatar: The Way of Water (2022)', format: 'movie' },
      { id: 'viu_2', name: 'Avatar (2009)', format: 'series' },
    ]
    assert.equal(findBestPlayableSearchMatch('Avatar', 'movie', cands), undefined)
    cands.push({ id: 'viu_3', name: 'Avatar (2009)', format: 'movie' })
    assert.equal(findBestPlayableSearchMatch('Avatar', 'movie', cands)?.id, 'viu_3')
  })

  it('promotes connected Viu/IPTV over CineHD in deduplicateCatalogItems and over Free TV in dedupeChannelsByFamily', () => {
    const dedupedVod = deduplicateCatalogItems([
      {
        id: 'tmdb_series_1399',
        title: 'Game of Thrones',
        type: 'Series',
        category: 'series',
        format: 'series',
        origin: 'real',
        provider: 'cinehd',
        badge: 'HD',
        genres: ['Drama'],
        rating: 'TV-MA',
        year: 2011,
        seasonsCount: 8,
        episodesCount: 73,
        duration: '55m',
        studio: 'HBO',
        quality: 'HD',
        desc: 'Noble families fight for control.',
        poster: 'https://img.example/got-p.jpg',
        backdrop: 'https://img.example/got-b.jpg',
        ambient: '',
        suggestions: [],
        sources: [{ id: 's1', mediaItemId: 'tmdb_series_1399', season: 1, episode: 1, episodeTitle: 'Ep 1', sourceType: 'iframe', url: 'https://free.example/got', label: 'CineHD', quality: 'HD' }],
      },
      {
        id: 'viu_series_999',
        title: 'Game of Thrones',
        type: 'Series',
        category: 'series',
        format: 'series',
        origin: 'real',
        provider: 'iptv',
        badge: 'VIU',
        genres: [],
        rating: 'TV-MA',
        year: 2011,
        seasonsCount: 8,
        episodesCount: 73,
        duration: '55m',
        studio: 'Viu',
        quality: '4K',
        desc: '',
        poster: '',
        backdrop: '',
        ambient: '',
        suggestions: [],
        sources: [{ id: 's2', mediaItemId: 'viu_series_999', season: 1, episode: 1, episodeTitle: 'Ep 1', sourceType: 'direct_url', url: '/api/v1/user/viu/play?kind=series&code=999', label: 'Viu', quality: '4K' }],
      },
    ] as ApiMediaItem[])
    assert.equal(dedupedVod.length, 1)
    assert.equal(dedupedVod[0].id, 'viu_series_999')
    assert.equal(dedupedVod[0].poster, 'https://img.example/got-p.jpg')
    assert.equal(dedupedVod[0].sources?.[0]?.url, '/api/v1/user/viu/play?kind=series&code=999')

    const chs = dedupeChannelsByFamily([
      { id: 'free_bbc', name: 'UK: BBC News HD', category: 'News', popularityScore: 99, hasLiveEpg: true, provider: 'free' },
      { id: 'viu_bbc', name: 'UK: BBC News', category: 'News', popularityScore: 20, hasLiveEpg: false, provider: 'viu' },
      { id: 'free_only', name: 'France 24 English', category: 'News', popularityScore: 70, hasLiveEpg: true, provider: 'free' },
    ] as Array<{ id: string; name: string; category: string; popularityScore: number; hasLiveEpg: boolean; provider?: string }>)
    const ids = chs.map((c) => c.id)
    assert.ok(ids.includes('viu_bbc'))
    assert.equal(ids.includes('free_bbc'), false)
    assert.ok(ids.includes('free_only'))
  })

  it('localizes search config and filtering per nav tab (Movies, Series, Anime, Channels)', () => {
    const moviesCfg = resolveNavSearchConfig('movies')
    assert.equal(moviesCfg.scope, 'vod')
    assert.equal(moviesCfg.format, 'movie')
    assert.equal(moviesCfg.includeChannels, false)
    assert.equal(moviesCfg.includeAnimeApi, false)
    assert.equal(moviesCfg.includeFreeStreamsApi, true)

    const seriesCfg = resolveNavSearchConfig('series')
    assert.equal(seriesCfg.scope, 'vod')
    assert.equal(seriesCfg.format, 'series')
    assert.equal(seriesCfg.includeChannels, false)
    assert.equal(seriesCfg.includeAnimeApi, false)

    const animeCfg = resolveNavSearchConfig('anime')
    assert.equal(animeCfg.scope, 'vod')
    assert.equal(animeCfg.includeChannels, false)
    assert.equal(animeCfg.includeAnimeApi, true)
    assert.equal(animeCfg.includeFreeStreamsApi, false)
    assert.equal(animeCfg.includeUserIptvVod, false)

    const channelsCfg = resolveNavSearchConfig('channels')
    assert.equal(channelsCfg.scope, 'live')
    assert.equal(channelsCfg.includeChannels, true)
    assert.equal(channelsCfg.includeFreeStreamsApi, false)

    const allCfg = resolveNavSearchConfig('all')
    assert.equal(allCfg.scope, 'all')
    assert.equal(allCfg.includeChannels, true)
    assert.equal(allCfg.includeAnimeApi, true)

    const movie = { id: 'm1', title: 'Dune', type: 'Movie', category: 'movies' as const, format: 'movie' as const, origin: 'real' as const, provider: 'cinehd' }
    const series = { id: 's1', title: 'Severance', type: 'Series', category: 'series' as const, format: 'series' as const, origin: 'real' as const, provider: 'cinehd' }
    const anime = { id: 'ax_1', title: 'Soul Land', type: 'Donghua', category: 'anime' as const, format: 'series' as const, origin: 'anime' as const, provider: 'ax' }
    const animeMovie = { id: 'ax_m1', title: 'Soul Land Movie', type: 'Donghua', category: 'movies' as const, format: 'movie' as const, origin: 'anime' as const, provider: 'ax' }

    assert.equal(matchesNavSearchFilter(movie, 'movies'), true)
    assert.equal(matchesNavSearchFilter(series, 'movies'), false)
    assert.equal(matchesNavSearchFilter(animeMovie, 'movies'), false)

    assert.equal(matchesNavSearchFilter(series, 'series'), true)
    assert.equal(matchesNavSearchFilter(movie, 'series'), false)
    assert.equal(matchesNavSearchFilter(anime, 'series'), false)

    assert.equal(matchesNavSearchFilter(anime, 'anime'), true)
    assert.equal(matchesNavSearchFilter(animeMovie, 'anime'), true)
    assert.equal(matchesNavSearchFilter(movie, 'anime'), false)

    assert.equal(matchesNavSearchFilter(movie, 'channels'), false)
    assert.equal(matchesNavSearchFilter(movie, 'all'), true)
    assert.equal(matchesNavSearchFilter(series, 'all'), true)
    assert.equal(matchesNavSearchFilter(anime, 'all'), true)
  })

  it('groups TUDN regional/language variants and flags non-English channels for spotlight exclusion', () => {
    assert.equal(classifyLiveChannelFamily('TUDN'), 'sport:tudn')
    assert.equal(classifyLiveChannelFamily('TUDN MX'), 'sport:tudn')
    assert.equal(classifyLiveChannelFamily('TUDN Latino'), 'sport:tudn')
    const grouped = dedupeChannelsByFamily([
      { id: 'tudn_1', name: 'TUDN', category: 'Sports', popularityScore: 60 },
      { id: 'tudn_2', name: 'TUDN MX', category: 'Sports', popularityScore: 55 },
      { id: 'tudn_3', name: 'TUDN Latino', category: 'Sports', popularityScore: 50 },
    ] as Array<{ id: string; name: string; category: string; popularityScore: number }>)
    assert.equal(grouped.length, 1)

    assert.equal(isNonEnglishBroadcastChannel({ name: 'TUDN', title: 'Contacto deportivo' }), true)
    assert.equal(isNonEnglishBroadcastChannel({ name: 'TUDN MX' }), true)
    assert.equal(isNonEnglishBroadcastChannel({ name: 'ESPN Deportes' }), true)
    assert.equal(isNonEnglishBroadcastChannel({ name: 'Telemundo' }), true)
    assert.equal(isNonEnglishBroadcastChannel({ name: 'Canal+' }), true)
    assert.equal(isNonEnglishBroadcastChannel({ name: 'beIN Sports AR' }), true)

    assert.equal(isNonEnglishBroadcastChannel({ name: 'Sky Sports Premier League' }), false)
    assert.equal(isNonEnglishBroadcastChannel({ name: 'ESPN' }), false)
    assert.equal(isNonEnglishBroadcastChannel({ name: 'TNT Sports 1' }), false)
    assert.equal(isNonEnglishBroadcastChannel({ name: 'BBC One' }), false)
    assert.equal(isNonEnglishBroadcastChannel({ name: 'France 24 English' }), false)
    assert.equal(isNonEnglishBroadcastChannel({ name: 'SuperSport Premier League' }), false)
  })

  it('collapses TUDN, Telemundo, Univision, UniMas, and Gol TV variants and wires Live TV & Sports dedupe', () => {
    const merged = dedupeSameChannelVariants([
      {
        id: 'tudn_1',
        name: 'TUDN',
        category: 'Sports',
        streamUrl: 'https://example.com/tudn1.m3u8',
        sourceType: 'hls',
        mirrors: [{ label: 'TUDN', streamUrl: 'https://example.com/tudn1.m3u8', sourceType: 'hls' }],
      },
      {
        id: 'tudn_2',
        name: 'TUDN MX',
        category: 'Sports',
        streamUrl: 'https://example.com/tudn2.m3u8',
        sourceType: 'hls',
        mirrors: [{ label: 'TUDN MX', streamUrl: 'https://example.com/tudn2.m3u8', sourceType: 'hls' }],
      },
      {
        id: 'tudn_3',
        name: 'TUDN Latino',
        category: 'Sports',
        streamUrl: 'https://example.com/tudn3.m3u8',
        sourceType: 'hls',
        mirrors: [{ label: 'TUDN Latino', streamUrl: 'https://example.com/tudn3.m3u8', sourceType: 'hls' }],
      },
      {
        id: 'tele_1',
        name: 'Telemundo',
        category: 'Entertainment',
        streamUrl: 'https://example.com/tele1.m3u8',
        sourceType: 'hls',
      },
      {
        id: 'tele_2',
        name: 'Telemundo East',
        category: 'Entertainment',
        streamUrl: 'https://example.com/tele2.m3u8',
        sourceType: 'hls',
      },
      {
        id: 'uni_1',
        name: 'Univision',
        category: 'Entertainment',
        streamUrl: 'https://example.com/uni1.m3u8',
        sourceType: 'hls',
      },
      {
        id: 'uni_2',
        name: 'Univisión Deportes',
        category: 'Sports',
        streamUrl: 'https://example.com/uni2.m3u8',
        sourceType: 'hls',
      },
      {
        id: 'unimas_1',
        name: 'UniMas',
        category: 'Entertainment',
        streamUrl: 'https://example.com/unimas1.m3u8',
        sourceType: 'hls',
      },
      {
        id: 'unimas_2',
        name: 'UniMás HD',
        category: 'Entertainment',
        streamUrl: 'https://example.com/unimas2.m3u8',
        sourceType: 'hls',
      },
      {
        id: 'gol_1',
        name: 'Gol TV',
        category: 'Sports',
        streamUrl: 'https://example.com/gol1.m3u8',
        sourceType: 'hls',
      },
      {
        id: 'gol_2',
        name: 'GolTV Español',
        category: 'Sports',
        streamUrl: 'https://example.com/gol2.m3u8',
        sourceType: 'hls',
      },
    ] as LiveChannelDTO[])
    assert.equal(merged.length, 5)
    assert.equal(merged.find((c) => /tudn/i.test(c.name))?.mirrors?.length, 3)
    assert.equal(merged.find((c) => /telemundo/i.test(c.name))?.mirrors?.length, 2)
    assert.equal(merged.find((c) => /univisi/i.test(c.name))?.mirrors?.length, 2)
    assert.equal(merged.find((c) => /unim/i.test(c.name))?.mirrors?.length, 2)
    assert.equal(merged.find((c) => /gol\s*tv/i.test(c.name))?.mirrors?.length, 2)

    const testDir = path.dirname(fileURLToPath(import.meta.url))
    const liveTvSrc = fs.readFileSync(path.resolve(testDir, '../islands/views/LiveTvView.tsx'), 'utf8')
    const sportsSrc = fs.readFileSync(path.resolve(testDir, '../islands/views/SportsView.tsx'), 'utf8')
    assert.ok(liveTvSrc.includes('dedupeKeepPinned'), 'LiveTvView directoryPool must dedupe non-pinned channels by family')
    assert.ok(sportsSrc.includes('dedupeChannelsByFamily('), 'SportsView must dedupe liveSportsChannels by family')
    assert.ok(sportsSrc.includes('!isNonEnglishBroadcastChannel('), 'SportsView channelCarousel must exclude non-English channels when English exist')
  })
})
