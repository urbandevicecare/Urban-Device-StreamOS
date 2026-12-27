import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  ALL_LIVE_CHANNELS,
  CATALOG,
  getActiveContinueWatching,
  getActiveSportsGames,
  getRecentSportsReplays,
  getTitleById,
  type SportGame,
} from './catalog.ts'
import {
  buildIframeCommandMessages,
  enhanceIframeEmbedUrl,
  formatMediaClock,
  parseIframeMessage,
} from './iframeBridge.ts'
import {
  computeTasteProfile,
  emptyWatchPrefs,
  rankChannelsByPopularityAndTaste,
  rankTitlesByTaste,
  recordChannelWatch,
} from './personalization.ts'

describe('Catalog & Row Visibility Rules', () => {
  it('resolves existing titles and returns undefined for unknown IDs', () => {
    const berserk = getTitleById('berserk')
    assert.ok(berserk)
    assert.equal(berserk.title, 'BERSERK: THE ECLIPSE SAGA')
    assert.equal(getTitleById('nonexistent'), undefined)
  })

  it('filters out ended sports games and returns empty when none are live or upcoming', () => {
    const sample: SportGame[] = [
      { id: '1', title: 'Ended Match', subtitle: 'FT', status: 'ended', cssClass: 'sport-pl', ambient: '#000' },
      { id: '2', title: 'Live Match', subtitle: '60\'', status: 'live', cssClass: 'sport-cl', ambient: '#000' },
    ]
    const active = getActiveSportsGames(sample)
    assert.equal(active.length, 1)
    assert.equal(active[0].id, '2')

    const onlyEnded = getActiveSportsGames([sample[0]])
    assert.equal(onlyEnded.length, 0)
  })

  it('excludes completed or unstarted items from Continue Watching', () => {
    const cw = getActiveContinueWatching([
      { id: 'berserk', label: 'Ep 1', remaining: '0m', progress: 100 },
      { id: 'solo_leveling', label: 'Ep 4', remaining: '18m left', progress: 68 },
      { id: 'dune', label: 'Movie', remaining: '2h 46m', progress: 0 },
    ])
    assert.equal(cw.length, 1)
    assert.equal(cw[0].id, 'solo_leveling')
  })

  it('returns only sports replays from the past 7 days sorted by recency', () => {
    const sample: SportGame[] = [
      { id: 'old', title: 'Old Match', subtitle: 'FT', status: 'ended', cssClass: 'sport-pl', ambient: '#000', replayDaysAgo: 10 },
      { id: 'r2', title: 'Recent 2', subtitle: 'FT', status: 'ended', cssClass: 'sport-cl', ambient: '#000', replayDaysAgo: 5 },
      { id: 'r1', title: 'Recent 1', subtitle: 'FT', status: 'ended', cssClass: 'sport-f1', ambient: '#000', replayDaysAgo: 1 },
    ]
    const replays = getRecentSportsReplays(sample, 7)
    assert.deepEqual(
      replays.map((r) => r.id),
      ['r1', 'r2'],
    )
  })

  it('adapts title and channel ranking to watch preferences', () => {
    const prefs = recordChannelWatch(emptyWatchPrefs(), 'beIN_test')
    const profile = computeTasteProfile(
      CATALOG,
      prefs,
      [{ id: 'solo_leveling', label: 'Ep 4', remaining: '18m left', progress: 68 }],
      ['berserk'],
      [],
    )
    assert.ok(profile.topGenres.length > 0)
    const ranked = rankTitlesByTaste(CATALOG, profile)
    assert.equal(ranked.length, CATALOG.length)

    const customChannels = [
      { ...ALL_LIVE_CHANNELS[10], id: 'beIN_test', popular: false },
      { ...ALL_LIVE_CHANNELS[0], popular: true },
    ]
    const rankedCh = rankChannelsByPopularityAndTaste(customChannels, profile)
    assert.equal(rankedCh[0].id, 'beIN_test')
  })

  it('syncs iframe media bridge telemetry, commands, and TV embed URL enhancement cleanly', () => {
    const dmRaw = 'https://geo.dailymotion.com/player/xdcdz.html?video=k6RuKO9OzMiPuXNm4oa'
    const dmDesktop = enhanceIframeEmbedUrl(dmRaw, false)
    assert.ok(dmDesktop.includes('autoplay=1'))
    assert.ok(dmDesktop.includes('mute=0'))
    assert.ok(!dmDesktop.includes('controls=0'))

    const dmTv = enhanceIframeEmbedUrl(dmRaw, true)
    assert.ok(dmTv.includes('autoplay=1'))
    assert.ok(dmTv.includes('mute=0'))
    assert.ok(!dmTv.includes('controls=0'))
    assert.ok(dmTv.includes('queue-enable=false'))
    assert.ok(dmTv.includes('api=postMessage'))

    const parsedBridge = parseIframeMessage({
      __streamos_iframe_telemetry: {
        ready: true,
        paused: false,
        ended: false,
        currentTime: 125.4,
        duration: 866,
        bufferedEnd: 240,
        muted: false,
        volume: 1,
        ts: 1000,
      },
    })
    assert.equal(parsedBridge?.telemetry?.ready, true)
    assert.equal(parsedBridge?.telemetry?.source, 'webview-bridge')
    assert.equal(parsedBridge?.telemetry?.currentTime, 125.4)
    assert.equal(parsedBridge?.telemetry?.duration, 866)

    const parsedTap = parseIframeMessage({ __streamos_iframe_need_tap: true })
    assert.equal(parsedTap?.needTap, true)

    const msgs = buildIframeCommandMessages('seekRelative', 10, true, 120, true)
    assert.ok(msgs.length >= 4)
    assert.ok(msgs.some((m) => (m as { command?: string }).command === 'seek'))

    const playMsgs = buildIframeCommandMessages('play', undefined, true, 0, true)
    assert.ok(playMsgs.some((m) => (m as { command?: string }).command === 'play'))
    assert.ok(playMsgs.some((m) => (m as { command?: string }).command === 'volume'))

    const dmTime = parseIframeMessage(JSON.stringify({ event: 'timeupdate', time: 42.5, duration: 900 }))
    assert.equal(dmTime?.telemetry?.ready, true)
    assert.equal(dmTime?.telemetry?.currentTime, 42.5)
    assert.equal(dmTime?.telemetry?.duration, 900)

    const dmStart = parseIframeMessage(JSON.stringify({ event: 'video_start' }))
    assert.equal(dmStart?.telemetry?.paused, false)

    assert.equal(formatMediaClock(866), '14:26')
    assert.equal(formatMediaClock(3725), '1:02:05')
  })
})
