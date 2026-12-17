import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  buildCineHdEmbedUrl,
  buildCineHdSources,
  buildTitleDetailUrl,
  CINEHD_SERVERS,
  extractTmdbIdFromMediaItem,
  filterCineHdMirrors,
  isFreeCineHdItem,
} from './freeStreams.ts'

describe('CineHD free streaming helpers', () => {
  it('builds verified clean movie and series embed URLs for all 9 servers', () => {
    assert.equal(CINEHD_SERVERS.length, 9)

    assert.equal(buildCineHdEmbedUrl('cinesrc', 'movie', 550), 'https://cinesrc.st/embed/movie/550?prioritize=true&lastserver=flux')
    assert.equal(buildCineHdEmbedUrl('cinesrc_light', 'movie', 550), 'https://cinesrc.st/embed/movie/550?prioritize=true&lastserver=light')
    assert.equal(buildCineHdEmbedUrl('cinesrc_comet', 'movie', 550), 'https://cinesrc.st/embed/movie/550?prioritize=true&lastserver=comet')
    assert.equal(buildCineHdEmbedUrl('cinesrc_erebus', 'movie', 550), 'https://cinesrc.st/embed/movie/550?prioritize=true&lastserver=erebus')
    assert.equal(buildCineHdEmbedUrl('vidfast', 'movie', 550), 'https://vidfast.vc/movie/550')
    assert.equal(buildCineHdEmbedUrl('vidcore', 'movie', 550), 'https://vidcore.io/movie/550')
    assert.equal(buildCineHdEmbedUrl('cinemaos', 'movie', 550), 'https://cinemaos.tech/player/550')
    assert.equal(buildCineHdEmbedUrl('vidlink', 'movie', 550), 'https://vidlink.pro/movie/550')
    assert.equal(buildCineHdEmbedUrl('vidify', 'movie', 550), 'https://play.xpass.top/e/movie/550')

    assert.equal(buildCineHdEmbedUrl('cinesrc', 'series', 1396, 2, 4), 'https://cinesrc.st/embed/tv/1396?s=2&e=4&prioritize=true&lastserver=flux')
    assert.equal(buildCineHdEmbedUrl('cinesrc_light', 'series', 1396, 2, 4), 'https://cinesrc.st/embed/tv/1396?s=2&e=4&prioritize=true&lastserver=light')
    assert.equal(buildCineHdEmbedUrl('cinesrc_comet', 'series', 1396, 2, 4), 'https://cinesrc.st/embed/tv/1396?s=2&e=4&prioritize=true&lastserver=comet')
    assert.equal(buildCineHdEmbedUrl('cinesrc_erebus', 'series', 1396, 2, 4), 'https://cinesrc.st/embed/tv/1396?s=2&e=4&prioritize=true&lastserver=erebus')
    assert.equal(buildCineHdEmbedUrl('vidfast', 'series', 1396, 2, 4), 'https://vidfast.vc/tv/1396/2/4')
    assert.equal(buildCineHdEmbedUrl('vidcore', 'series', 1396, 2, 4), 'https://vidcore.io/tv/1396/2/4')
    assert.equal(buildCineHdEmbedUrl('cinemaos', 'series', 1396, 2, 4), 'https://cinemaos.tech/player/1396/2/4')
    assert.equal(buildCineHdEmbedUrl('vidlink', 'series', 1396, 2, 4), 'https://vidlink.pro/tv/1396/2/4')
    assert.equal(buildCineHdEmbedUrl('vidify', 'series', 1396, 2, 4), 'https://play.xpass.top/e/tv/1396/2/4')
  })

  it('orders sandbox-safe CineSrc & VidFast servers on desktop and keeps all 9 on TV', () => {
    // Desktop regular web browser (allowUnsandboxed = false): 5 sandbox-safe servers (4 CineSrc CDNs + VidFast)
    const desktopSources = buildCineHdSources('movie', 27205, 3, 9, false)
    assert.equal(desktopSources.length, 5)
    assert.deepEqual(
      desktopSources.map((s) => s.label),
      [
        'Server 1 · CineSrc Flux',
        'Server 2 · CineSrc Light',
        'Server 3 · CineSrc Comet',
        'Server 4 · CineSrc Erebus',
        'Server 5 · VidFast',
      ],
    )
    assert.equal(desktopSources[0].url, 'https://cinesrc.st/embed/movie/27205?prioritize=true&lastserver=flux')

    // Android TV APK with native popup blocker (allowUnsandboxed = true): all 9 servers
    const tvSources = buildCineHdSources('movie', 27205, 3, 9, true)
    assert.equal(tvSources.length, 9)
    assert.deepEqual(
      tvSources.map((s) => s.url),
      [
        'https://cinesrc.st/embed/movie/27205?prioritize=true&lastserver=flux',
        'https://cinesrc.st/embed/movie/27205?prioritize=true&lastserver=light',
        'https://cinesrc.st/embed/movie/27205?prioritize=true&lastserver=comet',
        'https://cinesrc.st/embed/movie/27205?prioritize=true&lastserver=erebus',
        'https://vidfast.vc/movie/27205',
        'https://vidcore.io/movie/27205',
        'https://cinemaos.tech/player/27205',
        'https://vidlink.pro/movie/27205',
        'https://play.xpass.top/e/movie/27205',
      ],
    )
    assert.deepEqual(buildCineHdSources('movie', 0), [])

    // filterCineHdMirrors removes unsafe/sandbox-blocking hosts and preserves paired labels on desktop
    const allUrls = tvSources.map((s) => s.url)
    const allLabels = tvSources.map((s) => s.label)
    const desktopFiltered = filterCineHdMirrors(allUrls, allLabels, false)
    assert.deepEqual(desktopFiltered.urls, desktopSources.map((s) => s.url))
    assert.deepEqual(desktopFiltered.labels, desktopSources.map((s) => s.label))

    // TV keeps all 9 mirrors and labels intact
    const tvFiltered = filterCineHdMirrors(allUrls, allLabels, true)
    assert.deepEqual(tvFiltered.urls, allUrls)
    assert.deepEqual(tvFiltered.labels, allLabels)

    // extracts TMDB ID synchronously from id or detailUrl when tmdbId field is slimmed
    assert.equal(extractTmdbIdFromMediaItem({ id: 'tmdb_movie_1240475' }), 1240475)
    assert.equal(extractTmdbIdFromMediaItem({ id: 'tmdb_series_1396' }), 1396)
    assert.equal(extractTmdbIdFromMediaItem({ id: 'trakt_movie_12', detailUrl: '/title/trakt_movie_12?tmdbId=44018' }), 44018)
    assert.equal(extractTmdbIdFromMediaItem({ id: 'viu_123', tmdbId: 550 }), 550)

    // Non-CineHD mirrors are untouched
    const animeFiltered = filterCineHdMirrors(['https://lulustream.com/e/abc', 'https://yurn.online/embed/123'], ['S1', 'S2'], false)
    assert.deepEqual(animeFiltered.urls, ['https://lulustream.com/e/abc', 'https://yurn.online/embed/123'])
    assert.deepEqual(animeFiltered.labels, ['S1', 'S2'])

    // Safety fallback: if only unsafe URLs exist, keep them rather than returning empty
    const onlyUnsafe = filterCineHdMirrors(['https://vidlink.pro/movie/550'], ['VidLink'], false)
    assert.deepEqual(onlyUnsafe.urls, ['https://vidlink.pro/movie/550'])
    assert.deepEqual(onlyUnsafe.labels, ['VidLink'])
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
