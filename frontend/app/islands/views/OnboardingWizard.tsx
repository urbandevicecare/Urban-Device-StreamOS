import { useMemo, useState } from 'hono/jsx'
import type { ApiMediaItem, LiveChannelDTO } from '../../data/apiClient'
import { sanitizeImageUrl } from '../../data/imageUrl'
import { dedupeChannelsByFamily, isNonEnglishBroadcastChannel } from '../../data/mediaSeparation'
import { cleanChannelDisplayName } from '../../data/sportsSearch'
import {
  getAvailableGenresForPages,
  ONBOARDING_LEAGUE_OPTIONS,
  ONBOARDING_PAGE_OPTIONS,
  ONBOARDING_POPULAR_TEAMS,
  ONBOARDING_SPORTS_OPTIONS,
  pickOnboardingSeedTitles,
  type ConfigurablePageKey,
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
  const [likedTitleIds, setLikedTitleIds] = useState<string[]>([...initialPrefs.likedTitleIds])
  const [preferredSports, setPreferredSports] = useState<string[]>([...initialPrefs.preferredSports])
  const [preferredLeagues, setPreferredLeagues] = useState<string[]>([...initialPrefs.preferredLeagues])
  const [favoriteTeams, setFavoriteTeams] = useState<string[]>([...initialPrefs.favoriteTeams])
  const [pinnedChannelIds, setPinnedChannelIds] = useState<string[]>([...initialPrefs.pinnedChannelIds])
  const [stepIdx, setStepIdx] = useState(0)

  const hasVod = enabledPages.includes('movies') || enabledPages.includes('series') || enabledPages.includes('anime')
  const hasSports = enabledPages.includes('sports')
  const hasLiveTv = enabledPages.includes('channels')

  const availableGenres = useMemo(() => getAvailableGenresForPages(enabledPages), [enabledPages])
  const seedTitles = useMemo(
    () => pickOnboardingSeedTitles(catalog, enabledPages, preferredGenres, 16),
    [catalog, enabledPages, preferredGenres],
  )
  const starterChannels = useMemo(() => {
    const english = liveChannels.filter(
      (c) => !isNonEnglishBroadcastChannel({ name: c.name, category: c.category, title: c.nowPlaying }),
    )
    return dedupeChannelsByFamily(english.length > 0 ? english : liveChannels, []).slice(0, 16)
  }, [liveChannels])

  const steps = useMemo<WizardStepKey[]>(() => {
    const out: WizardStepKey[] = ['pages']
    if (hasVod && availableGenres.length > 0) out.push('genres')
    if (hasVod && seedTitles.length > 0) out.push('titles')
    if (hasSports || hasLiveTv) out.push('sports_live')
    return out
  }, [hasVod, availableGenres.length, seedTitles.length, hasSports, hasLiveTv])

  const safeStepIdx = Math.min(stepIdx, Math.max(0, steps.length - 1))
  const currentStep = steps[safeStepIdx]
  const isLastStep = safeStepIdx >= steps.length - 1

  const togglePage = (key: ConfigurablePageKey) => {
    setEnabledPages((prev) => {
      if (prev.includes(key)) {
        if (prev.length <= 1) return prev // Keep at least one page active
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
    })
  }

  const stepMeta: Record<WizardStepKey, { eyebrow: string; title: string; subtitle: string }> = {
    pages: {
      eyebrow: 'STEP 1 • CHOOSE YOUR PAGES',
      title: 'What do you want to watch?',
      subtitle: 'Selected pages fill your menu and Home screen. Unselected pages stay hidden — you can always add them back in Settings.',
    },
    genres: {
      eyebrow: 'STEP 2 • PICK YOUR GENRES',
      title: 'Which genres do you enjoy most?',
      subtitle: 'We use these immediately to tune recommendations across Home, Movies, Series, Anime, and More Like This.',
    },
    titles: {
      eyebrow: 'STEP 3 • TASTE SEEDS',
      title: 'Tap titles you have watched or liked',
      subtitle: 'Even 2 or 3 picks unlock tailored shelves right away instead of generic trending rows.',
    },
    sports_live: {
      eyebrow: `STEP ${steps.length} • LIVE & SPORTS`,
      title: 'Choose your favourite sports, teams & channels',
      subtitle: 'Your teams rise to the top of Sports & Home matchdays, and pinned channels appear first in Live TV.',
    },
  }

  const header = stepMeta[currentStep]

  return (
    <div class="onboarding-overlay" role="dialog" aria-modal="true" aria-label="Personalize StreamOS">
      <div class="onboarding-card">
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
          )}

          {currentStep === 'genres' && (
            <div class="onboarding-chip-grid">
              {availableGenres.map((genre) => {
                const selected = preferredGenres.includes(genre)
                return (
                  <button
                    key={genre}
                    type="button"
                    aria-pressed={selected}
                    class={`onboarding-chip${selected ? ' is-selected' : ''}`}
                    onClick={() => setPreferredGenres((prev) => toggleInList(prev, genre))}
                  >
                    {selected ? `✓ ${genre}` : genre}
                  </button>
                )
              })}
            </div>
          )}

          {currentStep === 'titles' && (
            <div class="onboarding-titles-grid">
              {seedTitles.map((item) => {
                const selected = likedTitleIds.includes(item.id)
                const imgSrc = sanitizeImageUrl(item.poster || item.backdrop)
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={selected}
                    class={`onboarding-title-card${selected ? ' is-selected' : ''}`}
                    onClick={() => setLikedTitleIds((prev) => toggleInList(prev, item.id))}
                  >
                    <div class="onboarding-title-art">
                      {imgSrc && <img src={imgSrc} alt={item.title} loading="lazy" decoding="async" />}
                      <span class="onboarding-title-badge">{selected ? '✓ Liked' : '+ Pick'}</span>
                    </div>
                    <div class="onboarding-title-name">{item.title}</div>
                  </button>
                )
              })}
            </div>
          )}

          {currentStep === 'sports_live' && (
            <div class="onboarding-live-sections">
              {hasSports && (
                <>
                  <div class="onboarding-section">
                    <div class="onboarding-section-label">Favourite Sports</div>
                    <div class="onboarding-chip-grid">
                      {ONBOARDING_SPORTS_OPTIONS.map((sport) => {
                        const selected = preferredSports.includes(sport)
                        return (
                          <button
                            key={sport}
                            type="button"
                            aria-pressed={selected}
                            class={`onboarding-chip${selected ? ' is-selected' : ''}`}
                            onClick={() => setPreferredSports((prev) => toggleInList(prev, sport))}
                          >
                            {selected ? `✓ ${sport}` : sport}
                          </button>
                        )
                      })}
                    </div>
                  </div>

                  <div class="onboarding-section">
                    <div class="onboarding-section-label">Favourite Leagues</div>
                    <div class="onboarding-chip-grid">
                      {ONBOARDING_LEAGUE_OPTIONS.map((league) => {
                        const selected = preferredLeagues.includes(league)
                        return (
                          <button
                            key={league}
                            type="button"
                            aria-pressed={selected}
                            class={`onboarding-chip${selected ? ' is-selected' : ''}`}
                            onClick={() => setPreferredLeagues((prev) => toggleInList(prev, league))}
                          >
                            {selected ? `✓ ${league}` : league}
                          </button>
                        )
                      })}
                    </div>
                  </div>

                  <div class="onboarding-section">
                    <div class="onboarding-section-label">Favourite Teams</div>
                    <div class="onboarding-chip-grid">
                      {ONBOARDING_POPULAR_TEAMS.map((team) => {
                        const selected = favoriteTeams.includes(team)
                        return (
                          <button
                            key={team}
                            type="button"
                            aria-pressed={selected}
                            class={`onboarding-chip${selected ? ' is-selected' : ''}`}
                            onClick={() => setFavoriteTeams((prev) => toggleInList(prev, team))}
                          >
                            {selected ? `✓ ${team}` : team}
                          </button>
                        )
                      })}
                    </div>
                  </div>
                </>
              )}

              {hasLiveTv && starterChannels.length > 0 && (
                <div class="onboarding-section">
                  <div class="onboarding-section-label">Pin Starter Live TV Channels</div>
                  <div class="onboarding-chip-grid">
                    {starterChannels.map((ch) => {
                      const selected = pinnedChannelIds.includes(ch.id)
                      const label = cleanChannelDisplayName(ch.name)
                      return (
                        <button
                          key={ch.id}
                          type="button"
                          aria-pressed={selected}
                          class={`onboarding-chip${selected ? ' is-selected' : ''}`}
                          onClick={() => setPinnedChannelIds((prev) => toggleInList(prev, ch.id))}
                        >
                          {selected ? `✓ ${label}` : label}
                        </button>
                      )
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
            {enabledPages.length} page{enabledPages.length === 1 ? '' : 's'} active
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
