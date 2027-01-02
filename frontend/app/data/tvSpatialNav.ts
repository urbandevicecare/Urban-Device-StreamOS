import { isTvEnvironment } from './tvEnv.ts'

export type SpatialDirection = 'up' | 'down' | 'left' | 'right'

export type TvRemoteMediaCommand = 'play' | 'pause' | 'playpause' | 'rewind' | 'fastforward' | 'stop'

export type TvRemoteAction =
  | { kind: 'arrow'; dir: SpatialDirection }
  | { kind: 'activate' }
  | { kind: 'back' }
  | { kind: 'media'; command: TvRemoteMediaCommand }

/**
 * Normalizes DOM KeyboardEvent key names and legacy Smart TV numeric keyCodes
 * (Hisense VIDAA, webOS, HbbTV, Tizen) into canonical remote actions.
 */
export function resolveTvRemoteAction(ev: {
  key?: string
  code?: string
  keyCode?: number
  which?: number
  isEditableTarget?: boolean
}): TvRemoteAction | null {
  const key = ev.key ?? ''
  const code = ev.code ?? ''
  const keyCode = typeof ev.keyCode === 'number' && ev.keyCode > 0 ? ev.keyCode : (ev.which ?? 0)
  const isEditable = Boolean(ev.isEditableTarget)

  if (key === 'ArrowUp' || key === 'Up' || code === 'ArrowUp' || keyCode === 38) {
    return { kind: 'arrow', dir: 'up' }
  }
  if (key === 'ArrowDown' || key === 'Down' || code === 'ArrowDown' || keyCode === 40) {
    return { kind: 'arrow', dir: 'down' }
  }
  if (key === 'ArrowLeft' || key === 'Left' || code === 'ArrowLeft' || keyCode === 37) {
    return { kind: 'arrow', dir: 'left' }
  }
  if (key === 'ArrowRight' || key === 'Right' || code === 'ArrowRight' || keyCode === 39) {
    return { kind: 'arrow', dir: 'right' }
  }

  if (key === 'Enter' || key === 'Accept' || key === 'Select' || code === 'Enter' || keyCode === 13) {
    return isEditable ? null : { kind: 'activate' }
  }

  if (
    key === 'Escape' ||
    key === 'BrowserBack' ||
    key === 'GoBack' ||
    key === 'XF86Back' ||
    keyCode === 27 ||
    keyCode === 461 ||
    keyCode === 10009
  ) {
    return { kind: 'back' }
  }
  if ((key === 'Backspace' || keyCode === 8) && !isEditable) {
    return { kind: 'back' }
  }

  if (key === 'MediaPlay' || keyCode === 415) return { kind: 'media', command: 'play' }
  if (key === 'MediaPause' || keyCode === 19) return { kind: 'media', command: 'pause' }
  if (key === 'MediaPlayPause' || keyCode === 179) return { kind: 'media', command: 'playpause' }
  if (key === 'MediaRewind' || keyCode === 412) return { kind: 'media', command: 'rewind' }
  if (key === 'MediaFastForward' || keyCode === 417) return { kind: 'media', command: 'fastforward' }
  if (key === 'MediaStop' || keyCode === 413) return { kind: 'media', command: 'stop' }

  return null
}

export interface SpatialRect {
  left: number
  top: number
  right: number
  bottom: number
  width: number
  height: number
}

export interface SpatialNode<T = HTMLElement> {
  el: T
  rect: SpatialRect
  rowTrackId?: string | null
  trackKind?: 'carousel' | 'epg'
  columnContainerId?: string | null
  columnKind?: 'rail'
}

interface VisualRow<T> {
  minTop: number
  maxBottom: number
  cy: number
  rowTrackId: string | null
  trackKind?: 'carousel' | 'epg'
  nodes: SpatialNode<T>[]
}

function centerX(r: SpatialRect): number {
  return r.left + r.width / 2
}

function centerY(r: SpatialRect): number {
  return r.top + r.height / 2
}

function verticalOverlap(a: SpatialRect, b: SpatialRect): number {
  return Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))
}

function horizontalOverlap(a: SpatialRect, b: SpatialRect): number {
  return Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left))
}

function horizontalIntervalDistance(a: SpatialRect, b: SpatialRect): number {
  if (horizontalOverlap(a, b) > 0) return 0
  return a.right < b.left ? b.left - a.right : a.left - b.right
}

function isSameVisualBand(a: SpatialRect, b: SpatialRect): boolean {
  const overlap = verticalOverlap(a, b)
  const minH = Math.max(1, Math.min(a.height, b.height))
  if (overlap >= minH * 0.45) return true
  const maxTol = Math.max(20, minH * 0.55)
  return Math.abs(centerY(a) - centerY(b)) <= maxTol
}

/**
 * Groups spatial nodes into visual horizontal rows ordered top-to-bottom.
 */
export function groupNodesIntoRows<T>(nodes: ReadonlyArray<SpatialNode<T>>): VisualRow<T>[] {
  const sorted = [...nodes].sort((a, b) => a.rect.top - b.rect.top || a.rect.left - b.rect.left)
  const rows: VisualRow<T>[] = []

  for (const node of sorted) {
    const nodeCy = centerY(node.rect)
    let matchedRow: VisualRow<T> | undefined
    for (let i = rows.length - 1; i >= 0; i--) {
      const row = rows[i]
      const sameTrack = Boolean(node.rowTrackId) && row.rowTrackId === node.rowTrackId
      if (!sameTrack) {
        if (node.rowTrackId && row.rowTrackId) {
          continue
        }
        // Keep horizontal carousels separate from surrounding buttons/posters; only merge EPG cells with their EPG track row.
        if ((node.rowTrackId && node.trackKind !== 'epg') || (row.rowTrackId && row.trackKind !== 'epg')) {
          continue
        }
      }
      const rowHeight = Math.max(1, row.maxBottom - row.minTop)
      const minH = Math.min(rowHeight, node.rect.height)
      const overlap = Math.max(0, Math.min(row.maxBottom, node.rect.bottom) - Math.max(row.minTop, node.rect.top))
      if (
        sameTrack ||
        overlap >= Math.max(1, minH * 0.5) ||
        Math.abs(nodeCy - row.cy) <= Math.max(16, minH * 0.45)
      ) {
        matchedRow = row
        break
      }
    }

    if (matchedRow) {
      matchedRow.nodes.push(node)
      if (!matchedRow.rowTrackId && node.rowTrackId) {
        matchedRow.rowTrackId = node.rowTrackId
        matchedRow.trackKind = node.trackKind
      }
      // Do not let a single tall split-hero poster expand the row bounding box into sections below it.
      if (node.rect.height <= Math.max(240, (matchedRow.maxBottom - matchedRow.minTop) * 1.8)) {
        matchedRow.minTop = Math.min(matchedRow.minTop, node.rect.top)
        matchedRow.maxBottom = Math.max(matchedRow.maxBottom, node.rect.bottom)
      }
      matchedRow.cy =
        matchedRow.nodes.reduce((sum, n) => sum + centerY(n.rect), 0) / matchedRow.nodes.length
    } else {
      rows.push({
        minTop: node.rect.top,
        maxBottom: node.rect.bottom,
        cy: nodeCy,
        rowTrackId: node.rowTrackId ?? null,
        trackKind: node.trackKind,
        nodes: [node],
      })
    }
  }

  for (const row of rows) {
    row.nodes.sort((a, b) => a.rect.left - b.rect.left)
  }
  rows.sort((a, b) => a.cy - b.cy)
  return rows
}

