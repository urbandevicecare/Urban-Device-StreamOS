import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildSeasonAccordionGroups,
  filterSeasonEpisodes,
  inferSeasonFromText,
  mapAnimeDetailsToEpisodes,
} from './seasons.ts'
import type { ApiMediaItem } from './apiClient.ts'

test('inferSeasonFromText parses Season N, Nth Season, ordinal words, Part II, and Final Season', () => {
  assert.deepEqual(inferSeasonFromText('Swallowed Star Season 4 (2023)'), {
    seasonNumber: 4,
    partNumber: 0,
    label: 'Season 4',
    subtitle: '',
  })
  assert.deepEqual(inferSeasonFromText('Solo Leveling Season 2: Arise from the Shadow'), {
    seasonNumber: 2,
    partNumber: 0,
    label: 'Season 2',
    subtitle: 'Arise from the Shadow',
  })
  assert.deepEqual(inferSeasonFromText('Attack on Titan 3rd Season: Part II'), {
    seasonNumber: 3,
    partNumber: 2,
    label: 'Season 3 • Part 2',
    subtitle: '',
  })
  assert.deepEqual(inferSeasonFromText('Haikyuu!! Second Season'), {
    seasonNumber: 2,
    partNumber: 0,
    label: 'Season 2',
    subtitle: '',
  })
  assert.deepEqual(inferSeasonFromText('Attack on Titan The Final Season: Part II'), {
    seasonNumber: 4,
    partNumber: 2,
    label: 'Final Season • Part 2',
    subtitle: '',
  })
})

test('mapAnimeDetailsToEpisodes splits Swallowed Star S2&S3 and filters hidden missing episodes', () => {
  const mapped = mapAnimeDetailsToEpisodes(
    {
      id: 'ld_swallowed-star-season-2',
      provider: 'ld',
      detailUrl: 'https://luciferdonghua.in/anime/swallowed-star-season-2/',
      title: 'Swallowed Star Season 2 & 3',
      desc: '',
      genre: 'Donghua',
      rating: '★ 9',
      year: '2022',
      poster: '',
      banner: '',
      totalEps: 28,
      episodes: [
        { number: '28', numericNum: 28, title: 'Swallowed Star Season 2 Episode 28', target: 'https://ld/ep-28', timeAgo: '' },
        { number: '27', numericNum: 27, title: 'Swallowed Star Season 2 Episode 27', target: 'https://ld/ep-27', timeAgo: '' },
        { number: '26', numericNum: 26, title: 'Swallowed Star Season 2 Episode 26', target: 'https://ld/ep-26', timeAgo: '' },
      ],
    },
    {
      mediaItemId: 'ld_swallowed-star-season-2',
      hiddenEpisodes: [
        { mediaItemId: 'ld_swallowed-star-season-2', season: 3, episode: 27, target: 'https://ld/ep-27' },
      ],
    },
  )

  assert.equal(mapped.length, 2)
  assert.deepEqual(
    mapped.map((e) => [e.season, e.ep]),
    [
      [3, 28],
      [2, 26],
    ],
  )
})

