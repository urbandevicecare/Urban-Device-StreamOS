import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  buildHeroDescription,
  decideHudAutoHideAction,
  formatCardSummary,
  formatLiveTimeWindowLabel,
  formatMinutesLeftLabel,
  resolveLiveBackdropArt,
  resolveLiveHudMetadata,
  resolveVodHudMetadata,
} from './playerMeta.ts'

test('formatMinutesLeftLabel and formatLiveTimeWindowLabel format live durations cleanly', () => {
  const now = Date.parse('2026-12-13T18:37:00Z')
  assert.equal(formatMinutesLeftLabel('2026-12-13T19:00:00Z', now), '23 MIN LEFT')
  assert.equal(formatMinutesLeftLabel('2026-12-13T20:30:00Z', now), '1 HR 53 MIN LEFT')
  assert.ok(formatLiveTimeWindowLabel('2026-12-13T18:00:00Z', '2026-12-13T19:00:00Z', now).includes('23 MIN LEFT'))
})

test('resolveLiveHudMetadata selects current and next EPG slots cleanly', () => {
  const now = Date.parse('2026-12-13T18:30:00Z')
  const meta = resolveLiveHudMetadata({
    fallbackTitle: 'Cinema Premier',
    channel: {
      id: 'ch1',
      name: 'Cinema Premier',
      logoUrl: 'https://img.example/logo.png',
    },
    epgSlots: [
      {
        title: 'John Wick: Chapter 2',
        description: 'John is forced out of retirement by a former associate.',
        startTime: '2026-12-13T18:00:00Z',
        endTime: '2026-12-13T19:00:00Z',
        isLiveNow: true,
      },
      {
        title: 'John Wick: Chapter 3',
        description: 'On the run with a $14 million bounty.',
        startTime: '2026-12-13T19:00:00Z',
        endTime: '2026-12-13T20:00:00Z',
      },
    ],
    nowMs: now,
  })

  assert.equal(meta.badge, 'LIVE')
  assert.equal(meta.badgeLive, true)
  assert.equal(meta.title, 'John Wick: Chapter 2')
  assert.equal(meta.description, 'John is forced out of retirement by a former associate.')
  assert.equal(meta.thumbnail, 'https://img.example/logo.png')
  assert.equal(meta.nextUp?.label, 'Coming up next')
  assert.equal(meta.nextUp?.title, 'John Wick: Chapter 3')
  assert.ok((meta.nextUp?.meta ?? '').length > 0)
})

test('resolveVodHudMetadata keeps per-episode description and never repeats blanket series blurb', () => {
  const show = {
    id: 'bb1',
    title: 'Breaking Bad',
    format: 'series',
    desc: 'A high school chemistry teacher turns to cooking meth.',
    poster: 'https://img.example/poster.jpg',
  }

  const withBlanketFallbackOnly = resolveVodHudMetadata({
    item: show,
    fallbackTitle: 'Breaking Bad',
    season: 2,
    episodeNum: 4,
    activeEpisode: {
      season: 2,
      ep: 4,
      title: 'Down',
      description: 'A high school chemistry teacher turns to cooking meth.',
    },
    nextEpisode: { season: 2, ep: 5, title: 'Breakage' },
  })
  assert.equal(withBlanketFallbackOnly.badge, 'S2 E04')
  assert.equal(withBlanketFallbackOnly.description, '')
  assert.equal(withBlanketFallbackOnly.nextUp?.meta, 'S2 E05')
  assert.equal(withBlanketFallbackOnly.nextUp?.title, 'Breakage')

  const withFreshEpisodeMeta = resolveVodHudMetadata({
    item: show,
    fallbackTitle: 'Breaking Bad',
    season: 2,
    episodeNum: 4,
    activeEpisode: { season: 2, ep: 4, title: 'Episode 4' },
    fetchedEpisodeMeta: {
      episodeTitle: 'Down',
      episodeOverview: 'Jesse hits rock bottom after losing his house.',
      stillUrl: 'https://img.example/ep4-still.jpg',
      nextSeason: 2,
      nextEpisode: 5,
      nextTitle: 'Breakage',
    },
  })
  assert.equal(withFreshEpisodeMeta.title, 'Breaking Bad · Down')
  assert.equal(withFreshEpisodeMeta.description, 'Jesse hits rock bottom after losing his house.')
  assert.equal(withFreshEpisodeMeta.thumbnail, 'https://img.example/ep4-still.jpg')
  assert.equal(withFreshEpisodeMeta.nextUp?.meta, 'S2 E05')
  assert.equal(withFreshEpisodeMeta.nextUp?.title, 'Breakage')
})

