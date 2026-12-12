import assert from 'node:assert/strict'
import test from 'node:test'
import {
  clearPreloadedEpisodes,
  consumePreloadedEpisode,
  hasPreloadedEpisode,
  setPreloadedEpisode,
  shouldTriggerNextPreload,
} from './nextEpisodePreload.ts'

test('shouldTriggerNextPreload fires only after 75% or <=90s remaining on valid episodes', () => {
  assert.equal(shouldTriggerNextPreload(50, 90), false)
  assert.equal(shouldTriggerNextPreload(300, 1400), false)
  assert.equal(shouldTriggerNextPreload(1060, 1400), true)
  assert.equal(shouldTriggerNextPreload(1320, 1400), true)
})

test('setPreloadedEpisode stores and consumes preloaded episode streams cleanly', () => {
  clearPreloadedEpisodes()
  const sample = { ok: true, urls: ['https://cdn.example.com/ep2.mp4'], sourceType: 'direct_url' as const }
  setPreloadedEpisode('ah_mv1ee', 1, 2, sample, 1000)

  assert.equal(hasPreloadedEpisode('ah_mv1ee', 1, 2, 2000), true)
  const consumed = consumePreloadedEpisode('ah_mv1ee', 1, 2, 3000)
  assert.deepEqual(consumed, sample)
  assert.equal(hasPreloadedEpisode('ah_mv1ee', 1, 2, 3100), false)
})
