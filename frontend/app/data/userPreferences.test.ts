import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { TitleItem } from './catalog.ts'
import {
  computeAdaptiveTasteWeight,
  computeTasteProfile,
  emptyWatchPrefs,
} from './personalization.ts'
import {
  applyOnboardingToWatchPrefs,
  defaultUserPreferences,
  filterVisibleNavTabs,
  isConfigurablePageEnabled,
  pickOnboardingSeedTitles,
  shouldShowOnboardingWizard,
} from './userPreferences.ts'

describe('userPreferences & onboarding wizard', () => {
  it('shows setup wizard only to approved users who have not completed or skipped it', () => {
    const incomplete = defaultUserPreferences()
    assert.equal(shouldShowOnboardingWizard({ status: 'approved' }, incomplete), true)
    assert.equal(shouldShowOnboardingWizard({ status: 'pending' }, incomplete), false)
    assert.equal(shouldShowOnboardingWizard(null, incomplete), false)
    assert.equal(shouldShowOnboardingWizard({ status: 'approved' }, null), false)
    assert.equal(
      shouldShowOnboardingWizard({ status: 'approved' }, { ...incomplete, onboardingCompleted: true }),
      false,
    )
    assert.equal(
      shouldShowOnboardingWizard({ status: 'approved' }, { ...incomplete, onboardingSkipped: true }),
      false,
    )
  })

  it('hides unselected pages from navigation while always preserving Home, My List, and Account', () => {
    const tabs = [
      ['all', 'Home'],
      ['channels', 'Live TV'],
      ['sports', 'Sports'],
      ['anime', 'Anime'],
      ['series', 'Series'],
      ['movies', 'Movies'],
      ['mylist', 'My List'],
    ] as const
    const filtered = filterVisibleNavTabs(tabs, ['movies', 'sports'])
    assert.deepEqual(
      filtered.map(([k]) => k),
      ['all', 'sports', 'movies', 'mylist'],
    )
    assert.equal(isConfigurablePageEnabled('movies', ['movies', 'sports']), true)
    assert.equal(isConfigurablePageEnabled('anime', ['movies', 'sports']), false)
    assert.equal(isConfigurablePageEnabled('channels', []), true)
  })

  it('seeds WatchPrefs strongly so personalization beats cold start immediately', () => {
    const catalog = [
      {
        id: 'm1',
        title: 'Dune Two',
        format: 'movie',
        origin: 'real',
        year: 2024,
        genres: ['Sci-Fi', 'Action'],
        poster: 'https://img/dune.jpg',
        backdrop: 'https://img/dune-bg.jpg',
        type: 'Movie',
        badge: '',
        rating: '8.5',
        seasonsCount: 0,
        episodesCount: 1,
        duration: '2h 40m',
        studio: 'WB',
        quality: '4K',
        desc: '',
        ambient: '',
        category: 'movies',
      },
      {
        id: 'a1',
        title: 'Soul Land 2',
        format: 'series',
        origin: 'anime',
        year: 2025,
        genres: ['Fantasy', 'Cultivation'],
        poster: 'https://img/sl2.jpg',
        backdrop: 'https://img/sl2-bg.jpg',
        type: 'Donghua',
        badge: '',
        rating: '9.0',
        seasonsCount: 1,
        episodesCount: 186,
        duration: '20m',
        studio: 'AnimeXin',
        quality: 'HD',
        desc: '',
        ambient: '',
        category: 'anime',
      },
    ] as unknown as TitleItem[]

    const prefs = {
      ...defaultUserPreferences(),
      onboardingCompleted: true,
      enabledPages: ['movies', 'anime', 'sports'] as Array<'movies' | 'series' | 'anime' | 'channels' | 'sports'>,
      preferredGenres: ['Sci-Fi', 'Cultivation'],
      likedTitleIds: ['a1'],
      preferredLeagues: ['Premier League'],
      pinnedChannelIds: ['ch_ss_pl'],
    }
    const seeded = applyOnboardingToWatchPrefs(emptyWatchPrefs(), prefs, catalog)
    assert.equal(seeded.genreCounts['Sci-Fi'], 4)
    assert.equal(seeded.genreCounts['Cultivation'], 7)
    assert.equal(seeded.originCounts.anime, 3)
    assert.equal(seeded.animeProviderCounts?.ld, 3)
    assert.equal(seeded.leagueCounts['Premier League'], 4)
    assert.equal(seeded.channelCounts['ch_ss_pl'], 4)

    const profile = computeTasteProfile(catalog, seeded, [], [], [])
    assert.ok(computeAdaptiveTasteWeight(profile) > 0, 'Expected onboarding signals to unlock personalization immediately')
    assert.ok(profile.topGenres.includes('Cultivation'))
  })

  it('picks interleaved seed titles filtered by selected pages and genres', () => {
    const sample = [
      { id: 'mov1', title: 'Movie One', format: 'movie', origin: 'real', year: 2025, genres: ['Action'], poster: 'https://img/1.jpg' },
      { id: 'ser1', title: 'Series One', format: 'series', origin: 'real', year: 2025, genres: ['Drama'], poster: 'https://img/2.jpg' },
      { id: 'ani1', title: 'Anime One', format: 'series', origin: 'anime', year: 2025, genres: ['Fantasy'], poster: 'https://img/3.jpg' },
    ] as unknown as TitleItem[]

    const picked = pickOnboardingSeedTitles(sample, ['movies', 'anime'], ['Fantasy'], 6)
    assert.deepEqual(
      picked.map((x) => x.id),
      ['mov1', 'ani1'],
    )
    assert.deepEqual(pickOnboardingSeedTitles(sample, ['sports'], [], 6), [])
  })

  it('hides admin UI on TV APK and preserves StreamOS HUD untouched', () => {
    const testDir = path.dirname(fileURLToPath(import.meta.url))
    const accountSrc = fs.readFileSync(path.resolve(testDir, '../islands/views/AccountView.tsx'), 'utf8')
    const browseSrc = fs.readFileSync(path.resolve(testDir, '../islands/BrowseApp.tsx'), 'utf8')
    const stageSrc = fs.readFileSync(path.resolve(testDir, '../islands/MediaPlayerStage.tsx'), 'utf8')
    assert.ok(accountSrc.includes('const isAdmin = Boolean(!isTvUi && user && user.role === \'admin\''), 'AccountView must gate isAdmin with !isTvUi')
    assert.ok(browseSrc.includes('!isTvUi && !isTvEnvironment() && currentUser?.role === \'admin\''), 'BrowseApp must hide admin dot on TV')
    assert.ok(browseSrc.includes('isAdmin={Boolean(!isTvUi && !isTvEnvironment() && currentUser'), 'BrowseApp must pass isAdmin=false on TV')
    assert.ok(stageSrc.includes('yt-settings-glass-menu'), 'StreamOS player HUD settings menu must remain untouched')
    assert.equal(stageSrc.includes('is-tv-drawer'), false, 'StreamOS player HUD must not be altered for YouTube-side settings request')
  })
})
