import assert from 'node:assert/strict'
import test from 'node:test'
import { fallbackImageWithProxyOnError, sanitizeImageUrl, upgradeHeroImageUrl, upgradePosterImageUrl } from './imageUrl.ts'

test('sanitizeImageUrl proxies http:// and fetchtv.com.au URLs while leaving safe HTTPS and local paths untouched', () => {
  assert.equal(sanitizeImageUrl(''), '')
  assert.equal(sanitizeImageUrl(null), '')
  assert.equal(sanitizeImageUrl('/static/assets/poster.jpg'), '/static/assets/poster.jpg')
  assert.equal(sanitizeImageUrl('data:image/png;base64,AAAA'), 'data:image/png;base64,AAAA')
  assert.equal(sanitizeImageUrl('https://image.tmdb.org/t/p/w500/abc.jpg'), 'https://image.tmdb.org/t/p/w500/abc.jpg')
  assert.equal(
    sanitizeImageUrl('http://cf.business-cloud-8.ru/images/logo.png'),
    '/api/v1/image/proxy?url=http%3A%2F%2Fcf.business-cloud-8.ru%2Fimages%2Flogo.png',
  )
  assert.equal(
    sanitizeImageUrl('https://www.fetchtv.com.au/v2/epg/program/363385/image/334x188'),
    '/api/v1/image/proxy?url=https%3A%2F%2Fwww.fetchtv.com.au%2Fv2%2Fepg%2Fprogram%2F363385%2Fimage%2F334x188',
  )
  assert.equal(
    sanitizeImageUrl('http://www.fetchtv.com.au/v2/epg/program/363385/image/334x188'),
    '/api/v1/image/proxy?url=http%3A%2F%2Fwww.fetchtv.com.au%2Fv2%2Fepg%2Fprogram%2F363385%2Fimage%2F334x188',
  )
  assert.equal(
    sanitizeImageUrl('https://www.tvguide.com/a/img/provider/8/4/8-943c6322966dabd04a713c4be6c997b9.png'),
    '/api/v1/image/proxy?url=https%3A%2F%2Fwww.tvguide.com%2Fa%2Fimg%2Fprovider%2F8%2F4%2F8-943c6322966dabd04a713c4be6c997b9.png',
  )
  assert.equal(
    sanitizeImageUrl('https://animexin.dev/wp-content/uploads/2023/09/Renegade-Immortal-Ascendant-768x1077.jpg'),
    '/api/v1/image/proxy?url=https%3A%2F%2Fanimexin.dev%2Fwp-content%2Fuploads%2F2023%2F09%2FRenegade-Immortal-Ascendant-768x1077.jpg',
  )
  assert.equal(
    sanitizeImageUrl('https://luciferdonghua.in/wp-content/uploads/2025/05/renegade.webp'),
    '/api/v1/image/proxy?url=https%3A%2F%2Fluciferdonghua.in%2Fwp-content%2Fuploads%2F2025%2F05%2Frenegade.webp',
  )
  assert.equal(
    sanitizeImageUrl('https://animeheaven.me/image.php?id=123'),
    '/api/v1/image/proxy?url=https%3A%2F%2Fanimeheaven.me%2Fimage.php%3Fid%3D123',
  )
})

test('upgradeHeroImageUrl upgrades TMDB, YouTube, TVMaze, MAL, WordPress, and query-width thumbs while preserving HTTP proxy', () => {
  assert.equal(upgradeHeroImageUrl(''), '')
  assert.equal(upgradeHeroImageUrl('/static/football-poster.jpg'), '/static/football-poster.jpg')
  assert.equal(
    upgradeHeroImageUrl('https://image.tmdb.org/t/p/w342/abc123.jpg'),
    'https://image.tmdb.org/t/p/w1280/abc123.jpg',
  )
  assert.equal(
    upgradeHeroImageUrl('https://image.tmdb.org/t/p/w500/xyz.jpg'),
    'https://image.tmdb.org/t/p/w1280/xyz.jpg',
  )
  assert.equal(
    upgradeHeroImageUrl('https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg'),
    'https://i.ytimg.com/vi/dQw4w9WgXcQ/hq720.jpg',
  )
  assert.equal(
    upgradeHeroImageUrl('https://static.tvmaze.com/uploads/images/medium_landscape/100/250000.jpg'),
    'https://static.tvmaze.com/uploads/images/original_untouched/100/250000.jpg',
  )
  assert.equal(
    upgradeHeroImageUrl('https://cdn.myanimelist.net/images/anime/1015/138006t.jpg'),
    'https://cdn.myanimelist.net/images/anime/1015/138006l.jpg',
  )
  assert.equal(
    upgradeHeroImageUrl('https://luciferdonghua.in/wp-content/uploads/2026/01/cover-300x169.jpg'),
    '/api/v1/image/proxy?url=https%3A%2F%2Fluciferdonghua.in%2Fwp-content%2Fuploads%2F2026%2F01%2Fcover.jpg',
  )
  assert.equal(
    upgradeHeroImageUrl('https://cdn.example.com/poster.jpg?w=320&fit=crop'),
    'https://cdn.example.com/poster.jpg?w=1280&fit=crop',
  )
  assert.equal(
    upgradeHeroImageUrl('https://cdn.example.com/poster.jpg?resize=300,169'),
    'https://cdn.example.com/poster.jpg',
  )
  assert.equal(
    upgradeHeroImageUrl('http://cdn.example.com/uploads/poster-300x169.jpg'),
    '/api/v1/image/proxy?url=http%3A%2F%2Fcdn.example.com%2Fuploads%2Fposter.jpg',
  )
})

test('fallbackImageWithProxyOnError retries once via image proxy then hides', () => {
  const img = {
    dataset: {} as Record<string, string>,
    src: 'https://cdn.example.com/poster.jpg',
    style: { display: '' },
    getAttribute(name: string) {
      return name === 'src' ? img.src : null
    },
  }
  const el = img as unknown as HTMLImageElement

  fallbackImageWithProxyOnError(el, 'https://cdn.example.com/poster.jpg')
  assert.equal(img.src, '/api/v1/image/proxy?url=https%3A%2F%2Fcdn.example.com%2Fposter.jpg')
  assert.equal(img.style.display, '')

  fallbackImageWithProxyOnError(el, 'https://cdn.example.com/poster.jpg')
  assert.equal(img.style.display, 'none')
})

test('upgradeHeroImageUrl and upgradePosterImageUrl unwrap proxied URLs and upgrade TMDB poster sizes', () => {
  assert.equal(
    upgradeHeroImageUrl('/api/v1/image/proxy?url=https%3A%2F%2Fimage.tmdb.org%2Ft%2Fp%2Fw500%2Fabc.jpg'),
    'https://image.tmdb.org/t/p/w1280/abc.jpg',
  )
  assert.equal(
    upgradePosterImageUrl('https://image.tmdb.org/t/p/w342/poster.jpg'),
    'https://image.tmdb.org/t/p/w780/poster.jpg',
  )
  assert.equal(
    upgradePosterImageUrl('/api/v1/image/proxy?url=https%3A%2F%2Fanimexin.dev%2Fwp-content%2Fuploads%2F2023%2F06%2Fsl-300x450.jpg'),
    '/api/v1/image/proxy?url=https%3A%2F%2Fanimexin.dev%2Fwp-content%2Fuploads%2F2023%2F06%2Fsl.jpg',
  )
})
