import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import type { EpgRowDTO, LiveChannelDTO, MatchFixtureDTO } from './apiClient.ts'
import { dedupeSameChannelVariants, findMatchingChannelsForQuery, isConnectedPrivateChannel, normalizeTeamKey, prioritizeViuChannels } from './sportsSearch.ts'

describe('sportsSearch', () => {
  it('normalizes common football club aliases cleanly', () => {
    assert.equal(normalizeTeamKey('Man Utd'), normalizeTeamKey('Manchester United FC'))
    assert.equal(normalizeTeamKey('Spurs'), normalizeTeamKey('Tottenham Hotspur'))
    assert.equal(normalizeTeamKey('PSG'), normalizeTeamKey('Paris Saint-Germain'))
  })

  it('prioritizes pinned then Viu channels with live EPG ahead of IPTV duplicates', () => {
    const channels: LiveChannelDTO[] = [
      { id: 'iptv_1', name: 'Sky Sports PL', logoText: 'SKY', logoClass: 'c-blue', category: 'Sports', dot: 'green', active: true, popularityScore: 110, provider: 'xtream' },
      { id: 'viu_1', name: 'Sky Sports PL', logoText: 'SKY', logoClass: 'c-blue', category: 'Sports', dot: 'green', active: true, popularityScore: 95, provider: 'viu', hasLiveEpg: true, nowPlaying: 'Arsenal vs Chelsea' },
      { id: 'iptv_pin', name: 'CNN', logoText: 'CNN', logoClass: 'c-red', category: 'News', dot: 'red', active: true, popularityScore: 80, provider: 'xtream' },
    ]
    const ordered = prioritizeViuChannels(channels, ['iptv_pin'])
    assert.deepEqual(
      ordered.map((c) => c.id),
      ['iptv_pin', 'viu_1', 'iptv_1'],
    )
  })

  it('matches channels by upcoming fixture broadcasters and Viu native schedule slots for club queries', () => {
    const channels: LiveChannelDTO[] = [
      {
        id: 'viu_sky_pl',
        name: 'Sky Sports Premier League',
        logoText: 'SKY',
        logoClass: 'c-blue',
        category: 'Sports',
        dot: 'green',
        active: true,
        provider: 'viu',
        streamUrl: '/api/v1/user/viu/play?kind=live&code=10',
        epgSlots: [
          {
            id: 'slot-1',
            title: 'Premier League Preview: Arsenal Build-Up',
            category: 'Sports',
            startOffsetMins: 30,
            durationMins: 60,
            startTime: '2026-12-18T17:00:00Z',
            isLiveNow: false,
            backdrop: '',
            ambient: '',
          },
        ],
      },
      {
        id: 'iptv_ss_pl',
        name: 'SuperSport Premier League',
        logoText: 'SS',
        logoClass: 'c-blue',
        category: 'Sports',
        dot: 'green',
        active: true,
        provider: 'xtream',
        streamUrl: 'http://iptv.example/sspl.m3u8',
      },
      {
        id: 'viu_hbo',
        name: 'HBO',
        logoText: 'HBO',
        logoClass: 'c-blue',
        category: 'Entertainment',
        dot: 'green',
        active: true,
        provider: 'viu',
        nowPlaying: 'House of the Dragon',
      },
    ]

    const epgRows: EpgRowDTO[] = []
    const fixtures: MatchFixtureDTO[] = [
      {
        id: 'fx_ars',
        title: 'Arsenal vs Chelsea',
        homeTeam: 'Arsenal',
        awayTeam: 'Chelsea',
        competition: 'Premier League',
        matchTime: 1797615000,
        kickoffIso: '2026-12-18T17:30:00Z',
        dateLabel: '18 Dec',
        timeLabel: '17:30 UTC',
        isLive: false,
        isEpl: true,
        statusText: 'Today • 17:30 UTC',
        priorityScore: 100,
        broadcasters: ['Sky Sports Premier League', 'SuperSport Premier League'],
        broadcasterKeys: ['skysportspremierleague', 'supersportpremierleague'],
        matchedChannels: [
          { channelId: 'viu_sky_pl', channelName: 'Sky Sports Premier League', provider: 'viu', streamUrl: '/api/v1/user/viu/play?kind=live&code=10' },
          { channelId: 'iptv_ss_pl', channelName: 'SuperSport Premier League', provider: 'xtream', streamUrl: 'http://iptv.example/sspl.m3u8' },
        ],
        provider: 'espn',
      },
    ]

    const matches = findMatchingChannelsForQuery('arsenal', channels, epgRows, fixtures)
    assert.equal(matches.length, 2)
    assert.equal(matches[0].channel.id, 'viu_sky_pl')
    assert.equal(matches[0].isFixtureMatch, true)
    assert.equal(matches[1].channel.id, 'iptv_ss_pl')
    assert.match(matches[1].matchReason, /Arsenal vs Chelsea/)
  })

  it('promotes connected Viu and IPTV channels over Free TV duplicates when deduping or prioritizing', () => {
    assert.equal(isConnectedPrivateChannel({ id: 'viu_1', provider: 'viu' }), true)
    assert.equal(isConnectedPrivateChannel({ id: 'iptv_1', provider: 'xtream' }), true)
    assert.equal(isConnectedPrivateChannel({ id: 'free_1', provider: 'free' }), false)

    const dupes: LiveChannelDTO[] = [
      { id: 'free_sky', name: 'Sky Sports Premier League HD', logoText: 'SKY', logoClass: 'c-blue', category: 'Sports', dot: 'green', active: true, provider: 'free', streamUrl: 'https://free.example/sky.m3u8' },
      { id: 'iptv_sky', name: 'Sky Sports Premier League FHD', logoText: 'SKY', logoClass: 'c-blue', category: 'Sports', dot: 'green', active: true, provider: 'xtream', streamUrl: 'https://iptv.example/sky.m3u8' },
      { id: 'viu_sky', name: 'Sky Sports Premier League', logoText: 'SKY', logoClass: 'c-blue', category: 'Sports', dot: 'green', active: true, provider: 'viu', streamUrl: '/api/v1/user/viu/play?kind=live&code=10' },
    ]
    const deduped = dedupeSameChannelVariants(dupes)
    assert.equal(deduped.length, 1)
    assert.equal(deduped[0].id, 'viu_sky')
    assert.equal(deduped[0].provider, 'viu')
    assert.equal(deduped[0].mirrors?.[0]?.streamUrl, '/api/v1/user/viu/play?kind=live&code=10')
    assert.equal(deduped[0].mirrors?.[1]?.streamUrl, 'https://iptv.example/sky.m3u8')
    assert.equal(deduped[0].mirrors?.[2]?.streamUrl, 'https://free.example/sky.m3u8')

    const ordered = prioritizeViuChannels([
      { id: 'free_a', provider: 'free', popularityScore: 500, hasLiveEpg: true },
      { id: 'iptv_a', provider: 'xtream', popularityScore: 10 },
      { id: 'viu_a', provider: 'viu', popularityScore: 1 },
    ])
    assert.deepEqual(ordered.map((c) => c.id), ['viu_a', 'iptv_a', 'free_a'])
  })
})
