import { useEffect, useState } from 'hono/jsx'
import { normalizeCatalogTitle } from './mediaSeparation.ts'

export interface SpotlightCandidateLike {
  id: string
  title?: string
  poster?: string
  backdrop?: string
}

export const SIX_HOUR_WINDOW_MS = 6 * 60 * 60 * 1000

/**
 * Returns a deterministic rotation epoch (identical across SSR and browser within the same 6h window).
 */
export function getRotationEpoch(nowMs = Date.now(), windowMs = SIX_HOUR_WINDOW_MS): number {
  if (!Number.isFinite(nowMs) || !Number.isFinite(windowMs) || windowMs <= 0) return 0
  return Math.max(0, Math.floor(nowMs / windowMs))
}

/**
 * Cyclically rotates a candidate slice within `[pinFirst .. windowCap)` by time window so spotlights
 * and category shelves naturally cycle fresh titles across days while keeping the newest/top hits visible.
 */
export function rotateWindowSlice<T>(
  items: readonly T[],
  windowIndex: number,
  pinFirst = 0,
  step = 3,
  windowCap = 30,
): T[] {
  if (items.length <= 1) return [...items]
  const safePin = Math.max(0, Math.min(pinFirst, items.length))
  const safeCap = Math.max(safePin, Math.min(windowCap, items.length))
  const head = items.slice(0, safePin)
  const pool = items.slice(safePin, safeCap)
  const tail = items.slice(safeCap)
  if (pool.length <= 1) return [...items]
  const offset = (((windowIndex * step) % pool.length) + pool.length) % pool.length
  if (offset === 0) return [...head, ...pool, ...tail]
  return [...head, ...pool.slice(offset), ...pool.slice(0, offset), ...tail]
}

/**
 * Wraps spotlight index cleanly modulo `total`.
 */
export function stepSpotlightIndex(current: number, total: number, delta: number): number {
  if (total <= 0) return 0
  return (((current + delta) % total) + total) % total
}

/**
 * Round-robin interleaves spotlight items across multiple category pools,
 * deduplicating by ID and normalized title and preferring items with artwork.
 */
export function buildRotatingSpotlightPool<T extends SpotlightCandidateLike>(
  pools: ReadonlyArray<ReadonlyArray<T>>,
  maxItems = 8,
): T[] {
  if (maxItems <= 0 || pools.length === 0) return []
  const seenIds = new Set<string>()
  const seenTitles = new Set<string>()
  const out: T[] = []
  const fallbackNoArt: T[] = []

  const maxLen = pools.reduce((acc, p) => Math.max(acc, p.length), 0)
  for (let idx = 0; idx < maxLen && out.length < maxItems; idx++) {
    for (const pool of pools) {
      if (out.length >= maxItems) break
      const item = pool[idx]
      if (!item || !item.id) continue
      const norm = normalizeCatalogTitle(item.title ?? item.id)
      if (seenIds.has(item.id) || (norm && seenTitles.has(norm))) continue
      seenIds.add(item.id)
      if (norm) seenTitles.add(norm)
      if (item.backdrop || item.poster) {
        out.push(item)
      } else {
        fallbackNoArt.push(item)
      }
    }
  }

  for (const item of fallbackNoArt) {
    if (out.length >= maxItems) break
    out.push(item)
  }
  return out
}

/**
 * Returns true when focus moved outside the carousel container element.
 */
export function isFocusLeavingSpotlight(e: FocusEvent): boolean {
  const container = e.currentTarget as HTMLElement | null
  const related = e.relatedTarget as Node | null
  return !related || !container || !container.contains(related)
}

/**
 * Drives automatic rotation across a spotlight pool while pausing cleanly on hover/focus.
 */
export function useRotatingSpotlight<T>(
  items: readonly T[],
  intervalMs = 7500,
): {
  activeItem: T | undefined
  activeIndex: number
  total: number
  next: () => void
  prev: () => void
  goTo: (idx: number) => void
  pause: () => void
  resume: () => void
} {
  const [index, setIndex] = useState<number>(0)
  const [paused, setPaused] = useState<boolean>(false)
  const total = items.length
  const safeIndex = total > 0 ? index % total : 0

  useEffect(() => {
    if (index >= total && total > 0) {
      setIndex(0)
    }
  }, [index, total])

  useEffect(() => {
    if (total <= 1 || paused || intervalMs <= 0 || typeof window === 'undefined') return
    const timer = window.setInterval(() => {
      setIndex((curr) => stepSpotlightIndex(curr, total, 1))
    }, intervalMs)
    return () => window.clearInterval(timer)
  }, [total, paused, intervalMs])

  return {
    activeItem: items[safeIndex],
    activeIndex: safeIndex,
    total,
    next: () => setIndex((curr) => stepSpotlightIndex(curr, total, 1)),
    prev: () => setIndex((curr) => stepSpotlightIndex(curr, total, -1)),
    goTo: (idx: number) => setIndex(stepSpotlightIndex(idx, total, 0)),
    pause: () => setPaused(true),
    resume: () => setPaused(false),
  }
}
