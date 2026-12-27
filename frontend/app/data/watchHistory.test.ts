import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  computeResumeSeconds,
  filterUnwatchedTimelineItems,
  formatTimestampShort,
  getSavedEpisodeResumeSeconds,
  isFullyWatchedWithoutNewEpisodes,
  listLocalContinueWatching,
  mergeContinueWatchingLists,
  mergeShowProgressMaps,
  removeLocalContinueWatching,
  saveLocalEpisodeProgress,
} from './watchHistory.ts'

function createMemoryStorage() {
  const map = new Map<string, string>()
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v)
    },
    removeItem: (k: string) => {
      map.delete(k)
    },
  }
}

describe('computeResumeSeconds', () => {
  it('rewinds 10 seconds before the paused/stopped position for in-progress playback', () => {
    assert.equal(computeResumeSeconds(272, 1440, 19, false), 262)
    assert.equal(computeResumeSeconds(14, 1440, 5, false), 4)
    assert.equal(computeResumeSeconds(8, 1440, 2, false), 0)
  })

  it('starts at 0 when completed, very early (<4s), or within final 8 seconds', () => {
    assert.equal(computeResumeSeconds(2, 1440, 1, false), 0)
    assert.equal(computeResumeSeconds(1400, 1440, 97, false), 0)
    assert.equal(computeResumeSeconds(1434, 1440, 92, false), 0)
    assert.equal(computeResumeSeconds(500, 1440, 40, true), 0)
  })
})

