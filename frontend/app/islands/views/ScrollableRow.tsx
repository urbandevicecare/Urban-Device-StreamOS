import type { Child } from 'hono/jsx'
import { useRef, useState } from 'hono/jsx'
import { tvScrollBehavior } from '../../data/tvEnv'

/**
 * Shared Homepage-style horizontal carousel row with circular left/right scroll buttons.
 */
export function ScrollableRow({ children, label }: { children: Child; label: string }) {
  const trackRef = useRef<HTMLDivElement | null>(null)

  const scrollByDir = (dir: -1 | 1) => {
    const el = trackRef.current
    if (!el) return
    const behavior = tvScrollBehavior()
    const step = Math.max(320, el.clientWidth * 0.78)
    if (dir === 1 && el.scrollLeft + el.clientWidth >= el.scrollWidth - 8) {
      el.scrollTo({ left: 0, behavior })
    } else if (dir === -1 && el.scrollLeft <= 8) {
      el.scrollTo({ left: el.scrollWidth, behavior })
    } else {
      el.scrollBy({ left: dir * step, behavior })
    }
  }

  return (
    <div class="row-carousel">
      <button type="button" tabIndex={-1} class="row-arrow prev" aria-label={`Scroll ${label} left`} onClick={() => scrollByDir(-1)}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
          <path d="m15 18-6-6 6-6" />
        </svg>
      </button>
      <div ref={trackRef} class="row-track">
        {children}
      </div>
      <button type="button" tabIndex={-1} class="row-arrow next" aria-label={`Scroll ${label} right`} onClick={() => scrollByDir(1)}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
          <path d="m9 18 6-6-6-6" />
        </svg>
      </button>
    </div>
  )
}

export interface AdaptiveGenreBucket<T> {
  label: string
  keywords?: readonly string[]
  items: T[]
}

/**
 * Shared Homepage-style "Explore by Genre" section with pill tabs, cycle arrows, and scrollable carousel.
 */
export function AdaptiveGenreCarouselSection<T>({
  title,
  eyebrow,
  buckets,
  renderItem,
}: {
  title: string
  eyebrow?: string
  buckets: ReadonlyArray<AdaptiveGenreBucket<T>>
  renderItem: (item: T) => Child
}) {
  const [activeIdx, setActiveIdx] = useState(0)
  const [dir, setDir] = useState<'next' | 'prev'>('next')
  const pillRef = useRef<HTMLDivElement | null>(null)

  if (buckets.length === 0) return null
  const safeIdx = activeIdx % buckets.length
  const current = buckets[safeIdx]

  const scrollOptionIntoView = (targetOrIdx: number | HTMLElement) => {
    const row = pillRef.current
    if (!row) return
    const pill =
      typeof targetOrIdx === 'number'
        ? (row.children[targetOrIdx] as HTMLElement | undefined)
        : targetOrIdx
    if (!pill) return
    const centered = pill.offsetLeft - Math.max(0, (row.clientWidth - pill.clientWidth) / 2)
    row.scrollTo({ left: Math.max(0, centered), behavior: tvScrollBehavior() })
  }

  return (
    <section class="content-section">
      <div class="section-header explore-genre-header">
        <div>
          {eyebrow && <div class="eyebrow-tag">{eyebrow}</div>}
          <h2 class="section-title">{title}</h2>
        </div>
        <div class="genre-filter-group">
          <button
            type="button"
            tabIndex={-1}
            class="genre-cycle-btn"
            aria-label="Previous genre"
            onClick={() => {
              const nextIdx = (safeIdx - 1 + buckets.length) % buckets.length
              setDir('prev')
              setActiveIdx(nextIdx)
              window.requestAnimationFrame(() => scrollOptionIntoView(nextIdx))
            }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
              <path d="m15 18-6-6 6-6" />
            </svg>
          </button>
          <div ref={pillRef} class="filter-pill" role="tablist" aria-label={title}>
            {buckets.map((b, idx) => (
              <button
                key={b.label}
                type="button"
                role="tab"
                aria-selected={idx === safeIdx ? 'true' : 'false'}
                class={`filter-btn${idx === safeIdx ? ' active' : ''}`}
                onFocus={(e) => scrollOptionIntoView(e.currentTarget as HTMLElement)}
                onClick={(e) => {
                  setDir(idx >= safeIdx ? 'next' : 'prev')
                  setActiveIdx(idx)
                  scrollOptionIntoView(e.currentTarget as HTMLElement)
                }}
              >
                {b.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            tabIndex={-1}
            class="genre-cycle-btn"
            aria-label="Next genre"
            onClick={() => {
              const nextIdx = (safeIdx + 1) % buckets.length
              setDir('next')
              setActiveIdx(nextIdx)
              window.requestAnimationFrame(() => scrollOptionIntoView(nextIdx))
            }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">
              <path d="m9 18 6-6-6-6" />
            </svg>
          </button>
        </div>
      </div>
      <div key={current.label} class={dir === 'next' ? 'genre-stage-next' : 'genre-stage-prev'}>
        <ScrollableRow label={current.label}>
          {current.items.map((item) => renderItem(item))}
        </ScrollableRow>
      </div>
    </section>
  )
}
