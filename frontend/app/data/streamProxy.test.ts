import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { isAllowedAnimeHeavenVideoUrl, resolvePlayableVideoUrl } from './streamProxy.ts'

describe('isAllowedAnimeHeavenVideoUrl', () => {
  it('allows valid AnimeHeaven CDN video.mp4 URLs', () => {
    const valid = [
      'https://sr.animeheaven.me/video.mp4?c4bb34eb4dd63038a4bc02a51c61598b&07db50d6ebb4018daae1612e67cd43a1',
      'https://f1.animeheaven.me/video.mp4?5225416444631730a8c72ebcb671f3f2&07db50d6ebb4018db80f762fde6a33f4',
      'https://co.animeheaven.me/video.mp4?abc&def',
    ]
    for (const url of valid) {
      assert.equal(isAllowedAnimeHeavenVideoUrl(url), true, `Expected allowed: ${url}`)
    }
  })

  it('rejects non-HTTPS, apex domain, wrong path, spoofed host, internal IPs, and non-matching URLs', () => {
    const invalid = [
      '',
      'not-a-url',
      'http://sr.animeheaven.me/video.mp4?abc',
      'https://animeheaven.me/video.mp4?abc',
      'https://sr.animeheaven.me/gate.php',
      'https://animeheaven.me.evil.com/video.mp4?abc',
      'https://sr.animeheaven.me:8443/video.mp4?abc',
      'https://user:pass@sr.animeheaven.me/video.mp4?abc',
      'http://127.0.0.1:8080/video.mp4',
      'https://169.254.169.254/latest/meta-data/',
      'https://example.com/stream.m3u8',
    ]
    for (const url of invalid) {
      assert.equal(isAllowedAnimeHeavenVideoUrl(url), false, `Expected rejected: ${url}`)
    }
  })
})

describe('resolvePlayableVideoUrl', () => {
  it('rewrites allowed AnimeHeaven CDN URLs to /api/v1/stream/proxy', () => {
    const raw =
      'https://sr.animeheaven.me/video.mp4?c4bb34eb4dd63038a4bc02a51c61598b&07db50d6ebb4018daae1612e67cd43a1'
    assert.equal(resolvePlayableVideoUrl(raw), `/api/v1/stream/proxy?url=${encodeURIComponent(raw)}`)
  })

  it('returns non-AnimeHeaven and disallowed URLs untouched', () => {
    const hls = 'https://cdn.example.com/live/master.m3u8'
    const spoof = 'https://animeheaven.me.evil.com/video.mp4?abc'
    const internal = 'http://127.0.0.1/video.mp4'
    assert.equal(resolvePlayableVideoUrl(hls), hls)
    assert.equal(resolvePlayableVideoUrl(spoof), spoof)
    assert.equal(resolvePlayableVideoUrl(internal), internal)
  })
})
