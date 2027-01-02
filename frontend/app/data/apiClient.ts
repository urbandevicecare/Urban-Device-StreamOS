import type { ChannelItem, ContinueWatchingItem, TitleItem } from './catalog'
import type { SkipIntervalDTO } from './skipTimes'

export interface LinkedViuAccountDTO {
  userId: string
  email: string
  username?: string
  displayName?: string
  isCurrent?: boolean
}

export interface UserIPTVSourceDTO {
  id: string
  label: string
  sourceKind: 'm3u' | 'xtream' | 'viu' | string
  m3uUrl?: string
  xtreamHost?: string
  xtreamUsername?: string
  isActive: boolean
  status?: 'online' | 'unavailable' | string
  statusMessage?: string
  linkedAccountsCount?: number
  linkedAccounts?: LinkedViuAccountDTO[]
  createdAt?: string
}

export interface UserIPTVSourceHealthDTO {
  id: string
  label: string
  sourceKind: string
  status: 'online' | 'unavailable' | string
  error?: string
  message?: string
}

export interface PrivateIPTVMirrorDTO {
  label: string
  streamUrl: string
  sourceType: 'hls' | 'direct_url' | 'video' | 'iframe'
  quality?: string
  height?: number
  provider?: string
}

export interface PrivateIPTVItemDTO {
  id: string
  name: string
  groupTitle: string
  logoUrl: string
  backdrop?: string
  description?: string
  streamUrl: string
  sourceType: 'hls' | 'direct_url' | 'video' | 'iframe'
  kind: 'live' | 'vod'
  format?: 'movie' | 'series' | string
  provider?: string
  popular?: boolean
  popularityScore?: number
  tracked?: boolean
  trackGroup?: string
  sportCategory?: string
  region?: string
  nowPlaying?: string
  nowDescription?: string
  nowIcon?: string
  nowEnd?: string
  nowProgressPct?: number
  nextUp?: string
  tags?: string
  epgSlots?: EpgSlotDTO[]
  mirrors?: PrivateIPTVMirrorDTO[]
}

export interface AuthUser {
  id: string
  email: string
  username?: string
  displayName: string
  avatarUrl: string
  authProvider: string
  role: 'user' | 'admin'
  status: 'pending' | 'approved' | 'rejected'
  traktUsername: string
  traktConnected?: boolean
  invitedByEmail?: string
  createdAt: string
}

export interface UserInviteDTO {
  id: string
  inviterUserId: string
  inviterEmail?: string
  inviterName?: string
  invitedEmail: string
  token: string
  inviteUrl: string
  status: 'pending' | 'accepted' | 'revoked' | 'expired' | string
  expiresAt: string
  acceptedAt?: string
  createdAt: string
}

export interface InviteValidationResponse {
  ok: boolean
  valid: boolean
  reason?: string
  invitedEmail?: string
  inviterName?: string
  expiresAt?: string
}

export interface AuthMeResponse {
  ok: boolean
  authenticated: boolean
  user: AuthUser | null
  csrfToken?: string
  supabaseEnabled?: boolean
  supabaseUrl?: string
  supabaseAnonKey?: string
  traktEnabled?: boolean
  traktOAuthEnabled?: boolean
}

export interface TraktNextEpisodeDTO {
  season: number
  episode: number
  title: string
  firstAired: string
}

export interface TraktAdminSettings {
  ok: boolean
  configured: boolean
  oauthEnabled: boolean
  clientIdMasked: string
  clientSecretSet: boolean
  source: 'db' | 'env' | 'none'
  curatedList?: string
}

export interface EpisodeProgressDTO {
  season: number
  episode: number
  progressSeconds?: number
  durationSeconds?: number
  progressPct: number
  completed: boolean
}

export interface ShowProgressResponse {
  ok: boolean
  episodes: EpisodeProgressDTO[]
  nextUnwatched?: { season: number; episode: number; title?: string } | null
  traktSynced: boolean
}

export interface TraktCustomListDTO {
  name: string
  slug: string
  description?: string
  items: ApiMediaItem[]
}

export interface CuratedCatalogResponse {
  ok: boolean
  enabled: boolean
  title: string
  items: ApiMediaItem[]
}

export interface TraktDeviceCodeResponse {
  ok: boolean
  device_code: string
  user_code: string
  verification_url: string
  expires_in: number
  interval: number
}

export interface TraktPollResponse {
  ok: boolean
  status: string
  traktUsername?: string
  error?: string
}

export interface TraktSyncResponse {
  ok: boolean
  importedWatchlist: number
  importedFavorites: number
  importedProgress: number
  traktUsername: string
}

export interface TraktUserStatsDTO {
  moviesWatched: number
  moviesMinutes: number
  episodesWatched: number
  episodesMinutes: number
  showsWatched: number
}

export interface TraktCalendarEntryDTO {
  firstAired: string
  season: number
  episode: number
  episodeTitle: string
  showTitle: string
  normTitle: string
  showTraktId: number
  mediaItemId?: string
}

export interface TraktProfileResponse {
  ok: boolean
  connected: boolean
  traktUsername: string
  stats: TraktUserStatsDTO | null
  upcoming: TraktCalendarEntryDTO[]
}

export interface MediaSourceDTO {
  id: string
  mediaItemId: string
  season: number
  episode: number
  episodeTitle: string
  description?: string
  sourceType: 'iframe' | 'direct_url' | 'hls' | 'video'
  url: string
  label: string
  quality: string
  airDate?: string
  comingSoon?: boolean
}

export interface ApiMediaItem extends TitleItem {
  provider?: string
  detailUrl?: string
  trendingScore?: number
  priorityTags?: string[]
  latestEpisode?: number
  latestReleaseAt?: string
  releaseDate?: string
  availabilityStatus?: string
  isComingSoon?: boolean
  tmdbId?: number
  isAfrican?: boolean
  isLocalOrigin?: boolean
  originCountry?: string
  isNetflix?: boolean
  isNetflixTopRated?: boolean
  sources?: MediaSourceDTO[]
}

export interface LiveChannelDTO extends ChannelItem {
  provider?: string
  tags?: string
  logoUrl?: string
  streamUrl?: string
  sourceType?: 'hls' | 'iframe' | 'direct_url'
  popularityScore?: number
  tracked?: boolean
  trackGroup?: string
  sportCategory?: string
  region?: string
  description?: string
  hasLiveEpg?: boolean
  nowStart?: string
  nowEnd?: string
  nowProgressPct?: number
  nowDescription?: string
  nowIcon?: string
  nextStart?: string
  epgSlots?: EpgSlotDTO[]
  mirrors?: Array<{ label: string; streamUrl: string; sourceType?: 'hls' | 'direct_url' | 'video' | 'iframe'; quality?: string; height?: number; provider?: string }>
}

