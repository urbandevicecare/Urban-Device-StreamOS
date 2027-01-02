import { useMemo, useState } from 'hono/jsx'
import type { ApiMediaItem, LiveChannelDTO } from '../../data/apiClient'
import { sanitizeImageUrl } from '../../data/imageUrl'
import { dedupeChannelsByFamily, isNonEnglishBroadcastChannel } from '../../data/mediaSeparation'
import { cleanChannelDisplayName } from '../../data/sportsSearch'
import {
  buildAdaptiveChannelDeck,
  buildOnboardingTitleDeck,
  detectUserRegion,
  getAdaptiveLeaguesPool,
  getAdaptiveTeamsPool,
  getExpandedGenresForPages,
  getRegionLabel,
  isChannelLocalForRegion,
  isItemLocalForRegion,
  ONBOARDING_PAGE_OPTIONS,
  ONBOARDING_SPORTS_OPTIONS,
  REGION_OPTIONS,
  RELATED_GENRE_MAP,
  type ConfigurablePageKey,
  type RegionCode,
  type UserOnboardingPreferences,
} from '../../data/userPreferences'

interface OnboardingWizardProps {
  initialPrefs: UserOnboardingPreferences
  catalog: ApiMediaItem[]
  liveChannels: LiveChannelDTO[]
  saving?: boolean
  onComplete: (prefs: UserOnboardingPreferences) => void
  onSkip: () => void
}

type WizardStepKey = 'pages' | 'genres' | 'titles' | 'sports_live'

function toggleInList<T extends string>(list: readonly T[], value: T): T[] {
  return list.includes(value) ? list.filter((x) => x !== value) : [...list, value]
}

function orderGenresAdaptively(pool: readonly string[], selected: readonly string[], lastPicked: string | null): string[] {
  if (!lastPicked && selected.length === 0) return [...pool]
  const selSet = new Set(selected.map((s) => s.toLowerCase()))
  const related = new Set((lastPicked ? (RELATED_GENRE_MAP[lastPicked] ?? []) : []).map((g) => g.toLowerCase()))
  const allRelated = new Set<string>()
  for (const s of selected) {
    for (const r of RELATED_GENRE_MAP[s] ?? []) allRelated.add(r.toLowerCase())
  }
  return [...pool].sort((a, b) => {
    const aSel = selSet.has(a.toLowerCase()) ? 1 : 0
    const bSel = selSet.has(b.toLowerCase()) ? 1 : 0
    if (aSel !== bSel) return bSel - aSel
    const aScore = (related.has(a.toLowerCase()) ? 2 : 0) + (allRelated.has(a.toLowerCase()) ? 1 : 0)
    const bScore = (related.has(b.toLowerCase()) ? 2 : 0) + (allRelated.has(b.toLowerCase()) ? 1 : 0)
    return bScore - aScore
  })
}

