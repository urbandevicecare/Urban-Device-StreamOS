import { createRoute } from 'honox/factory'
import type { TvGuideProgram } from '../../data/catalog'

interface TraktTrendingEntry {
  watchers?: number
  show?: {
    title?: string
    year?: number
    ids?: { slug?: string }
  }
}

interface TraktWatchlistEntry {
  show?: {
    title?: string
    year?: number
    ids?: { slug?: string }
  }
}

export default createRoute(async (c) => {
  const username = (c.req.query('username') ?? '').trim()
  const headerKey = c.req.header('x-trakt-client-id')?.trim()
  const envRecord = c.env as Record<string, unknown> | undefined
  const envKey = typeof envRecord?.TRAKT_CLIENT_ID === 'string' ? envRecord.TRAKT_CLIENT_ID : ''
  const clientId = headerKey || envKey

  if (!clientId) {
    return c.json({
      source: 'xmltv-epg',
      connected: false,
      programs: [] as TvGuideProgram[],
    })
  }

  try {
    const endpoint = username
      ? `https://api.trakt.tv/users/${encodeURIComponent(username)}/watchlist/shows?limit=6`
      : 'https://api.trakt.tv/shows/trending?limit=6'

    const res = await fetch(endpoint, {
      headers: {
        'Content-Type': 'application/json',
        'trakt-api-version': '2',
        'trakt-api-key': clientId,
      },
    })

    if (!res.ok) {
      return c.json({
        source: 'xmltv-epg',
        connected: false,
        error: `Trakt returned ${res.status}`,
        programs: [] as TvGuideProgram[],
      })
    }

    const data = (await res.json()) as Array<TraktTrendingEntry | TraktWatchlistEntry>
    const mapped: TvGuideProgram[] = data
      .map((entry, idx): TvGuideProgram | null => {
        const title = entry.show?.title
        if (!title) return null
        const slug = entry.show?.ids?.slug ?? `trakt-${idx}`
        return {
          id: `trakt-${slug}`,
          channelId: '',
          channelName: 'Trakt',
          channelLogoText: 'TRAKT',
          channelLogoClass: 'ch-disc',
          title,
          timeSlot: idx < 2 ? 'NOW' : 'UPCOMING',
          category: 'Series',
          description: username
            ? `From your Trakt watchlist (${username})`
            : `Trending on Trakt (${entry.show?.year ?? 'Live'})`,
          isLiveNow: idx < 2,
          ambient: 'rgba(92, 108, 148, 0.28)',
          backdrop: '',
        }
      })
      .filter((p): p is TvGuideProgram => Boolean(p))

    return c.json({
      source: username ? `trakt-user:${username}` : 'trakt-trending',
      connected: true,
      programs: mapped,
    })
  } catch {
    return c.json({
      source: 'xmltv-epg',
      connected: false,
      programs: [] as TvGuideProgram[],
    })
  }
})