test('resolveVodHudMetadata handles movie overview and next suggested movie', () => {
  const meta = resolveVodHudMetadata({
    item: {
      id: 'm1',
      title: 'Dune',
      format: 'movie',
      year: 2021,
      desc: 'Paul Atreides leads nomadic tribes in a battle for Arrakis.',
      poster: 'https://img.example/dune.jpg',
    },
    fallbackTitle: 'Dune',
    nextSuggestedItem: { id: 'm2', title: 'Dune: Part Two', year: 2024 },
  })
  assert.equal(meta.badge, 'MOVIE')
  assert.equal(meta.badgeLive, false)
  assert.equal(meta.description, 'Paul Atreides leads nomadic tribes in a battle for Arrakis.')
  assert.equal(meta.nextUp?.meta, '2024')
  assert.equal(meta.nextUp?.title, 'Dune: Part Two')

  const recoveredMovieMeta = resolveVodHudMetadata({
    item: {
      id: 'viu_movie_55',
      title: 'Interstellar',
      format: 'movie',
      desc: 'Interstellar — Private Library',
    },
    fallbackTitle: 'Interstellar',
    fetchedEpisodeMeta: {
      episodeTitle: 'Interstellar',
      episodeOverview: 'Explorers travel through a wormhole in space to save humanity.',
      stillUrl: 'https://img.example/interstellar.jpg',
    },
  })
  assert.equal(recoveredMovieMeta.description, 'Explorers travel through a wormhole in space to save humanity.')
  assert.equal(recoveredMovieMeta.thumbnail, 'https://img.example/interstellar.jpg')
})

test('resolveLiveBackdropArt prioritizes broadcast stills, sports posters, and flags logo-only stations', () => {
  assert.deepEqual(
    resolveLiveBackdropArt({
      slotBackdrop: 'https://img.example/show.jpg',
      channelLogoUrl: 'https://img.example/logo.png',
    }),
    { url: 'https://img.example/show.jpg', isLogoOnly: false },
  )

  assert.deepEqual(
    resolveLiveBackdropArt({
      slotBackdrop: 'https://img.example/logo.png',
      channelLogoUrl: 'https://img.example/logo.png',
      channelCategory: 'Sports',
      fallbackPoster: '/static/football-poster.jpg',
    }),
    { url: '/static/football-poster.jpg', isLogoOnly: false },
  )

  assert.deepEqual(
    resolveLiveBackdropArt({
      channelLogoUrl: 'https://img.example/cnn-logo.png',
      channelCategory: 'News',
      fallbackPoster: '/static/football-poster.jpg',
    }),
    { url: 'https://img.example/cnn-logo.png', isLogoOnly: true },
  )
})

test('decideHudAutoHideAction hides playing streams, retries while buffering/opaque-loading, and keeps when user-paused', () => {
  const base = {
    menuBusy: false,
    userPaused: false,
    hasError: false,
    loading: false,
    ended: false,
    sourceType: 'iframe',
    hasStreamUrl: true,
    iframeTelemetryReady: false,
    iframePaused: true,
    iframeMountAgeMs: 4200,
    nativePlaying: false,
    videoPlaying: false,
  }
  assert.equal(decideHudAutoHideAction(base), 'retry')
  assert.equal(decideHudAutoHideAction({ ...base, iframeMountAgeMs: 5500 }), 'hide')

  assert.equal(
    decideHudAutoHideAction({ ...base, iframeTelemetryReady: true, iframePaused: true }),
    'retry',
  )
  assert.equal(
    decideHudAutoHideAction({ ...base, iframeTelemetryReady: true, iframePaused: false }),
    'hide',
  )
  assert.equal(
    decideHudAutoHideAction({ ...base, iframeTelemetryReady: true, iframePaused: false, userPaused: true }),
    'keep',
  )

  assert.equal(
    decideHudAutoHideAction({ ...base, sourceType: 'hls', videoPlaying: true }),
    'hide',
  )
  assert.equal(
    decideHudAutoHideAction({ ...base, sourceType: 'hls', nativePlaying: true }),
    'hide',
  )
  assert.equal(
    decideHudAutoHideAction({ ...base, sourceType: 'hls', videoPlaying: true, menuBusy: true }),
    'retry',
  )
})

