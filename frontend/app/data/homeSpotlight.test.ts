import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { LiveChannelDTO, LivePopularUpcomingItemDTO, MatchFixtureDTO } from './apiClient.ts'
import type { TitleItem } from './catalog.ts'
import {
  buildAdaptiveHomeSpotlight,
  buildBalancedLiveTvAndFootballRow,
  buildHomeOnNowStrip,
  isTopFlightMatchdayFixture,
} from './homeSpotlight.ts'
import { dedupeSameChannelVariants } from './sportsSearch.ts'

describe('homeSpotlight & channel deduplication', () => {
  it('merges Sky Sports Premier League | UK and | 50 FPS into one channel with selectable mirrors', () => {
    const deduped = dedupeSameChannelVariants([
      {
        id: 'viu_1',
        name: 'Sky Sports Premier League | UK',
        logoText: 'SKY',
        logoClass: 'c-blue',
        category: 'Sports',
        dot: 'green',
        active: true,
        provider: 'viu',
        streamUrl: '/api/v1/user/viu/play?kind=live&code=1',
      },
      {
        id: 'viu_2',
        name: 'Sky Sports Premier League | 50 FPS',
        logoText: 'SKY',
        logoClass: 'c-blue',
        category: 'Sports',
        dot: 'green',
        active: true,
        provider: 'viu',
        streamUrl: '/api/v1/user/viu/play?kind=live&code=2',
      },
    ])
    assert.equal(deduped.length, 1)
    assert.equal(deduped[0].name, 'Sky Sports Premier League')
    assert.equal(deduped[0].mirrors?.length, 2)
    assert.equal(deduped[0].mirrors?.[1].quality, '50 FPS')
  })

  it('expands home spotlight slider on EPL/UCL matchdays and injects My List live TV matches', () => {
    const nowMs = Date.UTC(2026, 11, 18, 17, 0, 0)
    const baseVod = Array.from({ length: 7 }, (_, i) => ({
      id: `vod_${i}`,
      title: `Show ${i}`,
      type: 'Series',
      category: 'series' as const,
      format: 'series' as const,
      origin: 'real' as const,
      genres: ['Drama'],
      rating: '8.5',
      year: 2025,
      episodesCount: 10,
      duration: '45m',
      studio: 'HBO',
      quality: 'HD',
      desc: 'Test description.',
      poster: 'https://img/p.jpg',
      backdrop: 'https://img/b.jpg',
      ambient: '',
      suggestions: [],
    }))
    const fixtures: MatchFixtureDTO[] = [
      {
        id: 'fx_ars_liv',
        title: 'Arsenal vs Liverpool',
        homeTeam: 'Arsenal',
        awayTeam: 'Liverpool',
        competition: 'Premier League',
        matchTime: Math.floor(nowMs / 1000),
        kickoffIso: new Date(nowMs).toISOString(),
        dateLabel: '18 Dec',
        timeLabel: '17:00 UTC',
        isLive: true,
        isEpl: true,
        statusText: 'LIVE',
        priorityScore: 180,
        matchedChannels: [
          {
            channelId: 'viu_sky_pl',
            channelName: 'Sky Sports Premier League',
            provider: 'viu',
            streamUrl: '/api/v1/user/viu/play?kind=live&code=10',
          },
        ],
        provider: 'espn',
      },
    ]
    const savedItems: TitleItem[] = [baseVod[2]]
    const liveChannels: LiveChannelDTO[] = [
      {
        id: 'viu_hbo',
        name: 'HBO',
        logoText: 'HBO',
        logoClass: 'c-blue',
        category: 'Entertainment',
        dot: 'green',
        active: true,
        provider: 'viu',
        streamUrl: '/api/v1/user/viu/play?kind=live&code=55',
        nowPlaying: 'Show 2',
      },
    ]

    assert.equal(isTopFlightMatchdayFixture(fixtures[0], nowMs), true)
    const slides = buildAdaptiveHomeSpotlight({
      baseVodItems: baseVod,
      fixtures,
      savedItems,
      liveChannels,
      nowMs,
    })
    assert.equal(slides.length, 9)
    assert.ok(slides.some((s) => s.kind === 'live_match' && s.matchedChannel?.channelId === 'viu_sky_pl'))
    assert.ok(slides.some((s) => s.kind === 'mylist_live_tv' && s.channel.id === 'viu_hbo'))
  })

  it('caps My Channels On Now strip at 4 compact items and balances Option A feed row', () => {
    const nowMs = Date.UTC(2026, 11, 18, 17, 0, 0)
    const channels: LiveChannelDTO[] = [
      { id: 'viu_bbc', name: 'BBC One', logoText: 'BBC', logoClass: 'c-blue', category: 'Entertainment', dot: 'green', active: true, provider: 'viu', streamUrl: '/api/v1/user/viu/play?kind=live&code=1' },
      { id: 'viu_hbo', name: 'HBO', logoText: 'HBO', logoClass: 'c-blue', category: 'Movies', dot: 'green', active: true, provider: 'viu', streamUrl: '/api/v1/user/viu/play?kind=live&code=2' },
    ]
    const popularUpcoming: LivePopularUpcomingItemDTO[] = [
      { id: 'p1', title: 'EastEnders', subtitle: 'BBC One', category: 'Entertainment', sourceBadge: 'BARB', sourceKind: 'barb', provider: 'viu', channelId: 'viu_bbc', channelName: 'BBC One', timeLabel: 'ON NOW', isLiveNow: true, popularity: 120 },
      { id: 'p2', title: 'The Last of Us', subtitle: 'HBO', category: 'Movies', sourceBadge: 'VIU', sourceKind: 'viu_epg', provider: 'viu', channelId: 'viu_hbo', channelName: 'HBO', timeLabel: '21:00', isLiveNow: false, popularity: 115 },
    ]
    const onNow = buildHomeOnNowStrip({
      liveFixtures: [],
      popularUpcoming,
      epgRows: [],
      channels,
    })
    assert.equal(onNow.length, 2)
    assert.equal(onNow[0].title, 'EastEnders')

    const mixedRow = buildBalancedLiveTvAndFootballRow({
      liveFixtures: [],
      upcomingFixtures: [],
      popularUpcoming,
      channels,
      footballReplaysAndHighlights: [
        { kind: 'replay', id: 'rep1', item: {} },
        { kind: 'highlight', id: 'hl1', item: {} },
      ],
      nowMs,
    })
    assert.equal(mixedRow.length, 4)
    assert.equal(mixedRow[0].kind, 'live_show')
    assert.ok(mixedRow.some((c) => c.kind === 'football_replay'))
  })
})
