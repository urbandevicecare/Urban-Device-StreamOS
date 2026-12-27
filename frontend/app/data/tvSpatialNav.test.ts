import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  computeCenteredScrollTarget,
  computeHorizontalCenterScrollLeft,
  findNextSpatialTarget,
  isTvFocusPrefetchHref,
  resolveHeroFocusScrollTop,
  resolveTvRemoteAction,
  shouldBlockBackgroundClickInFullscreen,
  shouldKeepTopScrollVisible,
  shouldRescueTrappedIframeFocus,
  type SpatialNode,
} from './tvSpatialNav.ts'

function makeNode(
  id: string,
  left: number,
  top: number,
  width: number,
  height: number,
  opts?: { rowTrackId?: string; trackKind?: 'carousel' | 'epg'; columnContainerId?: string; columnKind?: 'rail' },
): SpatialNode<string> {
  return {
    el: id,
    rect: { left, top, right: left + width, bottom: top + height, width, height },
    rowTrackId: opts?.rowTrackId ?? null,
    trackKind: opts?.trackKind,
    columnContainerId: opts?.columnContainerId ?? null,
    columnKind: opts?.columnKind,
  }
}

test('findNextSpatialTarget steps across every horizontal row-track card including off-screen cards', () => {
  const trackCards = [
    makeNode('card-1', 48, 400, 380, 260, { rowTrackId: 'trending' }), // spotlight
    makeNode('card-2', 448, 400, 200, 260, { rowTrackId: 'trending' }),
    makeNode('card-3', 668, 400, 200, 260, { rowTrackId: 'trending' }),
    makeNode('card-4', 888, 400, 200, 260, { rowTrackId: 'trending' }),
    makeNode('card-5', 1108, 400, 200, 260, { rowTrackId: 'trending' }),
    // Off-screen beyond 1280px viewport
    makeNode('card-6', 1328, 400, 200, 260, { rowTrackId: 'trending' }),
    makeNode('card-7', 1548, 400, 200, 260, { rowTrackId: 'trending' }),
  ]

  let current = trackCards[0]
  const visited: string[] = [current.el]
  for (let i = 0; i < 6; i++) {
    const next = findNextSpatialTarget(current, trackCards, 'right', 1280)
    assert.ok(next, `expected next card after ${current.el}`)
    visited.push(next.el)
    current = next
  }

  assert.deepEqual(visited, ['card-1', 'card-2', 'card-3', 'card-4', 'card-5', 'card-6', 'card-7'])
  assert.equal(findNextSpatialTarget(current, trackCards, 'right', 1280), null)
  assert.equal(findNextSpatialTarget(trackCards[5], trackCards, 'left', 1280)?.el, 'card-5')
})

test('findNextSpatialTarget moves row-by-row vertically without skipping misaligned rows', () => {
  const nodes = [
    // Row 0: Hero buttons on left
    makeNode('hero-play', 48, 220, 120, 44),
    // Row 1: Narrow channel tiles (x=48..420)
    makeNode('ch-1', 48, 320, 106, 130, { rowTrackId: 'channels' }),
    makeNode('ch-2', 170, 320, 106, 130, { rowTrackId: 'channels' }),
    makeNode('ch-3', 292, 320, 106, 130, { rowTrackId: 'channels' }),
    // Row 2: Wide sports row extending further right
    makeNode('sport-1', 48, 500, 320, 160, { rowTrackId: 'sports' }),
    makeNode('sport-2', 388, 500, 320, 160, { rowTrackId: 'sports' }),
    makeNode('sport-3', 728, 500, 320, 160, { rowTrackId: 'sports' }),
    // Row 3: Off-screen card in next row shouldn't beat visible card on down
    makeNode('movie-1', 48, 720, 200, 300, { rowTrackId: 'movies' }),
    makeNode('movie-2', 268, 720, 200, 300, { rowTrackId: 'movies' }),
    makeNode('movie-offscreen', 1400, 720, 200, 300, { rowTrackId: 'movies' }),
  ]

  // From sport-3 (x=728..1048), pressing Up must still land on Row 1 (ch-3), never skip to Row 0
  const upFromSport3 = findNextSpatialTarget(nodes[6], nodes, 'up', 1280)
  assert.equal(upFromSport3?.el, 'ch-3')

  // From sport-3, pressing Down must land on visible movie-2, never movie-offscreen
  const downFromSport3 = findNextSpatialTarget(nodes[6], nodes, 'down', 1280)
  assert.equal(downFromSport3?.el, 'movie-2')

  // From hero-play, pressing Down lands on ch-1
  const downFromHero = findNextSpatialTarget(nodes[0], nodes, 'down', 1280)
  assert.equal(downFromHero?.el, 'ch-1')
})

