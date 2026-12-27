import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildHlsPlayerConfig,
  decideHlsFatalRecovery,
  pickCleanStereoAudioTrack,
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
  assert.equal(desktopLive.maxBufferHole, 0.8)
  assert.equal(desktopLive.nudgeOffset, 0.2)
  assert.equal(desktopLive.startFragPrefetch, true)
  assert.equal(desktopLive.fragLoadPolicy?.default.timeoutRetry?.maxNumRetry, 5)
  assert.equal(desktopLive.manifestLoadPolicy?.default.errorRetry?.maxNumRetry, 3)

  const tvVod = buildHlsPlayerConfig({ isLive: false, isTV: true })
  assert.equal(tvVod.capLevelToPlayerSize, true)
  assert.equal(tvVod.maxBufferLength, 24)
  assert.equal(tvVod.maxMaxBufferLength, 40)
  assert.equal(tvVod.backBufferLength, 10)
  assert.equal(tvVod.maxBufferHole, 0.5)
  assert.equal(tvVod.nudgeOffset, 0.1)

  const tvLive = buildHlsPlayerConfig({ isLive: true, isTV: true })
  assert.equal(tvLive.maxBufferLength, 18)
  assert.equal(tvLive.maxMaxBufferLength, 30)
  assert.equal(tvLive.backBufferLength, 10)
  assert.equal(tvLive.maxBufferHole, 0.5)
  assert.equal(tvLive.nudgeOffset, 0.1)

  const constrainedLive = buildHlsPlayerConfig({ isLive: true, isTV: true, isConstrainedTv: true })
  assert.equal(constrainedLive.maxBufferLength, 12)
  assert.equal(constrainedLive.maxMaxBufferLength, 22)
  assert.equal(constrainedLive.backBufferLength, 6)
  assert.equal(constrainedLive.maxBufferSize, 25_000_000)

  const constrainedVod = buildHlsPlayerConfig({ isLive: false, isTV: true, isConstrainedTv: true })
  assert.equal(constrainedVod.maxBufferLength, 16)
  assert.equal(constrainedVod.maxMaxBufferLength, 28)
  assert.equal(constrainedVod.backBufferLength, 6)
  assert.equal(constrainedVod.maxBufferSize, 25_000_000)
})

test('pickCleanStereoAudioTrack prefers clean 2ch AAC-LC over 5.1/AC-3/EC-3/descriptive tracks', () => {
  assert.equal(pickCleanStereoAudioTrack([]), -1)
  assert.equal(pickCleanStereoAudioTrack([{ name: 'English Stereo', audioCodec: 'mp4a.40.2', channels: '2' }]), -1)

  const idx = pickCleanStereoAudioTrack([
    { name: 'English 5.1 Dolby', audioCodec: 'ec-3', channels: '6', default: true },
    { name: 'English Audio Description', audioCodec: 'mp4a.40.2', channels: '2', characteristics: 'public.accessibility.describes-video' },
    { name: 'English HE-AAC', audioCodec: 'mp4a.40.5', channels: '2', autoselect: true },
    { name: 'English Stereo AAC-LC', audioCodec: 'mp4a.40.2', channels: '2', bitrate: 128000 },
  ])
  assert.equal(idx, 3)

  assert.equal(
    pickCleanStereoAudioTrack([
      { name: 'English 5.1', audioCodec: 'ac-3', channels: '6' },
      { name: 'French 5.1', audioCodec: 'ec-3', channels: '5.1' },
    ]),
    -1,
  )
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
