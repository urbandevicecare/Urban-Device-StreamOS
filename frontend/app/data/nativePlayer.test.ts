import assert from 'node:assert/strict'
import test from 'node:test'
import { canUseNativeExoPlayer, resolveAbsoluteNativeStreamUrl } from './nativePlayer.ts'

function withMockAndroidHub(available: boolean, fn: () => void) {
  const g = globalThis as unknown as {
    window?: {
      AndroidHub?: {
        playNativeStream?: () => void
        controlNativeStream?: () => void
        stopNativeStream?: () => void
      }
    }
  }
  const prev = g.window
  if (available) {
    g.window = {
      AndroidHub: {
        playNativeStream: () => {},
        controlNativeStream: () => {},
        stopNativeStream: () => {},
      },
    }
  } else {
    g.window = {}
  }
  try {
    fn()
  } finally {
    g.window = prev
  }
}

test('canUseNativeExoPlayer returns false when AndroidHub native methods are unavailable', () => {
  withMockAndroidHub(false, () => {
    assert.equal(canUseNativeExoPlayer('https://example.com/live.m3u8', 'hls'), false)
    assert.equal(canUseNativeExoPlayer('/api/v1/user/viu/play?kind=live&code=123', 'hls'), false)
  })
})

test('canUseNativeExoPlayer routes direct streams and StreamOS proxies but skips iframes', () => {
  withMockAndroidHub(true, () => {
    assert.equal(canUseNativeExoPlayer('https://cinesrc.st/embed/movie/123', 'iframe'), false)
    assert.equal(canUseNativeExoPlayer('https://example.com/stream.m3u8', 'hls'), true)
    assert.equal(canUseNativeExoPlayer('https://example.com/movie.mp4', 'direct_url'), true)
    assert.equal(canUseNativeExoPlayer('/api/v1/user/viu/play?kind=live&code=123', undefined), true)
    assert.equal(canUseNativeExoPlayer('/api/v1/user/iptv/stream/456', undefined), true)
    assert.equal(canUseNativeExoPlayer('https://streamos.urbandevicecare.co.uk/api/v1/sports/proxy?url=abc', undefined), true)
    assert.equal(canUseNativeExoPlayer('https://example.com/watch-page', undefined), false)
  })
})

test('resolveAbsoluteNativeStreamUrl resolves relative, protocol-relative, and absolute URLs', () => {
  assert.equal(
    resolveAbsoluteNativeStreamUrl('/api/v1/user/viu/play?code=1', 'https://streamos.urbandevicecare.co.uk'),
    'https://streamos.urbandevicecare.co.uk/api/v1/user/viu/play?code=1',
  )
  assert.equal(
    resolveAbsoluteNativeStreamUrl('//cdn.example.com/live.m3u8', 'https://streamos.urbandevicecare.co.uk'),
    'https://cdn.example.com/live.m3u8',
  )
  assert.equal(
    resolveAbsoluteNativeStreamUrl('https://cdn.example.com/video.mp4', 'https://streamos.urbandevicecare.co.uk'),
    'https://cdn.example.com/video.mp4',
  )
  assert.equal(resolveAbsoluteNativeStreamUrl('', 'https://streamos.urbandevicecare.co.uk'), '')
})