/**
 * Pure directional focus solver for TV D-Pad navigation.
 * Guarantees item-by-item stepping across horizontal carousels (including off-screen cards)
 * and row-by-row vertical stepping without skipping rows or cards.
 */
export function findNextSpatialTarget<T>(
  current: SpatialNode<T>,
  candidates: ReadonlyArray<SpatialNode<T>>,
  direction: SpatialDirection,
  viewportWidth: number,
): SpatialNode<T> | null {
  const others = candidates.filter((c) => c.el !== current.el)
  if (others.length === 0) return null

  const curCx = centerX(current.rect)
  const curCy = centerY(current.rect)

  if (direction === 'left' || direction === 'right') {
    const delta = direction === 'right' ? 1 : -1

    // Fixed Netflix-style side rail: Right returns cleanly to nearest main content node; Left stays on rail.
    if (current.columnKind === 'rail') {
      if (direction === 'left') return null
      const contentTargets = others
        .filter((c) => c.columnKind !== 'rail' && c.rect.left >= current.rect.right - 8)
        .sort((a, b) => {
          const dyA = Math.abs(centerY(a.rect) - curCy)
          const dyB = Math.abs(centerY(b.rect) - curCy)
          if (Math.abs(dyA - dyB) > 48) return dyA - dyB
          return a.rect.left - b.rect.left
        })
      return contentTargets[0] ?? others.find((c) => c.columnKind !== 'rail') ?? null
    }

    // 1. Inside a horizontal track/strip: step sequentially by visual left order (never skips off-screen cards)
    if (current.rowTrackId) {
      const sameTrack = candidates
        .filter((c) => {
          if (c.rowTrackId !== current.rowTrackId) return false
          return current.trackKind === 'epg' ? isSameVisualBand(c.rect, current.rect) : true
        })
        .sort((a, b) => a.rect.left - b.rect.left)
      const idx = sameTrack.findIndex((c) => c.el === current.el)
      if (idx !== -1) {
        const nextIdx = idx + delta
        if (nextIdx >= 0 && nextIdx < sameTrack.length) {
          return sameTrack[nextIdx]
        }
        // Pressing Left from index 0 of a horizontal carousel steps into the fixed side rail if present
        if (direction === 'left' && current.trackKind !== 'epg') {
          const railTargets = others
            .filter((c) => c.columnKind === 'rail')
            .sort((a, b) => Math.abs(centerY(a.rect) - curCy) - Math.abs(centerY(b.rect) - curCy))
          if (railTargets.length > 0) return railTargets[0]
          return null
        }
        // Allow pressing Left from the first EPG program block to return to its channel cell
        if (!(current.trackKind === 'epg' && direction === 'left')) {
          return null
        }
      }
    }

    // 2. General horizontal neighbors on the same visual band (grids, button bars)
    const sameBand = others
      .filter((c) => {
        if (c.columnKind === 'rail') return false
        if (!isSameVisualBand(c.rect, current.rect)) return false
        const cx = centerX(c.rect)
        return delta > 0 ? cx > curCx + 2 : cx < curCx - 2
      })
      .sort((a, b) => Math.abs(centerX(a.rect) - curCx) - Math.abs(centerX(b.rect) - curCx))
    if (sameBand.length > 0) {
      return sameBand[0]
    }

    // 3. Cross-column fallback (e.g. Season accordion list -> Episode grid, or Hero info -> Spotlight poster)
    const crossColumn = others
      .filter((c) => c.columnKind !== 'rail')
      .filter((c) => (delta > 0 ? c.rect.left >= current.rect.right - 8 : c.rect.right <= current.rect.left + 8))
      .filter((c) => verticalOverlap(c.rect, current.rect) > 0 || Math.abs(centerY(c.rect) - curCy) < 260)
      .sort((a, b) => {
        const aGap = delta > 0 ? a.rect.left - current.rect.right : current.rect.left - b.rect.right
        const bGap = delta > 0 ? b.rect.left - current.rect.right : current.rect.left - b.rect.right
        const dyDiff = Math.abs(centerY(a.rect) - curCy) - Math.abs(centerY(b.rect) - curCy)
        if (Math.abs(dyDiff) > 40) return dyDiff
        return Math.abs(aGap) - Math.abs(bGap)
      })
    if (crossColumn.length > 0) return crossColumn[0]

    // 4. Fallback left from leftmost button/card enters fixed TV side rail
    if (direction === 'left') {
      const railTargets = others
        .filter((c) => c.columnKind === 'rail')
        .sort((a, b) => Math.abs(centerY(a.rect) - curCy) - Math.abs(centerY(b.rect) - curCy))
      return railTargets[0] ?? null
    }
    return null
  }

  // Vertical navigation (up / down)
  const isDown = direction === 'down'

  // 1. If inside a dedicated vertical list column (e.g. Season Accordion, EPG channel column, or Netflix TV side rail), step within it
  if (current.columnContainerId) {
    const colPeers = others
      .filter((c) => c.columnContainerId === current.columnContainerId)
      .filter((c) => (isDown ? centerY(c.rect) > curCy + 4 : centerY(c.rect) < curCy - 4))
      .sort((a, b) => Math.abs(centerY(a.rect) - curCy) - Math.abs(centerY(b.rect) - curCy))
    if (colPeers.length > 0) {
      return colPeers[0]
    }
    if (current.columnKind === 'rail') {
      return null
    }
  }

  // 2. Group into horizontal visual rows (excluding fixed side rail) and step strictly to the immediately adjacent row
  const contentCandidates = candidates.filter((c) => c.columnKind !== 'rail')
  const rows = groupNodesIntoRows(contentCandidates)
  const curRowIdx = rows.findIndex((r) => r.nodes.some((n) => n.el === current.el))
  if (curRowIdx === -1) return null

  const targetRow = isDown
    ? rows
        .slice(curRowIdx + 1)
        .find((r) => r.nodes.some((n) => n.el !== current.el) && (r.cy > curCy + 4 || r.maxBottom > current.rect.bottom + 8))
    : [...rows.slice(0, curRowIdx)]
        .reverse()
        .find((r) => r.nodes.some((n) => n.el !== current.el) && (r.cy < curCy - 4 || r.minTop < current.rect.top - 8))

  if (!targetRow) return null

  const rowChoices = targetRow.nodes.filter((n) => n.el !== current.el)
  if (rowChoices.length === 0) return null

  // Prefer cards currently inside the horizontal viewport so row-to-row jumps land visibly on screen
  const visibleInRow = rowChoices.filter(
    (n) => n.rect.right > 0 && n.rect.left < viewportWidth,
  )
  const pool = visibleInRow.length > 0 ? visibleInRow : rowChoices

  pool.sort((a, b) => {
    const intervalDiff =
      horizontalIntervalDistance(current.rect, a.rect) - horizontalIntervalDistance(current.rect, b.rect)
    if (intervalDiff !== 0) return intervalDiff
    return Math.abs(centerX(a.rect) - curCx) - Math.abs(centerX(b.rect) - curCx)
  })

  return pool[0] ?? null
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not(:disabled)',
  'input:not(:disabled):not([type="hidden"])',
  'select:not(:disabled)',
  'textarea:not(:disabled)',
  '[tabindex]:not([tabindex="-1"])',
].join(', ')

