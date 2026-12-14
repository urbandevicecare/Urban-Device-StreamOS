import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  buildCineHdEmbedUrl,
  buildCineHdSources,
  buildTitleDetailUrl,
  CINEHD_SERVERS,
  isFreeCineHdItem,
} from './freeStreams.ts'

describe('CineHD free streaming helpers', () => {
  it('builds verified movie and series embed URLs for all 5 servers', () => {
    assert.equal(CINEHD_SERVERS.length, 5)

    assert.equal(buildCineHdEmbedUrl('vidcore', 'movie', 550), 'https://vidcore.net/movie/550')
    assert.equal(buildCineHdEmbedUrl('cinemaos', 'movie', 550), 'https://cinemaos.tech/player/550')
    assert.equal(buildCineHdEmbedUrl('xpass', 'movie', 550), 'https://play.xpass.top/e/movie/550')
    assert.equal(buildCineHdEmbedUrl('vidlink', 'movie', 550), 'https://vidlink.pro/movie/550')
    assert.equal(buildCineHdEmbedUrl('cinesrc', 'movie', 550), 'https://cinesrc.st/embed/movie/550')

    assert.equal(buildCineHdEmbedUrl('vidcore', 'series', 1396, 2, 4), 'https://vidcore.net/tv/1396/2/4')
    assert.equal(buildCineHdEmbedUrl('cinemaos', 'series', 1396, 2, 4), 'https://cinemaos.tech/player/1396/2/4')
    assert.equal(buildCineHdEmbedUrl('xpass', 'series', 1396, 2, 4), 'https://play.xpass.top/e/tv/1396/2/4')
    assert.equal(buildCineHdEmbedUrl('vidlink', 'series', 1396, 2, 4), 'https://vidlink.pro/tv/1396/2/4')
    assert.equal(buildCineHdEmbedUrl('cinesrc', 'series', 1396, 2, 4), 'https://cinesrc.st/embed/tv/1396?s=2&e=4')
  })

  it('builds complete ordered iframe source mirrors with labels', () => {
    const movieSources = buildCineHdSources('movie', 27205, 3, 9)
    assert.equal(movieSources.length, 5)
    assert.equal(movieSources[0].label, 'Server 1 · Vidcore')
    assert.equal(movieSources[0].url, 'https://vidcore.net/movie/27205')
    assert.equal(movieSources[4].label, 'Server 5 · CineSrc')
    assert.equal(movieSources[4].url, 'https://cinesrc.st/embed/movie/27205')
    assert.deepEqual(buildCineHdSources('movie', 0), [])
  })

  it('identifies free CineHD/Trakt/TMDB items and preserves Viu/SkyCast items separately', () => {
    assert.equal(isFreeCineHdItem({ id: 'trakt_movie_123', provider: 'trakt_preview' }), true)
    assert.equal(isFreeCineHdItem({ id: 'tmdb_series_1396', provider: 'cinehd', tmdbId: 1396 }), true)
    assert.equal(isFreeCineHdItem({ id: 'viu_123', provider: 'iptv', tmdbId: 1396 }), false)
  })

  it('builds clean detail URLs preserving tmdbId, title, format, and autoplay', () => {
    const href = buildTitleDetailUrl(
      { id: 'trakt_series_1388', title: 'Breaking Bad', format: 'series', tmdbId: 1396 },
      true,
    )
    assert.equal(
      href,
      '/title/trakt_series_1388?autoplay=1&tmdbId=1396&title=Breaking+Bad&format=series',
    )
  })
})