export interface LivePopularUpcomingItemDTO {
  id: string
  title: string
  subtitle: string
  category: string
  sourceBadge: string
  sourceKind: 'barb' | 'nielsen' | 'tvmaze' | 'sports' | 'viu_epg' | 'epg'
  provider?: string
  fixtureId?: string
  channelId: string
  channelName: string
  channelLogoUrl?: string
  streamUrl?: string
  sourceType?: string
  startTime?: string
  endTime?: string
  timeLabel: string
  isLiveNow: boolean
  description?: string
  posterUrl?: string
  backdrop?: string
  ambient?: string
  popularity: number
}

export interface LiveProgramMetaDTO {
  ok: boolean
  title: string
  description?: string
  posterUrl?: string
  backdropUrl?: string
  source?: string
}

export interface EpgSlotDTO {
  id: string
  title: string
  description?: string
  category: string
  startOffsetMins: number
  durationMins: number
  startTime?: string
  endTime?: string
  progressPct?: number
  isLiveNow?: boolean
  backdrop: string
  ambient: string
}

export interface EpgRowDTO {
  channel: LiveChannelDTO
  slots: EpgSlotDTO[]
}

export interface ReplayMirrorDTO {
  label: string
  host: string
  language: string
  url: string
  embedUrl: string
  provider: string
}

export interface MatchReplayDTO {
  id: string
  title: string
  league: string
  matchDate: string
  dateLabel: string
  daysAgo: number
  provider: string
  languages: string[]
  mirrors: ReplayMirrorDTO[]
  coverUrl?: string
  homeLogo?: string
  awayLogo?: string
  competitionLogo?: string
  sourcePage?: string
}

export interface MatchHighlightDTO {
  id: string
  title: string
  league: string
  channel: string
  publishedAt: string
  dateLabel: string
  daysAgo: number
  isExtended: boolean
  isEpl?: boolean
  isUcl?: boolean
  videoId?: string
  embedUrl: string
  watchUrl: string
  thumbnail?: string
  homeLogo?: string
  awayLogo?: string
  competitionLogo?: string
  mirrors?: ReplayMirrorDTO[]
  provider: string
}

export interface BroadcastMirrorDTO {
  label: string
  streamUrl: string
  sourceType?: 'hls' | 'direct_url' | 'video' | 'iframe' | string
  quality?: string
  provider?: string
}

export interface MatchedBroadcastChannelDTO {
  channelId: string
  channelName: string
  provider?: string
  logoUrl?: string
  streamUrl: string
  sourceType?: string
  mirrors?: BroadcastMirrorDTO[]
}

export interface MatchFixtureDTO {
  id: string
  title: string
  homeTeam: string
  awayTeam: string
  homeLogo?: string
  awayLogo?: string
  competition: string
  competitionId?: string
  competitionLogo?: string
  coverUrl?: string
  matchTime: number
  kickoffIso: string
  dateLabel: string
  timeLabel: string
  isLive: boolean
  isEpl?: boolean
  isUcl?: boolean
  statusText: string
  scoreText?: string
  priorityScore: number
  mirrors?: ReplayMirrorDTO[]
  broadcasters?: string[]
  broadcasterKeys?: string[]
  matchedChannels?: MatchedBroadcastChannelDTO[]
  provider: string
}

export interface SportsReplaysResponseDTO {
  ok: boolean
  replays: MatchReplayDTO[]
  highlights: MatchHighlightDTO[]
  fixtures?: MatchFixtureDTO[]
  upcomingFixtures?: MatchFixtureDTO[]
  leagues: string[]
  source: string
  updatedAt?: string
  error?: string
}

export interface FavoriteTeamDTO {
  teamKey: string
  teamName: string
  teamLogo?: string
  createdAt?: string
}

export interface MatchReminderDTO {
  fixtureId: string
  matchTitle: string
  competition?: string
  homeTeam?: string
  awayTeam?: string
  channelId?: string
  channelName?: string
  kickoffIso: string
  emailEnabled: boolean
  createdAt?: string
}

export interface DueMatchAlertDTO {
  id: string
  fixtureId: string
  matchTitle: string
  competition: string
  kickoffIso: string
  minutesToKick: number
  isLive: boolean
  reason: 'favorite_team' | 'reminder' | string
  channelId?: string
  channelName?: string
  provider?: string
  streamUrl?: string
  sourceType?: string
  matchedChannels?: MatchedBroadcastChannelDTO[]
}

export interface SportsPreferencesResponseDTO {
  ok: boolean
  favoriteTeams: FavoriteTeamDTO[]
  reminders: MatchReminderDTO[]
  dueAlerts: DueMatchAlertDTO[]
}

const MAJOR_EUROPEAN_COMP_IDS = new Set([
  'jednm9whz0ryox8', // English Premier League
  'z8yomo4h7wq0j6l', // UEFA Champions League
  'vl7oqdehlyr510j', // Spanish La Liga
  'gy0or5jhg6qwzv3', // German Bundesliga
  '4zp5rzghp5q82w1', // Italian Serie A
  'yl5ergphnzr8k0o', // French Ligue 1
])

const EXCLUDED_COMP_TOKENS = [
  'women', 'wsl', 'ladies', 'femminile', 'femenina', 'frauen',
  'u17', 'u18', 'u19', 'u20', 'u21', 'u23', 'youth', 'reserve', 'friendly', 'amateur',
  'premier league 2', 'efl trophy', 'next gen', 'academy',
  '2.', 'division 2', 'second division', 'b league', 'c league', 'segunda', 'serie b', 'ligue 2', 'eerste', 'semi-pro', 'university',
  'aus ', 'australia', 'azerbaijan', 'bangladesh', 'cambodia', 'egypt', 'ethiopia', 'ghana', 'ind-', 'india',
  'indonesia', 'israel', 'kenya', 'liberia', 'malaysia', 'myanmar', 'philippines', 'vietnam', 'saudi', 'mexico',
  'afc', 'caf', 'concacaf', 'conmebol', 'russian', 'austrian', 'ecuador', 'brazil', 'alg ', 'algeria',
]

