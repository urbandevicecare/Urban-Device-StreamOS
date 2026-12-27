import { fallbackToOriginalImageOnError, hideIfFallbackImage, sanitizeImageUrl, upgradeHeroImageUrl } from '../../data/imageUrl'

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
  variantClass?: string
  wide?: boolean
  onClick: () => void
  onHover?: () => void
  onLeave?: () => void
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
  variantClass = 'sport-pl',
  wide = true,
  fallbackCoverUrl = '/static/football-poster.jpg',
  onClick,
  onHover,
  onLeave,
}: MatchPosterCardProps) {
  const hasCrests = Boolean(homeLogo || awayLogo)
  const resolvedCover = coverUrl ? (wide ? upgradeHeroImageUrl(coverUrl) : sanitizeImageUrl(coverUrl)) : fallbackCoverUrl

  return (
    <button
      type="button"
      tabIndex={0}
      class={`sport-card ${wide ? 'wide-sport-card ' : ''}match-poster-card interactive-card ${variantClass}`}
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
            if (wide && coverUrl && !img.dataset.hdFallback) {
              fallbackToOriginalImageOnError(img, coverUrl)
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
          <span class={`sport-status-pill ${statusTone}`}>
            {statusText}
          </span>
          {rightBadge && <span class="sport-score-chip">{rightBadge}</span>}
        </div>

        <div class="match-poster-bottom">
          {(hasCrests || competitionLogo) && (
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
