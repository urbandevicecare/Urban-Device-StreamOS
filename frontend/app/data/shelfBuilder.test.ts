import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import type { ApiMediaItem, EpgRowDTO, LiveChannelDTO } from './apiClient.ts'
import {
  buildHomeExploreGenreBuckets,
  buildLiveTvDiscoveryShelves,
  buildMyListUpcomingOnLiveTv,
  buildUniqueGenreShelves,
  buildViuCuratedShelves,
  HOME_SECTIONS_STORAGE_KEY,
  loadHomeSectionPrefs,
  MOVIE_GENRE_SHELVES,
  normalizeShelfTitleKey,
  saveHomeSectionPrefs,
  selectViuSpotlightRow,
  takeUniqueShelfItems,
} from './shelfBuilder.ts'
import { orderByPreferredGenresFirst } from './userPreferences.ts'

function makeItem(overrides: Partial<ApiMediaItem>): ApiMediaItem {
  return {
    id: overrides.id ?? 'id-1',
    title: overrides.title ?? 'Sample Title',
    type: overrides.type ?? 'Movie',
    category: overrides.category ?? 'movies',
    format: overrides.format ?? 'movie',
    origin: overrides.origin ?? 'real',
    provider: overrides.provider ?? 'cinehd',
    badge: overrides.badge ?? '',
    genres: overrides.genres ?? ['Action'],
    rating: overrides.rating ?? '7.8',
    year: overrides.year ?? 2025,
    episodesCount: overrides.episodesCount ?? 1,
    seasonsCount: overrides.seasonsCount ?? 1,
    duration: overrides.duration ?? '2h',
    studio: overrides.studio ?? 'Studio',
    quality: overrides.quality ?? 'HD',
    desc: overrides.desc ?? 'A gripping story.',
    poster: overrides.poster ?? 'https://img.example/p.jpg',
    backdrop: overrides.backdrop ?? 'https://img.example/b.jpg',
    ambient: overrides.ambient ?? 'rgba(0,0,0,0.2)',
    suggestions: [],
  }
}

test('normalizeShelfTitleKey and takeUniqueShelfItems deduplicate across quality/year variants', () => {
  assert.equal(
    normalizeShelfTitleKey({ title: 'Dune: Part Two (2024) [4K]', format: 'movie' }),
    normalizeShelfTitleKey({ title: 'Dune Part Two HD', format: 'movie' }),
  )
  const seen = new Set<string>()
  const row1 = takeUniqueShelfItems(
    [
      makeItem({ id: 'a1', title: 'Dune (2024) 4K' }),
      makeItem({ id: 'a2', title: 'Dune HD' }),
      makeItem({ id: 'a3', title: 'Arrival' }),
    ],
    seen,
    10,
  )
  assert.deepEqual(row1.map((x) => x.id), ['a1', 'a3'])

  const row2 = takeUniqueShelfItems(
    [makeItem({ id: 'a4', title: 'Dune' }), makeItem({ id: 'a5', title: 'Interstellar' })],
    seen,
    10,
  )
  assert.deepEqual(row2.map((x) => x.id), ['a5'])
})

test('buildViuCuratedShelves and selectViuSpotlightRow surface Viu headers without generic badges or dupes', () => {
  const items: ApiMediaItem[] = [
    ...Array.from({ length: 4 }, (_, i) =>
      makeItem({ id: `v-n-${i}`, title: `Note ${i}`, provider: 'iptv', studio: 'Viu', badge: 'Noteworthy' }),
    ),
    ...Array.from({ length: 4 }, (_, i) =>
      makeItem({ id: `v-4k-${i}`, title: `Ultra ${i}`, provider: 'iptv', studio: 'Viu', badge: '4K Ultra HD' }),
    ),
    ...Array.from({ length: 4 }, (_, i) =>
      makeItem({ id: `v-gen-${i}`, title: `Generic ${i}`, provider: 'iptv', studio: 'Viu', badge: 'IPTV' }),
    ),
    // Duplicate of Note 0 under another header
    makeItem({ id: 'v-dup', title: 'Note 0', provider: 'iptv', studio: 'Viu', badge: '4K Ultra HD' }),
  ]

  const seen = new Set<string>()
  const spotlight = selectViuSpotlightRow(items, seen, 10)
  assert.ok(spotlight)
  assert.equal(spotlight?.title, 'Viu Spotlight • Noteworthy')
  assert.equal(spotlight?.items.length, 4)

  const extra = buildViuCuratedShelves(items, seen, { maxShelves: 4, minItems: 4 })
  assert.equal(extra.length, 1)
  assert.equal(extra[0]?.title, '4K Ultra HD')
  assert.equal(extra[0]?.items.some((x) => x.title === 'Note 0'), false)
})