function getContainerTag(el: HTMLElement, selector: string, prefix: string, map: WeakMap<HTMLElement, string>): string | null {
  const container = el.closest(selector) as HTMLElement | null
  if (!container) return null
  let id = map.get(container)
  if (!id) {
    id = `${prefix}-${Math.random().toString(36).slice(2, 9)}`
    map.set(container, id)
  }
  return id
}

function isElementFocusableVisible(el: HTMLElement, requireBox = true): boolean {
  if (el.getAttribute('tabindex') === '-1') return false
  if (
    el.classList.contains('cw-remove-btn') ||
    el.classList.contains('channel-remove-btn') ||
    el.classList.contains('saved-remove-pill') ||
    el.classList.contains('spotlight-step-btn') ||
    el.classList.contains('spotlight-dot') ||
    el.classList.contains('hulu-switch-arrow') ||
    el.classList.contains('hulu-switch-dot') ||
    el.classList.contains('genre-cycle-btn') ||
    el.classList.contains('row-arrow') ||
    (isTvEnvironment() &&
      (el.classList.contains('remind-bell-btn') ||
        el.classList.contains('fx-follow-btn') ||
        el.classList.contains('pin-channels-action-btn') ||
        el.classList.contains('livetv-search-input') ||
        el.classList.contains('sports-search-input') ||
        el.classList.contains('channel-pin-btn')))
  ) {
    return false
  }
  if (el.closest('[inert], [aria-hidden="true"], [hidden], dialog:not([open]), .detail-player-drawer:not(.is-open)')) {
    return false
  }
  const style = window.getComputedStyle(el)
  if (
    style.display === 'none' ||
    style.visibility === 'hidden' ||
    style.pointerEvents === 'none' ||
    style.opacity === '0'
  ) {
    return false
  }
  if (el.offsetParent === null && style.position !== 'fixed' && style.position !== 'sticky' && !el.closest('.watch-tv-fullscreen, dialog[open]')) {
    return false
  }
  if (!requireBox) return true
  const rect = el.getBoundingClientRect()
  return rect.width > 0 && rect.height > 0
}

interface FocusMeta {
  el: HTMLElement
  rowTrackId: string | null
  trackKind?: 'carousel' | 'epg'
  columnContainerId: string | null
  columnKind?: 'rail'
  dynamicVisibility?: boolean
}

// Per-element static metadata (visibility, track/column membership) is expensive to derive
// (getComputedStyle + several closest() calls per element), so it is cached and only rebuilt
// after a DOM/attribute mutation. Geometry is still read fresh on every key press.
const persistentTrackMap = new WeakMap<HTMLElement, string>()
const persistentColMap = new WeakMap<HTMLElement, string>()
let focusDomVersion = 0
let focusMetaCache: { scope: Document | Element; version: number; metas: FocusMeta[] } | null = null
let focusDomObserver: MutationObserver | null = null

function ensureFocusDomObserver(): void {
  if (focusDomObserver || typeof MutationObserver === 'undefined' || typeof document === 'undefined') return
  focusDomObserver = new MutationObserver(() => {
    focusDomVersion += 1
  })
  focusDomObserver.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['class', 'hidden', 'aria-hidden', 'tabindex', 'open', 'disabled', 'inert', 'href'],
  })
  window.addEventListener('resize', () => {
    focusDomVersion += 1
  })
}

function buildFocusMeta(scopeRoot: Document | Element): FocusMeta[] {
  const raw = Array.from(scopeRoot.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR))
  const metas: FocusMeta[] = []
  for (const el of raw) {
    const inCssCarouselCopy = Boolean(el.closest('.tv-css-carousel-copy'))
    if (!inCssCarouselCopy && !isElementFocusableVisible(el, false)) continue
    const rowTrackId = getContainerTag(
      el,
      '.row-track, .epg-track-row, .home-guide-strip, .genre-filter-group, .channels-row, .settings-tabs, .channel-modal-cats, .kickoff-alert-banner',
      'track',
      persistentTrackMap,
    )
    metas.push({
      el,
      rowTrackId,
      trackKind: el.closest('.epg-track-row') ? 'epg' : rowTrackId ? 'carousel' : undefined,
      columnContainerId: getContainerTag(
        el,
        '.season-accordion-list, .epg-channels-col, .tv-side-rail',
        'col',
        persistentColMap,
      ),
      columnKind: el.closest('.tv-side-rail') ? 'rail' : undefined,
      dynamicVisibility: inCssCarouselCopy || undefined,
    })
  }
  return metas
}

