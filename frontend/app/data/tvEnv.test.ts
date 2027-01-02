import assert from 'node:assert/strict'
import test from 'node:test'
import {
  hasStickyTvCookie,
  hasVidaaPlatformCookie,
  isConstrainedTvEnvironment,
  isTvEnvironment,
  isTvUserAgent,
  isVidaaEnvironment,
  isVidaaUserAgent,
  resolveTopbarVisibilityOnScroll,
  sortEpisodesAscending,
  tvScrollBehavior,
} from './tvEnv.ts'

test('TV User-Agent and environment detection disables smooth motion on TV', () => {
  assert.equal(isTvUserAgent('Mozilla/5.0 (Linux; Android 13; Android TV) AppleWebKit/537.36'), true)
  assert.equal(isTvUserAgent('Mozilla/5.0 (Linux; Android 13; StreamOSTV) AppleWebKit/537.36 StreamOSTV/1.3.0'), true)
  assert.equal(isTvUserAgent('Mozilla/5.0 (Linux; Android 12) Cobalt/22.2.3-gold (PS4)'), true)
  assert.equal(isTvUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'), false)

  const g = globalThis as unknown as {
    window?: { AndroidHub?: object }
    document?: { documentElement: { classList: { contains: (c: string) => boolean } }; cookie: string }
    navigator?: { userAgent: string; deviceMemory?: number }
  }
  const prevWin = g.window
  const prevDoc = g.document
  const prevNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  try {
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' },
    })
    g.window = {}
    g.document = { documentElement: { classList: { contains: () => false } }, cookie: '' }
    assert.equal(isTvEnvironment(), false)
    assert.equal(tvScrollBehavior(), 'smooth')

    g.document = { documentElement: { classList: { contains: (c) => c === 'tv-mode' } }, cookie: '' }
    assert.equal(isTvEnvironment(), true)
    assert.equal(tvScrollBehavior(), 'auto')

    g.window = { AndroidHub: {} }
    g.document = { documentElement: { classList: { contains: () => false } }, cookie: '' }
    assert.equal(isTvEnvironment(), true)
    assert.equal(tvScrollBehavior(), 'auto')
  } finally {
    g.window = prevWin
    g.document = prevDoc
    if (prevNavDesc) Object.defineProperty(globalThis, 'navigator', prevNavDesc)
  }
})

test('sortEpisodesAscending orders descending scraped lists chronologically for Prev/Next controls', () => {
  const scrapedDesc = [
    { season: 2, ep: 1, title: 'S2E1' },
    { season: 1, ep: 10, title: 'S1E10' },
    { season: 1, ep: 2, title: 'S1E2' },
    { season: 1, ep: 1, title: 'S1E1' },
  ]
  const ordered = sortEpisodesAscending(scrapedDesc)
  assert.deepEqual(
    ordered.map((e) => `${e.season}-${e.ep}`),
    ['1-1', '1-2', '1-10', '2-1'],
  )
})

test('resolveTopbarVisibilityOnScroll hides topbar when scrolling down on PC and restores on scroll up', () => {
  assert.equal(
    resolveTopbarVisibilityOnScroll({ currentScrollY: 20, lastScrollY: 0, currentlyVisible: true }),
    true,
  )
  assert.equal(
    resolveTopbarVisibilityOnScroll({ currentScrollY: 140, lastScrollY: 90, currentlyVisible: true }),
    false,
  )
  assert.equal(
    resolveTopbarVisibilityOnScroll({ currentScrollY: 110, lastScrollY: 140, currentlyVisible: false }),
    true,
  )
  assert.equal(
    resolveTopbarVisibilityOnScroll({ currentScrollY: 240, lastScrollY: 140, currentlyVisible: true, searchOpen: true }),
    true,
  )
})

test('VIDAA detection, cookies, and constrained Smart TV environment guards', () => {
  assert.equal(isVidaaUserAgent('Mozilla/5.0 (Linux; U; Hisense VIDAA/6.0) AppleWebKit/537.36'), true)
  assert.equal(isVidaaUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'), false)
  assert.equal(hasStickyTvCookie('streamos_tv_mode=1'), true)
  assert.equal(hasStickyTvCookie('session=abc'), false)
  assert.equal(hasVidaaPlatformCookie('streamos_tv_platform=vidaa'), true)
  assert.equal(hasVidaaPlatformCookie('streamos_tv_platform=androidtv'), false)

  const g = globalThis as unknown as {
    window?: { AndroidHub?: object }
    document?: { documentElement: { classList: { contains: (c: string) => boolean } }; cookie: string }
  }
  const prevWin = g.window
  const prevDoc = g.document
  const prevNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  try {
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { userAgent: 'Mozilla/5.0 (Linux; Hisense; VIDAA)' },
    })
    g.window = {}
    g.document = { documentElement: { classList: { contains: () => false } }, cookie: '' }
    assert.equal(isVidaaEnvironment(), true)
    assert.equal(isConstrainedTvEnvironment(), true)
  } finally {
    g.window = prevWin
    g.document = prevDoc
    if (prevNavDesc) Object.defineProperty(globalThis, 'navigator', prevNavDesc)
  }
})
