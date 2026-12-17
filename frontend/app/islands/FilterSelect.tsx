import { useEffect, useState } from 'hono/jsx'
import { isTvEnvironment } from '../data/tvEnv'

interface FilterOption {
  value: string
  label: string
}

interface FilterSelectProps {
  label: string
  value: string
  options: ReadonlyArray<FilterOption>
  onChange: (nextValue: string) => void
  showOnTv?: boolean
}

export default function FilterSelect({ label, value, options, onChange, showOnTv = false }: FilterSelectProps) {
  const [isTv, setIsTv] = useState<boolean>(() => isTvEnvironment())

  useEffect(() => {
    if (isTvEnvironment()) {
      setIsTv(true)
    }
  }, [])

  if (isTv) {
    if (!showOnTv) return null
    return (
      <div class="tv-scroll-pill-strip" role="radiogroup" aria-label={label}>
        {options.map((opt) => {
          const active = value === opt.value
          return (
            <button
              key={opt.value}
              type="button"
              role="radio"
              aria-checked={active}
              class={`filter-btn${active ? ' active' : ''}`}
              onClick={() => onChange(opt.value)}
            >
              {opt.label}
            </button>
          )
        })}
      </div>
    )
  }

  return (
    <select
      class="tv-filter-select"
      aria-label={label}
      value={value}
      onChange={(e) => onChange((e.currentTarget as HTMLSelectElement).value)}
    >
      {options.map((opt) => (
        <option key={opt.value} value={opt.value}>
          {opt.label}
        </option>
      ))}
    </select>
  )
}
