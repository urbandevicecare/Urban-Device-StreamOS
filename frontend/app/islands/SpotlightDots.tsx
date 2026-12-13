import { isTvEnvironment } from '../data/tvEnv'

interface SpotlightDotsProps {
  total: number
  activeIndex: number
  label?: string
  onSelect: (idx: number) => void
  onPrev: () => void
  onNext: () => void
}

export default function SpotlightDots({
  total,
  activeIndex,
  label = 'Featured slides',
  onSelect,
  onPrev,
  onNext,
}: SpotlightDotsProps) {
  if (total <= 1) return null
  const inTv = isTvEnvironment()
  const navTab = inTv ? -1 : 0

  return (
    <div class="spotlight-controls" role="group" aria-label={label}>
      <button
        type="button"
        class="spotlight-step-btn"
        tabIndex={navTab}
        aria-label="Previous featured item"
        onClick={onPrev}
      >
        ‹
      </button>
      <div class="spotlight-dots" aria-hidden="true">
        {Array.from({ length: total }, (_, idx) => (
          <button
            key={idx}
            type="button"
            tabIndex={navTab}
            class={`spotlight-dot${idx === activeIndex ? ' active' : ''}`}
            aria-label={`Slide ${idx + 1} of ${total}`}
            aria-pressed={idx === activeIndex}
            onClick={() => onSelect(idx)}
          />
        ))}
      </div>
      <span class="spotlight-counter" aria-live="off">
        {activeIndex + 1} / {total}
      </span>
      <button
        type="button"
        class="spotlight-step-btn"
        tabIndex={navTab}
        aria-label="Next featured item"
        onClick={onNext}
      >
        ›
      </button>
    </div>
  )
}
