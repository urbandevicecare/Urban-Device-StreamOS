import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { ApiMediaItem } from './apiClient.ts'
import {
  isTvApkUserAgent,
  loadBrowseProps,
  selectSsrEndpointsForNav,
  shouldApplyFixedTopbarOffset,
  shouldServeDedicatedTvShell,
  slimCatalogItemForSsr,
} from './browseProps.ts'

describe('SSR route scoping & slimming (browseProps)', () => {
  it('selects minimal backend endpoints per route nav tab', () => {
    assert.deepEqual(selectSsrEndpointsForNav('all'), {
      catalog: true,
      channels: true,
      channelsLimit: 40,
      epg: false,
      replays: true,
      replaysLimit: 40,
    })
    assert.deepEqual(selectSsrEndpointsForNav('movies'), {
      catalog: true,
      channels: false,
      channelsLimit: 0,
      epg: false,
      replays: false,
      replaysLimit: 0,
    })
    assert.deepEqual(selectSsrEndpointsForNav('channels'), {
      catalog: false,
      channels: true,
      channelsLimit: 120,
      epg: true,
      replays: false,
      replaysLimit: 0,
    })
    assert.deepEqual(selectSsrEndpointsForNav('sports'), {
      catalog: false,
      channels: true,
      channelsLimit: 60,
      epg: false,
      replays: true,
      replaysLimit: 120,
    })
    assert.deepEqual(selectSsrEndpointsForNav('account'), {
      catalog: false,
      channels: false,
      channelsLimit: 0,
      epg: false,
      replays: false,
      replaysLimit: 0,
    })
  })

  it('slims resolvable catalog items and caps long descriptions for SSR HTML', () => {
    const longDesc = 'A'.repeat(320)
    const resolvable: ApiMediaItem = {
      id: 'ah_123',
      title: 'Test Anime',
      format: 'series',
      type: 'Series',
      category: 'anime',
      origin: 'anime',
      badge: 'ANIME',
      year: 2025,
      rating: 'PG-13',
      quality: 'HD',
      studio: 'Studio',
      genres: ['Action'],
      ambient: '#111',
      poster: 'https://example.com/p.jpg',
      backdrop: 'https://example.com/b.jpg',
      desc: longDesc,
      suggestions: [],
      provider: 'ah',
      detailUrl: 'https://animeheaven.me/anime.php?abc',
      episodesCount: 12,
      sources: [
        { id: 's1', mediaItemId: 'ah_123', season: 1, episode: 1, episodeTitle: 'Ep 1', sourceType: 'iframe', url: 'https://example.com/1', label: 'S1', quality: 'HD' },
        { id: 's2', mediaItemId: 'ah_123', season: 1, episode: 2, episodeTitle: 'Ep 2', sourceType: 'iframe', url: 'https://example.com/2', label: 'S2', quality: 'HD' },
        { id: 's3', mediaItemId: 'ah_123', season: 1, episode: 3, episodeTitle: 'Ep 3', sourceType: 'iframe', url: 'https://example.com/3', label: 'S3', quality: 'HD' },
      ],
    }

    const slimmed = slimCatalogItemForSsr(resolvable)
    assert.equal(slimmed.sources, undefined)
    assert.equal(slimmed.episodes, undefined)
    assert.ok(slimmed.desc.length <= 280)
    assert.ok(slimmed.desc.endsWith('…'))

    const manualItem: ApiMediaItem = {
      ...resolvable,
      id: 'manual_1',
      provider: undefined,
      detailUrl: undefined,
      tmdbId: undefined,
      desc: 'Short description.',
    }
    const slimManual = slimCatalogItemForSsr(manualItem)
    assert.equal(slimManual.sources?.length, 2)
    assert.equal(slimManual.desc, 'Short description.')
  })

  it('offsets main container below fixed desktop topbar whenever inline player is active', () => {
    assert.equal(
      shouldApplyFixedTopbarOffset({ isTvUi: false, hasActiveWatch: true, nav: 'all', hasSearchQuery: false }),
      true,
    )
    assert.equal(
      shouldApplyFixedTopbarOffset({ isTvUi: false, hasActiveWatch: true, nav: 'channels', hasSearchQuery: false }),
      true,
    )
    assert.equal(
      shouldApplyFixedTopbarOffset({ isTvUi: false, hasActiveWatch: false, nav: 'all', hasSearchQuery: false }),
      false,
    )
    assert.equal(
      shouldApplyFixedTopbarOffset({ isTvUi: false, hasActiveWatch: false, nav: 'anime', hasSearchQuery: false }),
      false,
    )
    assert.equal(
      shouldApplyFixedTopbarOffset({ isTvUi: false, hasActiveWatch: false, nav: 'series', hasSearchQuery: false }),
      false,
    )
    assert.equal(
      shouldApplyFixedTopbarOffset({ isTvUi: false, hasActiveWatch: false, nav: 'movies', hasSearchQuery: false }),
      false,
    )
    assert.equal(
      shouldApplyFixedTopbarOffset({ isTvUi: false, hasActiveWatch: false, nav: 'sports', hasSearchQuery: false }),
      false,
    )
    assert.equal(
      shouldApplyFixedTopbarOffset({ isTvUi: false, hasActiveWatch: false, nav: 'mylist', hasSearchQuery: false }),
      false,
    )
    assert.equal(
      shouldApplyFixedTopbarOffset({ isTvUi: false, hasActiveWatch: false, nav: 'account', hasSearchQuery: false }),
      true,
    )
    assert.equal(
      shouldApplyFixedTopbarOffset({ isTvUi: true, hasActiveWatch: true, nav: 'all', hasSearchQuery: false }),
      false,
    )
  })

  it('keeps desktop topbar across detail/browse pages, auto-hides on desktop scroll, and clears inline video players', () => {
    const testDir = path.dirname(fileURLToPath(import.meta.url))
    const detailSrc = fs.readFileSync(path.resolve(testDir, '../islands/DetailApp.tsx'), 'utf8')
    const browseSrc = fs.readFileSync(path.resolve(testDir, '../islands/BrowseApp.tsx'), 'utf8')
    const stylesSrc = fs.readFileSync(path.resolve(testDir, '../../public/static/styles.css'), 'utf8')

    const rendererSrc = fs.readFileSync(path.resolve(testDir, '../routes/_renderer.tsx'), 'utf8')
    const apiClientSrc = fs.readFileSync(path.resolve(testDir, './apiClient.ts'), 'utf8')

    assert.ok(
      rendererSrc.includes("c.header('Cache-Control', 'no-store, no-cache, must-revalidate, private')") &&
        rendererSrc.includes("c.header('Vary', 'Cookie')"),
      '_renderer.tsx must prevent browser/edge caching of SSR HTML',
    )
    assert.ok(apiClientSrc.includes("cache: 'no-store'"), 'apiFetch must bypass browser cache on reloads')
    assert.ok(detailSrc.includes('desktop-only-topbar'), 'DetailApp must render desktop-only top menu')
    assert.ok(detailSrc.includes('resolveTopbarVisibilityOnScroll'), 'DetailApp must auto-hide topbar on desktop scroll')
    assert.ok(browseSrc.includes('isDesktop: isDesktopViewport()'), 'BrowseApp must gate scroll auto-hide to PC/desktop')
    assert.ok(
      !browseSrc.includes('if (isTvUi || searchOpen || activeWatch)'),
      'BrowseApp scroll listener must still auto-hide topbar on desktop when inline player is open',
    )
    assert.ok(
      stylesSrc.includes('html:not(.tv-mode) .detail-player-drawer.is-open:not(.watch-tv-fullscreen)') &&
        stylesSrc.includes('padding-top: 86px;'),
      'styles.css must pad desktop inline VOD player below fixed topbar',
    )
  })

  it('serves instant zero-VPS App-Shell props to StreamOSTV APK User-Agent', async () => {
    assert.equal(
      isTvApkUserAgent('Mozilla/5.0 (Linux; Android 13; Android TV) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36 StreamOSTV/1.0'),
      true,
    )
    assert.equal(
      isTvApkUserAgent('Mozilla/5.0 (Linux; Android 13; SHIELD Android TV) AppleWebKit/537.36 Chrome/126.0.0.0 Safari/537.36'),
      false,
    )
    assert.equal(isTvApkUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'), false)

    const origFetch = globalThis.fetch
    let fetchCalls = 0
    globalThis.fetch = (async () => {
      fetchCalls += 1
      throw new Error('SSR fetch must not run for StreamOSTV APK')
    }) as typeof fetch
    try {
      const fakeCtx = {
        env: { GO_API_URL: 'https://api.example.invalid' },
        req: {
          header: (name: string) =>
            name.toLowerCase() === 'user-agent'
              ? 'Mozilla/5.0 (Linux; Android 13; Android TV) Chrome/126.0.0.0 Safari/537.36 StreamOSTV/1.0'
              : '',
        },
      }
      const props = await loadBrowseProps(fakeCtx as never, 'all')
      assert.equal(fetchCalls, 0)
      assert.equal(props.catalog.length, 0)
      assert.equal(props.liveChannels.length, 0)
    } finally {
      globalThis.fetch = origFetch
    }
  })

  it('routes StreamOSTV and ?tv=1 to dedicated code-split TvBrowseShell island', () => {
    const tvUa = 'Mozilla/5.0 (Linux; Android 13; Android TV) Chrome/126.0.0.0 Safari/537.36 StreamOSTV/1.0'
    const desktopUa = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'
    assert.equal(shouldServeDedicatedTvShell(tvUa), true)
    assert.equal(shouldServeDedicatedTvShell(desktopUa, '1'), true)
    assert.equal(shouldServeDedicatedTvShell(tvUa, '0'), false)
    assert.equal(shouldServeDedicatedTvShell(desktopUa), false)

    const testDir = path.dirname(fileURLToPath(import.meta.url))
    const tvShellSrc = fs.readFileSync(path.resolve(testDir, '../islands/TvBrowseShell.tsx'), 'utf8')
    const tvRouteSrc = fs.readFileSync(path.resolve(testDir, '../routes/tv.tsx'), 'utf8')
    assert.ok(tvRouteSrc.includes('TvBrowseShell'), 'routes/tv.tsx must render TvBrowseShell')
    assert.ok(tvShellSrc.includes("import('./WatchPlayerView')"), 'TvBrowseShell must lazy-load WatchPlayerView')
    assert.ok(tvShellSrc.includes("import('./views/AccountView')"), 'TvBrowseShell must lazy-load AccountView')
    assert.ok(tvShellSrc.includes('renderTvLiveTvView'), 'TvBrowseShell must render dedicated fast TV Live TV view')
    assert.ok(tvShellSrc.includes('renderTvSportsView'), 'TvBrowseShell must render dedicated fast TV Sports view')
    assert.ok(!tvShellSrc.includes("import('./views/LiveTvView')"), 'TvBrowseShell must not lazy-load heavy desktop LiveTvView')
    assert.ok(!tvShellSrc.includes("import('./views/SportsView')"), 'TvBrowseShell must not lazy-load heavy desktop SportsView')
    assert.ok(!tvShellSrc.includes("from './WatchPlayerView'"), 'TvBrowseShell must not statically import WatchPlayerView')
    assert.ok(!tvShellSrc.includes("'hls.js'"), 'TvBrowseShell must not statically import hls.js')
    assert.ok(!tvShellSrc.includes('class="topbar"'), 'TvBrowseShell must omit desktop topbar')
    assert.ok(!tvShellSrc.includes('netflix-expand-overlay'), 'TvBrowseShell must omit desktop hover overlay')
    assert.ok(!tvShellSrc.includes('SpotlightDots'), 'TvBrowseShell must omit SpotlightDots')
  })

  it('routes VIDAA browsers and sticky TV cookies to TvBrowseShell and exposes /vidaa and /api/v1/web-version', async () => {
    const vidaaUa = 'Mozilla/5.0 (X11; Linux armv7l) AppleWebKit/537.36 Chrome/108.0.0.0 VIDAA/6.0 Hisense'
    const desktopUa = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'

    assert.equal(shouldServeDedicatedTvShell(vidaaUa), true)
    assert.equal(shouldServeDedicatedTvShell(desktopUa, undefined, 'streamos_tv_mode=1'), true)
    assert.equal(shouldServeDedicatedTvShell(vidaaUa, '0', 'streamos_tv_mode=1'), false)

    const origFetch = globalThis.fetch
    let fetchCalls = 0
    globalThis.fetch = (async () => {
      fetchCalls += 1
      throw new Error('SSR fetch must not run for VIDAA TV browser')
    }) as typeof fetch
    try {
      const fakeCtx = {
        env: { GO_API_URL: 'https://api.example.invalid' },
        req: {
          header: (name: string) => (name.toLowerCase() === 'user-agent' ? vidaaUa : ''),
        },
      }
      const props = await loadBrowseProps(fakeCtx as never, 'all')
      assert.equal(fetchCalls, 0)
      assert.equal(props.catalog.length, 0)
    } finally {
      globalThis.fetch = origFetch
    }

    const testDir = path.dirname(fileURLToPath(import.meta.url))
    const vidaaRouteSrc = fs.readFileSync(path.resolve(testDir, '../routes/vidaa.tsx'), 'utf8')
    const serverSrc = fs.readFileSync(path.resolve(testDir, '../server.ts'), 'utf8')
    assert.ok(vidaaRouteSrc.includes('TvBrowseShell'), 'routes/vidaa.tsx must render TvBrowseShell')
    assert.ok(serverSrc.includes("app.get('/api/v1/web-version'"), 'server.ts must expose /api/v1/web-version')

    const tvShellSrc = fs.readFileSync(path.resolve(testDir, '../islands/TvBrowseShell.tsx'), 'utf8')
    const stylesSrc = fs.readFileSync(path.resolve(testDir, '../../public/static/styles.css'), 'utf8')
    const detailSrc = fs.readFileSync(path.resolve(testDir, '../islands/DetailApp.tsx'), 'utf8')
    const browseSrc = fs.readFileSync(path.resolve(testDir, '../islands/BrowseApp.tsx'), 'utf8')

    assert.ok(tvShellSrc.includes('tv-css-carousel-copy'), 'TvBrowseShell must animate hero copy in pure CSS')
    assert.ok(tvShellSrc.includes('upgradeHeroImageUrl'), 'TvBrowseShell must upgrade hero artwork to HD')
    assert.ok(detailSrc.includes('upgradeHeroImageUrl'), 'DetailApp must upgrade hero backdrop to HD')
    assert.ok(browseSrc.includes('upgradeHeroImageUrl'), 'BrowseApp must upgrade hero spotlight to HD')
    assert.ok(stylesSrc.includes('@keyframes tvCarouselCopyFade2'))
    assert.ok(stylesSrc.includes('@keyframes tvCarouselCopyFade3'))
    assert.ok(stylesSrc.includes('@keyframes tvCarouselCopyFade4'))
    assert.equal(
      stylesSrc.includes('.tv-css-hero:focus-within .tv-css-carousel-copy'),
      false,
      'TV hero carousel must keep rotating even when hovered or focused',
    )
    assert.ok(stylesSrc.includes('ellipse 74% 128% at -6% 108%'), 'PC hero must render curved bottom-left scrim')
    assert.ok(stylesSrc.includes('html.tv-mode .hero::after'), 'TV hero must render curved bottom-left scrim')

    const railOutlineBlockIdx = stylesSrc.indexOf('outline: 3px solid rgba(255, 255, 255, 0.96) !important;')
    const railOutlineWindow =
      railOutlineBlockIdx >= 0
        ? stylesSrc.slice(Math.max(0, railOutlineBlockIdx - 420), railOutlineBlockIdx)
        : ''
    assert.equal(
      railOutlineWindow.includes('.tv-rail-item:focus'),
      false,
      'TV rail items must not receive the 3px white focus outline',
    )
    assert.ok(
      stylesSrc.includes('html.tv-mode .tv-side-rail.is-open') &&
        stylesSrc.includes('backdrop-filter: blur(14px)'),
      'TV rail must slide in/out as a floating translucent blurred vertical pill dock',
    )
    assert.ok(
      stylesSrc.includes('padding: 0 0 52px 0 !important;'),
      'TV view-container must span full viewport width without left/right clipping',
    )
    assert.equal(tvShellSrc.includes('tv-filter-section'), false, 'TvBrowseShell must omit filter sections')
    assert.equal(tvShellSrc.includes('genre-filter-group'), false, 'TvBrowseShell must omit genre filter groups')
  })
})
