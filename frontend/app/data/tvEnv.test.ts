import assert from 'node:assert/strict'
import test from 'node:test'
import { isTvEnvironment, isTvUserAgent, sortEpisodesAscending, tvScrollBehavior } from './tvEnv.ts'

test('TV User-Agent and environment detection disables smooth motion on TV', () => {
  assert.equal(isTvUserAgent('Mozilla/5.0 (Linux; Android 13; Android TV) AppleWebKit/537.36'), true)
  assert.equal(isTvUserAgent('Mozilla/5.0 (Linux; Android 13; Android TV) AppleWebKit/537.36 StreamOSTV/1.0'), true)
  assert.equal(isTvUserAgent('Mozilla/5.0 (Linux; Android 12) Cobalt/22.2.3-gold (PS4)'), true)
  assert.equal(isTvUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'), false)

  // Non-DOM node environment defaults to false / smooth
  assert.equal(isTvEnvironment(), false)
  assert.equal(tvScrollBehavior(), 'smooth')

  // Simulate Android TV DOM environment
  const g = globalThis as unknown as {
    window?: { AndroidHub?: Record<string, unknown> }
    document?: { documentElement: { classList: { contains: (cls: string) => boolean } } }
    navigator?: { userAgent: string }
  }
  const prevWin = g.window
  const prevDoc = g.document
  g.window = { AndroidHub: {} }
  g.document = {
    documentElement: {
      classList: { contains: (cls: string) => cls === 'tv-mode' },
    },
  }
  try {
    assert.equal(isTvEnvironment(), true)
    assert.equal(tvScrollBehavior(), 'auto')
  } finally {
    g.window = prevWin
    g.document = prevDoc
  }
})

test('sortEpisodesAscending orders descending scraped lists chronologically for Prev/Next controls', () => {
  const scrapedDesc = [
    { season: 1, ep: 10, title: 'Ep 10' },
    { season: 1, ep: 2, title: 'Ep 2' },
    { season: 1, ep: 1, title: 'Ep 1' },
    { season: 2, ep: 1, title: 'S2 Ep 1' },
  ]
  const ordered = sortEpisodesAscending(scrapedDesc)
  assert.deepEqual(
    ordered.map((e) => `${e.season}-${e.ep}`),
    ['1-1', '1-2', '1-10', '2-1'],
  )
})