const EXCLUDED_FOOTBALL_TEXT_RE =
  /\b(?:wsl|women|women's|womens|femminile|femenina|frauen|ladies|uswnt|u17|u18|u19|u20|u21|u23|premier\s+league\s+2|efl\s+trophy|next\s+gen|academy)\b/i

/**
 * Returns true when a football replay, highlight, or fixture belongs to WSL/women's
 * or academy/youth competitions excluded from the main European football feed.
 */
export function isExcludedFootballText(text: string): boolean {
  return EXCLUDED_FOOTBALL_TEXT_RE.test(text)
}

export function isMajorEuropeanLeagueName(league: string, competitionId?: string): boolean {
  if (competitionId && MAJOR_EUROPEAN_COMP_IDS.has(competitionId.trim())) {
    return true
  }
  const lower = league.trim().replace(/\s+/g, ' ').toLowerCase()
  if (!lower) return false
  if (EXCLUDED_COMP_TOKENS.some((bad) => lower.includes(bad)) || isExcludedFootballText(lower)) {
    return false
  }
  if (
    lower === 'premier league' ||
    lower === 'english premier league' ||
    lower === 'la liga' ||
    lower === 'spanish la liga' ||
    lower === 'bundesliga' ||
    lower === 'german bundesliga' ||
    lower === 'serie a' ||
    lower === 'italian serie a' ||
    lower === 'ligue 1' ||
    lower === 'french ligue 1' ||
    lower === 'fa cup' ||
    lower === 'english fa cup' ||
    lower === 'efl cup' ||
    lower === 'carabao cup' ||
    lower === 'efl' ||
    lower === 'community shield' ||
    lower === 'copa del rey' ||
    lower === 'coppa italia' ||
    lower === 'dfb-pokal' ||
    lower === 'dfb pokal' ||
    lower === 'coupe de france' ||
    lower === 'uefa nations league' ||
    lower === 'uefa super cup' ||
    lower === 'uefa euro' ||
    lower === 'european championship'
  ) {
    return true
  }
  return (
    lower.includes('champions league') ||
    lower.includes('europa league') ||
    lower.includes('conference league') ||
    lower.includes('uefa euro')
  )
}

export type HomepageFootballCard =
  | { kind: 'highlight'; item: MatchHighlightDTO }
  | { kind: 'replay'; item: MatchReplayDTO }

const MAX_HOME_SPORTS_AGE_MS = 48 * 3600 * 1000
const MAX_FUTURE_SKEW_MS = 6 * 3600 * 1000

/**
 * Returns true only for highlights/replays strictly younger than 48 hours (0 or 1 day old).
 * Rejects 2+ day old entries even when personalized.
 */
export function isFreshSportsHighlightOrReplay(
  item: { daysAgo?: number; publishedAt?: string; matchDate?: string },
  nowMs: number = Date.now(),
): boolean {
  if (item.publishedAt && item.publishedAt.trim()) {
    const ts = Date.parse(item.publishedAt.trim())
    if (Number.isFinite(ts)) {
      const ageMs = nowMs - ts
      return ageMs < MAX_HOME_SPORTS_AGE_MS && ageMs >= -MAX_FUTURE_SKEW_MS
    }
  }
  if (typeof item.daysAgo === 'number' && Number.isFinite(item.daysAgo)) {
    return item.daysAgo >= 0 && item.daysAgo < 2
  }
  if (item.matchDate && item.matchDate.trim()) {
    const raw = item.matchDate.trim()
    const ts = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}T00:00:00Z` : raw)
    if (Number.isFinite(ts)) {
      const ageMs = nowMs - ts
      return ageMs < MAX_HOME_SPORTS_AGE_MS && ageMs >= -MAX_FUTURE_SKEW_MS
    }
  }
  return false
}

/**
 * Combines eligible major European highlights and full-match replays into a single
 * homepage feed ordered freshest match day first (with replays leading equal-age buckets),
 * strictly excluding items 2+ days old (>= 48 hours).
 */
export function buildHomepageFootballFeed(
  highlights: MatchHighlightDTO[],
  replays: MatchReplayDTO[],
  maxHighlights = 6,
  maxReplays = 8,
  nowMs: number = Date.now(),
): HomepageFootballCard[] {
  const cleanHighlights = highlights
    .filter(
      (hl) =>
        isFreshSportsHighlightOrReplay(hl, nowMs) &&
        (isMajorEuropeanLeagueName(hl.league) || hl.isEpl || hl.isUcl) &&
        !isExcludedFootballText(`${hl.title} ${hl.league}`),
    )
    .slice(0, maxHighlights)
    .map((item): HomepageFootballCard => ({ kind: 'highlight', item }))

  const cleanReplays = replays
    .filter(
      (rp) =>
        isFreshSportsHighlightOrReplay(rp, nowMs) &&
        isMajorEuropeanLeagueName(rp.league) &&
        !isExcludedFootballText(`${rp.title} ${rp.league}`),
    )
    .slice(0, maxReplays)
    .map((item): HomepageFootballCard => ({ kind: 'replay', item }))

  return [...cleanReplays, ...cleanHighlights].sort((a, b) => {
    const dayA = typeof a.item.daysAgo === 'number' ? a.item.daysAgo : 99
    const dayB = typeof b.item.daysAgo === 'number' ? b.item.daysAgo : 99
    if (dayA !== dayB) return dayA - dayB
    if (a.kind !== b.kind) return a.kind === 'replay' ? -1 : 1
    return 0
  })
}

/**
 * Returns true only for Major European football fixtures that are currently live or kick off
 * within 15 minutes (plus a 15-minute grace window after kickoff in case a feed starts late).
 */
export function isFixtureLiveOrStartingSoon(fx: MatchFixtureDTO, nowMs: number = Date.now()): boolean {
  if (!isMajorEuropeanLeagueName(fx.competition ?? '', fx.competitionId)) return false
  if (fx.isLive) return true
  if (!fx.matchTime) return false
  const diffSec = fx.matchTime - Math.floor(nowMs / 1000)
  return diffSec >= -900 && diffSec <= 900
}

/**
 * Condenses verbose replay/highlight titles (stripping redundant suffix clutter)
 * so MatchPosterCard cards stay readable without text filling the poster box.
 */
export function formatCompactMatchTitle(rawTitle = ''): string {
  let s = (rawTitle || '').replace(/\s+/g, ' ').trim()
  if (!s) return ''
  s = s
    .replace(/\s*[-–|:]\s*(?:full\s+match\s+replay|extended\s+highlights?|match\s+highlights?|highlights?|full\s+match|replay).*$/i, '')
    .replace(/\b(?:extended\s+highlights?|full\s+match\s+replay|match\s+highlights?|highlights?|full\s+match)\b/gi, '')
    .replace(/\s*\|\s*[^|]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return s || rawTitle.trim()
}

export interface SportsStreamPartDTO {
  label: string
  streamType: 'direct_url' | 'hls' | 'iframe'
  url: string
}

export interface SportsStreamResolveResponseDTO {
  ok: boolean
  parts: SportsStreamPartDTO[]
  error?: string
}

export interface SeasonGroupDTO {
  seasonKey: string
  seasonNumber: number
  partNumber?: number
  label: string
  subtitle?: string
  showTitle?: string
  mediaItemId: string
  provider: string
  detailUrl?: string
  episodesCount: number
  minEp?: number
  maxEp?: number
  isCurrent: boolean
  sources?: MediaSourceDTO[]
}

export interface HiddenEpisodeKeyDTO {
  mediaItemId: string
  season: number
  episode: number
  target?: string
  reason?: string
}

export interface AnimeEpisodeDTO {
  season?: number
  seasonLabel?: string
  number: string
  numericNum: number
  title: string
  target: string
  timeAgo: string
}

export interface AnimeShowDetailsDTO {
  id: string
  provider: string
  detailUrl: string
  title: string
  desc: string
  genre: string
  rating: string
  year: string
  poster: string
  banner: string
  seasonsCount?: number
  totalEps: number
  episodes: AnimeEpisodeDTO[]
}

export interface ExternalSubtitleDTO {
  id: string
  label: string
  language: string
  url: string
  source?: string
}

export interface StreamResolutionDTO {
  streamType: 'video' | 'iframe' | 'hls'
  urls: string[]
  durationSec: number
}

export interface AdminChannelDTO {
  id: string
  name: string
  logoUrl: string
  category: string
  streamUrl: string
  isAlive: boolean
  adminDisabled: boolean
  healthStatus: 'online' | 'offline' | 'disabled' | 'degraded'
  failCount: number
  lastError: string
  latencyMs: number
  playlistFile: string
  lastCheckedAt: string
  lastPlayedOkAt: string
}

export interface AdminChannelSummary {
  total: number
  online: number
  offline: number
  disabled: number
}

export interface AdminMediaHealthDTO {
  id: string
  title: string
  category: string
  provider: string
  isActive: boolean
  adminDisabled: boolean
  healthStatus: 'online' | 'offline' | 'disabled' | 'degraded'
  failCount: number
  lastError: string
  activeSourceCount: number
  lastCheckedAt: string
}

export interface AdminEpisodeHealthDTO {
  id: string
  mediaItemId: string
  mediaTitle: string
  provider: string
  season: number
  episode: number
  episodeTitle: string
  target: string
  isHidden: boolean
  adminDisabled: boolean
  healthStatus: 'online' | 'offline' | 'disabled' | 'deleted'
  failCount: number
  lastError: string
  lastCheckedAt: string
  deletedAt?: string
}

export interface AdminNotificationDTO {
  id: string
  kind: string
  severity: 'info' | 'warning' | 'critical'
  title: string
  message: string
  mediaItemId?: string
  season?: number
  episode?: number
  isRead: boolean
  createdAt: string
}

export interface PlaybackHealthReportResponse {
  ok: boolean
  deactivated: boolean
  deleted: boolean
  episodeHidden?: boolean
  episodeDeleted?: boolean
  healthStatus: string
}

let inMemoryCsrfToken = ''

export function setInMemoryCsrfToken(token: string) {
  inMemoryCsrfToken = token.trim()
}

export function getCSRFCookie(): string {
  if (typeof document === 'undefined') return inMemoryCsrfToken
  const parts = document.cookie.split(';').map((s) => s.trim())
  for (const p of parts) {
    if (p.startsWith('streamos_csrf=')) {
      const val = decodeURIComponent(p.slice('streamos_csrf='.length))
      if (val) return val
    }
  }
  return inMemoryCsrfToken
}

async function refreshCsrfToken(): Promise<string> {
  try {
    const res = await fetch('/api/v1/auth/me', { credentials: 'include', cache: 'no-store' })
    if (!res.ok) return getCSRFCookie()
    const data = (await res.json()) as Partial<AuthMeResponse>
    if (typeof data.csrfToken === 'string' && data.csrfToken.trim() !== '') {
      setInMemoryCsrfToken(data.csrfToken)
    }
  } catch {
    // Ignore refresh error; original call error will surface
  }
  return getCSRFCookie()
}

export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const sendOnce = async (): Promise<{ res: Response; data: T & { ok?: boolean; error?: string } }> => {
    const headers = new Headers(init.headers)
    if (!headers.has('Content-Type') && init.body) {
      headers.set('Content-Type', 'application/json')
    }
    const method = (init.method ?? 'GET').toUpperCase()
    if (method !== 'GET' && method !== 'HEAD') {
      let csrf = getCSRFCookie()
      if (!csrf && path !== '/api/v1/auth/me') {
        csrf = await refreshCsrfToken()
      }
      if (csrf) headers.set('X-CSRF-Token', csrf)
    }

    const res = await fetch(path, {
      cache: 'no-store',
      ...init,
      headers,
      credentials: 'include',
    })
    const data = (await res.json()) as T & { ok?: boolean; error?: string }
    return { res, data }
  }

  let { res, data } = await sendOnce()
  const method = (init.method ?? 'GET').toUpperCase()
  if (res.status === 403 && data?.error === 'invalid_csrf_token' && method !== 'GET' && method !== 'HEAD') {
    await refreshCsrfToken()
    ;({ res, data } = await sendOnce())
  }
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`)
  }
  if (path === '/api/v1/auth/me') {
    const maybeCsrf = (data as Partial<AuthMeResponse>).csrfToken
    if (typeof maybeCsrf === 'string' && maybeCsrf.trim() !== '') {
      setInMemoryCsrfToken(maybeCsrf)
    }
  }
  return data
}