test('findNextSpatialTarget navigates two-column season accordion and episode grid cleanly', () => {
  const nodes = [
    makeNode('s1', 48, 300, 240, 52, { columnContainerId: 'seasons' }),
    makeNode('s2', 48, 360, 240, 52, { columnContainerId: 'seasons' }),
    makeNode('ep1', 320, 300, 110, 44),
    makeNode('ep2', 442, 300, 110, 44),
    makeNode('ep3', 320, 356, 110, 44),
  ]

  assert.equal(findNextSpatialTarget(nodes[0], nodes, 'down', 1280)?.el, 's2')
  assert.equal(findNextSpatialTarget(nodes[0], nodes, 'right', 1280)?.el, 'ep1')
  assert.equal(findNextSpatialTarget(nodes[2], nodes, 'left', 1280)?.el, 's1')
  assert.equal(findNextSpatialTarget(nodes[2], nodes, 'down', 1280)?.el, 'ep3')
})

test('computeCenteredScrollTarget centers focused card vertically and clamps at top 0 and bottom maxScrollY', () => {
  // Card below center (center = 550, viewport center = 360 -> +190) -> scrolls from 200 to 390
  assert.equal(computeCenteredScrollTarget({ top: 400, bottom: 700, height: 300 }, 720, 200, 2000), 390)

  // Card near top while already at scrollY = 0 -> clamps to 0
  assert.equal(computeCenteredScrollTarget({ top: 180, bottom: 260, height: 80 }, 720, 0, 2000), 0)

  // Card near bottom when maxScrollY reached -> clamps to maxScrollY (1000)
  assert.equal(computeCenteredScrollTarget({ top: 500, bottom: 750, height: 250 }, 720, 900, 1000), 1000)

  // Tall card -> preserves top >= 96px clearance
  assert.equal(computeCenteredScrollTarget({ top: 120, bottom: 720, height: 600 }, 720, 500, 2000), 524)
})

test('wrapped multi-line grids step row-by-row without skipping middle rows', () => {
  const wrappedChannels = [
    makeNode('ch-r1-1', 48, 300, 106, 130),
    makeNode('ch-r1-2', 170, 300, 106, 130),
    makeNode('ch-r2-1', 48, 450, 106, 130),
    makeNode('ch-r2-2', 170, 450, 106, 130),
    makeNode('ch-r3-1', 48, 600, 106, 130),
  ]

  assert.equal(findNextSpatialTarget(wrappedChannels[0], wrappedChannels, 'down', 1280)?.el, 'ch-r2-1')
  assert.equal(findNextSpatialTarget(wrappedChannels[2], wrappedChannels, 'down', 1280)?.el, 'ch-r3-1')
  assert.equal(findNextSpatialTarget(wrappedChannels[4], wrappedChannels, 'up', 1280)?.el, 'ch-r2-1')
})