function collectFocusableNodes(scopeRoot: Document | Element): SpatialNode<HTMLElement>[] {
  ensureFocusDomObserver()
  const cacheable = focusDomObserver !== null
  let metas: FocusMeta[]
  if (cacheable && focusMetaCache && focusMetaCache.scope === scopeRoot && focusMetaCache.version === focusDomVersion) {
    metas = focusMetaCache.metas
  } else {
    const versionAtBuild = focusDomVersion
    metas = buildFocusMeta(scopeRoot)
    focusMetaCache = cacheable ? { scope: scopeRoot, version: versionAtBuild, metas } : null
  }

  const nodes: SpatialNode<HTMLElement>[] = []
  for (const m of metas) {
    if (!m.el.isConnected) continue
    if (m.dynamicVisibility && !isElementFocusableVisible(m.el, false)) continue
    const r = m.el.getBoundingClientRect()
    if (r.width <= 0 || r.height <= 0) continue
    nodes.push({
      el: m.el,
      rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height },
      rowTrackId: m.rowTrackId,
      trackKind: m.trackKind,
      columnContainerId: m.columnContainerId,
      columnKind: m.columnKind,
    })
  }
  return nodes
}

export function shouldKeepTopScrollVisible(
  rectBottom: number,
  currentScrollY: number,
  viewportHeight: number,
): boolean {
  return rectBottom + Math.max(0, currentScrollY) <= Math.max(0, viewportHeight - 12)
}

export function resolveHeroFocusScrollTop(
  isInTopHero: boolean,
  rectBottom: number,
  currentScrollY: number,
  viewportHeight: number,
): number | null {
  if (!isInTopHero) return null
  void rectBottom
  void currentScrollY
  void viewportHeight
  return 0
}

export function computeCenteredScrollTarget(
  rect: Pick<SpatialRect, 'top' | 'bottom' | 'height'>,
  viewportHeight: number,
  currentScrollY: number,
  maxScrollY: number,
): number {
  const cardCenterY = rect.top + rect.height / 2
  const viewportCenterY = viewportHeight / 2
  let delta = cardCenterY - viewportCenterY

  // Never push the top of a tall card under the topbar when centering
  if (rect.top - delta < 96) {
    delta = rect.top - 96
  }

  return Math.round(Math.max(0, Math.min(Math.max(0, maxScrollY), currentScrollY + delta)))
}

export function computeHorizontalCenterScrollLeft(
  containerWidth: number,
  containerScrollLeft: number,
  containerScrollWidth: number,
  containerRectLeft: number,
  itemRectLeft: number,
  itemWidth: number,
): number {
  const maxScroll = Math.max(0, containerScrollWidth - containerWidth)
  if (maxScroll <= 0) return 0
  const relLeft = containerScrollLeft + (itemRectLeft - containerRectLeft)
  const centered = relLeft - (containerWidth - itemWidth) / 2
  return Math.round(Math.max(0, Math.min(maxScroll, centered)))
}

export function scrollFocusedTargetIntoView(target: HTMLElement): void {
  // 1. Horizontal scroll within row carousel, home guide strip, EPG timeline, channel directory, or genre pill strip
  const hTrack = target.closest('.row-track, .epg-timeline-scroll, .home-guide-strip, .channels-row, .filter-pill') as HTMLElement | null
  if (hTrack && hTrack.scrollWidth > hTrack.clientWidth) {
    const tr = hTrack.getBoundingClientRect()
    const er = target.getBoundingClientRect()
    const relLeft = er.left - tr.left + hTrack.scrollLeft
    const relRight = relLeft + er.width
    const pad = 48
    if (relLeft < hTrack.scrollLeft + pad) {
      hTrack.scrollTo({ left: Math.max(0, relLeft - pad), behavior: 'auto' })
    } else if (relRight > hTrack.scrollLeft + hTrack.clientWidth - pad) {
      hTrack.scrollTo({
        left: Math.min(hTrack.scrollWidth - hTrack.clientWidth, relRight - hTrack.clientWidth + pad),
        behavior: 'auto',
      })
    }
  }

  // 2. Fixed Netflix-style TV side rail never triggers page scroll; PC/legacy topbar resets to top.
  if (target.closest('.tv-side-rail')) {
    return
  }

  // 2b. Inner vertical scroll containers (endless word wall, poster wall, episodes list, fixture channels tab)
  const vScroll = target.closest(
    '.onboarding-word-wall, .onboarding-titles-wall, .onboarding-body, .cinema-episodes-grid, .upcoming-fx-channels-panel, .channel-picker-list',
  ) as HTMLElement | null
  if (vScroll && vScroll.scrollHeight > vScroll.clientHeight) {
    const vr = vScroll.getBoundingClientRect()
    const er = target.getBoundingClientRect()
    const pad = 56
    const relTop = er.top - vr.top + vScroll.scrollTop
    const relBottom = relTop + er.height
    const maxV = Math.max(0, vScroll.scrollHeight - vScroll.clientHeight)
    if (relTop < vScroll.scrollTop + pad) {
      vScroll.scrollTo({ top: Math.max(0, relTop - pad), behavior: 'auto' })
    } else if (relBottom > vScroll.scrollTop + vScroll.clientHeight - pad) {
      vScroll.scrollTo({ top: Math.min(maxV, relBottom - vScroll.clientHeight + pad), behavior: 'auto' })
    }
    return
  }
  if (target.closest('.topbar')) {
    if (window.scrollY > 0) {
      window.scrollTo({ top: 0, behavior: 'auto' })
    }
    return
  }

  const cardContainer = (target.closest('.cw-card, .poster-card, .channel-tile, .saved-card-wrap') as HTMLElement | null) ?? target
  const rect = cardContainer.getBoundingClientRect()
  const inTopHero = Boolean(
    target.closest(
      '.hero, .tv-css-hero, .series-showcase-banner, .sports-hero-banner, .anime-spotlight-split, .cinema-marquee, .hulu-live-hero, .provider-notif-banner',
    ),
  )
  const heroTop = resolveHeroFocusScrollTop(inTopHero, rect.bottom, window.scrollY, window.innerHeight)
  if (heroTop !== null) {
    if (window.scrollY > heroTop) {
      window.scrollTo({ top: heroTop, behavior: 'auto' })
    }
    window.requestAnimationFrame(() => {
      if (document.activeElement === target && window.scrollY > heroTop) {
        window.scrollTo({ top: heroTop, behavior: 'auto' })
      }
    })
    return
  }
  const maxScrollY = Math.max(0, document.documentElement.scrollHeight - window.innerHeight)
  const sectionEl = target.closest('.content-section') as HTMLElement | null
  if (isTvEnvironment() && sectionEl && !target.closest('.hero')) {
    const sRect = sectionEl.getBoundingClientRect()
    const desiredTop = 24
    const targetY = Math.round(Math.max(0, Math.min(maxScrollY, window.scrollY + sRect.top - desiredTop)))
    if (Math.abs(targetY - window.scrollY) > 1) {
      window.scrollTo({ top: targetY, behavior: 'auto' })
    }
    return
  }
  const targetY = computeCenteredScrollTarget(rect, window.innerHeight, window.scrollY, maxScrollY)
  if (Math.abs(targetY - window.scrollY) > 1) {
    window.scrollTo({ top: targetY, behavior: 'auto' })
  }
}

