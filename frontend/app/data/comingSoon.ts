export function isUnreleasedDate(dateStr?: string | null, now: Date = new Date()): boolean {
  const raw = (dateStr ?? '').trim()
  if (raw.length < 10) return false
  const day = raw.slice(0, 10)
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day)
  if (!m) return false
  const year = Number(m[1])
  const month = Number(m[2])
  const date = Number(m[3])
  const parsed = Date.UTC(year, month - 1, date)
  if (!Number.isFinite(parsed)) return false
  const todayUTC = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  return parsed > todayUTC
}

export function isItemComingSoon(
  item:
    | {
        isComingSoon?: boolean
        availabilityStatus?: string
        releaseDate?: string
        badge?: string
      }
    | null
    | undefined,
  now: Date = new Date(),
): boolean {
  if (!item) return false
  if (item.isComingSoon) return true
  if (item.availabilityStatus === 'coming_soon') return true
  if (item.badge && item.badge.trim().toUpperCase() === 'COMING SOON') return true
  return isUnreleasedDate(item.releaseDate, now)
}

export function isEpisodeComingSoon(
  ep:
    | {
        comingSoon?: boolean
        airDate?: string
      }
    | null
    | undefined,
  now: Date = new Date(),
): boolean {
  if (!ep) return false
  if (ep.comingSoon) return true
  return isUnreleasedDate(ep.airDate, now)
}

export function formatAiringDate(dateStr?: string | null): string {
  const raw = (dateStr ?? '').trim()
  if (raw.length < 10) return 'Date TBA'
  const day = raw.slice(0, 10)
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day)
  if (!m) return 'Date TBA'
  const year = Number(m[1])
  const month = Number(m[2])
  const date = Number(m[3])
  const parsed = new Date(Date.UTC(year, month - 1, date))
  if (Number.isNaN(parsed.getTime())) return 'Date TBA'
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(parsed)
}

export function shouldHideFromHomeCatalog(
  item:
    | {
        id?: string
        format?: string
        provider?: string
        isComingSoon?: boolean
        availabilityStatus?: string
        releaseDate?: string
        badge?: string
      }
    | null
    | undefined,
  now: Date = new Date(),
): boolean {
  if (!item || item.format !== 'movie') return false
  const prov = (item.provider ?? '').toLowerCase()
  const isPrivateConnected =
    prov === 'iptv' ||
    prov === 'viu' ||
    prov === 'xtream' ||
    Boolean(item.id && (item.id.startsWith('viu_') || item.id.startsWith('iptv_')))
  if (isPrivateConnected) return false
  return isItemComingSoon(item, now)
}