test('buildHeroDescription preserves real synopses and synthesizes readable fallbacks for missing/placeholder text', () => {
  assert.equal(
    buildHeroDescription({
      title: 'Dune',
      desc: '  A noble family becomes embroiled in a war for control over the galaxy.  ',
    }),
    'A noble family becomes embroiled in a war for control over the galaxy.',
  )

  const movieFallback = buildHeroDescription({
    title: 'Ghost Soldier',
    desc: 'No description available.',
    genres: ['Action', 'Thriller', 'IPTV'],
    format: 'movie',
    year: 2025,
    quality: '4K',
    studio: 'Viu',
  })
  assert.ok(movieFallback.includes('Ghost Soldier (2025)'))
  assert.ok(movieFallback.includes('Action & Thriller'))
  assert.ok(movieFallback.includes('4K'))
  assert.ok(movieFallback.includes('Viu'))

  const seriesFallback = buildHeroDescription({
    title: 'Tales of Herding Gods',
    desc: '',
    genres: ['Fantasy', 'Anime'],
    format: 'series',
    episodesCount: 115,
    studio: 'LuciferDonghua',
  })
  assert.ok(seriesFallback.includes('Tales of Herding Gods'))
  assert.ok(seriesFallback.includes('115 episodes'))
  assert.ok(seriesFallback.includes('LuciferDonghua'))

  const longDesc =
    'A sprawling cultivation epic following a young hero across ten vast kingdoms as he unlocks ancient martial secrets, battles celestial sects, and fights to protect everyone he loves.'
  const truncated = buildHeroDescription({ title: 'Epic', desc: longDesc }, 95)
  assert.ok(truncated.length <= 95, `expected <= 95 chars, got ${truncated.length}: ${truncated}`)
  assert.ok(truncated.endsWith('…'))
  assert.equal(buildHeroDescription({ title: 'Short', desc: 'Crisp summary.' }, 95), 'Crisp summary.')
})

test('formatCardSummary prioritizes short non-placeholder descriptions and removes duplicate wide-meta/desc', () => {
  const longDesc =
    'A brilliant young tactician uncovers a hidden conspiracy threatening the entire kingdom and must forge unlikely alliances to survive the coming war.'
  const trimmed = formatCardSummary({ desc: longDesc, fallbackMeta: 'Drama • 2 Seasons', maxChars: 92 })
  assert.ok(trimmed.length <= 92, `expected <= 92 chars, got ${trimmed.length}: ${trimmed}`)
  assert.ok(trimmed.endsWith('…'))
  assert.ok(trimmed.startsWith('A brilliant young tactician'))

  assert.equal(
    formatCardSummary({ desc: 'Short crisp plot.', fallbackMeta: 'Action • 2026', maxChars: 92 }),
    'Short crisp plot.',
  )
  assert.equal(
    formatCardSummary({ desc: '', fallbackMeta: 'Fantasy • 3 Seasons', maxChars: 92 }),
    'Fantasy • 3 Seasons',
  )
  assert.equal(
    formatCardSummary({ desc: 'Full-length donghua movie available in HD.', fallbackMeta: 'Donghua • 2025', maxChars: 92 }),
    'Donghua • 2025',
  )

  const testDir = path.dirname(fileURLToPath(import.meta.url))
  const browseSrc = fs.readFileSync(path.resolve(testDir, '../islands/BrowseApp.tsx'), 'utf8')
  assert.equal(browseSrc.includes('series-wide-meta'), false, 'series-wide-meta must be removed from BrowseApp.tsx')
  assert.equal(browseSrc.includes('netflix-expand-desc'), false, 'duplicate netflix-expand-desc must be removed from BrowseApp.tsx')
  assert.ok(
    browseSrc.includes('{!isWide && !isNetflixExpand && portraitSummary && ('),
    'bottom poster-desc must never duplicate overlay description on wide or netflix-expand cards',
  )
  const cssSrc = fs.readFileSync(path.resolve(testDir, '../../public/static/styles.css'), 'utf8')
  assert.equal(cssSrc.includes('.series-wide-meta'), false, 'unused .series-wide-meta CSS rule must be removed')
})
