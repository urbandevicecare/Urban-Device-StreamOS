import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { formatCompactMatchTitle, isFixtureLiveOrStartingSoon, isMajorEuropeanLeagueName, type MatchFixtureDTO } from './apiClient.ts'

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
})