export default function OnboardingWizard({
  initialPrefs,
  catalog,
  liveChannels,
  saving = false,
  onComplete,
  onSkip,
}: OnboardingWizardProps) {
  const [enabledPages, setEnabledPages] = useState<ConfigurablePageKey[]>(
    initialPrefs.enabledPages.length > 0
      ? [...initialPrefs.enabledPages]
      : ['movies', 'series', 'anime', 'channels', 'sports'],
  )
  const [preferredGenres, setPreferredGenres] = useState<string[]>([...initialPrefs.preferredGenres])
  const [lastPickedGenre, setLastPickedGenre] = useState<string | null>(null)
  const [likedTitleIds, setLikedTitleIds] = useState<string[]>([...initialPrefs.likedTitleIds])
  const [preferredSports, setPreferredSports] = useState<string[]>([...initialPrefs.preferredSports])
  const [preferredLeagues, setPreferredLeagues] = useState<string[]>([...initialPrefs.preferredLeagues])
  const [favoriteTeams, setFavoriteTeams] = useState<string[]>([...initialPrefs.favoriteTeams])
  const [pinnedChannelIds, setPinnedChannelIds] = useState<string[]>([...initialPrefs.pinnedChannelIds])
  const [region, setRegion] = useState<RegionCode>(
    initialPrefs.region && initialPrefs.region !== 'auto' ? initialPrefs.region : 'auto',
  )
  const [includeLocalContent, setIncludeLocalContent] = useState<boolean>(
    typeof initialPrefs.includeLocalContent === 'boolean' ? initialPrefs.includeLocalContent : true,
  )
  const [stepIdx, setStepIdx] = useState(0)

  const detectedRegion = useMemo(() => detectUserRegion(), [])
  const effectiveRegion = region === 'auto' ? detectedRegion : region
  const hasVod = enabledPages.includes('movies') || enabledPages.includes('series') || enabledPages.includes('anime')
  const hasSports = enabledPages.includes('sports')
  const hasLiveTv = enabledPages.includes('channels')

  const baseGenrePool = useMemo(() => getExpandedGenresForPages(enabledPages, catalog), [enabledPages, catalog])
  const orderedGenres = useMemo(
    () => orderGenresAdaptively(baseGenrePool, preferredGenres, lastPickedGenre),
    [baseGenrePool, preferredGenres, lastPickedGenre],
  )

  const titleDeck = useMemo(
    () =>
      buildOnboardingTitleDeck(catalog, enabledPages, preferredGenres, {
        region: effectiveRegion,
        includeLocalContent,
        maxDeck: 80,
      }),
    [catalog, enabledPages, preferredGenres, effectiveRegion, includeLocalContent],
  )

  const baseLiveChannels = useMemo(() => {
    const english = liveChannels.filter(
      (c) => !isNonEnglishBroadcastChannel({ name: c.name, category: c.category, title: c.nowPlaying }),
    )
    return dedupeChannelsByFamily(english.length > 0 ? english : liveChannels, [])
  }, [liveChannels])

  const channelDeck = useMemo(
    () =>
      buildAdaptiveChannelDeck(baseLiveChannels, {
        enabledPages,
        preferredSports,
        preferredGenres,
        region: effectiveRegion,
        includeLocalContent,
        maxDeck: 80,
      }),
    [baseLiveChannels, enabledPages, preferredSports, preferredGenres, effectiveRegion, includeLocalContent],
  )

  const leaguesPool = useMemo(() => getAdaptiveLeaguesPool(preferredSports), [preferredSports])
  const teamsPool = useMemo(
    () => getAdaptiveTeamsPool(preferredSports, preferredLeagues),
    [preferredSports, preferredLeagues],
  )

  const steps = useMemo<WizardStepKey[]>(() => {
    const out: WizardStepKey[] = ['pages']
    if (hasVod && orderedGenres.length > 0) out.push('genres')
    if (hasVod && titleDeck.length > 0) out.push('titles')
    if (hasSports || hasLiveTv) out.push('sports_live')
    return out
  }, [hasVod, orderedGenres.length, titleDeck.length, hasSports, hasLiveTv])

  const safeStepIdx = Math.min(stepIdx, Math.max(0, steps.length - 1))
  const currentStep = steps[safeStepIdx]
  const isLastStep = safeStepIdx >= steps.length - 1

  const togglePage = (key: ConfigurablePageKey) => {
    setEnabledPages((prev) => {
      if (prev.includes(key)) {
        if (prev.length <= 1) return prev
        return prev.filter((k) => k !== key)
      }
      return [...prev, key]
    })
  }

  const handleFinish = () => {
    onComplete({
      onboardingCompleted: true,
      onboardingSkipped: false,
      enabledPages: enabledPages.length > 0 ? enabledPages : ['movies', 'series', 'anime', 'channels', 'sports'],
      preferredGenres,
      likedTitleIds,
      preferredSports,
      preferredLeagues,
      favoriteTeams,
      pinnedChannelIds,
      showAnimeOnHome: enabledPages.includes('anime') && initialPrefs.showAnimeOnHome,
      region,
      includeLocalContent,
    })
  }

  const stepMeta: Record<WizardStepKey, { eyebrow: string; title: string; subtitle: string }> = {
    pages: {
      eyebrow: 'STEP 1 • CHOOSE YOUR PAGES',
      title: 'What do you want to watch?',
      subtitle: 'Selected pages fill your menu and Home screen. Unselected pages stay hidden — add them back anytime in Settings.',
    },
    genres: {
      eyebrow: 'STEP 2 • PICK YOUR GENRES',
      title: 'Select what moves you',
      subtitle: 'Scroll freely and tap as many genres as you like — related picks automatically rise into view.',
    },
    titles: {
      eyebrow: 'STEP 3 • TASTE SEEDS',
      title: 'Tap titles you have watched or liked',
      subtitle: 'Scroll down through your full personalized pool. Even 2 or 3 picks tailor every shelf immediately.',
    },
    sports_live: {
      eyebrow: `STEP ${steps.length} • LIVE & SPORTS`,
      title: 'Sports, leagues, teams & channels',
      subtitle: 'Pick a sport and matching leagues, teams, and live channels float straight to the top.',
    },
  }

  const header = stepMeta[currentStep]

  const renderWordItem = (opts: {
    key: string
    label: string
    selected: boolean
    badge?: string
    onClick: () => void
  }) => (
    <button
      key={opts.key}
      type="button"
      aria-pressed={opts.selected}
      class={`onboarding-word-item${opts.selected ? ' is-selected' : ''}`}
      onClick={opts.onClick}
    >
      <span class="onboarding-word-text">{opts.label}</span>
      {opts.badge && <span class="onboarding-word-meta">{opts.badge}</span>}
    </button>
  )

  return (
    <div class="onboarding-overlay" role="dialog" aria-modal="true" aria-label="Personalize StreamOS">
      <div class={`onboarding-card${currentStep === 'genres' || currentStep === 'titles' || currentStep === 'sports_live' ? ' is-bleed' : ''}`}>
        <div class="onboarding-top-row">
          <div class="onboarding-progress" aria-label={`Step ${safeStepIdx + 1} of ${steps.length}`}>
            {steps.map((s, idx) => (
              <span
                key={s}
                class={`onboarding-progress-dot${idx === safeStepIdx ? ' is-active' : idx < safeStepIdx ? ' is-done' : ''}`}
              />
            ))}
          </div>
          <button
            type="button"
            class="onboarding-skip-btn"
            disabled={saving}
            onClick={onSkip}
          >
            Skip for now
          </button>
        </div>

        <div class="onboarding-header">
          <div class="eyebrow-tag">{header.eyebrow}</div>
          <h2 class="onboarding-title">{header.title}</h2>
          <p class="onboarding-subtitle">{header.subtitle}</p>
        </div>

        <div class="onboarding-body">
          {currentStep === 'pages' && (
            <>
              <div class="onboarding-page-grid">
                {ONBOARDING_PAGE_OPTIONS.map((opt) => {
                  const selected = enabledPages.includes(opt.key)
                  return (
                    <button
                      key={opt.key}
                      type="button"
                      aria-pressed={selected}
                      class={`onboarding-page-tile${selected ? ' is-selected' : ''}`}
                      onClick={() => togglePage(opt.key)}
                    >
                      <div class="onboarding-page-tile-top">
                        <span class="onboarding-page-label">{opt.label}</span>
                        <span class="onboarding-check-pill">{selected ? '✓' : '+'}</span>
                      </div>
                      <span class="onboarding-page-sub">{opt.subtitle}</span>
                    </button>
                  )
                })}
              </div>

              <div class="onboarding-local-box">
                <div class="onboarding-local-head">
                  <div>
                    <div class="onboarding-section-label" style="margin-bottom: 3px">
                      Local &amp; Regional Spotlight • {getRegionLabel(effectiveRegion)}
                    </div>
                    <span class="onboarding-page-sub">
                      Slightly prioritize shows, movies &amp; live channels popular in your region alongside your chosen genres.
                    </span>
                  </div>
                  <button
                    type="button"
                    aria-pressed={includeLocalContent}
                    class={`onboarding-chip${includeLocalContent ? ' is-selected' : ''}`}
                    onClick={() => setIncludeLocalContent((prev) => !prev)}
                  >
                    {includeLocalContent ? '✓ Local ON' : 'Local OFF'}
                  </button>
                </div>
                <div class="onboarding-chip-grid" style="margin-top: 10px">
                  {REGION_OPTIONS.map((opt) => {
                    const selected = region === opt.code
                    return (
                      <button
                        key={opt.code}
                        type="button"
                        aria-pressed={selected}
                        class={`onboarding-chip onboarding-chip-sm${selected ? ' is-selected' : ''}`}
                        onClick={() => setRegion(opt.code)}
                      >
                        {opt.code === 'auto' ? `Auto (${getRegionLabel(detectedRegion)})` : opt.shortLabel}
                      </button>
                    )
                  })}
                </div>
              </div>
            </>
          )}

          {currentStep === 'genres' && (
            <div class="onboarding-word-wall" role="group" aria-label="Genres">
              {orderedGenres.map((genre) =>
                renderWordItem({
                  key: `g:${genre}`,
                  label: genre,
                  selected: preferredGenres.includes(genre),
                  onClick: () => {
                    const adding = !preferredGenres.includes(genre)
                    setPreferredGenres((prev) => toggleInList(prev, genre))
                    if (adding) setLastPickedGenre(genre)
                  },
                }),
              )}
            </div>
          )}

          {currentStep === 'titles' && (
            <div class="onboarding-titles-wall" role="group" aria-label="Titles">
              {titleDeck.map((item) => {
                const selected = likedTitleIds.includes(item.id)
                const isLocal = includeLocalContent && isItemLocalForRegion(item, effectiveRegion)
                const imgSrc = sanitizeImageUrl(item.poster || item.backdrop)
                return (
                  <button
                    key={`t:${item.id}`}
                    type="button"
                    aria-pressed={selected}
                    class={`onboarding-title-card${selected ? ' is-selected' : ''}`}
                    onClick={() => setLikedTitleIds((prev) => toggleInList(prev, item.id))}
                  >
                    <div class="onboarding-title-art">
                      {imgSrc && <img src={imgSrc} alt={item.title} loading="lazy" decoding="async" />}
                      {isLocal && <span class="onboarding-local-pill">Local</span>}
                      <span class="onboarding-title-badge">{selected ? '✓' : '+'}</span>
                    </div>
                    <div class="onboarding-title-name">{item.title}</div>
                  </button>
                )
              })}
            </div>
          )}

          {currentStep === 'sports_live' && (
            <div class="onboarding-word-wall-stack">
              {hasSports && (
                <>
                  <div class="onboarding-wall-section">
                    <div class="onboarding-section-label">Favourite Sports</div>
                    <div class="onboarding-word-wall is-inline" role="group" aria-label="Favourite Sports">
                      {ONBOARDING_SPORTS_OPTIONS.map((sport) =>
                        renderWordItem({
                          key: `s:${sport}`,
                          label: sport,
                          selected: preferredSports.includes(sport),
                          onClick: () => setPreferredSports((prev) => toggleInList(prev, sport)),
                        }),
                      )}
                    </div>
                  </div>

                  <div class="onboarding-wall-section">
                    <div class="onboarding-section-label">Favourite Leagues</div>
                    <div class="onboarding-word-wall is-inline" role="group" aria-label="Favourite Leagues">
                      {leaguesPool.map((league) =>
                        renderWordItem({
                          key: `l:${league}`,
                          label: league,
                          selected: preferredLeagues.includes(league),
                          onClick: () => setPreferredLeagues((prev) => toggleInList(prev, league)),
                        }),
                      )}
                    </div>
                  </div>

                  <div class="onboarding-wall-section">
                    <div class="onboarding-section-label">Favourite Teams</div>
                    <div class="onboarding-word-wall is-inline" role="group" aria-label="Favourite Teams">
                      {teamsPool.map((team) =>
                        renderWordItem({
                          key: `tm:${team}`,
                          label: team,
                          selected: favoriteTeams.includes(team),
                          onClick: () => setFavoriteTeams((prev) => toggleInList(prev, team)),
                        }),
                      )}
                    </div>
                  </div>
                </>
              )}

              {hasLiveTv && channelDeck.length > 0 && (
                <div class="onboarding-wall-section">
                  <div class="onboarding-section-label">Pin Live TV Channels</div>
                  <div class="onboarding-word-wall is-inline" role="group" aria-label="Live TV Channels">
                    {channelDeck.map((ch) => {
                      const label = cleanChannelDisplayName(ch.name)
                      const isLocalCh = includeLocalContent && isChannelLocalForRegion(ch, effectiveRegion)
                      return renderWordItem({
                        key: `c:${ch.id}`,
                        label,
                        selected: pinnedChannelIds.includes(ch.id),
                        badge: isLocalCh ? 'Local' : undefined,
                        onClick: () => setPinnedChannelIds((prev) => toggleInList(prev, ch.id)),
                      })
                    })}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        <div class="onboarding-footer">
          <button
            type="button"
            class="btn-secondary compact-btn"
            disabled={safeStepIdx === 0 || saving}
            onClick={() => setStepIdx((i) => Math.max(0, i - 1))}
          >
            ← Back
          </button>
          <div class="onboarding-footer-meta">
            {currentStep === 'genres'
              ? `${preferredGenres.length} genre${preferredGenres.length === 1 ? '' : 's'} selected`
              : currentStep === 'titles'
                ? `${likedTitleIds.length} title${likedTitleIds.length === 1 ? '' : 's'} picked`
                : currentStep === 'sports_live'
                  ? `${preferredSports.length + preferredLeagues.length + favoriteTeams.length + pinnedChannelIds.length} selected`
                  : `${enabledPages.length} page${enabledPages.length === 1 ? '' : 's'} active`}
          </div>
          {isLastStep ? (
            <button
              type="button"
              class="btn-primary compact-btn"
              disabled={saving}
              onClick={handleFinish}
            >
              {saving ? 'Saving…' : 'Finish & Personalize'}
            </button>
          ) : (
            <button
              type="button"
              class="btn-primary compact-btn"
              disabled={saving}
              onClick={() => setStepIdx((i) => Math.min(steps.length - 1, i + 1))}
            >
              Next →
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
