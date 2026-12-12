import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  isAllowedAnimeHeavenVideoUrl,
  isAnimeHeavenDecoyUrl,
  parseAnimeHeavenGateStreams,
  resolvePlayableVideoUrl,
} from './streamProxy.ts'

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

describe('isAnimeHeavenDecoyUrl & parseAnimeHeavenGateStreams', () => {
  it('rejects AnimeHeaven 3-second decoy redirect clips and keeps real episode streams', () => {
    const key = '9edda4613ab62d8826c69dea923e7009'
    const decoyVps =
      'https://ax.animeheaven.me/video.mp4?74073c8cd9cc129bd13fc7407fa81220&6162a8cdcd9b9c5d6162a8cdcd9b9c5d'
    const decoyComment =
      'https://ct.animeheaven.me/video.mp4?2c523c8cd9cc129bd13fc7407fa81220&eed805517af9a226eed805517af9a226'
    const real1 =
      'https://fi.animeheaven.me/video.mp4?9edda4613ab62d8826c69dea923e7009&b2ae1dfa3dec7d8825285b24857c148e'
    const real2 =
      'https://ct.animeheaven.me/video.mp4?9edda4613ab62d8826c69dea923e7009&b2ae1dfa3dec7d8825285b24857c148e&error'

    assert.equal(isAnimeHeavenDecoyUrl(decoyVps, key), true)
    assert.equal(isAnimeHeavenDecoyUrl(`/api/v1/stream/proxy?url=${encodeURIComponent(decoyVps)}`, key), true)
    assert.equal(isAnimeHeavenDecoyUrl(decoyComment, key), true)
    assert.equal(isAnimeHeavenDecoyUrl(decoyVps), true)
    assert.equal(isAnimeHeavenDecoyUrl(real1, key), false)
    assert.equal(
      isAnimeHeavenDecoyUrl(
        '/api/v1/sports/proxy?exp=1797077516&ref=https%3A%2F%2Fwww.animegg.org%2Fembed%2F102009&sig=deadbeef&url=https%3A%2F%2Fwww.animegg.org%2Fplay%2F283491%2Fvideo.mp4%3Ffor%3D123',
        key,
      ),
      false,
    )
    assert.equal(
      isAnimeHeavenDecoyUrl('https://megaplay.buzz/stream/mal/42249/1/sub?autostart=true&asi=0', key),
      false,
    )

    const decoyOnlyHtml = `<video><source src='${decoyVps}' type='video/mp4'></video>`
    assert.deepEqual(parseAnimeHeavenGateStreams(decoyOnlyHtml, key), [])

    const mixedHtml = `
      <!-- <video><source src='${decoyComment}' type='video/mp4'></video> -->
      <video><source src='${decoyVps}' type='video/mp4'></video>
      <video id='vid'>
        <source src='${real1}' type='video/mp4'>
        <source src='${real2}' type='video/mp4'>
      </video>
    `
    assert.deepEqual(parseAnimeHeavenGateStreams(mixedHtml, key), [real1, real2])
  })
})
