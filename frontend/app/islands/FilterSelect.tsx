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
}

export default function FilterSelect({ label, value, options, onChange }: FilterSelectProps) {
  const [isTv, setIsTv] = useState<boolean>(false)

  useEffect(() => {
    if (isTvEnvironment()) {
      setIsTv(true)
    }
  }, [])

  if (isTv) return null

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
