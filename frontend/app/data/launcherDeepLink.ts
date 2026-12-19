import type {
  LiveChannelDTO,
  MatchFixtureDTO,
  MatchHighlightDTO,
  MatchReplayDTO,
} from './apiClient.ts'

export interface PendingLauncherDeepLink {
  nav: 'livetv' | 'sports'
  channelId?: string
  channelName?: string
  fixtureId?: string
  replayId?: string
  highlightId?: string
  title?: string
}

export function parsePendingLauncherDeepLink(pathname: string, search: string): PendingLauncherDeepLink | null {
  if (!search) return null
  const params = new URLSearchParams(search)
  if (params.get('autoplay') !== '1') return null

  const channelId = params.get('channelId')?.trim() || undefined
  const channelName = params.get('channelName')?.trim() || undefined
  const fixtureId = params.get('fixtureId')?.trim() || undefined
  const replayId = params.get('replayId')?.trim() || undefined
  const highlightId = params.get('highlightId')?.trim() || undefined
  const title = params.get('title')?.trim() || undefined

  const p = pathname.toLowerCase()
  if ((p.startsWith('/live-tv') || params.get('nav') === 'livetv') && (channelId || channelName)) {
    return { nav: 'livetv', channelId, channelName, title }
  }
  if ((p.startsWith('/sports') || params.get('nav') === 'sports') && (fixtureId || replayId || highlightId || title)) {
    return { nav: 'sports', fixtureId, replayId, highlightId, title }
  }
  return null
}

function normalizeMatchText(s?: string): string {
  return (s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
}

export function findDeepLinkChannel(
  target: PendingLauncherDeepLink,
  channels: LiveChannelDTO[],
): LiveChannelDTO | undefined {
  if (channels.length === 0) return undefined
  if (target.channelId) {
    const exact = channels.find((c) => c.id === target.channelId)
    if (exact) return exact
  }
  const wantName = normalizeMatchText(target.channelName)
  if (!wantName) return undefined
  return (
    channels.find((c) => normalizeMatchText(c.name) === wantName) ??
    channels.find((c) => {
      const n = normalizeMatchText(c.name)
      return n.length > 2 && (n.includes(wantName) || wantName.includes(n))
    })
  )
}

export function findDeepLinkFixture(
  target: PendingLauncherDeepLink,
  fixtures: MatchFixtureDTO[],
): MatchFixtureDTO | undefined {
  if (fixtures.length === 0) return undefined
  if (target.fixtureId) {
    const exact = fixtures.find((f) => f.id === target.fixtureId)
    if (exact) return exact
  }
  const wantTitle = normalizeMatchText(target.title)
  if (!wantTitle) return undefined
  return fixtures.find((f) => normalizeMatchText(f.title) === wantTitle)
}

export function findDeepLinkReplay(
  target: PendingLauncherDeepLink,
  replays: MatchReplayDTO[],
): MatchReplayDTO | undefined {
  if (replays.length === 0) return undefined
  if (target.replayId) {
    const exact = replays.find((r) => r.id === target.replayId)
    if (exact) return exact
  }
  const wantTitle = normalizeMatchText(target.title)
  if (!wantTitle) return undefined
  return replays.find((r) => normalizeMatchText(r.title) === wantTitle)
}

export function findDeepLinkHighlight(
  target: PendingLauncherDeepLink,
  highlights: MatchHighlightDTO[],
): MatchHighlightDTO | undefined {
  if (highlights.length === 0) return undefined
  if (target.highlightId) {
    const exact = highlights.find((h) => h.id === target.highlightId)
    if (exact) return exact
  }
  const wantTitle = normalizeMatchText(target.title)
  if (!wantTitle) return undefined
  return highlights.find((h) => normalizeMatchText(h.title) === wantTitle)
}