test('split-hero tall poster does not swallow adjacent carousel rows and EPG Left returns to channel cell', () => {
  const nodes: SpatialNode<string>[] = [
    makeNode('hero-play', 48, 360, 120, 44),
    makeNode('hero-list', 180, 360, 120, 44),
    makeNode('hero-tall-poster', 820, 120, 320, 340),
    makeNode('row1-card1', 48, 440, 200, 260, { rowTrackId: 'trending', trackKind: 'carousel' }),
    makeNode('row1-card2', 268, 440, 200, 260, { rowTrackId: 'trending', trackKind: 'carousel' }),
    makeNode('row2-card1', 48, 740, 200, 260, { rowTrackId: 'movies', trackKind: 'carousel' }),
  ]

  assert.equal(findNextSpatialTarget(nodes[0], nodes, 'down', 1280)?.el, 'row1-card1')
  assert.equal(findNextSpatialTarget(nodes[2], nodes, 'down', 1280)?.el, 'row1-card2')
  assert.equal(findNextSpatialTarget(nodes[3], nodes, 'down', 1280)?.el, 'row2-card1')

  const epgNodes: SpatialNode<string>[] = [
    makeNode('epg-ch-1', 24, 200, 200, 70, { columnContainerId: 'epg-col' }),
    makeNode('epg-prog-1', 240, 206, 240, 58, { rowTrackId: 'epg-row-1', trackKind: 'epg' }),
    makeNode('epg-prog-2', 490, 206, 240, 58, { rowTrackId: 'epg-row-1', trackKind: 'epg' }),
  ]

  assert.equal(findNextSpatialTarget(epgNodes[0], epgNodes, 'right', 1280)?.el, 'epg-prog-1')
  assert.equal(findNextSpatialTarget(epgNodes[1], epgNodes, 'right', 1280)?.el, 'epg-prog-2')
  assert.equal(findNextSpatialTarget(epgNodes[1], epgNodes, 'left', 1280)?.el, 'epg-ch-1')
})

test('YouTube HUD transport controls step horizontally onto right-aligned quality and server chips', () => {
  const hudNodes: SpatialNode<string>[] = [
    makeNode('scrubber', 36, 610, 1208, 22),
    makeNode('prev', 480, 650, 44, 44),
    makeNode('play', 538, 647, 50, 50),
    makeNode('next', 602, 650, 44, 44),
    makeNode('mute', 660, 650, 44, 44),
    makeNode('quality-chip', 1120, 655, 58, 34),
    makeNode('server-chip', 1186, 655, 58, 34),
  ]

  assert.equal(findNextSpatialTarget(hudNodes[4], hudNodes, 'right', 1280)?.el, 'quality-chip')
  assert.equal(findNextSpatialTarget(hudNodes[5], hudNodes, 'right', 1280)?.el, 'server-chip')
  assert.equal(findNextSpatialTarget(hudNodes[6], hudNodes, 'left', 1280)?.el, 'quality-chip')
  assert.equal(findNextSpatialTarget(hudNodes[5], hudNodes, 'left', 1280)?.el, 'mute')
  assert.equal(findNextSpatialTarget(hudNodes[6], hudNodes, 'up', 1280)?.el, 'scrubber')
})

test('shouldKeepTopScrollVisible keeps scrollY=0 when initial hero Play target fits in viewport', () => {
  assert.equal(shouldKeepTopScrollVisible(480, 0, 720), true)
  assert.equal(shouldKeepTopScrollVisible(380, 120, 720), true)
  assert.equal(shouldKeepTopScrollVisible(760, 0, 720), false)
})

test('resolveHeroFocusScrollTop always pins top hero controls to scrollY=0 and ignores non-hero controls', () => {
  assert.equal(resolveHeroFocusScrollTop(true, 480, 0, 720), 0)
  assert.equal(resolveHeroFocusScrollTop(true, 535, 0, 540), 0)
  assert.equal(resolveHeroFocusScrollTop(true, -120, 620, 720), 0)
  assert.equal(resolveHeroFocusScrollTop(false, 480, 0, 720), null)
})