test('buildUniqueGenreShelves never repeats a title across genre rows', () => {
  const items = [
    ...Array.from({ length: 4 }, (_, i) =>
      makeItem({ id: `act-${i}`, title: `Action ${i}`, genres: ['Action', 'Thriller'] }),
    ),
    ...Array.from({ length: 4 }, (_, i) =>
      makeItem({ id: `thr-${i}`, title: `Thriller ${i}`, genres: ['Thriller', 'Crime'] }),
    ),
  ]
  const seen = new Set<string>()
  const shelves = buildUniqueGenreShelves(items, MOVIE_GENRE_SHELVES, seen, { minItems: 4 })
  assert.deepEqual(shelves.map((s) => s.title), ['Action & Adventure', 'Thriller & Crime'])
  assert.equal(shelves[1]?.items.some((it) => it.title.startsWith('Action')), false)
})

test('home section preferences default showAnimeOnHome to false and persist updates', () => {
  const store = new Map<string, string>()
  const g = globalThis as unknown as {
    window?: {
      localStorage: { getItem: (k: string) => string | null; setItem: (k: string, v: string) => void }
      dispatchEvent: (ev: unknown) => boolean
    }
  }
  const prev = g.window
  let dispatched = 0
  g.window = {
    localStorage: {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => { store.set(k, v) },
    },
    dispatchEvent: () => {
      dispatched += 1
      return true
    },
  }
  try {
    assert.deepEqual(loadHomeSectionPrefs(), { showAnimeOnHome: false })
    saveHomeSectionPrefs({ showAnimeOnHome: true })
    assert.ok(store.get(HOME_SECTIONS_STORAGE_KEY)?.includes('true'))
    assert.deepEqual(loadHomeSectionPrefs(), { showAnimeOnHome: true })
    assert.equal(dispatched, 1)
  } finally {
    g.window = prev
  }
})

