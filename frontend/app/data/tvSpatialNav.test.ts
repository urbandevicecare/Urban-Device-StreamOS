import assert from 'node:assert/strict'
import test from 'node:test'
import { computeVerticalScrollDelta, findNextSpatialTarget, type SpatialNode } from './tvSpatialNav.ts'

function makeNode(
  id: string,
  left: number,
  top: number,
  width: number,
  height: number,
  opts?: { rowTrackId?: string; columnContainerId?: string },
): SpatialNode<string> {
  return {
    el: id,
    rect: { left, top, right: left + width, bottom: top + height, width, height },
    rowTrackId: opts?.rowTrackId ?? null,
    columnContainerId: opts?.columnContainerId ?? null,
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

test('computeVerticalScrollDelta scrolls partially cut-off bottom cards fully into view with bottom space', () => {
  // 720px viewport -> bottomMargin = max(120, round(720 * 0.16)) = 120 -> safe bottom = 600
  const cutOffCard = { top: 480, bottom: 780, height: 300 }
  const delta = computeVerticalScrollDelta(cutOffCard, 720)
  // Scrolls down by 180px so bottom moves from 780 to 600 (leaving 120px space at bottom)
  // and top moves from 480 to 300 (well below topMargin 112)
  assert.equal(delta, 180)

  // Card clipped near topbar -> scrolls up so top lands at 112
  assert.equal(computeVerticalScrollDelta({ top: 40, bottom: 340, height: 300 }, 720), -72)

  // Card already comfortably framed -> zero scroll
  assert.equal(computeVerticalScrollDelta({ top: 150, bottom: 450, height: 300 }, 720), 0)
})
