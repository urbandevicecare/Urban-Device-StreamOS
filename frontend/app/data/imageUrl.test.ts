import assert from 'node:assert/strict'
import test from 'node:test'
import { sanitizeImageUrl, stageImageUrl } from './imageUrl.ts'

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
})

test('stage image upgrades small TMDB art without changing thumbnails, signed or local URLs', () => {
  const small = 'https://image.tmdb.org/t/p/w500/test.jpg'
  assert.equal(stageImageUrl(small), small.replace('w500', 'w1280'))
  for (const url of [small + '?v=1', '/w500/test.jpg', small.replace('w500', 'original'), 'https://example.org/w500/test.jpg']) {
    assert.equal(stageImageUrl(url), url)
  }
  assert.equal(sanitizeImageUrl(small), small)
})

test('legacy seed thumbnails resolve to matching poster and stage variants', () => {
  assert.equal(stageImageUrl('/static/assets/series_severance.jpg'), '/static/assets/posters/severance.jpg')
  assert.equal(stageImageUrl('/static/assets/poster_solo.jpg'), '/static/assets/posters/solo_leveling_banner.jpg')
  assert.equal(sanitizeImageUrl('/static/assets/poster_solo.jpg'), '/static/assets/posters/solo_leveling.jpg')
  assert.equal(stageImageUrl('/custom/series_severance.jpg'), '/custom/series_severance.jpg')
})