test('buildLiveTvDiscoveryShelves and buildMyListUpcomingOnLiveTv bucket shows by time window', () => {
  const nowMs = Date.parse('2026-12-28T18:00:00Z')
  const hbo: LiveChannelDTO = {
    id: 'ch-hbo',
    name: 'HBO HD',
    category: 'Movies',
    logoText: 'HBO',
    logoClass: 'c-blue',
    dot: 'green',
    active: true,
    number: 101,
  }
  const ppv: LiveChannelDTO = {
    id: 'ch-ppv',
    name: 'UFC PPV Event 1',
    category: 'Sports',
    sportCategory: 'PPV / Live Events',
    logoText: 'PPV',
    logoClass: 'c-red',
    dot: 'green',
    active: true,
    number: 102,
  }
  const epgRows: EpgRowDTO[] = [
    {
      channel: hbo,
      slots: [
        {
          id: 's1',
          title: 'Dune',
          description: 'Desert saga.',
          category: 'Movies',
          ambient: '',
          startTime: '2026-12-28T17:30:00Z',
          endTime: '2026-12-28T19:00:00Z',
          startOffsetMins: 0,
          durationMins: 90,
          backdrop: '',
          progressPct: 33,
          isLiveNow: true,
        },
        {
          id: 's2',
          title: 'Inception',
          description: 'Dream heist.',
          category: 'Movies',
          ambient: '',
          startTime: '2026-12-28T19:00:00Z',
          endTime: '2026-12-28T21:00:00Z',
          startOffsetMins: 0,
          durationMins: 90,
          backdrop: '',
          progressPct: 0,
          isLiveNow: false,
        },
        {
          id: 's3',
          title: 'Blade Runner',
          description: 'Late movie.',
          category: 'Movies',
          ambient: '',
          startTime: '2026-12-28T22:00:00Z',
          endTime: '2026-12-29T00:00:00Z',
          startOffsetMins: 0,
          durationMins: 90,
          backdrop: '',
          progressPct: 0,
          isLiveNow: false,
        },
      ],
    },
    {
      channel: ppv,
      slots: [
        {
          id: 's4',
          title: 'UFC 310 Main Card',
          description: 'Live PPV.',
          category: 'Sports',
          ambient: '',
          startTime: '2026-12-28T17:50:00Z',
          endTime: '2026-12-28T20:00:00Z',
          startOffsetMins: 0,
          durationMins: 90,
          backdrop: '',
          progressPct: 10,
          isLiveNow: true,
        },
      ],
    },
  ]

  const shelves = buildLiveTvDiscoveryShelves({
    channels: [hbo, ppv],
    epgRows,
    popularUpcoming: [],
    nowMs,
  })
  assert.deepEqual(shelves.onNowMoviesSeries.map((c) => c.title), ['Dune'])
  assert.deepEqual(shelves.startingNext2h.map((c) => c.title), ['Inception'])
  assert.deepEqual(shelves.tonightPrimetime.map((c) => c.title), ['Blade Runner'])
  assert.deepEqual(shelves.ppvChannels.map((c) => c.id), ['ch-ppv'])
  assert.deepEqual(shelves.liveSportsOnNow.map((c) => c.title), ['UFC 310 Main Card'])

  const myListUpcoming = buildMyListUpcomingOnLiveTv({
    savedItems: [makeItem({ id: 'm1', title: 'Inception' })],
    pinnedChannelIds: [],
    channels: [hbo, ppv],
    epgRows,
    popularUpcoming: [],
    nowMs,
  })
  assert.deepEqual(myListUpcoming.map((c) => c.title), ['Inception'])

  const tudnVariants = [
    { id: 'tudn-1', name: 'TUDN', logoText: 'TU', logoClass: 'c-blue', category: 'Sports' as const, dot: 'green' as const, active: true, streamUrl: 'https://a/1.m3u8' },
    { id: 'tudn-2', name: 'TUDN MX', logoText: 'TU', logoClass: 'c-blue', category: 'Sports' as const, dot: 'green' as const, active: true, streamUrl: 'https://a/2.m3u8' },
    { id: 'tudn-3', name: 'TUDN Latino', logoText: 'TU', logoClass: 'c-blue', category: 'Sports' as const, dot: 'green' as const, active: true, streamUrl: 'https://a/3.m3u8' },
  ]
  const tudnShelves = buildLiveTvDiscoveryShelves({
    channels: tudnVariants,
    epgRows: tudnVariants.map((ch, idx) => ({
      channel: ch,
      slots: [
        {
          id: `cd-${idx}`,
          title: 'Contacto deportivo',
          description: 'Deportes en vivo.',
          category: 'Sports',
          ambient: '',
          startTime: '2026-12-28T18:30:00Z',
          endTime: '2026-12-28T19:30:00Z',
          startOffsetMins: 30,
          durationMins: 60,
          backdrop: '',
          progressPct: 0,
          isLiveNow: false,
        },
      ],
    })),
    popularUpcoming: [],
    nowMs,
  })
  assert.equal(tudnShelves.upcomingSports24h.filter((c) => c.title === 'Contacto deportivo').length, 1)
})

test('buildUniqueGenreShelves prioritizes and restricts preferredGenres when configured', () => {
  const items = [
    ...Array.from({ length: 4 }, (_, i) => makeItem({ id: `act-${i}`, title: `Action ${i}`, genres: ['Action'] })),
    ...Array.from({ length: 4 }, (_, i) => makeItem({ id: `com-${i}`, title: `Comedy ${i}`, genres: ['Comedy'] })),
    ...Array.from({ length: 4 }, (_, i) => makeItem({ id: `doc-${i}`, title: `Doc ${i}`, genres: ['Documentary'] })),
  ]
  const seen = new Set<string>()
  const shelves = buildUniqueGenreShelves(items, MOVIE_GENRE_SHELVES, seen, {
    minItems: 4,
    preferredGenres: ['Comedy'],
  })
  assert.deepEqual(shelves.map((s) => s.title), ['Comedy'])
})

