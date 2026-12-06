import { useState } from 'hono/jsx'
import type { LiveChannelDTO } from '../../data/apiClient'
import type { SportGame } from '../../data/catalog'
import type { TasteProfile } from '../../data/personalization'
import type { PlayerLaunchPayload } from './LiveTvView'

interface SportsViewProps {
  liveChannels?: LiveChannelDTO[]
  liveAndUpcoming: SportGame[]
  replays: SportGame[]
  profile: TasteProfile
  onPlay: (payload: PlayerLaunchPayload) => void
  onHoverAmbient: (color: string) => void
}

export default function SportsView({
  liveChannels,
  profile,
  onPlay,
  onHoverAmbient,
}: SportsViewProps) {
  const [networkFilter, setNetworkFilter] = useState<'all' | 'espn' | 'football' | 'racing' | 'hd'>('all')

  const liveSportsChannels = (liveChannels ?? []).filter(
    (ch) => (ch.category ?? '').toLowerCase() === 'sports' && Boolean(ch.streamUrl),
  )

  const hasLiveFeeds = liveSportsChannels.length > 0

  const filteredLiveChannels = liveSportsChannels.filter((ch) => {
    const n = ch.name.toLowerCase()
    if (networkFilter === 'espn') return n.includes('espn') || n.includes('fox') || n.includes('cbs') || n.includes('nbc')
    if (networkFilter === 'football') return n.includes('bein') || n.includes('football') || n.includes('soccer') || n.includes('fifa') || n.includes('premier')
    if (networkFilter === 'racing') return n.includes('racing') || n.includes('f1') || n.includes('fight') || n.includes('ufc') || n.includes('mma') || n.includes('motor')
    if (networkFilter === 'hd') return n.includes('1080') || n.includes('hd')
    return true
  })

  const featuredChannel = liveSportsChannels[0]

  const launchChannel = (ch: LiveChannelDTO) => {
    onPlay({
      title: ch.name,
      subtitle: ch.nowPlaying || 'Live Sports Broadcast',
      backdrop: ch.nowIcon || ch.logoUrl || '',
      progress: ch.nowProgressPct ?? 100,
      timeText: 'LIVE',
      channelId: ch.id,
      league: ch.category || 'Sports',
      streamUrl: ch.streamUrl,
      sourceType: ch.sourceType ?? 'hls',
    })
  }

  return (
    <div class="page-stack">
      {/* Matchday Featured Banner */}
      {hasLiveFeeds && featuredChannel ? (
        <section
          class="sports-hero-banner sport-pl"
          onMouseEnter={() => onHoverAmbient('rgba(16, 135, 92, 0.32)')}
          onMouseLeave={() => onHoverAmbient('')}
        >
          <div class="sports-hero-inner">
            <div class="hero-badge-row">
              <span class="sport-status-pill live">● LIVE NOW • VERIFIED STREAM</span>
              <span class="badge-genre">SPORTS NETWORKS ({liveSportsChannels.length} LIVE)</span>
            </div>
            <h1 class="sports-hero-title">{featuredChannel.name}</h1>
            <p class="sports-hero-sub">{featuredChannel.nowPlaying || 'Live Sports Broadcast'}</p>
            <div class="hero-actions">
              <button type="button" class="btn-primary" onClick={() => launchChannel(featuredChannel)}>
                <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <polygon points="5 3 19 12 5 21 5 3" />
                </svg>
                WATCH LIVE
              </button>
            </div>
          </div>
        </section>
      ) : (
        <section class="sports-hero-banner sport-pl">
          <div class="sports-hero-inner">
            <div class="hero-badge-row">
              <span class="sport-status-pill">LIVE SPORTS</span>
            </div>
            <h1 class="sports-hero-title">Live Sports Networks</h1>
            <p class="sports-hero-sub">Waiting for verified online Sports IPTV feeds.</p>
          </div>
        </section>
      )}

      {/* Live Sports Channels Grid */}
      <section class="content-section">
        <div class="section-header">
          <div>
            <div class="eyebrow-tag">
              {profile.topLeagues.length > 0
                ? `PERSONALIZED FOR ${profile.topLeagues.slice(0, 2).join(' & ').toUpperCase()}`
                : 'VERIFIED LIVE SPORTS STREAMS'}
            </div>
            <h2 class="section-title">Live Sports Networks ({filteredLiveChannels.length})</h2>
          </div>
          {hasLiveFeeds && (
            <div class="filter-pill">
              {(
                [
                  ['all', 'All'],
                  ['espn', 'ESPN & Fox'],
                  ['football', 'beIN & Football'],
                  ['racing', 'Racing & Fight'],
                  ['hd', '1080p / HD'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  class={`filter-btn${networkFilter === key ? ' active' : ''}`}
                  onClick={() => setNetworkFilter(key)}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
        </div>

        <div class="sports-priority-grid">
          {filteredLiveChannels.length === 0 ? (
            <div class="admin-user-sub">No verified online Sports channels match this filter right now.</div>
          ) : (
            filteredLiveChannels.map((ch, idx) => (
              <button
                key={ch.id}
                type="button"
                class={`sport-card wide-sport-card interactive-card ${['sport-pl', 'sport-cl', 'sport-f1', 'sport-nba'][idx % 4]}`}
                onMouseEnter={() => onHoverAmbient('rgba(16, 135, 92, 0.3)')}
                onMouseLeave={() => onHoverAmbient('')}
                onFocus={() => onHoverAmbient('rgba(16, 135, 92, 0.3)')}
                onClick={() => launchChannel(ch)}
              >
                <div class="sport-card-top-row">
                  <span class="sport-status-pill live">● LIVE</span>
                  <span class="sport-score-chip">CH {ch.number ?? 101 + idx}</span>
                </div>
                <div class="sport-title">{ch.name}</div>
                <div class="sport-sub">{ch.nowPlaying || 'Live Sports Broadcast'}</div>
                {ch.nextUp && <div class="sport-channel-foot">Next: {ch.nextUp}</div>}
              </button>
            ))
          )}
        </div>
      </section>
    </div>
  )
}
