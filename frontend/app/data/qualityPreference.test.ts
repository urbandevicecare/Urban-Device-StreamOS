import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  inferMirrorQualityHeight,
  orderMirrorsForQualityPreference,
  pickHlsLevelForPreference,
  resolveAutoTargetHeight,
  resolveCineSrcQualityParam,
} from './qualityPreference.ts'

describe('qualityPreference (auto network speed + sticky manual quality selection)', () => {
  const sampleMirrors = [
    { url: 'http://cdn/ch_340.m3u8', label: 'Viu 340p' },
    { url: 'http://cdn/ch_4k.m3u8', label: 'Viu 4K' },
    { url: 'http://cdn/ch_720.m3u8', label: 'Viu 720p' },
    { url: 'http://cdn/ch_1080.m3u8', label: 'Viu 1080p' },
  ]

  it('infers exact heights for 340p/360p/720p/1080p/4K labels', () => {
    assert.equal(inferMirrorQualityHeight('Viu 340p'), 360)
    assert.equal(inferMirrorQualityHeight('SkyCast HD 720p'), 720)
    assert.equal(inferMirrorQualityHeight('FHD 1080p'), 1080)
    assert.equal(inferMirrorQualityHeight('UHD 4K'), 2160)
  })

  it('selects sticky user quality first and steps down cleanly on fallback', () => {
    const pick720 = orderMirrorsForQualityPreference(sampleMirrors, '720p')
    assert.deepEqual(
      pick720.map((m) => m.height),
      [720, 360, 1080, 2160],
    )

    const pick360 = orderMirrorsForQualityPreference(sampleMirrors, '360p')
    assert.equal(pick360[0].height, 360)

    const pick4k = orderMirrorsForQualityPreference(sampleMirrors, '4K')
    assert.deepEqual(
      pick4k.map((m) => m.height),
      [2160, 1080, 720, 360],
    )
  })

  it('adapts auto quality target based on network downlink speed', () => {
    assert.equal(resolveAutoTargetHeight(1.5), 360)
    assert.equal(resolveAutoTargetHeight(4.0), 720)
    assert.equal(resolveAutoTargetHeight(12.0), 1080)
    assert.equal(resolveAutoTargetHeight(30.0), 2160)

    const slowNet = orderMirrorsForQualityPreference(sampleMirrors, 'auto', 1.8)
    assert.equal(slowNet[0].height, 360)

    const midNet = orderMirrorsForQualityPreference(sampleMirrors, 'auto', 4.5)
    assert.equal(midNet[0].height, 720)
  })

  it('maps sticky preference onto hls.js levels and CineSrc quality query params', () => {
    const hlsLevels = [{ height: 360 }, { height: 720 }, { height: 1080 }, { height: 2160 }]
    assert.equal(pickHlsLevelForPreference(hlsLevels, 'auto'), -1)
    assert.equal(pickHlsLevelForPreference(hlsLevels, '720p'), 1)
    assert.equal(pickHlsLevelForPreference(hlsLevels, '1080p'), 2)

    assert.equal(resolveCineSrcQualityParam('4K'), '4k')
    assert.equal(resolveCineSrcQualityParam('1080p'), '1080p')
    assert.equal(resolveCineSrcQualityParam('720p'), '720p')
    assert.equal(resolveCineSrcQualityParam('360p'), '360p')
    assert.equal(resolveCineSrcQualityParam('auto', 1.8), '360p')
    assert.equal(resolveCineSrcQualityParam('auto', 4.5), '720p')
    assert.equal(resolveCineSrcQualityParam('auto', 15), '1080p')
    assert.equal(resolveCineSrcQualityParam('auto'), '1080p')
  })
})