test('Upcoming Matchweek cards, floating TV reminder, and player overlay D-Pad guards remain wired', () => {
  const testDir = path.dirname(fileURLToPath(import.meta.url))
  const sportsSrc = fs.readFileSync(path.resolve(testDir, '../islands/views/SportsView.tsx'), 'utf8')
  const tvSrc = fs.readFileSync(path.resolve(testDir, '../islands/TvBrowseShell.tsx'), 'utf8')
  const stageSrc = fs.readFileSync(path.resolve(testDir, '../islands/MediaPlayerStage.tsx'), 'utf8')
  const cssSrc = fs.readFileSync(path.resolve(testDir, '../../public/static/styles.css'), 'utf8')

  assert.ok(sportsSrc.includes('expandedChannelsFxId'), 'SportsView must toggle in-card channels tab')
  assert.ok(sportsSrc.includes('prioritizeFixtureChannels'), 'SportsView must prioritize Viu/IPTV channels')
  assert.ok(tvSrc.includes('buildHomepageFootballFeed'), 'TvBrowseShell must apply 48h homepage football feed filter')
  assert.ok(tvSrc.includes('kickoff-alert-banner'), 'TvBrowseShell must render floating kickoff reminder overlay')
  assert.ok(stageSrc.includes('stepHorizontalFocus'), 'MediaPlayerStage must support horizontal D-Pad stepping across overlays')
  assert.ok(stageSrc.includes('findPlayerStageContainer'), 'MediaPlayerStage must resolve player stage container for both VOD and Live TV')
  assert.ok(stageSrc.includes('yt-settings-glass-menu'), 'StreamOS yt-settings-glass-menu must stay intact')
  assert.ok(cssSrc.includes('height: 204px;'), 'styles.css must normalize Upcoming Matchweek card height')
  assert.ok(cssSrc.includes('html.tv-mode .kickoff-alert-banner'), 'styles.css must style TV kickoff alert as floating fixed overlay')
  assert.ok(cssSrc.includes('@property --fade-start'), 'styles.css must define @property --fade-start for scroll fade hints')
  assert.ok(cssSrc.includes('scrollbar-width: none;'), 'styles.css must remove clunky default vertical browser scrollbars')

  const accountSrc = fs.readFileSync(path.resolve(testDir, '../islands/views/AccountView.tsx'), 'utf8')
  const navSrc = fs.readFileSync(path.resolve(testDir, './tvSpatialNav.ts'), 'utf8')
  assert.equal(accountSrc.includes('tabIndex={activeSection ==='), false, 'AccountView tabs must remain directly focusable for TV D-Pad')
  assert.ok(navSrc.includes('.onboarding-overlay'), 'tvSpatialNav must scope focus inside onboarding overlay')
  assert.ok(navSrc.includes('.onboarding-word-wall'), 'tvSpatialNav must auto-scroll endless word wall on D-Pad Down')
})

test('buildHomeExploreGenreBuckets matches Fantasy, Animation, Sci-Fi, Romance, prioritizes Viu, and drops empty tabs', () => {
  const items = [
    makeItem({ id: 'fan-1', title: 'Arcane Realm', genres: ['Fantasy'], provider: 'cinehd' }),
    makeItem({ id: 'fan-viu', title: 'Dragon Crown', genres: ['Fantasy'], provider: 'iptv', studio: 'Viu' }),
    makeItem({ id: 'sci-1', title: 'Starline Zero', genres: ['Sci-Fi'], provider: 'cinehd' }),
    makeItem({ id: 'rom-1', title: 'Autumn Love', genres: ['Romance'], provider: 'cinehd' }),
    makeItem({ id: 'ani-1', title: 'Renegade Immortal', origin: 'anime', category: 'anime', provider: 'ld', genres: ['Donghua'] }),
  ]

  const buckets = buildHomeExploreGenreBuckets({
    items,
    showAnime: true,
    includeLocal: false,
    effectiveRegion: 'global',
    rotationEpoch: 0,
    limit: 20,
  })
  const byLabel = new Map(buckets.map((b) => [b.label, b]))

  assert.ok(byLabel.has('Dark Fantasy & Action'), 'Fantasy item must populate Dark Fantasy & Action tab')
  assert.equal(byLabel.get('Dark Fantasy & Action')?.items[0].id, 'fan-viu', 'Connected Viu/IPTV item should lead bucket')
  assert.ok(byLabel.has('Sci-Fi & Thriller'), 'Sci-Fi item must populate Sci-Fi & Thriller tab')
  assert.ok(byLabel.has('Romance & Drama'), 'Romance item must populate Romance & Drama tab')
  assert.ok(byLabel.has('Top Rated Animation'), 'Anime item must populate Top Rated Animation tab')
  assert.equal(byLabel.has('Comedy & Feel-Good'), false, 'Empty genre tabs must be omitted')
  assert.equal(byLabel.has('Documentaries & True Stories'), false, 'Empty genre tabs must be omitted')
})

