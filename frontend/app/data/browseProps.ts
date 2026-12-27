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
} from './catalog.ts'
import { hasStickyTvCookie, isVidaaUserAgent } from './tvEnv.ts'

export type BrowseNavTab =
  | 'all'
  | 'movies'
  | 'series'
  | 'anime'
  | 'channels'
  | 'sports'
  | 'mylist'
  | 'account'

export interface SsrEndpointPlan {
  catalog: boolean
  channels: boolean
  channelsLimit: number
  epg: boolean
  replays: boolean
  replaysLimit: number
}

/**
 * Selects only the backend endpoints required for first-paint rendering of each route,
 * preventing redundant API calls and megabyte SSR HTML payloads across tabs.
 */
export function selectSsrEndpointsForNav(nav: BrowseNavTab): SsrEndpointPlan {
  switch (nav) {
    case 'all':
      return { catalog: true, channels: true, channelsLimit: 40, epg: false, replays: true, replaysLimit: 40 }
    case 'movies':
    case 'series':
    case 'anime':
    case 'mylist':
      return { catalog: true, channels: false, channelsLimit: 0, epg: false, replays: false, replaysLimit: 0 }
    case 'channels':
      return { catalog: false, channels: true, channelsLimit: 120, epg: true, replays: false, replaysLimit: 0 }
    case 'sports':
      return { catalog: false, channels: true, channelsLimit: 60, epg: false, replays: true, replaysLimit: 120 }
    case 'account':
      return { catalog: false, channels: false, channelsLimit: 0, epg: false, replays: false, replaysLimit: 0 }
  }
}

/**
 * Trims heavy per-item playback payload fields (large multi-server source arrays, episode lists,
 * and long descriptions) before serializing browse cards into SSR HTML. Full playback sources
 * are resolved on demand when opening a title or episode.
 */
export function slimCatalogItemForSsr(item: ApiMediaItem): ApiMediaItem {
  const canLazyResolve = Boolean(
    item.detailUrl ||
      (item.tmdbId && item.tmdbId > 0) ||
      item.provider === 'cinehd' ||
      item.provider === 'trakt_preview' ||
      item.provider === 'ah' ||
      item.provider === 'ld' ||
      item.provider === 'ax' ||
      item.provider === 'ha',
  )
  const desc =
    typeof item.desc === 'string' && item.desc.length > 280
      ? `${item.desc.slice(0, 277).trimEnd()}…`
      : item.desc
  return {
    ...item,
    desc,
    episodes: undefined,
    sources: canLazyResolve ? undefined : item.sources?.slice(0, 2),
  }
}

const PUBLIC_SSR_CACHE_TTL_MS = 60_000
const PUBLIC_SSR_CACHE = new Map<string, { expiresAt: number; data: unknown }>()

async function fetchPublicSsrJson<T>(goUrl: string, path: string, timeoutMs = 3000): Promise<T | null> {
  const cacheKey = `${goUrl}${path}`
  const now = Date.now()
  const hit = PUBLIC_SSR_CACHE.get(cacheKey)
  if (hit && hit.expiresAt > now) {
    return hit.data as T
  }
  try {
    const ctrl = new AbortController()
    const t = setTimeout(() => ctrl.abort(), timeoutMs)
    const res = await fetch(cacheKey, { signal: ctrl.signal })
    clearTimeout(t)
    if (!res.ok) return null
    const data = (await res.json()) as T
    if (PUBLIC_SSR_CACHE.size > 24) {
      PUBLIC_SSR_CACHE.clear()
    }
    PUBLIC_SSR_CACHE.set(cacheKey, { expiresAt: now + PUBLIC_SSR_CACHE_TTL_MS, data })
    return data
  } catch {
    return null
  }
}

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

