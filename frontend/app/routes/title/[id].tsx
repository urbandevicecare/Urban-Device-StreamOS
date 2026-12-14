import { createRoute } from 'honox/factory'
import type {
  ApiMediaItem,
  HiddenEpisodeKeyDTO,
  SeasonGroupDTO,
  TraktNextEpisodeDTO,
} from '../../data/apiClient'
import { CATALOG, getTitleById } from '../../data/catalog'
import { rankSimilarDetailTitles } from '../../data/personalization'
import DetailApp from '../../islands/DetailApp'

export default createRoute(async (c) => {
  const id = c.req.param('id') ?? ''
  const envRecord = c.env as Record<string, unknown> | undefined
  const goUrl =
    typeof envRecord?.GO_API_URL === 'string' && envRecord.GO_API_URL.trim() !== ''
      ? envRecord.GO_API_URL.replace(/\/+$/, '')
      : 'http://127.0.0.1:8080'

  const cookieHeader = c.req.header('cookie') || ''
  try {
    const meRes = await fetch(`${goUrl}/api/v1/auth/me`, {
      headers: cookieHeader ? { cookie: cookieHeader } : undefined,
    })
    const meData = meRes.ok ? ((await meRes.json()) as { authenticated?: boolean; user?: { status?: string } }) : null
    if (!meData?.authenticated || meData.user?.status !== 'approved') {
      return c.redirect(`/account?next=${encodeURIComponent(`/title/${id}`)}`, 302)
    }
  } catch {
    return c.redirect(`/account?next=${encodeURIComponent(`/title/${id}`)}`, 302)
  }

  let item: ApiMediaItem | undefined = getTitleById(id)
  let suggestions: ApiMediaItem[] = []
  let traktRelated: ApiMediaItem[] = []
  let relatedMovies: ApiMediaItem[] = []
  let nextEpisode: TraktNextEpisodeDTO | undefined
  let initialSeasons: SeasonGroupDTO[] = []
  let initialHiddenEpisodes: HiddenEpisodeKeyDTO[] = []

  const detailQuery = new URLSearchParams()
  const qTmdbId = c.req.query('tmdbId')
  const qTitle = c.req.query('title')
  const qFormat = c.req.query('format')
  if (qTmdbId) detailQuery.set('tmdbId', qTmdbId)
  if (qTitle) detailQuery.set('title', qTitle)
  if (qFormat) detailQuery.set('format', qFormat)
  const detailQs = detailQuery.toString()

  try {
    const reqInit: RequestInit | undefined = cookieHeader ? { headers: { cookie: cookieHeader } } : undefined
    const [itemRes, catRes] = await Promise.all([
      fetch(`${goUrl}/api/v1/catalog/${encodeURIComponent(id)}${detailQs ? `?${detailQs}` : ''}`, reqInit),
      fetch(`${goUrl}/api/v1/catalog`, reqInit),
    ])
    if (itemRes.ok) {
      const data = (await itemRes.json()) as {
        ok?: boolean
        item?: ApiMediaItem
        relatedItems?: ApiMediaItem[]
        relatedMovies?: ApiMediaItem[]
        nextEpisode?: TraktNextEpisodeDTO
        seasons?: SeasonGroupDTO[]
        hiddenEpisodes?: HiddenEpisodeKeyDTO[]
      }
      if (data.ok && data.item) {
        item = {
          ...item,
          ...data.item,
          suggestions: item?.suggestions ?? [],
          episodes: item?.episodes,
        }
      }
      if (Array.isArray(data.relatedItems)) {
        traktRelated = data.relatedItems
      }
      if (Array.isArray(data.relatedMovies)) {
        relatedMovies = data.relatedMovies
      }
      if (data.nextEpisode) {
        nextEpisode = data.nextEpisode
      }
      if (Array.isArray(data.seasons)) {
        initialSeasons = data.seasons
      }
      if (Array.isArray(data.hiddenEpisodes)) {
        initialHiddenEpisodes = data.hiddenEpisodes
      }
    }
    if (catRes.ok) {
      const catData = (await catRes.json()) as { ok?: boolean; items?: ApiMediaItem[] }
      if (catData.ok && catData.items && item) {
        const seen = new Set([
          id,
          item.id,
          ...initialSeasons.map((s) => s.mediaItemId),
          ...traktRelated.map((r) => r.id),
        ])
        const remaining = rankSimilarDetailTitles(
          item,
          catData.items.filter((s) => !seen.has(s.id)),
        )
        suggestions = [...traktRelated, ...remaining].slice(0, 10)
      }
    }
  } catch {
    // Fallback to static catalog if Go API is offline
  }

  if (!item) {
    return c.notFound()
  }

  if (suggestions.length === 0) {
    if (traktRelated.length > 0) {
      suggestions = traktRelated.slice(0, 10)
    } else {
      const suggestionIds = item.suggestions ?? CATALOG.slice(0, 5).map((s) => s.id)
      suggestions = suggestionIds
        .map((sugId) => getTitleById(sugId))
        .filter((sug): sug is NonNullable<typeof sug> => Boolean(sug))
    }
  }

  return c.render(
    <DetailApp
      item={item}
      suggestions={suggestions}
      relatedMovies={relatedMovies}
      nextEpisode={nextEpisode}
      initialSeasons={initialSeasons}
      initialHiddenEpisodes={initialHiddenEpisodes}
    />,
    {
      title: `${item.title} — StreamOS`,
    },
  )
})