function getActiveTvFocusScopeRoot(): Document | Element {
  if (typeof document === 'undefined') {
    throw new Error('document unavailable')
  }
  const openDialog = document.querySelector('dialog[open]')
  if (openDialog) return openDialog
  const onboarding = document.querySelector('.onboarding-overlay')
  if (onboarding) return onboarding
  const fullscreenPlayer = document.querySelector('.watch-tv-fullscreen')
  if (fullscreenPlayer) return fullscreenPlayer
  return document
}

export function focusInitialTvTarget(): boolean {
  if (typeof document === 'undefined') return false
  const scope = getActiveTvFocusScopeRoot()
  const primaryCandidates = Array.from(
    scope.querySelectorAll<HTMLElement>(
      'main .hero .btn-primary, main .tv-css-hero .btn-primary, main .btn-primary, main .poster-card, main .channel-tile, main .sport-card, main .epg-channel-cell',
    ),
  )
  const preferred =
    primaryCandidates.find((el) => isElementFocusableVisible(el)) ??
    (scope.querySelector('.player-tv-scrubber, .player-stage[tabindex], .cinema-back-btn') as HTMLElement | null) ??
    (scope.querySelector('.nav-pill') as HTMLElement | null)

  if (preferred && isElementFocusableVisible(preferred)) {
    preferred.focus({ preventScroll: true })
    scrollFocusedTargetIntoView(preferred)
    return true
  }

  const all = collectFocusableNodes(scope)
  if (all.length > 0) {
    all[0].el.focus({ preventScroll: true })
    scrollFocusedTargetIntoView(all[0].el)
    return true
  }
  return false
}

let installed = false
let lastFocusedRect: SpatialRect | null = null

function rememberFocusedRect(el: HTMLElement): void {
  const r = el.getBoundingClientRect()
  if (r.width > 0 && r.height > 0) {
    lastFocusedRect = {
      left: r.left,
      top: r.top,
      right: r.right,
      bottom: r.bottom,
      width: r.width,
      height: r.height,
    }
  }
}

function recoverLostFocus(): boolean {
  if (typeof document === 'undefined') return false
  const scope = getActiveTvFocusScopeRoot()
  const nodes = collectFocusableNodes(scope)
  if (nodes.length === 0) return false
  if (lastFocusedRect) {
    const lx = centerX(lastFocusedRect)
    const ly = centerY(lastFocusedRect)
    const sorted = [...nodes].sort((a, b) => {
      const da = Math.hypot(centerX(a.rect) - lx, centerY(a.rect) - ly)
      const db = Math.hypot(centerX(b.rect) - lx, centerY(b.rect) - ly)
      return da - db
    })
    const best = sorted[0]?.el
    if (best) {
      best.focus({ preventScroll: true })
      if (document.activeElement === best) {
        rememberFocusedRect(best)
        scrollFocusedTargetIntoView(best)
        return true
      }
    }
  }
  return focusInitialTvTarget()
}

/**
 * Blurs a cross-origin iframe that stole focus and returns focus to the top document.
 * window.focus() alone leaves document.activeElement pointing at the <iframe>, which is what
 * made the remote appear dead when no scrubber / fullscreen container existed to refocus.
 */
function releaseIframeFocus(): void {
  if (typeof document === 'undefined') return
  const active = document.activeElement as HTMLElement | null
  if (active && active.tagName === 'IFRAME') {
    try {
      active.blur()
    } catch {
      // ignore
    }
  }
  window.focus()
}

const prefetchedTvUrls = new Set<string>()
let tvFocusPrefetchTimer: number | null = null
let lastSpatialScrolledEl: HTMLElement | null = null

export function isTvFocusPrefetchHref(href: string | null | undefined): boolean {
  if (!href || typeof href !== 'string') return false
  const trimmed = href.trim()
  if (!trimmed.startsWith('/')) return false
  if (trimmed.startsWith('/title/')) return true
  const basePath = trimmed.split('?')[0].split('#')[0]
  return (
    basePath === '/movies' ||
    basePath === '/series' ||
    basePath === '/anime' ||
    basePath === '/live-tv' ||
    basePath === '/sports'
  )
}

export function shouldRescueTrappedIframeFocus(
  activeTagName: string | null | undefined,
  hasPlayerScrubber: boolean,
  outsideFullscreenPlayer = false,
): boolean {
  if (outsideFullscreenPlayer) return true
  const tag = String(activeTagName || '').toUpperCase()
  if (tag === 'IFRAME') return true
  if (hasPlayerScrubber && (!tag || tag === 'BODY' || tag === 'HTML')) return true
  return false
}

export function shouldBlockBackgroundClickInFullscreen(
  hasFullscreenPlayer: boolean,
  isInsideFullscreenPlayer: boolean,
): boolean {
  return hasFullscreenPlayer && !isInsideFullscreenPlayer
}

function showInstantTvNavBar(): void {
  if (typeof document === 'undefined') return
  let bar = document.getElementById('__streamos_tv_nav_bar')
  if (!bar) {
    bar = document.createElement('div')
    bar.id = '__streamos_tv_nav_bar'
    bar.style.cssText =
      'position:fixed;top:0;left:0;width:100%;height:3px;background:#e50914;z-index:2147483647;pointer-events:none;'
    const host = document.body || document.documentElement
    host?.appendChild(bar)
  } else {
    bar.style.display = 'block'
  }
}

// SSR HTML is served `no-store`, so a prefetched page can never be reused by the real navigation:
// prefetching only doubled server work and bandwidth. Re-enable only after HTML becomes cacheable.
const TV_FOCUS_PREFETCH_ENABLED = false

function scheduleTvFocusPrefetch(target: HTMLElement | null): void {
  if (!TV_FOCUS_PREFETCH_ENABLED) return
  if (typeof window === 'undefined' || !target) return
  const link = target.tagName === 'A' ? target : (target.closest('a[href]') as HTMLElement | null)
  const href = link?.getAttribute('href')
  if (!isTvFocusPrefetchHref(href) || !href) return
  if (prefetchedTvUrls.has(href) || prefetchedTvUrls.size >= 40) return
  if (tvFocusPrefetchTimer !== null) {
    window.clearTimeout(tvFocusPrefetchTimer)
  }
  tvFocusPrefetchTimer = window.setTimeout(() => {
    tvFocusPrefetchTimer = null
    if (prefetchedTvUrls.has(href) || prefetchedTvUrls.size >= 40) return
    prefetchedTvUrls.add(href)
    void fetch(href, { credentials: 'same-origin' }).catch(() => {})
  }, 160)
}

