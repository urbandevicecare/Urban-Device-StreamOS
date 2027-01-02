import assert from 'node:assert/strict'
import test from 'node:test'
import type { ApiMediaItem, EpgRowDTO, LiveChannelDTO } from './apiClient.ts'
import {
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