test('selectViuSpotlightRow with orderByPreferredGenresFirst preserves all Viu Noteworthy items', () => {
  const items = [
    makeItem({ id: 'viu-n1', title: 'Note One', provider: 'iptv', studio: 'Viu', badge: 'Noteworthy', genres: ['Noteworthy', 'Movie'] }),
    makeItem({ id: 'viu-n2', title: 'Note Two', provider: 'iptv', studio: 'Viu', badge: 'Noteworthy', genres: ['Noteworthy', 'Sci-Fi'] }),
    makeItem({ id: 'viu-n3', title: 'Note Three', provider: 'iptv', studio: 'Viu', badge: 'Noteworthy', genres: ['Noteworthy', 'Movie'] }),
    makeItem({ id: 'viu-n4', title: 'Note Four', provider: 'iptv', studio: 'Viu', badge: 'Noteworthy', genres: ['Noteworthy', 'Movie'] }),
  ]
  const ordered = orderByPreferredGenresFirst(items, ['Sci-Fi'])
  assert.equal(ordered[0].id, 'viu-n2', 'Preferred genre match should be ordered first')
  assert.equal(ordered.length, 4, 'Non-matching Viu Noteworthy items must be preserved')

  const spotlight = selectViuSpotlightRow(ordered, new Set<string>(), 20)
  assert.ok(spotlight, 'Viu Spotlight row should be built')
  assert.equal(spotlight?.items.length, 4, 'All 4 Viu Noteworthy items should appear in spotlight')
  assert.equal(spotlight?.items[0].id, 'viu-n2')
})

test('MyListView overlays compact top-right remove x button on saved cards and hides it on TV', () => {
  const testDir = path.dirname(fileURLToPath(import.meta.url))
  const myListSrc = fs.readFileSync(path.resolve(testDir, '../islands/views/MyListView.tsx'), 'utf8')
  const cssSrc = fs.readFileSync(path.resolve(testDir, '../../public/static/styles.css'), 'utf8')

  assert.equal((myListSrc.match(/class="saved-remove-x"/g) ?? []).length, 2, 'Both Saved Movies and Saved Series & Anime should use .saved-remove-x')
  assert.ok(myListSrc.includes('removeFromSaved'), 'MyListView must support removing both myList and favorites items')
  assert.ok(cssSrc.includes('.saved-remove-x {'), 'styles.css must define .saved-remove-x overlay')
  assert.ok(cssSrc.includes('z-index: 30;'), '.saved-remove-x must sit above scaled card layer')
  assert.ok(cssSrc.includes('.row-track .saved-card-wrap > .poster-card {\n  flex: 0 0 auto;'), 'styles.css must reset flex-basis inside column-flex .saved-card-wrap to remove black space')
  assert.ok(cssSrc.includes('.saved-card-wrap:has(.saved-remove-x) .poster-badge'), 'styles.css must shift badges away from top-right remove button')
  assert.ok(cssSrc.includes('html.tv-mode .saved-remove-x'), 'styles.css must hide .saved-remove-x in TV mode')

  const tvSrc = fs.readFileSync(path.resolve(testDir, '../islands/TvBrowseShell.tsx'), 'utf8')
  assert.ok(tvSrc.includes('tv-mylist-edit-btn'), 'TvBrowseShell must expose Manage / Remove action button on My List')
  assert.ok(tvSrc.includes('Manage / Remove'), 'TvBrowseShell must label My List remove toggle clearly')
  assert.ok(tvSrc.includes('removeMode={effectiveEditMode}'), 'TvBrowseShell must pass removeMode to saved cards')
  assert.ok(tvSrc.includes('longPressTimerRef'), 'TvBrowseShell must support long-press OK removal on saved cards')
  assert.ok(tvSrc.includes('triggerRemoveWithNeighborFocus'), 'TvBrowseShell must preserve D-Pad focus on neighbor card after removal')
  assert.ok(tvSrc.includes('myListEditModeRef.current'), 'TvBrowseShell Back handler must exit My List remove mode first')
  assert.ok(cssSrc.includes('.tv-mylist-remove-badge {'), 'styles.css must define solid zero-blur TV remove badge')
  assert.ok(cssSrc.includes('html.tv-mode .saved-card-wrap:has(.netflix-expand-card):hover'), 'styles.css must disable hover scale transform in TV mode')
  assert.equal(cssSrc.slice(cssSrc.indexOf('.tv-mylist-edit-btn {'), cssSrc.indexOf('html.tv-mode .poster-card.is-tv-remove-mode:focus .card-frame')).includes('backdrop-filter'), false, 'TV My List remove styles must avoid backdrop-filter')
  assert.ok(cssSrc.includes('translate3d(calc(-100% - 11px), -50%, 0)'), 'styles.css must keep a subtle closed-state peek of .tv-side-rail')
  assert.ok(cssSrc.includes('html.tv-mode .tv-side-rail {'), 'styles.css must allow GPU-composited slide transition on .tv-side-rail in TV mode')
  assert.ok(cssSrc.includes('body:has(.onboarding-overlay) .tv-side-rail:not(.is-open)'), 'styles.css must hide closed peek rail during onboarding/dialogs')

  const navSrc = fs.readFileSync(path.resolve(testDir, './tvSpatialNav.ts'), 'utf8')
  assert.ok(myListSrc.includes('add-tile') && myListSrc.includes('onManageChannels'), 'MyListView Pinned Live Channels must include + Add Channel tile')
  assert.ok(tvSrc.includes('openChannelPicker') && tvSrc.includes('togglePinChannel') && tvSrc.includes('tvChannelDialogTitle'), 'TvBrowseShell My List must include + Add Channel tile and picker dialog')
  assert.ok(navSrc.includes('.channel-picker-list') && navSrc.includes('.channel-modal-cats'), 'tvSpatialNav must support D-Pad scrolling in TV channel picker modal')
  assert.ok(cssSrc.includes('html.tv-mode .yt-tv-icon-btn:focus:not(:disabled)'), 'styles.css must give focused TV player controls crisp high-contrast highlight')
  assert.ok(cssSrc.includes('html.tv-mode .yt-settings-btn:focus:not(:disabled)'), 'styles.css must highlight focused TV settings button clearly')
  assert.ok(cssSrc.includes('width: 16px !important;'), 'styles.css must enlarge focused TV scrubber thumb subtly')
  assert.ok(cssSrc.includes('border: 2px solid rgba(255, 255, 255, 0.92) !important;') && cssSrc.includes('transform: scale(1.025) !important;'), 'styles.css must give focused TV titles a subtle 2.5% pop and crisp 2px border')
  assert.ok(cssSrc.includes('html.tv-mode .yt-settings-glass-menu'), 'styles.css must keep .yt-settings-glass-menu intact')
  assert.ok(cssSrc.lastIndexOf('html.tv-mode .poster-card.is-tv-remove-mode:focus .card-frame') > cssSrc.lastIndexOf('html.tv-mode .poster-card:focus .card-frame'), 'My List red remove focus border must override white focus border')
})