function findActiveTvPlayerScrubber(): HTMLElement | null {
  if (typeof document === 'undefined') return null
  if (document.querySelector('.player-passthrough-exit')) return null
  const scrubber = document.querySelector<HTMLElement>(
    '.watch-tv-fullscreen .player-tv-scrubber, .player-stage .player-tv-scrubber',
  )
  if (!scrubber) return null
  if (scrubber.closest('[aria-hidden="true"], [hidden], .detail-player-drawer:not(.is-open)')) {
    return null
  }
  const style = window.getComputedStyle(scrubber)
  if (style.display === 'none' || style.visibility === 'hidden') return null
  const rect = scrubber.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return null
  return scrubber
}

function findActiveTvPlayerTarget(): HTMLElement | null {
  if (typeof document === 'undefined') return null
  if (document.querySelector('.player-passthrough-exit')) return null
  const hudHidden = Boolean(
    document.querySelector('.watch-tv-fullscreen .player-tv-hud.is-hidden, .cinema-theater-wrap.is-fullscreen .player-tv-hud.is-hidden'),
  )
  const shield = document.querySelector<HTMLElement>(
    '.watch-tv-fullscreen .player-tv-shield, .player-stage .player-tv-shield',
  )
  if (hudHidden && shield && !shield.closest('[hidden], .detail-player-drawer:not(.is-open)')) {
    return shield
  }
  const scrubber = findActiveTvPlayerScrubber()
  if (scrubber) return scrubber
  if (shield && !shield.closest('[hidden], .detail-player-drawer:not(.is-open)')) {
    return shield
  }
  const playBtn = document.querySelector<HTMLElement>(
    '.watch-tv-fullscreen .yt-tv-icon-btn.primary, .player-stage .yt-tv-icon-btn.primary',
  )
  if (playBtn && !playBtn.closest('[hidden], .detail-player-drawer:not(.is-open)')) {
    return playBtn
  }
  return null
}

function syncFocusToVisibleHeroSlide(active: HTMLElement | null): HTMLElement | null {
  if (!active || !active.closest('.tv-css-carousel-copy') || isElementFocusableVisible(active, false)) {
    return active
  }
  const hero = active.closest('.tv-css-hero')
  if (!hero) return active
  const preferGhost = active.classList.contains('btn-ghost')
  const slides = Array.from(hero.querySelectorAll<HTMLElement>('.tv-css-carousel-copy'))
  let nextBtn: HTMLElement | null = null
  for (const slide of slides) {
    if (!isElementFocusableVisible(slide, false)) continue
    const preferred = slide.querySelector<HTMLElement>(preferGhost ? '.btn-ghost' : '.btn-primary')
    if (preferred && isElementFocusableVisible(preferred, false)) {
      nextBtn = preferred
      break
    }
    const fallback = slide.querySelector<HTMLElement>('.btn-primary')
    if (fallback && isElementFocusableVisible(fallback, false)) {
      nextBtn = fallback
      break
    }
  }
  if (!nextBtn) return active
  nextBtn.focus({ preventScroll: true })
  rememberFocusedRect(nextBtn)
  if (window.scrollY > 0) {
    window.scrollTo({ top: 0, behavior: 'auto' })
  }
  return nextBtn
}

function handleSpatialArrowKey(dir: SpatialDirection): boolean {
  const active = document.activeElement as HTMLElement | null
  if (dir === 'right' && active?.closest('.tv-side-rail.is-open')) {
    if (window.__streamos_closeTvMenu?.(true)) {
      return true
    }
  }
  const openPlayerMenu = active?.closest('.yt-tv-server-dropup-menu, .yt-settings-glass-menu, .cinema-server-popover') ?? null
  const scope: Document | Element = openPlayerMenu ?? getActiveTvFocusScopeRoot()
  const nodes = collectFocusableNodes(scope)
  if (nodes.length === 0) return false

  const currentNode = active ? nodes.find((n) => n.el === active) : undefined
  if (!currentNode) {
    if (openPlayerMenu) {
      nodes[0].el.focus({ preventScroll: true })
      return true
    }
    return recoverLostFocus()
  }

  const next = findNextSpatialTarget(currentNode, nodes, dir, window.innerWidth)
  if (next) {
    lastSpatialScrolledEl = next.el
    next.el.focus({ preventScroll: true })
    if (document.activeElement === next.el) {
      rememberFocusedRect(next.el)
      scrollFocusedTargetIntoView(next.el)
      scheduleTvFocusPrefetch(next.el)
    }
    window.requestAnimationFrame(() => {
      if (lastSpatialScrolledEl === next.el) {
        lastSpatialScrolledEl = null
      }
    })
    return true
  }
  if (
    dir === 'left' &&
    active &&
    !active.closest('.tv-side-rail, .watch-tv-fullscreen, .player-stage, dialog[open], .epg-track-row, input, textarea, select') &&
    typeof window.__streamos_openTvMenu === 'function'
  ) {
    if (window.__streamos_openTvMenu()) {
      return true
    }
  }
  return Boolean(openPlayerMenu)
}

/**
 * Installs global deterministic D-Pad spatial navigation in TV environments.
 * Prevents WebView from falling back to raw page scrolling on arrow keys.
 */
