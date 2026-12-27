import { useEffect, useState } from 'hono/jsx'
import { fallbackToOriginalImageOnError, hideIfFallbackImage, sanitizeImageUrl, upgradeHeroImageUrl } from '../../data/imageUrl'
import { resolveProgramArtworkCached, shouldResolveProgramArtwork } from '../../data/showArtCache'

interface MatchPosterCardProps {
  title: string
  subtitle: string
  statusText: string
  statusTone?: 'live' | 'upcoming' | 'ended'
  rightBadge?: string
  footerText?: string
  coverUrl?: string
  fallbackCoverUrl?: string
  homeLogo?: string
  awayLogo?: string
  competitionLogo?: string
  channelLogo?: string
  channelName?: string
  programCategory?: string
  isChannelCard?: boolean
  variantClass?: string
  wide?: boolean
  onClick: () => void
  onHover?: () => void
  onLeave?: () => void
}

function sameAssetUrl(a?: string, b?: string): boolean {
  if (!a || !b) return false
  const na = a.trim().split('#')[0].split('?')[0].toLowerCase()
  const nb = b.trim().split('#')[0].split('?')[0].toLowerCase()
  return Boolean(na && nb && na === nb)
}

export default function MatchPosterCard({
  title,
  subtitle,
  statusText,
  statusTone = 'ended',
  rightBadge,
  footerText,
  coverUrl,
  homeLogo,
  awayLogo,
  competitionLogo,
  channelLogo,
  programCategory = '',
  variantClass = 'sport-pl',
  wide = true,
  fallbackCoverUrl = '/static/football-poster.jpg',
  onClick,
  onHover,
  onLeave,
}: MatchPosterCardProps) {
  const hasCrests = Boolean(homeLogo || awayLogo)
  const effectiveLogo = channelLogo || competitionLogo
  const coverIsStationLogo = Boolean(coverUrl && effectiveLogo && sameAssetUrl(coverUrl, effectiveLogo))
  const usableInitialCover = coverUrl && !coverIsStationLogo ? coverUrl : ''
  const [resolvedShowCover, setResolvedShowCover] = useState<string>('')

  const needsArtworkLookup = shouldResolveProgramArtwork({
    title,
    coverUrl: usableInitialCover,
    channelLogo: effectiveLogo,
    hasTeamCrests: hasCrests,
  })

  useEffect(() => {
    setResolvedShowCover('')
    if (!needsArtworkLookup) return
    let cancelled = false
    void resolveProgramArtworkCached(title, programCategory).then((art) => {
      if (cancelled || !art) return
      const nextUrl = art.backdropUrl || art.posterUrl || ''
      if (nextUrl) setResolvedShowCover(nextUrl)
    })
    return () => {
      cancelled = true
    }
  }, [title, programCategory, needsArtworkLookup])

  const primaryCover = resolvedShowCover || usableInitialCover
  const rawDisplayCover = primaryCover || (fallbackCoverUrl && !sameAssetUrl(fallbackCoverUrl, effectiveLogo) ? fallbackCoverUrl : '')
  const resolvedCover = rawDisplayCover
    ? (wide || resolvedShowCover ? upgradeHeroImageUrl(rawDisplayCover) : sanitizeImageUrl(rawDisplayCover))
    : ''
  const showChannelLiveBadge = Boolean(channelLogo)

  return (
    <button
      type="button"
      tabIndex={0}
      class={`sport-card ${wide ? 'wide-sport-card ' : ''}match-poster-card interactive-card ${variantClass}${resolvedCover ? '' : ' match-poster-fallback-bg'}`}
      onMouseEnter={onHover}
      onMouseLeave={onLeave}
      onFocus={onHover}
      onClick={onClick}
    >
      {resolvedCover && (
        <img
          src={resolvedCover}
          alt=""
          class="match-poster-bg"
          loading="lazy"
          decoding="async"
          onLoad={(e: Event) => hideIfFallbackImage(e.currentTarget as HTMLImageElement)}
          onError={(e: Event) => {
            const img = e.currentTarget as HTMLImageElement
            if (primaryCover && !img.dataset.hdFallback) {
              fallbackToOriginalImageOnError(img, primaryCover)
              return
            }
            if (fallbackCoverUrl && !img.src.endsWith(fallbackCoverUrl)) {
              img.src = fallbackCoverUrl
            } else {
              img.style.display = 'none'
            }
          }}
        />
      )}
      <div class="match-poster-scrim" aria-hidden="true" />

      <div class="match-poster-content">
        <div class="sport-card-top-row">
          {showChannelLiveBadge ? (
            <span class="match-channel-live-badge">
              <img
                src={sanitizeImageUrl(channelLogo || '')}
                alt=""
                class="match-channel-logo-sm"
                loading="lazy"
                decoding="async"
                onError={(e: Event) => {
                  ;(e.currentTarget as HTMLImageElement).style.display = 'none'
                }}
              />
              {statusTone === 'live' ? (
                <span class="match-live-green-indicator">
                  <span class="match-live-green-dot" aria-hidden="true" />
                  <span class="match-live-green-label">LIVE</span>
                </span>
              ) : (
                <span class={`sport-status-pill ${statusTone}`}>{statusText}</span>
              )}
            </span>
          ) : (
            <span class={`sport-status-pill ${statusTone}`}>
              {statusText}
            </span>
          )}
          {rightBadge && <span class="sport-score-chip">{rightBadge}</span>}
        </div>

        <div class="match-poster-bottom">
          {(hasCrests || (!showChannelLiveBadge && competitionLogo)) && (
            <div class="match-crest-stage" aria-hidden="true">
              {homeLogo ? (
                <img
                  src={sanitizeImageUrl(homeLogo)}
                  alt=""
                  class="match-crest-img"
                  loading="lazy"
                  decoding="async"
                  onLoad={(e: Event) => hideIfFallbackImage(e.currentTarget as HTMLImageElement)}
                  onError={(e: Event) => {
                    ;(e.currentTarget as HTMLImageElement).style.display = 'none'
                  }}
                />
              ) : competitionLogo ? (
                <img
                  src={sanitizeImageUrl(competitionLogo)}
                  alt=""
                  class="match-crest-img"
                  loading="lazy"
                  decoding="async"
                  onLoad={(e: Event) => hideIfFallbackImage(e.currentTarget as HTMLImageElement)}
                  onError={(e: Event) => {
                    ;(e.currentTarget as HTMLImageElement).style.display = 'none'
                  }}
                />
              ) : null}

              {hasCrests && <span class="match-crest-vs">VS</span>}

              {awayLogo && (
                <img
                  src={sanitizeImageUrl(awayLogo)}
                  alt=""
                  class="match-crest-img"
                  loading="lazy"
                  decoding="async"
                  onLoad={(e: Event) => hideIfFallbackImage(e.currentTarget as HTMLImageElement)}
                  onError={(e: Event) => {
                    ;(e.currentTarget as HTMLImageElement).style.display = 'none'
                  }}
                />
              )}
            </div>
          )}

          <div class="sport-title">{title}</div>
          <div class="sport-sub">{subtitle}</div>
          {footerText && <div class="sport-channel-foot">{footerText}</div>}
        </div>
      </div>
    </button>
  )
}
