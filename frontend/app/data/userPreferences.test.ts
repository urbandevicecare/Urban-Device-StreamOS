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
  buildOnboardingTitleDeck,
  composeBalancedAdaptiveRow,
  defaultUserPreferences,
  detectUserRegion,
  filterAndRankSportsByPreferences,
  filterVisibleNavTabs,
  getAdaptiveLeaguesPool,
  getAdaptiveTeamsPool,
  getExpandedGenresForPages,
  isConfigurablePageEnabled,
  orderByPreferredGenresFirst,
  pickNextAdaptiveGenre,
  pickNextAdaptiveLeague,
  pickNextAdaptiveTeam,
  pickNextAdaptiveTitle,
  pickOnboardingSeedTitles,
  prioritizeAndFilterByPreferredGenres,
  selectRegionalItemsForUser,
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

  it('balances adaptive rows with per-genre caps for both personalized and cold-start users', () => {
    const currentYear = new Date().getUTCFullYear()
    const make = (id: string, genre: string, year: number, rating = '7.5', trendingScore = 50): TitleItem =>
      ({
        id,
        title: `Title ${id}`,
        format: 'movie',
        origin: 'real',
        year,
        genres: [genre],
        poster: `https://img/${id}.jpg`,
        backdrop: `https://img/${id}-bg.jpg`,
        type: 'Movie',
        badge: year >= currentYear ? 'New' : '',
        rating,
        seasonsCount: 0,
        episodesCount: 1,
        duration: '2h',
        studio: 'Studio',
        quality: 'HD',
        desc: '',
        ambient: '',
        category: 'movies',
        trendingScore,
      }) as unknown as TitleItem

    const items: TitleItem[] = [
      ...Array.from({ length: 12 }, (_, i) => make(`act-${i}`, 'Action', currentYear, '7.2', 80 - i)),
      ...Array.from({ length: 10 }, (_, i) => make(`sci-${i}`, 'Sci-Fi', currentYear, '7.8', 75 - i)),
      ...Array.from({ length: 6 }, (_, i) => make(`drm-${i}`, 'Drama', 2021, '9.1', 60 - i)),
      ...Array.from({ length: 4 }, (_, i) => make(`com-${i}`, 'Comedy', currentYear, '7.4', 65 - i)),
    ]

    const cold = composeBalancedAdaptiveRow(items, { limit: 12, currentYear })
    assert.equal(cold.length, 12)
    assert.ok(cold.filter((x) => x.genres[0] === 'Action').length <= 4, 'cold-start row must cap dominant genre')

    const personalized = composeBalancedAdaptiveRow(items, {
      preferredGenres: ['Action', 'Sci-Fi'],
      limit: 10,
      currentYear,
    })
    assert.equal(personalized.length, 10)
    const actionCount = personalized.filter((x) => x.genres[0] === 'Action').length
    const sciCount = personalized.filter((x) => x.genres[0] === 'Sci-Fi').length
    assert.ok(actionCount >= 2 && sciCount >= 2, 'personalized row should round-robin across chosen genres')
    assert.ok(actionCount <= 5, 'personalized row must cap a single chosen genre')
  })

  it('detects region, respects includeLocalContent toggle, and filters sports strictly', () => {
    const detected = detectUserRegion()
    assert.ok(typeof detected === 'string' && detected.length >= 2)

    const items = [
      { id: 'ke1', title: 'Nairobi Half Life', format: 'movie', origin: 'real', year: 2024, genres: ['Drama', 'Kenyan'], desc: 'Set in Nairobi Kenya', originCountry: 'KE', trendingScore: 90 },
      { id: 'us1', title: 'Big Action Film', format: 'movie', origin: 'real', year: 2025, genres: ['Action'], desc: 'Hollywood blockbuster', originCountry: 'US', trendingScore: 95 },
    ] as unknown as Array<TitleItem & { originCountry?: string }>

    assert.equal(
      selectRegionalItemsForUser(items, { region: 'ke_ea', includeLocalContent: false, limit: 10 }).length,
      0,
    )
    assert.equal(
      selectRegionalItemsForUser(items, { region: 'global', includeLocalContent: true, limit: 10 }).length,
      0,
    )
    const regional = selectRegionalItemsForUser(items, { region: 'ke_ea', includeLocalContent: true, limit: 10 })
    assert.deepEqual(regional.map((x) => x.id), ['ke1'])

    const fixtures = [
      { id: 'fx1', title: 'Arsenal vs Chelsea', league: 'Premier League' },
      { id: 'fx2', title: 'Lakers vs Celtics', league: 'NBA' },
      { id: 'fx3', title: 'Milan vs Inter', league: 'Serie A' },
    ]
    const filtered = filterAndRankSportsByPreferences(
      fixtures,
      (fx) => ({ title: fx.title, league: fx.league }),
      { preferredSports: [], preferredLeagues: ['Premier League'], favoriteTeams: ['Lakers'] },
      false,
    )
    assert.deepEqual(filtered.map((x) => x.id), ['fx2', 'fx1'])
  })

  it('expands onboarding pools and adaptively replaces picked options without duplicates', () => {
    const sampleCatalog = [
      { id: 'c1', title: 'Cyber Odyssey', format: 'movie', origin: 'real', year: 2025, genres: ['Sci-Fi', 'Noir Tech'], poster: 'https://img/1.jpg', studio: 'A24' },
      { id: 'c2', title: 'Noir Detective', format: 'movie', origin: 'real', year: 2025, genres: ['Noir Tech', 'Mystery'], poster: 'https://img/2.jpg', studio: 'A24' },
      { id: 'c3', title: 'Space Horizon', format: 'movie', origin: 'real', year: 2025, genres: ['Sci-Fi', 'Adventure'], poster: 'https://img/3.jpg', studio: 'A24' },
      { id: 'c4', title: 'Cooking Diary', format: 'series', origin: 'real', year: 2025, genres: ['Reality'], poster: 'https://img/4.jpg', studio: 'BBC' },
    ] as unknown as TitleItem[]

    const genres = getExpandedGenresForPages(['movies', 'series', 'anime'], sampleCatalog)
    assert.ok(genres.length >= 35, `Expected wide genre variety, got ${genres.length}`)
    assert.ok(genres.includes('Noir') && genres.includes('Cyberpunk') && genres.includes('Stand-Up'))

    const nextGenre = pickNextAdaptiveGenre(genres, ['Sci-Fi'], ['Sci-Fi'], 'Sci-Fi')
    assert.ok(nextGenre && nextGenre !== 'Sci-Fi', 'Adaptive genre replacement must not repeat visible/selected')

    const deck = buildOnboardingTitleDeck(sampleCatalog, ['movies', 'series'], ['Sci-Fi'], { maxDeck: 20 })
    assert.equal(deck.length, 4)
    const nextTitle = pickNextAdaptiveTitle(deck, new Set(['c1']), new Set(['c1']), [sampleCatalog[0]], sampleCatalog[0])
    assert.ok(nextTitle && (nextTitle.id === 'c2' || nextTitle.id === 'c3'), `Expected related Sci-Fi/Noir replacement, got ${nextTitle?.id}`)

    const nbaLeagues = getAdaptiveLeaguesPool(['Basketball'])
    assert.equal(nbaLeagues[0], 'NBA')
    const nextLeague = pickNextAdaptiveLeague(['Basketball'], ['NBA'], ['NBA'], 'NBA')
    assert.ok(nextLeague && ['WNBA', 'EuroLeague', 'BAL (Basketball Africa League)'].includes(nextLeague))

    const f1Teams = getAdaptiveTeamsPool(['Formula 1'], ['Formula 1'])
    assert.ok(f1Teams.slice(0, 6).includes('Ferrari') && f1Teams.slice(0, 6).includes('McLaren'))
    const nextTeam = pickNextAdaptiveTeam(['Basketball'], ['NBA'], ['Lakers'], ['Lakers'], 'Lakers')
    assert.ok(nextTeam && ['Celtics', 'Warriors', 'Bucks', 'Nuggets'].includes(nextTeam))

    const testDir = path.dirname(fileURLToPath(import.meta.url))
    const wizardSrc = fs.readFileSync(path.resolve(testDir, '../islands/views/OnboardingWizard.tsx'), 'utf8')
    assert.ok(wizardSrc.includes('onboarding-word-wall'), 'OnboardingWizard must use edge-to-edge editorial word wall')
    assert.ok(wizardSrc.includes('onboarding-word-item'), 'OnboardingWizard must render middot typographic word items')
    assert.equal(wizardSrc.includes('More options'), false, 'OnboardingWizard must not contain primitive More options buttons')
  })

  it('orders preferred genres first non-destructively and raises strict filter floor to 24', () => {
    const items = [
      ...Array.from({ length: 10 }, (_, i) => ({
        id: `viu-${i}`,
        title: `Viu Noteworthy ${i}`,
        genres: ['Noteworthy', 'Movie'],
        badge: 'Noteworthy',
        type: 'Movie',
      })),
      ...Array.from({ length: 10 }, (_, i) => ({
        id: `sci-${i}`,
        title: `Sci-Fi Hit ${i}`,
        genres: ['Sci-Fi'],
        badge: 'New',
        type: 'Movie',
      })),
    ]

    const nonDestructive = orderByPreferredGenresFirst(items, ['Sci-Fi'])
    assert.equal(nonDestructive.length, 20)
    assert.equal(nonDestructive[0].id, 'sci-0')
    assert.equal(nonDestructive[10].id, 'viu-0')

    // With 10 matching (< 24 default minStrictCount), items are reordered rather than dropped.
    const softFiltered = prioritizeAndFilterByPreferredGenres(items, ['Sci-Fi'])
    assert.equal(softFiltered.length, 20)
    assert.equal(softFiltered[0].id, 'sci-0')

    // With >= 24 matching, strict filtering still applies.
    const largeItems = [
      ...items,
      ...Array.from({ length: 15 }, (_, i) => ({
        id: `sci-extra-${i}`,
        title: `Sci-Fi Extra ${i}`,
        genres: ['Sci-Fi'],
        badge: '',
        type: 'Movie',
      })),
    ]
    const strictFiltered = prioritizeAndFilterByPreferredGenres(largeItems, ['Sci-Fi'])
    assert.equal(strictFiltered.length, 25)
    assert.ok(strictFiltered.every((it) => it.genres.includes('Sci-Fi')))
  })
})