test('Netflix-style TV side rail accepts Left from carousels/hero, steps Up/Down inside rail, and returns Right', () => {
  const railAndContent: SpatialNode<string>[] = [
    makeNode('rail-search', 0, 120, 64, 48, { columnContainerId: 'rail-1', columnKind: 'rail' }),
    makeNode('rail-home', 0, 176, 64, 48, { columnContainerId: 'rail-1', columnKind: 'rail' }),
    makeNode('rail-tv', 0, 232, 64, 48, { columnContainerId: 'rail-1', columnKind: 'rail' }),
    makeNode('hero-play', 100, 178, 120, 44),
    makeNode('row1-card1', 100, 420, 180, 260, { rowTrackId: 'track-1', trackKind: 'carousel' }),
    makeNode('row1-card2', 296, 420, 180, 260, { rowTrackId: 'track-1', trackKind: 'carousel' }),
  ]

  assert.equal(findNextSpatialTarget(railAndContent[3], railAndContent, 'left', 1280)?.el, 'rail-home')
  assert.equal(findNextSpatialTarget(railAndContent[4], railAndContent, 'left', 1280)?.el, 'rail-tv')
  assert.equal(findNextSpatialTarget(railAndContent[1], railAndContent, 'down', 1280)?.el, 'rail-tv')
  assert.equal(findNextSpatialTarget(railAndContent[1], railAndContent, 'up', 1280)?.el, 'rail-search')
  assert.equal(findNextSpatialTarget(railAndContent[1], railAndContent, 'right', 1280)?.el, 'hero-play')
  assert.equal(findNextSpatialTarget(railAndContent[3], railAndContent, 'down', 1280)?.el, 'row1-card1')
})

test('computeHorizontalCenterScrollLeft keeps active genre pill scrolled cleanly into view', () => {
  // Leading item stays pinned to 0
  assert.equal(computeHorizontalCenterScrollLeft(320, 0, 960, 200, 204, 130), 0)
  // Mid item scrolled partially off-screen right centers within the scrollable pill track
  assert.equal(computeHorizontalCenterScrollLeft(320, 0, 960, 200, 620, 140), 330)
  // Trailing item clamps at maxScroll (960 - 320 = 640)
  assert.equal(computeHorizontalCenterScrollLeft(320, 120, 960, 200, 900, 140), 640)
})

test('findNextSpatialTarget navigates player controls row to right-aligned gear/fullscreen and down to inline episodes', () => {
  const nodes: Array<SpatialNode<string>> = [
    makeNode('prev-btn', 520, 560, 40, 40),
    makeNode('play-btn', 572, 560, 44, 44),
    makeNode('next-btn', 628, 560, 40, 40),
    makeNode('mute-btn', 680, 560, 40, 40),
    makeNode('fullscreen-btn', 1120, 560, 40, 40),
    makeNode('gear-btn', 1172, 560, 40, 40),
    makeNode('ep-1', 120, 660, 260, 72, { rowTrackId: 'episodes' }),
    makeNode('ep-2', 400, 660, 260, 72, { rowTrackId: 'episodes' }),
    makeNode('ep-3', 680, 660, 260, 72, { rowTrackId: 'episodes' }),
  ]

  // Horizontal walk across controls row reaches right-side fullscreen & gear buttons without dropping out
  const fromMuteRight = findNextSpatialTarget(nodes[3], nodes, 'right', 1280)
  assert.equal(fromMuteRight?.el, 'fullscreen-btn')

  const fromFullscreenRight = findNextSpatialTarget(nodes[4], nodes, 'right', 1280)
  assert.equal(fromFullscreenRight?.el, 'gear-btn')

  // Pressing Down from player controls row drops cleanly into inline episodes below the stage
  const fromPlayDown = findNextSpatialTarget(nodes[1], nodes, 'down', 1280)
  assert.equal(fromPlayDown?.el, 'ep-2')

  // Pressing Up from an inline episode returns cleanly to player controls instead of trapping focus
  const fromEp2Up = findNextSpatialTarget(nodes[7], nodes, 'up', 1280)
  assert.equal(fromEp2Up?.el, 'prev-btn')
})