test('buildSeasonAccordionGroups orders sibling seasons chronologically and filterSeasonEpisodes filters without range slicing', () => {
  const baseItem: ApiMediaItem = {
    id: 'ah_ab3hd',
    title: 'Solo Leveling Season 2: Arise from the Shadow',
    type: 'Anime',
    category: 'anime',
    format: 'series',
    origin: 'anime',
    provider: 'ah',
    detailUrl: 'https://animeheaven.me/anime.php?ab3hd',
    genres: ['Action'],
    rating: 'HD',
    year: 2025,
    seasonsCount: 2,
    episodesCount: 13,
    studio: 'AnimeHeaven',
    quality: 'HD',
    desc: '',
    poster: '',
    backdrop: '',
    ambient: '',
    suggestions: [],
  }

  const groups = buildSeasonAccordionGroups({
    item: baseItem,
    baseEpisodes: [],
    apiSeasons: [
      {
        seasonKey: 's2',
        seasonNumber: 2,
        label: 'Season 2',
        subtitle: 'Arise from the Shadow',
        mediaItemId: 'ah_ab3hd',
        provider: 'ah',
        detailUrl: 'https://animeheaven.me/anime.php?ab3hd',
        episodesCount: 13,
        isCurrent: true,
      },
      {
        seasonKey: 's1',
        seasonNumber: 1,
        label: 'Season 1',
        mediaItemId: 'ah_hnqk1',
        provider: 'ah',
        detailUrl: 'https://animeheaven.me/anime.php?hnqk1',
        episodesCount: 12,
        isCurrent: false,
      },
    ],
    episodesByKey: {
      s2: [
        { season: 2, ep: 1, title: "You Aren't E-Rank", duration: '24m', progress: 0 },
        { season: 2, ep: 12, title: 'Arise', duration: '24m', progress: 0 },
      ],
    },
  })

  assert.deepEqual(
    groups.map((g) => g.seasonNumber),
    [1, 2],
  )
  assert.equal(groups[1].subtitle, 'Arise from the Shadow')
  assert.equal(filterSeasonEpisodes(groups[1].episodes, '12').length, 1)
  assert.equal(filterSeasonEpisodes(groups[1].episodes, 'arise').length, 1)
})

test('buildSeasonAccordionGroups preserves exact season showTitle for playback resolution', () => {
  const baseItem: ApiMediaItem = {
    id: 'ah_mv1ee',
    title: 'Blue Lock',
    type: 'Anime',
    category: 'anime',
    format: 'series',
    origin: 'anime',
    provider: 'ah',
    detailUrl: 'https://animeheaven.me/anime.php?mv1ee',
    genres: ['Action'],
    rating: 'HD',
    year: 2024,
    seasonsCount: 2,
    episodesCount: 38,
    studio: 'AnimeHeaven',
    quality: 'HD',
    desc: '',
    poster: '',
    backdrop: '',
    ambient: '',
    suggestions: [],
  }

  const groups = buildSeasonAccordionGroups({
    item: baseItem,
    baseEpisodes: [],
    apiSeasons: [
      {
        seasonKey: 's1',
        seasonNumber: 1,
        label: 'Season 1',
        showTitle: 'Blue Lock',
        mediaItemId: 'ah_mv1ee',
        provider: 'ah',
        detailUrl: 'https://animeheaven.me/anime.php?mv1ee',
        episodesCount: 24,
        isCurrent: true,
      },
      {
        seasonKey: 's2',
        seasonNumber: 2,
        label: 'Season 2',
        subtitle: 'U-20 Japan',
        showTitle: 'Blue Lock Season 2',
        mediaItemId: 'ha_blue-lock-season-2-jkfxhs',
        provider: 'ha',
        detailUrl: 'https://hianimes.se/anime/blue-lock-season-2-jkfxhs',
        episodesCount: 14,
        isCurrent: false,
      },
    ],
  })

  assert.equal(groups.length, 2)
  assert.equal(groups[1].showTitle, 'Blue Lock Season 2')
  assert.equal(groups[1].subtitle, 'U-20 Japan')

  const mappedArc = mapAnimeDetailsToEpisodes(
    {
      id: 'ah_adead',
      provider: 'ah',
      detailUrl: 'https://animeheaven.me/anime.php?adead',
      title: 'Blue Lock vs. U-20 Japan',
      desc: '',
      genre: 'Anime',
      rating: 'HD',
      year: '2024',
      poster: '',
      banner: '',
      totalEps: 1,
      episodes: [
        { season: 1, number: '1', numericNum: 1, title: 'Blue Lock vs. U-20 Japan - Episode 1', target: 'hash1', timeAgo: '' },
      ],
    },
    {
      mediaItemId: 'ah_adead',
      fallbackSeason: 2,
    },
  )
  assert.equal(mappedArc[0].season, 2)
  assert.equal(mappedArc[0].seasonLabel, 'Season 2')
})
