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