test('TV focus prefetch allowlist and iframe focus-trap detection helpers behave deterministically', () => {
  assert.equal(isTvFocusPrefetchHref('/title/tmdb_movie_278?tmdbId=278&format=movie'), true)
  assert.equal(isTvFocusPrefetchHref('/movies'), true)
  assert.equal(isTvFocusPrefetchHref('/series?genre=Action'), true)
  assert.equal(isTvFocusPrefetchHref('/account'), false)
  assert.equal(isTvFocusPrefetchHref('https://evil.example/phish'), false)

  assert.equal(shouldRescueTrappedIframeFocus('IFRAME', false), true)
  assert.equal(shouldRescueTrappedIframeFocus('IFRAME', true), true)
  assert.equal(shouldRescueTrappedIframeFocus('BODY', true), true)
  assert.equal(shouldRescueTrappedIframeFocus('BODY', false), false)
  assert.equal(shouldRescueTrappedIframeFocus('BUTTON', true), false)
  assert.equal(shouldRescueTrappedIframeFocus('BUTTON', false, true), true)

  assert.equal(shouldBlockBackgroundClickInFullscreen(true, false), true)
  assert.equal(shouldBlockBackgroundClickInFullscreen(true, true), false)
  assert.equal(shouldBlockBackgroundClickInFullscreen(false, false), false)

  const testDir = path.dirname(fileURLToPath(import.meta.url))
  const stylesCss = fs.readFileSync(path.resolve(testDir, '../../public/static/styles.css'), 'utf8')
  const hiddenHudStart = stylesCss.indexOf('html.tv-mode .player-tv-hud.is-hidden')
  const hiddenHudEnd = stylesCss.indexOf('}', hiddenHudStart)
  assert.ok(hiddenHudStart >= 0 && hiddenHudEnd > hiddenHudStart)
  const hiddenHudBlock = stylesCss.slice(hiddenHudStart, hiddenHudEnd)
  assert.equal(
    hiddenHudBlock.includes('visibility: hidden'),
    false,
    'Hidden TV HUD must use opacity/pointer-events instead of visibility: hidden so scrubber focus is not dropped',
  )
  assert.ok(stylesCss.includes('html.native-player-active .detail-section'))
})

test('findNextSpatialTarget steps smoothly across mixed-height carousel cards without sticking on item 0', () => {
  const mixedRow: SpatialNode<string>[] = [
    makeNode('mix-1', 48, 400, 260, 140, { rowTrackId: 'on-tv', trackKind: 'carousel' }),
    makeNode('mix-2', 324, 340, 260, 260, { rowTrackId: 'on-tv', trackKind: 'carousel' }),
    makeNode('mix-3', 600, 420, 260, 130, { rowTrackId: 'on-tv', trackKind: 'carousel' }),
  ]
  assert.equal(findNextSpatialTarget(mixedRow[0], mixedRow, 'right', 1280)?.el, 'mix-2')
  assert.equal(findNextSpatialTarget(mixedRow[1], mixedRow, 'right', 1280)?.el, 'mix-3')
  assert.equal(findNextSpatialTarget(mixedRow[2], mixedRow, 'left', 1280)?.el, 'mix-2')
  assert.equal(findNextSpatialTarget(mixedRow[1], mixedRow, 'left', 1280)?.el, 'mix-1')
})