describe('local watchHistory persistence (guest & synced)', () => {
  it('saves, resumes -10s, protects against 0s start overwrite, and drives Continue Watching without login', () => {
    const storage = createMemoryStorage()

    saveLocalEpisodeProgress(
      {
        mediaItemId: 'ah_kybuw',
        title: 'Tokyo Revengers: Battle of Three Deities',
        season: 1,
        episode: 4,
        progressSeconds: 425,
        durationSeconds: 1420,
        progressPct: 30,
        action: 'pause',
      },
      storage,
    )

    assert.equal(getSavedEpisodeResumeSeconds('ah_kybuw', 1, 4, undefined, storage), 415)
    assert.equal(formatTimestampShort(415), '6:55')

    // Simulated initial play tick at 0s before metadata seek finishes must NOT erase 425s
    saveLocalEpisodeProgress(
      {
        mediaItemId: 'ah_kybuw',
        title: 'Tokyo Revengers: Battle of Three Deities',
        season: 1,
        episode: 4,
        progressSeconds: 1,
        durationSeconds: 1420,
        progressPct: 1,
        action: 'start',
      },
      storage,
    )
    assert.equal(getSavedEpisodeResumeSeconds('ah_kybuw', 1, 4, undefined, storage), 415)

    const cw = listLocalContinueWatching(storage)
    assert.equal(cw.length, 1)
    assert.equal(cw[0].id, 'ah_kybuw')
    assert.match(cw[0].label, /Tokyo Revengers/)
    assert.equal(cw[0].progress, 30)

    removeLocalContinueWatching('ah_kybuw', storage)
    assert.equal(listLocalContinueWatching(storage).length, 0)
  })

  it('merges server progressTimestamps with local storage cleanly', () => {
    const storage = createMemoryStorage()
    saveLocalEpisodeProgress(
      {
        mediaItemId: 'tmdb_1',
        title: 'Show One',
        season: 2,
        episode: 3,
        progressSeconds: 100,
        durationSeconds: 2400,
        progressPct: 4,
        action: 'pause',
      },
      storage,
    )

    const merged = mergeShowProgressMaps(null, [
      { season: 2, episode: 3, progressSeconds: 610, durationSeconds: 2400, progressPct: 25, completed: false },
    ])
    assert.equal(getSavedEpisodeResumeSeconds('tmdb_1', 2, 3, merged, storage), 600)

    const combinedCw = mergeContinueWatchingLists(
      [{ id: 'srv_1', label: 'Server Show', remaining: '10m left', progress: 50 }],
      [{ id: 'loc_1', label: 'Local Show', remaining: '20m left', progress: 25 }],
    )
    assert.deepEqual(
      combinedCw.map((x) => x.id),
      ['loc_1', 'srv_1'],
    )
  })

  it('strictly isolates resume timestamps per unique (season, episode) and binds player emissions to active session', () => {
    const storage = createMemoryStorage()
    saveLocalEpisodeProgress(
      {
        mediaItemId: 'series_42',
        title: 'Test Series',
        season: 1,
        episode: 1,
        progressSeconds: 740,
        durationSeconds: 2400,
        progressPct: 31,
        action: 'pause',
      },
      storage,
    )

    assert.equal(getSavedEpisodeResumeSeconds('series_42', 1, 1, undefined, storage), 730)
    // Pressing Next onto unwatched Ep 2 or Season 2 Ep 1 must start at 0
    assert.equal(getSavedEpisodeResumeSeconds('series_42', 1, 2, undefined, storage), 0)
    assert.equal(getSavedEpisodeResumeSeconds('series_42', 2, 1, undefined, storage), 0)

    const testDir = path.dirname(fileURLToPath(import.meta.url))
    const stageSrc = fs.readFileSync(path.resolve(testDir, '../islands/MediaPlayerStage.tsx'), 'utf8')
    assert.ok(stageSrc.includes('season: session.season'), 'MediaPlayerStage must tag video progress with session.season')
    assert.ok(stageSrc.includes('episode: session.episode'), 'MediaPlayerStage must tag video progress with session.episode')
    assert.ok(stageSrc.includes('season: iframeSession.season'), 'MediaPlayerStage must tag iframe progress with iframeSession.season')
    assert.ok(stageSrc.includes('episode: iframeSession.episode'), 'MediaPlayerStage must tag iframe progress with iframeSession.episode')

    for (const islandName of ['DetailApp.tsx', 'WatchPlayerView.tsx']) {
      const src = fs.readFileSync(path.resolve(testDir, `../islands/${islandName}`), 'utf8')
      assert.ok(src.includes('info.season ??'), `${islandName} must use info.season from MediaPlayerStage session`)
      assert.ok(src.includes('info.episode ??'), `${islandName} must use info.episode from MediaPlayerStage session`)
    }
  })

  it('hides completed movies and series with no new episodes while keeping mid-episode or newly updated shows', () => {
    const history = {
      movie_done: {
        mediaItemId: 'movie_done',
        lastSeason: 1,
        lastEpisode: 1,
        updatedAt: 1,
        episodes: { '1-1': { season: 1, episode: 1, progressSeconds: 0, durationSeconds: 5400, progressPct: 100, completed: true, updatedAt: 1 } },
      },
      series_caught_up: {
        mediaItemId: 'series_caught_up',
        lastSeason: 1,
        lastEpisode: 12,
        updatedAt: 2,
        episodes: { '1-12': { season: 1, episode: 12, progressSeconds: 0, durationSeconds: 1400, progressPct: 100, completed: true, updatedAt: 2 } },
      },
      series_new_ep: {
        mediaItemId: 'series_new_ep',
        lastSeason: 1,
        lastEpisode: 12,
        updatedAt: 3,
        episodes: { '1-12': { season: 1, episode: 12, progressSeconds: 0, durationSeconds: 1400, progressPct: 100, completed: true, updatedAt: 3 } },
      },
    }

    assert.equal(isFullyWatchedWithoutNewEpisodes({ id: 'movie_done', format: 'movie' }, history), true)
    assert.equal(isFullyWatchedWithoutNewEpisodes({ id: 'series_caught_up', format: 'series', episodesCount: 12 }, history), true)
    assert.equal(isFullyWatchedWithoutNewEpisodes({ id: 'series_new_ep', format: 'series', episodesCount: 13, latestEpisode: 13 }, history), false)
    assert.equal(isFullyWatchedWithoutNewEpisodes({ id: 'movie_done', format: 'movie' }, history, new Set(['movie_done'])), false)

    const filtered = filterUnwatchedTimelineItems(
      [
        { id: 'movie_done', format: 'movie' },
        { id: 'series_caught_up', format: 'series', episodesCount: 12 },
        { id: 'series_new_ep', format: 'series', episodesCount: 13 },
        { id: 'fresh_movie', format: 'movie' },
      ],
      history,
    )
    assert.deepEqual(
      filtered.map((x) => x.id),
      ['series_new_ep', 'fresh_movie'],
    )
  })
})