export function isTvApkUserAgent(ua: string | null | undefined): boolean {
  return Boolean(ua && /StreamOSTV\//i.test(ua))
}

export function shouldServeDedicatedTvShell(
  ua: string | null | undefined,
  tvQuery?: string | null,
  cookieHeader?: string | null,
): boolean {
  if (tvQuery === '0') return false
  if (tvQuery === '1') return true
  if (hasStickyTvCookie(cookieHeader)) return true
  return isTvApkUserAgent(ua) || isVidaaUserAgent(ua)
}

export async function loadBrowseProps(c: Context, nav: BrowseNavTab = 'all') {
  const base = getBrowseProps()
  // TV APK (StreamOSTV) and VIDAA TV browsers receive an instant App-Shell HTML without blocking on Go VPS SSR calls.
  // Data hydrates from client SWR cache + parallel JSON fetches; desktop/mobile keep full SSR.
  const reqUa = c.req.header('user-agent')
  if (isTvApkUserAgent(reqUa) || isVidaaUserAgent(reqUa)) {
    return {
      ...base,
      catalog: [] as ApiMediaItem[],
    }
  }
  const plan = selectSsrEndpointsForNav(nav)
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
      const t = setTimeout(() => ctrl.abort(), 6000)
      const res = await fetch(`${goUrl}${path}`, { headers, signal: ctrl.signal })
      clearTimeout(t)
      if (!res.ok) return null
      return (await res.json()) as T
    } catch {
      return null
    }
  }

  const fetchAuthConfigOrMe = (): Promise<AuthMeResponse | null> =>
    cookie ? fetchJson<AuthMeResponse>('/api/v1/auth/me') : fetchPublicSsrJson<AuthMeResponse>(goUrl, '/api/v1/auth/me')

  const shouldFetchUserLists = Boolean(cookie) && nav !== 'account'

  const [catRes, chRes, epgRes, replaysRes, meRes, cwRes, listsRes] = await Promise.all([
    plan.catalog
      ? fetchPublicSsrJson<{ ok?: boolean; items?: ApiMediaItem[] }>(goUrl, '/api/v1/catalog')
      : Promise.resolve(null),
    plan.channels
      ? fetchJson<{ ok?: boolean; channels?: LiveChannelDTO[] }>(`/api/v1/livetv/channels?limit=${plan.channelsLimit}`)
      : Promise.resolve(null),
    plan.epg
      ? fetchJson<{ ok?: boolean; rows?: EpgRowDTO[] }>('/api/v1/livetv/epg')
      : Promise.resolve(null),
    plan.replays
      ? fetchPublicSsrJson<SportsReplaysResponseDTO>(goUrl, `/api/v1/sports/replays?limit=${plan.replaysLimit}`, 6000)
      : Promise.resolve(null),
    fetchAuthConfigOrMe(),
    shouldFetchUserLists
      ? fetchJson<{ ok?: boolean; items?: typeof base.initialContinueWatching }>('/api/v1/history/continue')
      : Promise.resolve(null),
    shouldFetchUserLists
      ? fetchJson<{ ok?: boolean; myList?: string[]; favorites?: string[]; items?: ApiMediaItem[] }>('/api/v1/lists')
      : Promise.resolve(null),
  ])

  const liveCatalog = plan.catalog
    ? (catRes?.items && catRes.items.length > 0 ? catRes.items : base.catalog).map(slimCatalogItemForSsr)
    : []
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
    if (meRes.user.status === 'approved' && cwRes?.items) {
      initialCw = cwRes.items
    }
    if (listsRes?.ok) {
      if (Array.isArray(listsRes.myList)) initialMyList = listsRes.myList
      if (Array.isArray(listsRes.favorites)) initialFavorites = listsRes.favorites
      if (plan.catalog && Array.isArray(listsRes.items) && listsRes.items.length > 0) {
        const seen = new Set(mergedCatalog.map((item) => item.id))
        const extras = listsRes.items.filter((item) => !seen.has(item.id)).map(slimCatalogItemForSsr)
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

export function shouldApplyFixedTopbarOffset(opts: {
  isTvUi: boolean
  hasActiveWatch: boolean
  nav: BrowseNavTab
  hasSearchQuery: boolean
}): boolean {
  if (opts.isTvUi) return false
  if (opts.hasActiveWatch || opts.hasSearchQuery) return true
  // Browse pages with full-bleed .hero banners start flush at y=0 behind the floating topbar.
  return opts.nav === 'mylist' || opts.nav === 'account'
}
