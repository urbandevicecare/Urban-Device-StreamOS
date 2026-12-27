import assert from 'node:assert/strict'
import test from 'node:test'
import { shouldResolveProgramArtwork } from './showArtCache.ts'

test('shouldResolveProgramArtwork triggers when cover is empty or matches channel logo', () => {
  assert.equal(
    shouldResolveProgramArtwork({
      title: 'Severance',
      coverUrl: '',
      channelLogo: 'https://cdn.example/hbo.png',
    }),
    true,
  )
  assert.equal(
    shouldResolveProgramArtwork({
      title: 'Checkpoint',
      coverUrl: 'https://cdn.example/ktn.png?size=sm',
      channelLogo: 'https://cdn.example/ktn.png',
    }),
    true,
  )
  assert.equal(
    shouldResolveProgramArtwork({
      title: 'Severance',
      coverUrl: 'https://image.tmdb.org/t/p/w1280/sev.jpg',
      channelLogo: 'https://cdn.example/hbo.png',
    }),
    false,
  )
})

test('shouldResolveProgramArtwork skips football team-crest cards and generic placeholders', () => {
  assert.equal(
    shouldResolveProgramArtwork({
      title: 'Arsenal vs Chelsea',
      coverUrl: '',
      hasTeamCrests: true,
    }),
    false,
  )
  assert.equal(
    shouldResolveProgramArtwork({
      title: 'Live Broadcast',
      coverUrl: '',
    }),
    false,
  )
  assert.equal(
    shouldResolveProgramArtwork({
      title: 'TBA',
      coverUrl: '',
    }),
    false,
  )
})