test('MediaPlayerStage TV HUD removes dedicated CC button, stabilizes refs, gates iframe blur rescue, and parks focus outside hidden HUD', () => {
  const testDir = path.dirname(fileURLToPath(import.meta.url))
  const playerSrc = fs.readFileSync(path.resolve(testDir, '../islands/MediaPlayerStage.tsx'), 'utf8')

  assert.equal(playerSrc.includes('yt-cc-btn'), false, 'Dedicated CC button must not appear in main player HUD bar')
  assert.equal(playerSrc.includes('handleQuickToggleCc'), false, 'Dedicated CC toggle handler must be removed')
  assert.ok(playerSrc.includes('const onPreviousRef = useRef'), 'onPrevious must be stored in ref')
  assert.ok(playerSrc.includes('const onNextRef = useRef'), 'onNext must be stored in ref')
  assert.ok(
    playerSrc.includes('[tvMode, loading, playerData?.streamUrl, playerData?.sourceType, passthroughMode, inlineFocusScope, isFullscreen]'),
    'TV keydown/focus effect must not depend on inline onPrevious/onNext callbacks',
  )
  assert.ok(
    playerSrc.includes("const isIframeSource = st === 'iframe'"),
    'Iframe focus rescue must be strictly gated to iframe sourceType',
  )
  assert.ok(
    playerSrc.includes("if (isIframeSource) {\n      window.addEventListener('blur', onWindowBlurRescue)\n    }"),
    'window blur rescue listener must only attach for iframe sources',
  )
  assert.ok(
    playerSrc.includes("if (action === 'hide') {\n        suppressHudFocusBumpRef.current = true\n        updateHudVisible(false)\n        if (active && active.closest('.player-tv-hud, .player-tv-controls-row, .cinema-topbar, .skip-oped-bar')) {\n          const fallbackTarget = tvShieldRef.current ?? tvScrubberRef.current"),
    'Auto-hide must park focus on tvShieldRef outside .player-tv-hud (never tvPlayBtnRef)',
  )
})
