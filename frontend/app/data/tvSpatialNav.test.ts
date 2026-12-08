import assert from 'node:assert/strict'
import test from 'node:test'
import { computeCenteredScrollTarget, findNextSpatialTarget, type SpatialNode } from './tvSpatialNav.ts'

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
