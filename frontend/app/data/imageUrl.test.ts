import assert from 'node:assert/strict'
import test from 'node:test'
import { sanitizeImageUrl } from './imageUrl.ts'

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
})
