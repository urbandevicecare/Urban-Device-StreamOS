import test from 'node:test'
import assert from 'node:assert/strict'
import {
  formatAiringDate,
  isEpisodeComingSoon,
  isItemComingSoon,
  isUnreleasedDate,
  shouldHideFromHomeCatalog,
} from './comingSoon.ts'

test('isUnreleasedDate distinguishes future dates from today and past dates', () => {
  const now = new Date('2026-12-16T18:00:00Z')
  assert.equal(isUnreleasedDate('2026-12-17', now), true)
  assert.equal(isUnreleasedDate('2027-01-05T00:00:00Z', now), true)
  assert.equal(isUnreleasedDate('2026-12-16', now), false)
  assert.equal(isUnreleasedDate('2026-12-01', now), false)
  assert.equal(isUnreleasedDate('', now), false)
})

test('isItemComingSoon and isEpisodeComingSoon honor flags and release/air dates', () => {
  const now = new Date('2026-12-16T08:00:00Z')
  assert.equal(isItemComingSoon({ releaseDate: '2026-12-25' }, now), true)
  assert.equal(isItemComingSoon({ isComingSoon: true }, now), true)
  assert.equal(isItemComingSoon({ availabilityStatus: 'coming_soon' }, now), true)
  assert.equal(isItemComingSoon({ badge: 'COMING SOON' }, now), true)
  assert.equal(isItemComingSoon({ releaseDate: '2026-12-10', availabilityStatus: 'available' }, now), false)

  assert.equal(isEpisodeComingSoon({ comingSoon: true }, now), true)
  assert.equal(isEpisodeComingSoon({ airDate: '2026-12-22' }, now), true)
  assert.equal(isEpisodeComingSoon({ airDate: '2026-12-15' }, now), false)
})

test('formatAiringDate formats ISO dates cleanly in UTC and falls back safely', () => {
  assert.equal(formatAiringDate('2027-01-15'), 'Jan 15, 2027')
  assert.equal(formatAiringDate('2026-12-25T20:00:00Z'), 'Dec 25, 2026')
  assert.equal(formatAiringDate(''), 'Date TBA')
  assert.equal(formatAiringDate(undefined), 'Date TBA')
})

test('shouldHideFromHomeCatalog hides unavailable CineHD movies from homepage while preserving series & private VOD', () => {
  const now = new Date('2026-12-16T12:00:00Z')
  assert.equal(
    shouldHideFromHomeCatalog(
      { id: 'tmdb_movie_9999', format: 'movie', provider: 'cinehd', releaseDate: '2026-12-25', badge: 'COMING SOON' },
      now,
    ),
    true,
  )
  assert.equal(
    shouldHideFromHomeCatalog(
      { id: 'trakt_movie_1001', format: 'movie', provider: 'trakt_preview', availabilityStatus: 'coming_soon' },
      now,
    ),
    true,
  )
  assert.equal(
    shouldHideFromHomeCatalog(
      { id: 'trakt_movie_1002', format: 'movie', provider: 'trakt_preview', badge: 'TRENDING ON TRAKT', releaseDate: '2025-11-01' },
      now,
    ),
    false,
  )
  assert.equal(
    shouldHideFromHomeCatalog(
      { id: 'tmdb_series_444', format: 'series', provider: 'cinehd', badge: 'COMING SOON', releaseDate: '2027-01-10' },
      now,
    ),
    false,
  )
  assert.equal(
    shouldHideFromHomeCatalog(
      { id: 'viu_movie_42', format: 'movie', provider: 'iptv', releaseDate: '2027-01-10' },
      now,
    ),
    false,
  )
})
