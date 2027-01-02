import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  buildHomepageFootballFeed,
  formatCompactMatchTitle,
  isExcludedFootballText,
  isFixtureLiveOrStartingSoon,
  isFreshSportsHighlightOrReplay,
  isMajorEuropeanLeagueName,
  type MatchFixtureDTO,
  type MatchHighlightDTO,
  type MatchReplayDTO,
} from './apiClient.ts'

function makeFixture(partial: Partial<MatchFixtureDTO>): MatchFixtureDTO {
  return {
    id: 'fx_1',
    title: 'Team A vs Team B',
    homeTeam: 'Team A',
    awayTeam: 'Team B',
    competition: 'Premier League',
    matchTime: 0,
    kickoffIso: '',
    dateLabel: '11 Dec',
    timeLabel: '15:00 UTC',
    isLive: false,
    statusText: 'IN 10 MIN',
    priorityScore: 100,
    provider: 'camel1',
    ...partial,
  }
}

describe('isMajorEuropeanLeagueName & isFixtureLiveOrStartingSoon', () => {
  it('allows major European leagues and excludes Australia, Vietnam, Israel, Azerbaijan, etc.', () => {
    for (const league of [
      'Premier League',
      'English Premier League',
      'UEFA Champions League',
      'UEFA Europa League',
      'La Liga',
      'Spanish La Liga',
      'Bundesliga',
      'German Bundesliga',
      'Serie A',
      'Italian Serie A',
      'Ligue 1',
      'FA Cup',
      'Copa del Rey',
    ]) {
      assert.equal(isMajorEuropeanLeagueName(league), true, `Expected major European league: ${league}`)
    }

    for (const league of [
      'Australia A-League',
      'Australia W-League',
      'Vietnam National First Class League',
      'Israel B League',
      'Israel C League',
      'Azerbaijan Premier League',
      'Bangladesh Premier League',
      'German Bundesliga 2',
      'French Ligue 2',
      'ALG U20',
    ]) {
      assert.equal(isMajorEuropeanLeagueName(league), false, `Expected excluded league: ${league}`)
    }
  })

  it('shows only live or <=15m major European fixtures and hides non-European or >15m games', () => {
    const nowMs = Date.UTC(2026, 11, 11, 12, 0, 0)
    const nowSec = Math.floor(nowMs / 1000)

    assert.equal(
      isFixtureLiveOrStartingSoon(makeFixture({ competition: 'English Premier League', matchTime: nowSec + 600 }), nowMs),
      true,
    )
    assert.equal(
      isFixtureLiveOrStartingSoon(makeFixture({ competition: 'English Premier League', matchTime: nowSec + 1200 }), nowMs),
      false,
    )
    assert.equal(
      isFixtureLiveOrStartingSoon(makeFixture({ competition: 'Australia W-League', isLive: true, matchTime: nowSec }), nowMs),
      false,
    )
    assert.equal(
      isFixtureLiveOrStartingSoon(makeFixture({ competition: 'Israel B League', isLive: true, matchTime: nowSec }), nowMs),
      false,
    )
  })

  it('compacts verbose highlight and replay titles without losing team names', () => {
    assert.equal(
      formatCompactMatchTitle('Arsenal vs Chelsea - Extended Highlights | Premier League'),
      'Arsenal vs Chelsea',
    )
    assert.equal(
      formatCompactMatchTitle('Real Madrid vs Bayern Munich Full Match Replay'),
      'Real Madrid vs Bayern Munich',
    )
  })

  it('excludes WSL, women, and academy competitions while keeping Carabao/EFL Cup and sorting freshest first', () => {
    assert.equal(isMajorEuropeanLeagueName('EFL Cup'), true)
    assert.equal(isMajorEuropeanLeagueName('Carabao Cup'), true)
    assert.equal(isMajorEuropeanLeagueName('EFL'), true)
    assert.equal(isMajorEuropeanLeagueName('EFL Trophy'), false)
    assert.equal(isMajorEuropeanLeagueName("Women's Super League"), false)
    assert.equal(isExcludedFootballText('Birmingham City 2-4 Liverpool | WSL Highlights'), true)
    assert.equal(isExcludedFootballText('Cobham Next Gen vs Wolves U21 | Premier League 2'), true)

    const highlights: MatchHighlightDTO[] = [
      {
        id: 'hl_stale',
        title: 'Liverpool 0-0 Leeds',
        league: 'Premier League',
        channel: 'LFC',
        publishedAt: '2026-12-12T22:00:00Z',
        dateLabel: '12 Dec 2026',
        daysAgo: 4,
        isExtended: false,
        isEpl: true,
        embedUrl: 'https://www.youtube.com/embed/1',
        watchUrl: 'https://www.youtube.com/watch?v=1',
        provider: 'youtube-official',
      },
      {
        id: 'hl_wsl',
        title: 'Birmingham City vs Liverpool WSL',
        league: 'Premier League',
        channel: 'LFC',
        publishedAt: '2026-12-15T15:00:00Z',
        dateLabel: '15 Dec 2026',
        daysAgo: 1,
        isExtended: false,
        isEpl: true,
        embedUrl: 'https://www.youtube.com/embed/2',
        watchUrl: 'https://www.youtube.com/watch?v=2',
        provider: 'youtube-official',
      },
      {
        id: 'hl_carabao',
        title: 'Manchester City vs Bradford City | Carabao Cup',
        league: 'EFL',
        channel: 'CBS Sports Golazo',
        publishedAt: '2026-12-15T22:30:00Z',
        dateLabel: '15 Dec 2026',
        daysAgo: 1,
        isExtended: true,
        embedUrl: 'https://www.youtube.com/embed/3',
        watchUrl: 'https://www.youtube.com/watch?v=3',
        provider: 'youtube-official',
      },
    ]

    const nowMs = Date.parse('2026-12-16T12:00:00Z')
    const replays: MatchReplayDTO[] = [
      {
        id: 'rp_carabao',
        title: 'Manchester City vs Bradford',
        league: 'EFL Cup',
        matchDate: '2026-12-15',
        dateLabel: '15 Dec 2026',
        daysAgo: 1,
        provider: 'fullmatchreplays',
        languages: ['en'],
        mirrors: [],
      },
      {
        id: 'rp_two_days_old',
        title: 'Arsenal vs Wolves',
        league: 'Premier League',
        matchDate: '2026-12-14',
        dateLabel: '14 Dec 2026',
        daysAgo: 2,
        provider: 'fullmatchreplays',
        languages: ['en'],
        mirrors: [],
      },
    ]

    assert.equal(isFreshSportsHighlightOrReplay({ daysAgo: 0 }, nowMs), true)
    assert.equal(isFreshSportsHighlightOrReplay({ daysAgo: 1 }, nowMs), true)
    assert.equal(isFreshSportsHighlightOrReplay({ daysAgo: 2 }, nowMs), false)
    assert.equal(isFreshSportsHighlightOrReplay({ publishedAt: '2026-12-14T11:59:00Z', daysAgo: 1 }, nowMs), false)
    assert.equal(isFreshSportsHighlightOrReplay({ publishedAt: '2026-12-15T14:00:00Z', daysAgo: 2 }, nowMs), true)

    const feed = buildHomepageFootballFeed(highlights, replays, 6, 8, nowMs)
    assert.equal(feed.length, 2)
    assert.equal(feed[0]?.item.id, 'rp_carabao')
    assert.equal(feed[1]?.item.id, 'hl_carabao')
  })
})
