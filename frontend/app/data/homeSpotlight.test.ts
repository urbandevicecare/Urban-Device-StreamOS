import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { LiveChannelDTO, LivePopularUpcomingItemDTO, MatchFixtureDTO } from './apiClient.ts'
import type { TitleItem } from './catalog.ts'
import {
  buildAdaptiveHomeSpotlight,
  buildBalancedLiveTvAndFootballRow,
  buildHomeOnNowStrip,
  formatLocalClockTime,
  formatLocalScheduleLabel,
  isTopFlightMatchdayFixture,
} from './homeSpotlight.ts'
import { cleanChannelDisplayName, dedupeSameChannelVariants, isDedicatedSportsChannel } from './sportsSearch.ts'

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

  it('normalizes station names, populates up to 8 On Now items, converts local times, and excludes Telemundo from Sports', () => {
    const nowMs = Date.UTC(2026, 11, 18, 17, 0, 0)
    assert.equal(cleanChannelDisplayName('Citizen TV 4K | UHD'), 'Citizen TV')
    assert.equal(cleanChannelDisplayName('UK: Sky Sports Main Event | 50 FPS'), 'Sky Sports Main Event')

    // 8 Telemundo local affiliates collapse into 1 Telemundo with 8 mirrors, while CBS Sports stays separate
    const mixedAffiliates: LiveChannelDTO[] = [
      ...[
        'Telemundo 51 Miami',
        'Telemundo 47 New York',
        'Telemundo Los Angeles',
        'Telemundo East',
        'Telemundo WSCV',
        'Telemundo HD',
        'Telemundo Puerto Rico',
        'Telemundo Houston',
      ].map((nm, i) => ({
        id: `tm_${i}`,
        name: nm,
        logoText: 'TEL',
        logoClass: 'c-blue',
        category: 'Entertainment' as const,
        dot: 'green' as const,
        active: true,
        provider: 'viu',
        sportCategory: 'Drama',
        streamUrl: `/api/v1/user/viu/play?kind=live&code=${900 + i}`,
      })),
      {
        id: 'cbs_sports',
        name: 'CBS Sports Network HD',
        logoText: 'CBSS',
        logoClass: 'c-blue',
        category: 'Sports' as const,
        dot: 'green' as const,
        active: true,
        provider: 'viu',
        streamUrl: '/api/v1/user/viu/play?kind=live&code=555',
      },
    ]
    const collapsed = dedupeSameChannelVariants(mixedAffiliates)
    assert.equal(collapsed.length, 2)
    assert.equal(collapsed[0].name, 'Telemundo')
    assert.equal(collapsed[0].mirrors?.length, 8)
    assert.equal(collapsed[1].name, 'CBS Sports Network')

    // Telemundo must NOT appear in dedicated Sports networks even if category/sportCategory are noisy
    assert.equal(
      isDedicatedSportsChannel({ name: 'Telemundo 51 Miami', category: 'Sports', sportCategory: 'Football' }),
      false,
    )
    assert.equal(
      isDedicatedSportsChannel({ name: 'Cartoon Network', category: 'Kids', sportCategory: 'Animated Series & Cartoons' }),
      false,
    )
    assert.equal(
      isDedicatedSportsChannel({ name: 'CBS Sports Network', category: 'Sports', sportCategory: 'Football' }),
      true,
    )

    const channels: LiveChannelDTO[] = Array.from({ length: 10 }, (_, i) => ({
      id: `viu_ch_${i}`,
      name: `Channel ${i + 1} 4K HD`,
      logoText: `C${i}`,
      logoClass: 'c-blue',
      category: 'Entertainment',
      dot: 'green',
      active: true,
      provider: 'viu',
      nowPlaying: `Show Title ${i + 1}`,
      streamUrl: `/api/v1/user/viu/play?kind=live&code=${i + 1}`,
    }))
    const popularUpcoming: LivePopularUpcomingItemDTO[] = [
      { id: 'p1', title: 'EastEnders', subtitle: 'BBC One', category: 'Entertainment', sourceBadge: 'BARB', sourceKind: 'barb', provider: 'viu', channelId: 'viu_ch_0', channelName: 'Channel 1 4K HD', timeLabel: 'ON NOW', isLiveNow: true, popularity: 120 },
      { id: 'p2', title: 'The Last of Us', subtitle: 'HBO', category: 'Movies', sourceBadge: 'VIU', sourceKind: 'viu_epg', provider: 'viu', channelId: 'viu_ch_1', channelName: 'Channel 2 FHD', startTime: '2026-12-18T18:30:00Z', timeLabel: '18:30', isLiveNow: false, popularity: 115 },
    ]
    const onNow = buildHomeOnNowStrip({
      liveFixtures: [],
      popularUpcoming,
      epgRows: [],
      channels,
      maxItems: 8,
    })
    assert.equal(onNow.length, 8)
    assert.equal(onNow[0].title, 'EastEnders')
    assert.equal(onNow[0].channelName, 'Channel 1')
    assert.equal(onNow[1].channelName, 'Channel 2')

    const localClock = formatLocalClockTime('2026-12-18T18:30:00Z')
    assert.ok(localClock.length >= 4 && localClock !== '18:30Z')
    const sched = formatLocalScheduleLabel({ iso: '2026-12-18T17:35:00Z', isLive: false, nowMs })
    assert.ok(sched.startsWith('In 35m • '))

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

  it('rejects non-European or amateur Champions League fixtures from spotlight', () => {
    const nowMs = Date.UTC(2027, 0, 2, 12, 0, 0)
    const chineseCL: MatchFixtureDTO = {
      id: 'fx_cn_cl',
      title: 'Gaozhou United vs Wuhua Huajing',
      homeTeam: 'Gaozhou United',
      awayTeam: 'Wuhua Huajing',
      competition: 'Chinese Champions League',
      matchTime: Math.floor(nowMs / 1000),
      kickoffIso: new Date(nowMs).toISOString(),
      dateLabel: '02 Jan',
      timeLabel: '12:00 UTC',
      isLive: true,
      isUcl: true,
      statusText: 'LIVE',
      priorityScore: 900,
      provider: 'camel',
    }
    const spoofedUcl: MatchFixtureDTO = {
      ...chineseCL,
      id: 'fx_cn_spoof',
      competition: 'UEFA Champions League',
    }
    const realUcl: MatchFixtureDTO = {
      id: 'fx_ars_rma',
      title: 'Arsenal vs Real Madrid',
      homeTeam: 'Arsenal',
      awayTeam: 'Real Madrid',
      competition: 'UEFA Champions League',
      matchTime: Math.floor(nowMs / 1000),
      kickoffIso: new Date(nowMs).toISOString(),
      dateLabel: '02 Jan',
      timeLabel: '12:00 UTC',
      isLive: true,
      isUcl: true,
      statusText: 'LIVE',
      priorityScore: 1800,
      provider: 'camel',
    }
    const realEpl: MatchFixtureDTO = {
      id: 'fx_liv_che',
      title: 'Liverpool vs Chelsea',
      homeTeam: 'Liverpool',
      awayTeam: 'Chelsea',
      competition: 'Premier League',
      matchTime: Math.floor(nowMs / 1000),
      kickoffIso: new Date(nowMs).toISOString(),
      dateLabel: '02 Jan',
      timeLabel: '12:00 UTC',
      isLive: true,
      isEpl: true,
      statusText: 'LIVE',
      priorityScore: 1900,
      provider: 'camel',
    }

    assert.equal(isTopFlightMatchdayFixture(chineseCL, nowMs), false)
    assert.equal(isTopFlightMatchdayFixture(spoofedUcl, nowMs), false)
    assert.equal(isTopFlightMatchdayFixture(realUcl, nowMs), true)
    assert.equal(isTopFlightMatchdayFixture(realEpl, nowMs), true)
  })
})