export const ApiClient = {
  getMe: () => apiFetch<AuthMeResponse>('/api/v1/auth/me'),
  requestOTP: (email: string) =>
    apiFetch<{ ok: boolean; message: string; devCode?: string }>('/api/v1/auth/otp/request', {
      method: 'POST',
      body: JSON.stringify({ email }),
    }),
  verifyOTP: (email: string, code: string, displayName?: string, inviteToken?: string) =>
    apiFetch<{ ok: boolean; user: AuthUser }>('/api/v1/auth/otp/verify', {
      method: 'POST',
      body: JSON.stringify({ email, code, displayName, inviteToken }),
    }),
  verifySupabase: (accessToken: string, inviteToken?: string) =>
    apiFetch<{ ok: boolean; user: AuthUser }>('/api/v1/auth/supabase', {
      method: 'POST',
      body: JSON.stringify({ accessToken, inviteToken }),
    }),
  listInvites: (all = false) =>
    apiFetch<{ ok: boolean; invites: UserInviteDTO[] }>(`/api/v1/invites${all ? '?all=1' : ''}`),
  createInvite: (email: string) =>
    apiFetch<{ ok: boolean; invite: UserInviteDTO }>('/api/v1/invites', {
      method: 'POST',
      body: JSON.stringify({ email }),
    }),
  deleteInvite: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/v1/invites/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  validateInvite: (token: string) =>
    apiFetch<InviteValidationResponse>(`/api/v1/invites/validate?token=${encodeURIComponent(token)}`),
  logout: () => apiFetch<{ ok: boolean }>('/api/v1/auth/logout', { method: 'POST' }),
  updateProfile: (displayName: string, traktUsername: string, username?: string) =>
    apiFetch<{ ok: boolean; user: AuthUser }>('/api/v1/profile', {
      method: 'PATCH',
      body: JSON.stringify(
        username !== undefined ? { displayName, traktUsername, username } : { displayName, traktUsername },
      ),
    }),

  getCatalog: () => apiFetch<{ ok: boolean; items: ApiMediaItem[] }>('/api/v1/catalog'),
  searchCatalog: (q: string) =>
    apiFetch<{ ok: boolean; items: ApiMediaItem[] }>(`/api/v1/catalog?q=${encodeURIComponent(q)}`),
  getCatalogItem: (id: string) =>
    apiFetch<{ ok: boolean; item: ApiMediaItem; relatedItems?: ApiMediaItem[]; nextEpisode?: TraktNextEpisodeDTO }>(
      `/api/v1/catalog/${encodeURIComponent(id)}`,
    ),
  getRecommendations: () =>
    apiFetch<{ ok: boolean; topGenres: string[]; items: ApiMediaItem[] }>('/api/v1/recommendations'),
  getContinueWatching: () =>
    apiFetch<{ ok: boolean; items: ContinueWatchingItem[] }>('/api/v1/history/continue'),
  recordProgress: (payload: {
    mediaItemId?: string
    channelId?: string
    season?: number
    episode?: number
    progressSeconds?: number
    durationSeconds?: number
    progressPct?: number
    action?: 'start' | 'pause' | 'stop'
  }) =>
    apiFetch<{ ok: boolean }>('/api/v1/history/progress', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteHistory: (mediaId: string) =>
    apiFetch<{ ok: boolean }>(`/api/v1/history/${encodeURIComponent(mediaId)}`, { method: 'DELETE' }),
  getLists: () =>
    apiFetch<{ ok: boolean; myList: string[]; favorites: string[]; items?: ApiMediaItem[] }>('/api/v1/lists'),
  toggleList: (mediaItemId: string, listType: 'mylist' | 'favorite' = 'mylist') =>
    apiFetch<{ ok: boolean; added: boolean; myList?: string[]; favorites?: string[] }>('/api/v1/lists/toggle', {
      method: 'POST',
      body: JSON.stringify({ mediaItemId, listType }),
    }),

  getLiveChannels: (category = '', limit = 120, offset = 0) =>
    apiFetch<{ ok: boolean; channels: LiveChannelDTO[] }>(
      `/api/v1/livetv/channels?category=${encodeURIComponent(category)}&limit=${limit}&offset=${offset}`,
    ),
  searchLiveChannels: (q: string, limit = 40) =>
    apiFetch<{ ok: boolean; channels: LiveChannelDTO[] }>(
      `/api/v1/livetv/channels?q=${encodeURIComponent(q)}&limit=${limit}&offset=0`,
    ),
  getLiveEPG: () => apiFetch<{ ok: boolean; rows: EpgRowDTO[] }>('/api/v1/livetv/epg'),
  getLivePopularUpcoming: () =>
    apiFetch<{ ok: boolean; items: LivePopularUpcomingItemDTO[] }>('/api/v1/livetv/popular-upcoming'),
  getLiveProgramMeta: (title: string, category = '') => {
    const qs = new URLSearchParams({ title })
    if (category.trim()) qs.set('category', category.trim())
    return apiFetch<LiveProgramMetaDTO>(`/api/v1/livetv/program-meta?${qs.toString()}`)
  },
  getLiveEPGBatch: (channelIds: string[]) =>
    apiFetch<{ ok: boolean; rows: EpgRowDTO[] }>(
      `/api/v1/livetv/epg?channelIds=${encodeURIComponent(channelIds.slice(0, 30).join(','))}`,
    ),
  getChannelEPG: (channelId: string) =>
    apiFetch<{ ok: boolean; row: EpgRowDTO }>(`/api/v1/livetv/epg?channelId=${encodeURIComponent(channelId)}`),

  getSportsReplays: (opts?: { league?: string; q?: string; limit?: number; refresh?: boolean }) => {
    const params = new URLSearchParams()
    if (opts?.league) params.set('league', opts.league)
    if (opts?.q) params.set('q', opts.q)
    if (opts?.limit && opts.limit > 0) params.set('limit', String(opts.limit))
    if (opts?.refresh) params.set('refresh', '1')
    const qs = params.toString()
    return apiFetch<SportsReplaysResponseDTO>(`/api/v1/sports/replays${qs ? `?${qs}` : ''}`)
  },

  getSportsPreferences: () =>
    apiFetch<SportsPreferencesResponseDTO>('/api/v1/sports/preferences'),

  toggleFavoriteTeam: (teamName: string, teamLogo?: string) =>
    apiFetch<{ ok: boolean; added: boolean; teamKey: string; favoriteTeams: FavoriteTeamDTO[] }>(
      '/api/v1/sports/favorite-teams/toggle',
      {
        method: 'POST',
        body: JSON.stringify({ teamName, teamLogo }),
      },
    ),

  toggleMatchReminder: (payload: {
    fixtureId: string
    matchTitle: string
    competition?: string
    homeTeam?: string
    awayTeam?: string
    channelId?: string
    channelName?: string
    kickoffIso: string
    emailEnabled?: boolean
  }) =>
    apiFetch<{ ok: boolean; added: boolean; reminders: MatchReminderDTO[] }>(
      '/api/v1/sports/reminders/toggle',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  resolveSportsReplayStream: (url: string) =>
    apiFetch<SportsStreamResolveResponseDTO>(`/api/v1/sports/replays/stream?url=${encodeURIComponent(url)}`),

  resolveSportsHighlightStream: (videoId: string) =>
    apiFetch<SportsStreamResolveResponseDTO>(
      `/api/v1/sports/highlights/stream?videoId=${encodeURIComponent(videoId)}`,
    ),

  getAnimeDetails: (provider: string, url: string) =>
    apiFetch<{ ok: boolean; details: AnimeShowDetailsDTO }>(
      `/api/v1/anime/details?provider=${encodeURIComponent(provider)}&url=${encodeURIComponent(url)}`,
    ),
  resolveAnimeStream: (
    provider: string,
    target: string,
    referer: string,
    meta?: { mediaId?: string; showTitle?: string; season?: number; episode?: number; episodeTitle?: string },
  ) => {
    const params = new URLSearchParams({ provider, target, referer })
    if (meta?.mediaId) params.set('mediaId', meta.mediaId)
    if (meta?.showTitle) params.set('showTitle', meta.showTitle)
    if (meta?.season && meta.season > 0) params.set('season', String(meta.season))
    if (meta?.episode && meta.episode > 0) params.set('episode', String(meta.episode))
    if (meta?.episodeTitle) params.set('episodeTitle', meta.episodeTitle)
    return apiFetch<{ ok: boolean; stream: StreamResolutionDTO }>(`/api/v1/anime/stream?${params.toString()}`)
  },

  getFreeStreamSources: (opts: {
    mediaId?: string
    tmdbId?: number
    title?: string
    format?: string
    season?: number
    episode?: number
    year?: number
  }) => {
    const params = new URLSearchParams()
    if (opts.mediaId) params.set('mediaId', opts.mediaId)
    if (opts.tmdbId && opts.tmdbId > 0) params.set('tmdbId', String(opts.tmdbId))
    if (opts.title) params.set('title', opts.title)
    if (opts.format) params.set('format', opts.format)
    if (opts.season && opts.season > 0) params.set('season', String(opts.season))
    if (opts.episode && opts.episode > 0) params.set('episode', String(opts.episode))
    if (opts.year && opts.year > 0) params.set('year', String(opts.year))
    return apiFetch<{
      ok: boolean
      tmdbId: number
      format: string
      season: number
      episode: number
      sources: MediaSourceDTO[]
    }>(`/api/v1/free-streams/sources?${params.toString()}`)
  },

  getFreeStreamSeason: (opts: {
    mediaId?: string
    tmdbId?: number
    title?: string
    season: number
  }) => {
    const params = new URLSearchParams({ season: String(Math.max(1, opts.season)) })
    if (opts.mediaId) params.set('mediaId', opts.mediaId)
    if (opts.tmdbId && opts.tmdbId > 0) params.set('tmdbId', String(opts.tmdbId))
    if (opts.title) params.set('title', opts.title)
    return apiFetch<{
      ok: boolean
      tmdbId: number
      season: number
      episodes: Array<{
        season: number
        ep: number
        title: string
        description?: string
        duration: string
        stillUrl?: string
        airDate?: string
        comingSoon?: boolean
        sources: MediaSourceDTO[]
      }>
    }>(`/api/v1/free-streams/season?${params.toString()}`)
  },

  searchFreeStreams: (q: string, format?: string, page = 1) => {
    const params = new URLSearchParams({ q, page: String(Math.max(1, page)) })
    if (format) params.set('format', format)
    return apiFetch<{
      ok: boolean
      items: ApiMediaItem[]
      page?: number
      totalPages?: number
      totalResults?: number
      hasMore?: boolean
    }>(`/api/v1/free-streams/search?${params.toString()}`)
  },

  discoverFreeStreams: (opts: { format: 'movie' | 'series'; preset: string; page?: number }) => {
    const params = new URLSearchParams({
      format: opts.format,
      preset: opts.preset,
      page: String(Math.max(1, opts.page ?? 1)),
    })
    return apiFetch<{
      ok: boolean
      items: ApiMediaItem[]
      page?: number
      totalPages?: number
      totalResults?: number
      hasMore?: boolean
    }>(`/api/v1/free-streams/discover?${params.toString()}`)
  },

  // Master Admin API
  adminListUsers: () => apiFetch<{ ok: boolean; users: AuthUser[] }>('/api/v1/admin/users'),
  adminUpdateUser: (id: string, status?: string, role?: string) =>
    apiFetch<{ ok: boolean }>(`/api/v1/admin/users/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ status, role }),
    }),
  adminDeleteUser: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/v1/admin/users/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  adminUpsertMedia: (payload: {
    id?: string
    title: string
    type: string
    category: string
    format: string
    origin: string
    genres: string[]
    year: number
    poster?: string
    desc?: string
  }) =>
    apiFetch<{ ok: boolean; id: string }>('/api/v1/admin/media', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  adminAddSource: (payload: {
    mediaItemId: string
    season?: number
    episode?: number
    sourceType: 'iframe' | 'direct_url' | 'hls' | 'video'
    url: string
    label?: string
    quality?: string
  }) =>
    apiFetch<{ ok: boolean; id: string }>('/api/v1/admin/sources', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  adminDeleteSource: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/v1/admin/sources/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  adminSyncTrending: () =>
    apiFetch<{ ok: boolean; report: { providers: Record<string, number>; matchedCount: number } }>(
      '/api/v1/admin/sync/trending',
      { method: 'POST' },
    ),
  adminSyncAnime: () =>
    apiFetch<{
      ok: boolean
      syncedCount: number
      result?: {
        totalSynced: number
        ahCount: number
        ldCount: number
        newEpisodesDetected: number
        sourcesUpdated: number
      }
    }>('/api/v1/admin/sync/anime', { method: 'POST' }),
  adminSyncIPTV: () =>
    apiFetch<{ ok: boolean; validation: { verified: number }; loaded: { channelsTotal: number } }>(
      '/api/v1/admin/sync/iptv',
      { method: 'POST' },
    ),
  adminSyncEPG: () =>
    apiFetch<{ ok: boolean; report: { feedsFetched: number; matchedChannels: number; programsStored: number } }>(
      '/api/v1/admin/sync/epg',
      { method: 'POST' },
    ),

  // Live Playback Health Detector & Admin Trackers
  reportPlaybackHealth: (payload: {
    kind: 'channel' | 'media'
    id: string
    streamUrl?: string
    status: 'ok' | 'failed'
    reason?: string
    season?: number
    episode?: number
    episodeTitle?: string
    target?: string
  }) =>
    apiFetch<PlaybackHealthReportResponse>('/api/v1/health/playback', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  adminListChannels: () =>
    apiFetch<{ ok: boolean; channels: AdminChannelDTO[]; summary: AdminChannelSummary }>('/api/v1/admin/channels'),
  adminUpdateChannel: (id: string, active: boolean) =>
    apiFetch<{ ok: boolean }>(`/api/v1/admin/channels/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ active }),
    }),
  adminProbeChannel: (id: string) =>
    apiFetch<{ ok: boolean; probe: { ok: boolean; latencyMs: number; reason?: string }; status: string }>(
      `/api/v1/admin/channels/${encodeURIComponent(id)}/probe`,
      { method: 'POST' },
    ),
  adminDeleteChannel: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/v1/admin/channels/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  adminVerifyAllChannels: () =>
    apiFetch<{ ok: boolean; summary: { total: number; online: number; offline: number; deleted: number } }>(
      '/api/v1/admin/channels/verify-all',
      { method: 'POST' },
    ),
  adminPurgeOfflineChannels: () =>
    apiFetch<{ ok: boolean; deletedCount: number }>('/api/v1/admin/channels/purge-offline', { method: 'POST' }),

  adminListMediaHealth: () =>
    apiFetch<{ ok: boolean; items: AdminMediaHealthDTO[] }>('/api/v1/admin/media/health'),
  adminUpdateMediaHealth: (id: string, active: boolean) =>
    apiFetch<{ ok: boolean }>(`/api/v1/admin/media/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ active }),
    }),
  adminDeleteMedia: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/v1/admin/media/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  adminPurgeOfflineMedia: () =>
    apiFetch<{ ok: boolean; deletedCount: number }>('/api/v1/admin/media/purge-offline', { method: 'POST' }),

  adminListEpisodeHealth: () =>
    apiFetch<{ ok: boolean; episodes: AdminEpisodeHealthDTO[] }>('/api/v1/admin/episodes/health'),
  adminUpdateEpisodeHealth: (id: string, active: boolean) =>
    apiFetch<{ ok: boolean }>(`/api/v1/admin/episodes/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ active }),
    }),
  adminDeleteEpisodeHealth: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/v1/admin/episodes/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  adminVerifyEpisodes: () =>
    apiFetch<{ ok: boolean; summary: { total: number; online: number; hidden: number; deleted: number } }>(
      '/api/v1/admin/episodes/verify',
      { method: 'POST' },
    ),
  adminPurgeOfflineEpisodes: () =>
    apiFetch<{ ok: boolean; deletedCount: number }>('/api/v1/admin/episodes/purge-offline', { method: 'POST' }),

  adminListNotifications: () =>
    apiFetch<{ ok: boolean; unreadCount: number; notifications: AdminNotificationDTO[] }>('/api/v1/admin/notifications'),
  adminMarkNotificationsRead: (payload?: { id?: string; all?: boolean }) =>
    apiFetch<{ ok: boolean }>('/api/v1/admin/notifications/read', {
      method: 'POST',
      body: JSON.stringify(payload ?? { all: true }),
    }),

  // Optional Trakt Integration (Admin Credentials & User Device OAuth / Sync)
  adminGetTraktSettings: () => apiFetch<TraktAdminSettings>('/api/v1/admin/settings/trakt'),
  adminSaveTraktSettings: (payload: {
    clientId?: string
    clientSecret?: string
    curatedList?: string
    clear?: boolean
    testConnection?: boolean
  }) =>
    apiFetch<TraktAdminSettings>('/api/v1/admin/settings/trakt', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  getShowProgress: (mediaId: string) =>
    apiFetch<ShowProgressResponse>(`/api/v1/history/show/${encodeURIComponent(mediaId)}`),
  setEpisodeWatched: (mediaItemId: string, season: number, episode: number, watched: boolean) =>
    apiFetch<{ ok: boolean; watched: boolean }>('/api/v1/history/episode-watched', {
      method: 'POST',
      body: JSON.stringify({ mediaItemId, season, episode, watched }),
    }),
  getRating: (mediaId: string) =>
    apiFetch<{ ok: boolean; rating: number }>(`/api/v1/ratings/${encodeURIComponent(mediaId)}`),
  setRating: (mediaItemId: string, rating: number) =>
    apiFetch<{ ok: boolean; rating: number }>('/api/v1/ratings', {
      method: 'POST',
      body: JSON.stringify({ mediaItemId, rating }),
    }),
  dismissRecommendation: (mediaItemId: string) =>
    apiFetch<{ ok: boolean }>('/api/v1/recommendations/dismiss', {
      method: 'POST',
      body: JSON.stringify({ mediaItemId }),
    }),
  traktGetCustomLists: () =>
    apiFetch<{ ok: boolean; lists: TraktCustomListDTO[] }>('/api/v1/trakt/lists'),
  getCuratedCatalog: () =>
    apiFetch<CuratedCatalogResponse>('/api/v1/catalog/curated'),
  getTraktTrending: () =>
    apiFetch<{ ok: boolean; items: ApiMediaItem[] }>('/api/v1/trakt/trending'),
  traktStartOAuth: (redirectUri: string) =>
    apiFetch<{ ok: boolean; authorizeUrl: string }>('/api/v1/trakt/oauth/start', {
      method: 'POST',
      body: JSON.stringify({ redirectUri }),
    }),
  traktExchangeOAuth: (code: string, state: string) =>
    apiFetch<{ ok: boolean; status: string; traktUsername?: string }>('/api/v1/trakt/oauth/exchange', {
      method: 'POST',
      body: JSON.stringify({ code, state }),
    }),
  traktStartDeviceAuth: () =>
    apiFetch<TraktDeviceCodeResponse>('/api/v1/trakt/device/code', { method: 'POST' }),
  traktPollDeviceAuth: (deviceCode: string) =>
    apiFetch<TraktPollResponse>('/api/v1/trakt/device/poll', {
      method: 'POST',
      body: JSON.stringify({ deviceCode }),
    }),
  traktDisconnect: () => apiFetch<{ ok: boolean }>('/api/v1/trakt/disconnect', { method: 'POST' }),
  traktSyncNow: () => apiFetch<TraktSyncResponse>('/api/v1/trakt/sync', { method: 'POST' }),
  traktGetProfile: () => apiFetch<TraktProfileResponse>('/api/v1/trakt/profile'),
  traktScrobble: (payload: {
    action: 'start' | 'pause' | 'stop'
    mediaItemId: string
    season?: number
    episode?: number
    progressPct: number
  }) =>
    apiFetch<{ ok: boolean }>('/api/v1/trakt/scrobble', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getAnimeSkipTimes: (opts: { mediaId?: string; title?: string; format?: string; origin?: string; season?: number; episode: number }) => {
    const params = new URLSearchParams({ episode: String(Math.max(1, opts.episode)) })
    if (opts.mediaId) params.set('mediaId', opts.mediaId)
    if (opts.title) params.set('title', opts.title)
    if (opts.format) params.set('format', opts.format)
    if (opts.origin) params.set('origin', opts.origin)
    if (opts.season && opts.season > 0) params.set('season', String(opts.season))
    return apiFetch<{ ok: boolean; malId: number; tmdbId?: number; intervals: SkipIntervalDTO[] }>(
      `/api/v1/anime/skip-times?${params.toString()}`,
    )
  },
  getEpisodeMetadata: (opts: { mediaId?: string; title?: string; format?: string; origin?: string; season?: number; episode: number }) => {
    const params = new URLSearchParams({ episode: String(Math.max(1, opts.episode)) })
    if (opts.mediaId) params.set('mediaId', opts.mediaId)
    if (opts.title) params.set('title', opts.title)
    if (opts.format) params.set('format', opts.format)
    if (opts.origin) params.set('origin', opts.origin)
    if (opts.season && opts.season > 0) params.set('season', String(opts.season))
    return apiFetch<{
      ok: boolean
      episode?: {
        episodeTitle?: string
        episodeOverview?: string
        showOverview?: string
        stillUrl?: string
        airDate?: string
        nextSeason?: number
        nextEpisode?: number
        nextTitle?: string
      }
    }>(`/api/v1/media/episode-info?${params.toString()}`)
  },
  getUserIPTVSources: () =>
    apiFetch<{ ok: boolean; sources: UserIPTVSourceDTO[] }>('/api/v1/user/iptv/sources'),
  addUserIPTVSource: (payload: {
    label: string
    sourceKind: 'm3u' | 'xtream' | 'viu'
    m3uUrl?: string
    xtreamHost?: string
    xtreamUsername?: string
    xtreamPassword?: string
  }) =>
    apiFetch<{
      ok: boolean
      source: UserIPTVSourceDTO
      liveCount: number
      vodCount: number
      sharedPasswordPropagated?: boolean
    }>('/api/v1/user/iptv/sources', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateUserViuPassword: (id: string, password: string) =>
    apiFetch<{ ok: boolean; updatedAccountsCount: number; source: UserIPTVSourceDTO }>(
      `/api/v1/user/iptv/sources/${encodeURIComponent(id)}/password`,
      {
        method: 'PATCH',
        body: JSON.stringify({ password }),
      },
    ),
  deleteUserIPTVSource: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/v1/user/iptv/sources/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  getUserIPTVPlaylist: () =>
    apiFetch<{
      ok: boolean
      live: PrivateIPTVItemDTO[]
      vod: PrivateIPTVItemDTO[]
      epgRows?: EpgRowDTO[]
      sourceStatuses?: UserIPTVSourceHealthDTO[]
    }>('/api/v1/user/iptv/playlist'),
  getUserIPTVEPG: (channelIds?: string[]) => {
    const qs =
      channelIds && channelIds.length > 0
        ? `?channelIds=${encodeURIComponent(channelIds.slice(0, 30).join(','))}`
        : ''
    return apiFetch<{
      ok: boolean
      live: PrivateIPTVItemDTO[]
      epgRows?: EpgRowDTO[]
      sourceStatuses?: UserIPTVSourceHealthDTO[]
    }>(`/api/v1/user/iptv/epg${qs}`)
  },
  searchUserIPTV: (q: string, scope: 'all' | 'live' | 'vod' = 'all', format?: string) => {
    const params = new URLSearchParams({ q, scope })
    if (format) params.set('format', format)
    return apiFetch<{ ok: boolean; live: PrivateIPTVItemDTO[]; vod: PrivateIPTVItemDTO[] }>(
      `/api/v1/user/iptv/search?${params.toString()}`,
    )
  },
  resolveUserIPTVTitles: (items: Array<{ id: string; title: string; format?: string }>) =>
    apiFetch<{ ok: boolean; resolved: Record<string, PrivateIPTVItemDTO>; unmatchedIds?: string[] }>(
      '/api/v1/user/iptv/resolve-titles',
      {
        method: 'POST',
        body: JSON.stringify({ items }),
      },
    ),
  resolveViuPlay: (playPath: string) => {
    const sep = playPath.includes('?') ? '&' : '?'
    return apiFetch<{
      ok: boolean
      streamUrl: string
      fallbackUrl?: string
      sourceType: 'hls' | 'direct_url'
      subtitles?: ExternalSubtitleDTO[]
    }>(`${playPath}${sep}format=json`)
  },
  getSubtitles: (opts: {
    mediaId?: string
    tmdbId?: number
    title?: string
    format?: string
    season?: number
    episode?: number
    year?: number
  }) => {
    const params = new URLSearchParams()
    if (opts.mediaId) params.set('mediaId', opts.mediaId)
    if (opts.tmdbId && opts.tmdbId > 0) params.set('tmdbId', String(opts.tmdbId))
    if (opts.title) params.set('title', opts.title)
    if (opts.format) params.set('format', opts.format)
    if (opts.season && opts.season > 0) params.set('season', String(opts.season))
    if (opts.episode && opts.episode > 0) params.set('episode', String(opts.episode))
    if (opts.year && opts.year > 0) params.set('year', String(opts.year))
    return apiFetch<{ ok: boolean; tmdbId: number; subtitles: ExternalSubtitleDTO[] }>(
      `/api/v1/subtitles?${params.toString()}`,
    )
  },
  startABRStream: (url: string, referer?: string, mode: 'compat' = 'compat') =>
    apiFetch<{ ok: boolean; fallback?: boolean; sessionId?: string; masterUrl?: string }>('/api/v1/stream/abr/start', {
      method: 'POST',
      body: JSON.stringify({ url, referer, mode }),
    }),
  getUserPreferences: () =>
    apiFetch<{
      ok: boolean
      preferences: {
        onboardingCompleted: boolean
        onboardingSkipped: boolean
        enabledPages: Array<'movies' | 'series' | 'anime' | 'channels' | 'sports'>
        preferredGenres: string[]
        likedTitleIds: string[]
        preferredSports: string[]
        preferredLeagues: string[]
        favoriteTeams: string[]
        pinnedChannelIds: string[]
        showAnimeOnHome: boolean
        region?: string
        includeLocalContent?: boolean
      }
    }>('/api/v1/user/preferences'),
  saveUserPreferences: (prefs: {
    onboardingCompleted: boolean
    onboardingSkipped: boolean
    enabledPages: Array<'movies' | 'series' | 'anime' | 'channels' | 'sports'>
    preferredGenres: string[]
    likedTitleIds: string[]
    preferredSports: string[]
    preferredLeagues: string[]
    favoriteTeams: string[]
    pinnedChannelIds: string[]
    showAnimeOnHome: boolean
    region?: string
    includeLocalContent?: boolean
  }) =>
    apiFetch<{
      ok: boolean
      preferences: {
        onboardingCompleted: boolean
        onboardingSkipped: boolean
        enabledPages: Array<'movies' | 'series' | 'anime' | 'channels' | 'sports'>
        preferredGenres: string[]
        likedTitleIds: string[]
        preferredSports: string[]
        preferredLeagues: string[]
        favoriteTeams: string[]
        pinnedChannelIds: string[]
        showAnimeOnHome: boolean
        region?: string
        includeLocalContent?: boolean
      }
    }>('/api/v1/user/preferences', {
      method: 'PUT',
      body: JSON.stringify(prefs),
    }),
}