export function installTvSpatialNav(): void {
  if (installed || typeof window === 'undefined' || typeof document === 'undefined') return
  if (!isTvEnvironment()) return
  installed = true

  const ensureFocusOnLoad = () => {
    const active = document.activeElement
    if (!active || active === document.body || active === document.documentElement) {
      focusInitialTvTarget()
    }
  }

  window.requestAnimationFrame(() => {
    window.setTimeout(ensureFocusOnLoad, 120)
    window.setTimeout(ensureFocusOnLoad, 450)
  })

  document.addEventListener('focusin', (e: FocusEvent) => {
    const target = e.target as HTMLElement | null
    if (!target || target === document.body || target === document.documentElement) return
    rememberFocusedRect(target)
    scheduleTvFocusPrefetch(target)
    if (target.closest('.player-tv-scrubber, .player-tv-shield')) return
    if (lastSpatialScrolledEl === target) {
      lastSpatialScrolledEl = null
      return
    }
    window.requestAnimationFrame(() => {
      if (document.activeElement === target) {
        scrollFocusedTargetIntoView(target)
      }
    })
  })

  window.addEventListener('blur', () => {
    window.setTimeout(() => {
      const active = document.activeElement as HTMLElement | null
      const scrubber = findActiveTvPlayerScrubber()
      if (active?.tagName === 'IFRAME' && (active.classList.contains('player-iframe-tv-locked') || scrubber)) {
        window.focus()
        if (scrubber) {
          scrubber.focus({ preventScroll: true })
        } else {
          recoverLostFocus()
        }
      }
    }, 0)
  })

  document.addEventListener('focusout', () => {
    window.requestAnimationFrame(() => {
      if (document.querySelector('.player-iframe-native-passthrough')) return
      const active = document.activeElement
      const isTrappedIframe =
        active?.tagName === 'IFRAME' &&
        (active.hasAttribute('inert') || active.classList.contains('player-iframe-tv-locked'))
      if (!active || active === document.body || active === document.documentElement || isTrappedIframe) {
        if (isTrappedIframe) window.focus()
        recoverLostFocus()
      }
    })
  })

  // Focus watchdog: keep hero carousel focus aligned to the currently visible slide and pull focus back
  // if a third-party embed re-grabs it (Key events route to the top document via KeyHandler.kt).
  window.setInterval(() => {
    const active = document.activeElement as HTMLElement | null
    syncFocusToVisibleHeroSlide(active)
    if (!active || active.tagName !== 'IFRAME') return
    if (document.querySelector('.player-passthrough-exit, .player-iframe-native-passthrough')) return
    releaseIframeFocus()
    const scrubber = findActiveTvPlayerScrubber()
    if (scrubber) {
      scrubber.focus({ preventScroll: true })
    } else {
      recoverLostFocus()
    }
  }, 300)

  const isPlayerStageHandlingArrows = (active: HTMLElement | null, dir: SpatialDirection): boolean => {
    if (document.querySelector('.watch-tv-fullscreen .player-tv-hud.is-hidden')) return true
    if (!active) return false
    const tag = active.tagName
    if (tag === 'SELECT' || tag === 'TEXTAREA') return true
    if (tag === 'INPUT' && (dir === 'left' || dir === 'right')) return true
    if (active.closest('.yt-settings-glass-menu')) return true
    if (active.closest('.player-tv-scrubber, .player-tv-shield')) return true
    if (active.closest('.cinema-topbar') && (dir === 'down' || dir === 'left' || dir === 'right')) return true
    if (active.closest('.skip-oped-bar')) return true
    if (active.closest('.player-tv-controls-row, .yt-controls-right') && (dir === 'up' || dir === 'left' || dir === 'right')) return true
    if (
      document.querySelector('.watch-tv-fullscreen, .player-stage') &&
      !active.closest(
        '.cinema-topbar, .player-tv-controls-row, .yt-controls-right, .skip-oped-bar, .yt-tv-server-dropup-menu, .yt-settings-glass-menu, .cinema-server-popover, .cinema-episodes-panel, .cinema-sidebar, .detail-hero-actions-row',
      )
    ) {
      return true
    }
    return false
  }

  // Clamp scroll to top whenever any hero button/control receives focus so long copy never clips the top edge
  document.addEventListener('focusin', (e: FocusEvent) => {
    const el = e.target as HTMLElement | null
    if (!el?.closest?.('.hero, .tv-css-hero, .hulu-live-hero')) return
    if (window.scrollY > 0) window.scrollTo({ top: 0, behavior: 'auto' })
    window.requestAnimationFrame(() => {
      if (
        window.scrollY > 0 &&
        document.activeElement instanceof HTMLElement &&
        document.activeElement.closest('.hero, .tv-css-hero, .hulu-live-hero')
      ) {
        window.scrollTo({ top: 0, behavior: 'auto' })
      }
    })
  })

  // Expose direct D-Pad entrypoint for Android KeyHandler.kt so WebView never triggers native page scroll
  const ARROW_KEY_MAP: Record<SpatialDirection, { key: string; keyCode: number }> = {
    up: { key: 'ArrowUp', keyCode: 38 },
    down: { key: 'ArrowDown', keyCode: 40 },
    left: { key: 'ArrowLeft', keyCode: 37 },
    right: { key: 'ArrowRight', keyCode: 39 },
  }

  let dispatchingSyntheticKey = false

  const dispatchSyntheticKey = (
    target: EventTarget,
    spec: { key: string; code?: string; keyCode: number },
  ) => {
    dispatchingSyntheticKey = true
    try {
      target.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: spec.key,
          code: spec.code ?? spec.key,
          keyCode: spec.keyCode,
          which: spec.keyCode,
          bubbles: true,
          cancelable: true,
        }),
      )
    } finally {
      dispatchingSyntheticKey = false
    }
  }

  window.__streamos_dpad = (dir: SpatialDirection): boolean => {
    let active = syncFocusToVisibleHeroSlide(document.activeElement as HTMLElement | null)
    const fullscreenEl = document.querySelector<HTMLElement>('.watch-tv-fullscreen, .cinema-theater-wrap.is-fullscreen')
    const hudIsHidden = Boolean(
      fullscreenEl &&
        document.querySelector('.watch-tv-fullscreen .player-tv-hud.is-hidden, .cinema-theater-wrap.is-fullscreen .player-tv-hud.is-hidden'),
    )
    const playerTarget = findActiveTvPlayerTarget()
    if (hudIsHidden) {
      const spec = ARROW_KEY_MAP[dir]
      releaseIframeFocus()
      dispatchSyntheticKey(window, spec)
      return true
    }
    const outsideFullscreen = Boolean(fullscreenEl && (!active || !fullscreenEl.contains(active)))
    if (shouldRescueTrappedIframeFocus(active?.tagName, Boolean(playerTarget), outsideFullscreen)) {
      releaseIframeFocus()
      if (playerTarget) {
        playerTarget.focus({ preventScroll: true })
        active = playerTarget
      } else {
        recoverLostFocus()
        active = document.activeElement as HTMLElement | null
      }
    }
    if (isPlayerStageHandlingArrows(active, dir)) {
      const spec = ARROW_KEY_MAP[dir]
      const inOwnPlayerControl = Boolean(
        active &&
          (active.closest(
            '.player-tv-scrubber, .player-tv-shield, .cinema-topbar, .skip-oped-bar, .player-tv-controls-row, .yt-settings-glass-menu, .yt-tv-server-dropup-menu',
          ) ||
            active.tagName === 'INPUT' ||
            active.tagName === 'SELECT' ||
            active.tagName === 'TEXTAREA'),
      )
      const targetEl: EventTarget = inOwnPlayerControl && active ? active : (playerTarget ?? window)
      if (!inOwnPlayerControl && playerTarget) {
        window.focus()
        playerTarget.focus({ preventScroll: true })
      }
      dispatchSyntheticKey(targetEl, spec)
      return true
    }
    return handleSpatialArrowKey(dir)
  }

  window.__streamos_activate = (): 'activated' | 'native' | 'none' => {
    releaseIframeFocus()
    let active = syncFocusToVisibleHeroSlide(document.activeElement as HTMLElement | null)
    const fullscreenEl = document.querySelector<HTMLElement>('.watch-tv-fullscreen, .cinema-theater-wrap.is-fullscreen')
    const hudIsHidden = Boolean(
      fullscreenEl &&
        document.querySelector('.watch-tv-fullscreen .player-tv-hud.is-hidden, .cinema-theater-wrap.is-fullscreen .player-tv-hud.is-hidden'),
    )
    const playerTarget = findActiveTvPlayerTarget()
    if (hudIsHidden) {
      if (typeof window.hubTogglePlayPause === 'function') {
        window.hubTogglePlayPause()
      } else {
        dispatchSyntheticKey(playerTarget ?? window, { key: 'Enter', code: 'Enter', keyCode: 13 })
      }
      return 'activated'
    }
    const outsideFullscreen = Boolean(fullscreenEl && (!active || !fullscreenEl.contains(active)))
    if (shouldRescueTrappedIframeFocus(active?.tagName, Boolean(playerTarget), outsideFullscreen)) {
      if (playerTarget) {
        playerTarget.focus({ preventScroll: true })
        active = playerTarget
      } else {
        recoverLostFocus()
        active = document.activeElement as HTMLElement | null
      }
    }
    if (!active || active === document.body || active === document.documentElement || (!isElementFocusableVisible(active) && active !== playerTarget)) {
      recoverLostFocus()
      active = document.activeElement as HTMLElement | null
      if (!active || active === document.body || active === document.documentElement) {
        focusInitialTvTarget()
        active = document.activeElement as HTMLElement | null
      }
    }
    if (shouldBlockBackgroundClickInFullscreen(Boolean(fullscreenEl), Boolean(active && fullscreenEl?.contains(active)))) {
      return 'none'
    }
    if (!active || active === document.body || active === document.documentElement) {
      return 'none'
    }
    if (
      active.tagName === 'SELECT' ||
      active.tagName === 'TEXTAREA' ||
      active.isContentEditable ||
      (active.tagName === 'INPUT' &&
        !['checkbox', 'radio', 'button', 'submit', 'reset'].includes((active as HTMLInputElement).type.toLowerCase()))
    ) {
      return 'native'
    }
    if (active.matches('.player-tv-scrubber, .player-tv-shield, .player-stage')) {
      dispatchSyntheticKey(active, { key: 'Enter', code: 'Enter', keyCode: 13 })
      return 'activated'
    }
    const linkEl = active.tagName === 'A' ? active : (active.closest('a[href]') as HTMLElement | null)
    const linkHref = linkEl?.getAttribute('href') ?? ''
    if (linkHref.startsWith('/') && !linkHref.startsWith('//')) {
      showInstantTvNavBar()
    }
    active.click()
    return 'activated'
  }

  window.addEventListener(
    'keydown',
    (e: KeyboardEvent) => {
      if (e.defaultPrevented || dispatchingSyntheticKey) return

      const active = document.activeElement as HTMLElement | null
      const isEditableTarget = Boolean(
        active &&
          (active.tagName === 'SELECT' ||
            active.tagName === 'TEXTAREA' ||
            active.isContentEditable ||
            (active.tagName === 'INPUT' &&
              !['checkbox', 'radio', 'button', 'submit', 'reset'].includes((active as HTMLInputElement).type.toLowerCase()))),
      )

      const action = resolveTvRemoteAction({
        key: e.key,
        code: e.code,
        keyCode: e.keyCode,
        which: e.which,
        isEditableTarget,
      })
      if (!action) return

      // Let native iframe players (Dailymotion, Rumble, OK.ru, etc.) receive Arrow/Enter keys
      // directly on Smart TV browsers while keeping Back to exit the player cleanly.
      if (!window.AndroidHub && action.kind !== 'back' && document.querySelector('.player-iframe-native-passthrough')) {
        return
      }

      if (action.kind === 'arrow') {
        if (isEditableTarget && (action.dir === 'left' || action.dir === 'right')) return
        if (window.AndroidHub) {
          if (isPlayerStageHandlingArrows(active, action.dir)) return
          // Never let Android WebView fall back to raw page scroll on D-Pad arrows
          e.preventDefault()
          handleSpatialArrowKey(action.dir)
          return
        }
        e.preventDefault()
        e.stopPropagation()
        window.__streamos_dpad?.(action.dir)
        return
      }

      if (window.AndroidHub) return

      if (action.kind === 'activate' && !isEditableTarget) {
        const hudIsHidden = Boolean(document.querySelector('.watch-tv-fullscreen .player-tv-hud.is-hidden'))
        const needsCustomActivate =
          hudIsHidden ||
          !active ||
          active === document.body ||
          active === document.documentElement ||
          active.tagName === 'IFRAME' ||
          active.matches('.player-tv-scrubber, .player-tv-shield, .player-stage') ||
          (active.tagName !== 'BUTTON' && active.tagName !== 'A' && active.tagName !== 'INPUT')
        if (needsCustomActivate) {
          e.preventDefault()
          e.stopPropagation()
          window.__streamos_activate?.()
        }
        return
      }

      if (action.kind === 'back') {
        if (active?.closest('.yt-settings-glass-menu')) {
          if (e.key !== 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            dispatchSyntheticKey(active, { key: 'Escape', code: 'Escape', keyCode: 27 })
          }
          return
        }
        const path = window.location.pathname
        const isRootTvPath = path === '/' || path === '/tv' || path === '/vidaa'
        if (typeof window.handleBack === 'function') {
          const handled = window.handleBack()
          if (handled) {
            e.preventDefault()
            e.stopPropagation()
            return
          }
          if (window.history.length > 1 && !isRootTvPath) {
            e.preventDefault()
            e.stopPropagation()
            window.history.back()
            return
          }
          if (isRootTvPath) {
            try {
              window.close()
            } catch {
              // allow native TV browser back-exit
            }
          }
          return
        }
        if (window.history.length > 1 && !isRootTvPath) {
          e.preventDefault()
          e.stopPropagation()
          window.history.back()
        }
      }
    },
    true,
  )
}