test('tvSpatialNav routes hidden-HUD fullscreen player and settings menu keys cleanly', () => {
  const testDir = path.dirname(fileURLToPath(import.meta.url))
  const navSrc = fs.readFileSync(path.resolve(testDir, './tvSpatialNav.ts'), 'utf8')
  const stageSrc = fs.readFileSync(path.resolve(testDir, '../islands/MediaPlayerStage.tsx'), 'utf8')
  const detailSrc = fs.readFileSync(path.resolve(testDir, '../islands/DetailApp.tsx'), 'utf8')

  assert.ok(navSrc.includes('function findActiveTvPlayerTarget()'))
  assert.ok(navSrc.includes("document.querySelector('.watch-tv-fullscreen .player-tv-hud.is-hidden')"))
  assert.ok(navSrc.includes("active.closest('.yt-settings-glass-menu')"))
  assert.ok(stageSrc.includes('window.AndroidHub.tapPlayerAt(xRatio, yRatio)'))
  assert.ok(stageSrc.includes("telemetryRef.current?.source === 'webview-bridge'"))
  assert.ok(detailSrc.includes('setPlayerFullscreen(true)'))
})

test('resolveTvRemoteAction normalizes VIDAA/Smart-TV numeric keyCodes and legacy key names', () => {
  // Directional arrows via numeric keyCodes and legacy key names
  assert.deepEqual(resolveTvRemoteAction({ keyCode: 38 }), { kind: 'arrow', dir: 'up' })
  assert.deepEqual(resolveTvRemoteAction({ keyCode: 40 }), { kind: 'arrow', dir: 'down' })
  assert.deepEqual(resolveTvRemoteAction({ keyCode: 37 }), { kind: 'arrow', dir: 'left' })
  assert.deepEqual(resolveTvRemoteAction({ keyCode: 39 }), { kind: 'arrow', dir: 'right' })
  assert.deepEqual(resolveTvRemoteAction({ key: 'Up' }), { kind: 'arrow', dir: 'up' })
  assert.deepEqual(resolveTvRemoteAction({ which: 39 }), { kind: 'arrow', dir: 'right' })

  // OK / Enter respects editable targets
  assert.deepEqual(resolveTvRemoteAction({ keyCode: 13 }), { kind: 'activate' })
  assert.deepEqual(resolveTvRemoteAction({ key: 'Select' }), { kind: 'activate' })
  assert.equal(resolveTvRemoteAction({ keyCode: 13, isEditableTarget: true }), null)

  // Back / Return (VIDAA/webOS 461, Tizen 10009, Escape 27, Backspace 8)
  assert.deepEqual(resolveTvRemoteAction({ keyCode: 461 }), { kind: 'back' })
  assert.deepEqual(resolveTvRemoteAction({ keyCode: 10009 }), { kind: 'back' })
  assert.deepEqual(resolveTvRemoteAction({ keyCode: 27 }), { kind: 'back' })
  assert.deepEqual(resolveTvRemoteAction({ key: 'BrowserBack' }), { kind: 'back' })
  assert.deepEqual(resolveTvRemoteAction({ keyCode: 8, isEditableTarget: false }), { kind: 'back' })
  assert.equal(resolveTvRemoteAction({ keyCode: 8, isEditableTarget: true }), null)

  // Media transport keys
  assert.deepEqual(resolveTvRemoteAction({ keyCode: 415 }), { kind: 'media', command: 'play' })
  assert.deepEqual(resolveTvRemoteAction({ keyCode: 19 }), { kind: 'media', command: 'pause' })
  assert.deepEqual(resolveTvRemoteAction({ keyCode: 179 }), { kind: 'media', command: 'playpause' })
  assert.deepEqual(resolveTvRemoteAction({ keyCode: 412 }), { kind: 'media', command: 'rewind' })
  assert.deepEqual(resolveTvRemoteAction({ keyCode: 417 }), { kind: 'media', command: 'fastforward' })
  assert.deepEqual(resolveTvRemoteAction({ keyCode: 413 }), { kind: 'media', command: 'stop' })
  assert.equal(resolveTvRemoteAction({ key: 'a', keyCode: 65 }), null)
})
