import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildHlsPlayerConfig,
  retryPlaylist,
  decideHlsFatalRecovery,
  shouldIgnoreSpuriousMediaElementError,
} from './hlsConfig.ts'

test('buildHlsPlayerConfig configures 20-25s live-delay buffer, TV headroom, and retry limits', () => {
  const desktopLive = buildHlsPlayerConfig({ isLive: true, isTV: false })
  assert.equal(desktopLive.enableWorker, true)
  assert.equal(desktopLive.lowLatencyMode, false)
  assert.equal(desktopLive.liveSyncDuration, 22)
  assert.equal(desktopLive.liveMaxLatencyDuration, 36)
  assert.equal(desktopLive.liveDurationInfinity, true)
  assert.equal(desktopLive.maxBufferLength, 30)
  assert.equal(desktopLive.maxMaxBufferLength, 60)
  assert.equal(desktopLive.backBufferLength, 30)
  assert.equal(desktopLive.startFragPrefetch, true)
  assert.equal(desktopLive.fragLoadPolicy?.default.timeoutRetry?.maxNumRetry, 5)
  assert.equal(desktopLive.manifestLoadPolicy?.default.errorRetry?.maxNumRetry, 3)

  const tvVod = buildHlsPlayerConfig({ isLive: false, isTV: true })
  assert.equal(tvVod.maxBufferLength, 45)
  assert.equal(tvVod.maxMaxBufferLength, 90)
  assert.equal(tvVod.backBufferLength, 20)
})

test('decideHlsFatalRecovery bounds network retries, aborts on HTTP 403/404, and swaps audio codec on 2nd media recovery', () => {
  assert.deepEqual(
    decideHlsFatalRecovery({ errorType: 'networkError', networkRecoveries: 0, mediaRecoveries: 0 }),
    { action: 'retry_network', delayMs: 800 },
  )
  assert.deepEqual(
    decideHlsFatalRecovery({ errorType: 'networkError', networkRecoveries: 1, mediaRecoveries: 0 }),
    { action: 'retry_network', delayMs: 1600 },
  )
  assert.deepEqual(
    decideHlsFatalRecovery({ errorType: 'networkError', networkRecoveries: 2, mediaRecoveries: 0 }),
    { action: 'fail', delayMs: 0 },
  )
  assert.deepEqual(
    decideHlsFatalRecovery({ errorType: 'networkError', httpStatus: 404, networkRecoveries: 0, mediaRecoveries: 0 }),
    { action: 'fail', delayMs: 0 },
  )
  assert.deepEqual(
    decideHlsFatalRecovery({ errorType: 'networkError', httpStatus: 403, networkRecoveries: 0, mediaRecoveries: 0 }),
    { action: 'fail', delayMs: 0 },
  )
  assert.deepEqual(
    decideHlsFatalRecovery({ errorType: 'networkError', httpStatus: 511, networkRecoveries: 0, mediaRecoveries: 0 }),
    { action: 'fail', delayMs: 0 },
  )

  assert.deepEqual(
    decideHlsFatalRecovery({ errorType: 'mediaError', networkRecoveries: 0, mediaRecoveries: 0 }),
    { action: 'recover_media', delayMs: 0 },
  )
  assert.deepEqual(
    decideHlsFatalRecovery({ errorType: 'mediaError', networkRecoveries: 0, mediaRecoveries: 1 }),
    { action: 'swap_and_recover_media', delayMs: 0 },
  )
  assert.deepEqual(
    decideHlsFatalRecovery({ errorType: 'mediaError', networkRecoveries: 0, mediaRecoveries: 2 }),
    { action: 'fail', delayMs: 0 },
  )
})

test('shouldIgnoreSpuriousMediaElementError ignores teardown, empty-src, and untyped MSE errors', () => {
  assert.equal(
    shouldIgnoreSpuriousMediaElementError({ tearingDown: true, hasSrc: true, isHlsManaged: false, mediaErrorCode: 4 }),
    true,
  )
  assert.equal(
    shouldIgnoreSpuriousMediaElementError({ tearingDown: false, hasSrc: false, isHlsManaged: false, mediaErrorCode: 4 }),
    true,
  )
  assert.equal(
    shouldIgnoreSpuriousMediaElementError({ tearingDown: false, hasSrc: true, isHlsManaged: true, mediaErrorCode: 0 }),
    true,
  )
  assert.equal(
    shouldIgnoreSpuriousMediaElementError({ tearingDown: false, hasSrc: true, isHlsManaged: false, mediaErrorCode: 4 }),
    false,
  )
})

test('TV playback can adapt to frame drops and VOD keeps a finite duration', () => {
  const config = buildHlsPlayerConfig({ isLive: false, isTV: true })
  assert.equal(config.liveDurationInfinity, false)
  assert.equal(config.capLevelOnFPSDrop, true)
})

test('retry loads a missing manifest but resumes a parsed playlist', () => {
  const calls: string[] = []
  const levels: number[] = []
  const player = { levels, loadSource: (url: string) => calls.push(url), startLoad: () => calls.push('resume') }
  retryPlaylist(player, 'demo.m3u8')
  levels.push(1)
  retryPlaylist(player, 'demo.m3u8')
  assert.deepEqual(calls, ['demo.m3u8', 'resume'])
})
