import type { Context } from 'hono'
import type {
  ApiMediaItem,
  AuthMeResponse,
  EpgRowDTO,
  LiveChannelDTO,
  MatchFixtureDTO,
  MatchHighlightDTO,
  MatchReplayDTO,
  SportsReplaysResponseDTO,
} from './apiClient'
import {
  CATALOG,
  type ChannelItem,
  type ContinueWatchingItem,
  type SportGame,
  type TvGuideProgram,
} from './catalog'

export function getBrowseProps() {
  return {
    catalog: CATALOG as ApiMediaItem[],
    sportsGames: [] as SportGame[],
    sportsReplays: [] as SportGame[],
    initialChannels: [] as ChannelItem[],
    allLiveChannels: [] as ChannelItem[],
    liveChannels: [] as LiveChannelDTO[],
    liveEpgRows: [] as EpgRowDTO[],
    matchReplays: [] as MatchReplayDTO[],
    matchHighlights: [] as MatchHighlightDTO[],
    matchFixtures: [] as MatchFixtureDTO[],
    replayLeagues: [] as string[],
    tvGuidePrograms: [] as TvGuideProgram[],
    initialContinueWatching: [] as ContinueWatchingItem[],
    initialMyList: [] as string[],
    initialFavorites: [] as string[],
    initialUser: null as AuthMeResponse['user'],
    supabaseEnabled: false,
    supabaseUrl: undefined as string | undefined,
  }
}

export async function loadBrowseProps(c: Context) {
  const base = getBrowseProps()
  const envRecord = c.env as Record<string, unknown> | undefined
  const goUrl =
    typeof envRecord?.GO_API_URL === 'string' && envRecord.GO_API_URL.trim() !== ''
      ? envRecord.GO_API_URL.replace(/\/+$/, '')
      : 'http://127.0.0.1:8080'

  const cookie = c.req.header('cookie') ?? ''
  const headers: Record<string, string> = cookie ? { cookie } : {}

  const fetchJson = async <T,>(path: string): Promise<T | null> => {
    try {
      const ctrl = new AbortController()
      const t = setTimeout(() => ctrl.abort(), 3000)
      const res = await fetch(`${goUrl}${path}`, { headers, signal: ctrl.signal })
      clearTimeout(t)
      if (!res.ok) return null
      return (await res.json()) as T
    } catch {
      return null
    }
  }

  const [catRes, chRes, epgRes, meRes, replaysRes] = await Promise.all([
    fetchJson<{ ok?: boolean; items?: ApiMediaItem[] }>('/api/v1/catalog'),
    fetchJson<{ ok?: boolean; channels?: LiveChannelDTO[] }>('/api/v1/livetv/channels?limit=120'),
    fetchJson<{ ok?: boolean; rows?: EpgRowDTO[] }>('/api/v1/livetv/epg'),
    fetchJson<AuthMeResponse>('/api/v1/auth/me'),
    fetchJson<SportsReplaysResponseDTO>('/api/v1/sports/replays?limit=120'),
  ])

  const liveCatalog = catRes?.items && catRes.items.length > 0 ? catRes.items : base.catalog
  const liveChannels = chRes?.channels && chRes.channels.length > 0 ? chRes.channels : []
  const liveEpgRows = epgRes?.rows && epgRes.rows.length > 0 ? epgRes.rows : []

  // Derive live sports cards from real verified Sports IPTV channels only
  const sportsFromLive: SportGame[] = liveChannels
    .filter((ch) => (ch.category ?? '').toLowerCase() === 'sports')
    .slice(0, 12)
    .map((ch, idx) => ({
      id: ch.id,
      title: ch.name,
      subtitle: ch.nowPlaying || 'Live Sports Broadcast',
      status: 'live' as const,
      cssClass: ['sport-pl', 'sport-cl', 'sport-f1', 'sport-nba'][idx % 4],
      ambient: ['rgba(16, 135, 92, 0.32)', 'rgba(32, 74, 178, 0.32)', 'rgba(148, 36, 48, 0.32)', 'rgba(42, 82, 168, 0.3)'][idx % 4],
      league: ch.category || 'Sports',
      channelName: ch.name,
    }))

  let initialCw = base.initialContinueWatching
  let initialMyList = base.initialMyList
  let initialFavorites = base.initialFavorites
  let mergedCatalog = liveCatalog

  if (meRes?.authenticated && meRes.user && meRes.user.status !== 'rejected') {
    const [cwRes, listsRes] = await Promise.all([
      meRes.user.status === 'approved'
        ? fetchJson<{ ok?: boolean; items?: typeof base.initialContinueWatching }>('/api/v1/history/continue')
        : Promise.resolve(null),
      fetchJson<{ ok?: boolean; myList?: string[]; favorites?: string[]; items?: ApiMediaItem[] }>('/api/v1/lists'),
    ])
    if (cwRes?.items) {
      initialCw = cwRes.items
    }
    if (listsRes?.ok) {
      if (Array.isArray(listsRes.myList)) initialMyList = listsRes.myList
      if (Array.isArray(listsRes.favorites)) initialFavorites = listsRes.favorites
      if (Array.isArray(listsRes.items) && listsRes.items.length > 0) {
        const seen = new Set(mergedCatalog.map((item) => item.id))
        const extras = listsRes.items.filter((item) => !seen.has(item.id))
        if (extras.length > 0) {
          mergedCatalog = [...mergedCatalog, ...extras]
        }
      }
    }
  }

  return {
    ...base,
    catalog: mergedCatalog,
    sportsGames: sportsFromLive,
    liveChannels,
    liveEpgRows,
    matchReplays: replaysRes?.ok && Array.isArray(replaysRes.replays) ? replaysRes.replays : [],
    matchHighlights: replaysRes?.ok && Array.isArray(replaysRes.highlights) ? replaysRes.highlights : [],
    matchFixtures: replaysRes?.ok && Array.isArray(replaysRes.fixtures) ? replaysRes.fixtures : [],
    replayLeagues: replaysRes?.ok && Array.isArray(replaysRes.leagues) ? replaysRes.leagues : [],
    initialContinueWatching: initialCw,
    initialMyList,
    initialFavorites,
    initialUser: meRes?.authenticated ? (meRes.user ?? null) : null,
    supabaseEnabled: Boolean(meRes?.supabaseEnabled),
    supabaseUrl: meRes?.supabaseUrl,
  }
}
