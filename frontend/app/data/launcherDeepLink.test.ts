import assert from 'node:assert/strict'
import test from 'node:test'
import type { LiveChannelDTO, MatchFixtureDTO, MatchHighlightDTO, MatchReplayDTO } from './apiClient.ts'
import {
  findDeepLinkChannel,
  findDeepLinkFixture,
  findDeepLinkHighlight,
  findDeepLinkReplay,
  parsePendingLauncherDeepLink,
} from './launcherDeepLink.ts'

test('parsePendingLauncherDeepLink parses live-tv and sports autoplay links and rejects non-autoplay', () => {
  assert.equal(parsePendingLauncherDeepLink('/live-tv', '?channelId=ch1'), null)
  assert.equal(parsePendingLauncherDeepLink('/title/tmdb_movie_1', '?autoplay=1'), null)

  const live = parsePendingLauncherDeepLink('/live-tv', '?autoplay=1&channelId=viu_9&channelName=Sky+Sports&title=Matchday')
  assert.deepEqual(live, {
    nav: 'livetv',
    channelId: 'viu_9',
    channelName: 'Sky Sports',
    title: 'Matchday',
  })

  const sport = parsePendingLauncherDeepLink('/sports', '?autoplay=1&fixtureId=fx_42&title=Arsenal+vs+Chelsea')
  assert.deepEqual(sport, {
    nav: 'sports',
    fixtureId: 'fx_42',
    replayId: undefined,
    highlightId: undefined,
    title: 'Arsenal vs Chelsea',
  })
})

test('deep-link matchers resolve channels, fixtures, replays, and highlights by ID or normalized name', () => {
  const channels = [
    { id: 'c1', name: 'Sky Sports Premier League HD', streamUrl: 'https://s/1.m3u8' },
  ] as LiveChannelDTO[]
  assert.equal(findDeepLinkChannel({ nav: 'livetv', channelId: 'c1' }, channels)?.id, 'c1')
  assert.equal(findDeepLinkChannel({ nav: 'livetv', channelName: 'sky sports premier league' }, channels)?.id, 'c1')

  const fixtures = [{ id: 'fx1', title: 'Arsenal vs Chelsea' }] as MatchFixtureDTO[]
  assert.equal(findDeepLinkFixture({ nav: 'sports', fixtureId: 'fx1' }, fixtures)?.id, 'fx1')
  assert.equal(findDeepLinkFixture({ nav: 'sports', title: 'arsenal vs chelsea' }, fixtures)?.id, 'fx1')

  const replays = [{ id: 'rp1', title: 'Man Utd vs Spurs Replay' }] as MatchReplayDTO[]
  assert.equal(findDeepLinkReplay({ nav: 'sports', replayId: 'rp1' }, replays)?.id, 'rp1')

  const highlights = [{ id: 'hl1', title: 'UCL Highlights' }] as MatchHighlightDTO[]
  assert.equal(findDeepLinkHighlight({ nav: 'sports', highlightId: 'hl1' }, highlights)?.id, 'hl1')
})
