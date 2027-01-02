import { useEffect, useMemo, useRef, useState } from 'hono/jsx'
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
  pickNextAdaptiveChannel,
  pickNextAdaptiveGenre,
  pickNextAdaptiveLeague,
  pickNextAdaptiveTeam,
  pickNextAdaptiveTitle,
  REGION_OPTIONS,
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

const GENRE_SLOTS = 16
const TITLE_SLOTS = 12
const SPORT_SLOTS = 10
const LEAGUE_SLOTS = 12
const TEAM_SLOTS = 14
const CHANNEL_SLOTS = 14
const EXIT_MS = 220
const ENTER_MS = 240

function toggleInList<T extends string>(list: readonly T[], value: T): T[] {
  return list.includes(value) ? list.filter((x) => x !== value) : [...list, value]
}

function pickInitialStrings(pool: readonly string[], selected: readonly string[], count: number): string[] {
  const selSet = new Set(selected.map((s) => s.toLowerCase()))
  return pool.filter((item) => !selSet.has(item.toLowerCase())).slice(0, count)
}

function pickNextUnseenString(
  pool: readonly string[],
  visible: readonly string[],
  selected: readonly string[],
): string | null {
  const blocked = new Set([...visible, ...selected].map((s) => s.toLowerCase()))
  return pool.find((item) => !blocked.has(item.toLowerCase())) ?? null
}

function pickNextBatchStrings(
  pool: readonly string[],
  currentVisible: readonly string[],
  selected: readonly string[],
  count: number,
): string[] {
  const selSet = new Set(selected.map((s) => s.toLowerCase()))
  const visSet = new Set(currentVisible.map((s) => s.toLowerCase()))
  const unseen = pool.filter((item) => !selSet.has(item.toLowerCase()) && !visSet.has(item.toLowerCase()))
  if (unseen.length >= Math.min(count, 4)) return unseen.slice(0, count)
  return pool.filter((item) => !selSet.has(item.toLowerCase())).slice(0, count)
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
  const [region, setRegion] = useState<RegionCode>(
    initialPrefs.region && initialPrefs.region !== 'auto' ? initialPrefs.region : 'auto',
  )
  const [includeLocalContent, setIncludeLocalContent] = useState<boolean>(
    typeof initialPrefs.includeLocalContent === 'boolean' ? initialPrefs.includeLocalContent : true,
  )
  const [stepIdx, setStepIdx] = useState(0)

  const [exitingKeys, setExitingKeys] = useState<Record<string, boolean>>({})
  const [enteringKeys, setEnteringKeys] = useState<Record<string, boolean>>({})
  const timersRef = useRef<number[]>([])
  const rootRef = useRef<HTMLDivElement | null>(null)

  const scheduleTimer = (fn: () => void, ms: number) => {
    const id = window.setTimeout(() => {
      timersRef.current = timersRef.current.filter((t) => t !== id)
      fn()
    }, ms)
    timersRef.current.push(id)
  }

  useEffect(() => {
    return () => {
      for (const id of timersRef.current) window.clearTimeout(id)
      timersRef.current = []
    }
  }, [])

  const restoreSlotFocus = (group: string, idx: number) => {
    window.requestAnimationFrame(() => {
      const root = rootRef.current
      if (!root) return
      const exact = root.querySelector<HTMLElement>(`[data-slot-group="${group}"][data-slot-idx="${idx}"]`)
      if (exact) {
        exact.focus({ preventScroll: true })
        return
      }
      const fallback = root.querySelector<HTMLElement>(`[data-slot-group="${group}"]`)
      fallback?.focus({ preventScroll: true })
    })
  }

  const detectedRegion = useMemo(() => detectUserRegion(), [])
  const effectiveRegion = region === 'auto' ? detectedRegion : region
  const hasVod = enabledPages.includes('movies') || enabledPages.includes('series') || enabledPages.includes('anime')
  const hasSports = enabledPages.includes('sports')
  const hasLiveTv = enabledPages.includes('channels')

  const genrePool = useMemo(() => getExpandedGenresForPages(enabledPages, catalog), [enabledPages, catalog])
  const titleDeck = useMemo(
    () =>
      buildOnboardingTitleDeck(catalog, enabledPages, preferredGenres, {
        region: effectiveRegion,
        includeLocalContent,
        maxDeck: 120,
      }),
    [catalog, enabledPages, preferredGenres, effectiveRegion, includeLocalContent],
  )
  const titleById = useMemo(() => new Map(catalog.map((c) => [c.id, c])), [catalog])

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
        maxDeck: 120,
      }),
    [baseLiveChannels, enabledPages, preferredSports, preferredGenres, effectiveRegion, includeLocalContent],
  )
  const channelById = useMemo(() => new Map(baseLiveChannels.map((c) => [c.id, c])), [baseLiveChannels])

  const leaguesPool = useMemo(() => getAdaptiveLeaguesPool(preferredSports), [preferredSports])
  const teamsPool = useMemo(
    () => getAdaptiveTeamsPool(preferredSports, preferredLeagues),
    [preferredSports, preferredLeagues],
  )

  const [visibleGenres, setVisibleGenres] = useState<string[]>(() =>
    pickInitialStrings(genrePool, preferredGenres, GENRE_SLOTS),
  )
  const [visibleTitleIds, setVisibleTitleIds] = useState<string[]>(() =>
    titleDeck.filter((t) => !likedTitleIds.includes(t.id)).slice(0, TITLE_SLOTS).map((t) => t.id),
  )
  const [visibleSports, setVisibleSports] = useState<string[]>(() =>
    pickInitialStrings(ONBOARDING_SPORTS_OPTIONS, preferredSports, SPORT_SLOTS),
  )
  const [visibleLeagues, setVisibleLeagues] = useState<string[]>(() =>
    pickInitialStrings(leaguesPool, preferredLeagues, LEAGUE_SLOTS),
  )
  const [visibleTeams, setVisibleTeams] = useState<string[]>(() =>
    pickInitialStrings(teamsPool, favoriteTeams, TEAM_SLOTS),
  )
  const [visibleChannelIds, setVisibleChannelIds] = useState<string[]>(() =>
    channelDeck.filter((c) => !pinnedChannelIds.includes(c.id)).slice(0, CHANNEL_SLOTS).map((c) => c.id),
  )

  const visibleGenresRef = useRef(visibleGenres)
  visibleGenresRef.current = visibleGenres
  const visibleTitleIdsRef = useRef(visibleTitleIds)
  visibleTitleIdsRef.current = visibleTitleIds
  const visibleSportsRef = useRef(visibleSports)
  visibleSportsRef.current = visibleSports
  const visibleLeaguesRef = useRef(visibleLeagues)
  visibleLeaguesRef.current = visibleLeagues
  const visibleTeamsRef = useRef(visibleTeams)
  visibleTeamsRef.current = visibleTeams
  const visibleChannelIdsRef = useRef(visibleChannelIds)
  visibleChannelIdsRef.current = visibleChannelIds

  // Reactively re-seed unpicked slots whenever upstream selections change
  const pagesKey = enabledPages.join('|')
  const genresKey = preferredGenres.join('|')
  const sportsKey = preferredSports.join('|')
  const leaguesKey = preferredLeagues.join('|')

  useEffect(() => {
    setVisibleGenres(pickInitialStrings(genrePool, preferredGenres, GENRE_SLOTS))
  }, [pagesKey])

  useEffect(() => {
    const sel = new Set(likedTitleIds)
    setVisibleTitleIds(titleDeck.filter((t) => !sel.has(t.id)).slice(0, TITLE_SLOTS).map((t) => t.id))
  }, [pagesKey, genresKey, effectiveRegion, includeLocalContent, catalog.length])

  useEffect(() => {
    setVisibleLeagues(pickInitialStrings(leaguesPool, preferredLeagues, LEAGUE_SLOTS))
  }, [sportsKey])

  useEffect(() => {
    setVisibleTeams(pickInitialStrings(teamsPool, favoriteTeams, TEAM_SLOTS))
  }, [sportsKey, leaguesKey])

  useEffect(() => {
    const sel = new Set(pinnedChannelIds)
    setVisibleChannelIds(channelDeck.filter((c) => !sel.has(c.id)).slice(0, CHANNEL_SLOTS).map((c) => c.id))
  }, [pagesKey, sportsKey, effectiveRegion, includeLocalContent, baseLiveChannels.length])

  const animateSlotReplace = (
    slotKey: string,
    group: string,
    idx: number,
    replaceFn: () => string | null,
  ) => {
    if (exitingKeys[slotKey]) return
    setExitingKeys((prev) => ({ ...prev, [slotKey]: true }))
    scheduleTimer(() => {
      const nextKey = replaceFn()
      setExitingKeys((prev) => {
        const copy = { ...prev }
        delete copy[slotKey]
        return copy
      })
      if (nextKey) {
        setEnteringKeys((prev) => ({ ...prev, [nextKey]: true }))
        scheduleTimer(() => {
          setEnteringKeys((prev) => {
            const copy = { ...prev }
            delete copy[nextKey]
            return copy
          })
        }, ENTER_MS)
      }
      restoreSlotFocus(group, idx)
    }, EXIT_MS)
  }

  const handlePickGenre = (genre: string, idx: number) => {
    const nextSelected = preferredGenres.includes(genre) ? preferredGenres : [...preferredGenres, genre]
    setPreferredGenres(nextSelected)
    animateSlotReplace(`g:${genre}`, 'genre', idx, () => {
      const replacement = pickNextAdaptiveGenre(genrePool, visibleGenresRef.current, nextSelected, genre)
      setVisibleGenres((prev) => {
        if (!replacement) return prev.filter((x) => x !== genre)
        const next = [...prev]
        const at = next.indexOf(genre)
        if (at >= 0) next[at] = replacement
        return next
      })
      return replacement ? `g:${replacement}` : null
    })
  }

  const handleRemoveGenre = (genre: string) => {
    setPreferredGenres((prev) => prev.filter((g) => g !== genre))
    setVisibleGenres((prev) => (prev.length < GENRE_SLOTS && !prev.includes(genre) ? [...prev, genre] : prev))
  }

  const handlePickTitle = (item: ApiMediaItem, idx: number) => {
    const nextIds = likedTitleIds.includes(item.id) ? likedTitleIds : [...likedTitleIds, item.id]
    setLikedTitleIds(nextIds)
    const likedItems = nextIds.map((id) => titleById.get(id)).filter((x): x is ApiMediaItem => Boolean(x))
    animateSlotReplace(`t:${item.id}`, 'title', idx, () => {
      const replacement = pickNextAdaptiveTitle(
        titleDeck,
        new Set(visibleTitleIdsRef.current),
        new Set(nextIds),
        likedItems,
        item,
      )
      setVisibleTitleIds((prev) => {
        if (!replacement) return prev.filter((id) => id !== item.id)
        const next = [...prev]
        const at = next.indexOf(item.id)
        if (at >= 0) next[at] = replacement.id
        return next
      })
      return replacement ? `t:${replacement.id}` : null
    })
  }

  const handleRemoveTitle = (id: string) => {
    setLikedTitleIds((prev) => prev.filter((x) => x !== id))
    setVisibleTitleIds((prev) => (prev.length < TITLE_SLOTS && !prev.includes(id) ? [...prev, id] : prev))
  }

  const handlePickSport = (sport: string, idx: number) => {
    const nextSelected = preferredSports.includes(sport) ? preferredSports : [...preferredSports, sport]
    setPreferredSports(nextSelected)
    animateSlotReplace(`s:${sport}`, 'sport', idx, () => {
      const replacement = pickNextUnseenString(ONBOARDING_SPORTS_OPTIONS, visibleSportsRef.current, nextSelected)
      setVisibleSports((prev) => {
        if (!replacement) return prev.filter((x) => x !== sport)
        const next = [...prev]
        const at = next.indexOf(sport)
        if (at >= 0) next[at] = replacement
        return next
      })
      return replacement ? `s:${replacement}` : null
    })
  }

  const handleRemoveSport = (sport: string) => {
    setPreferredSports((prev) => prev.filter((s) => s !== sport))
    setVisibleSports((prev) => (prev.length < SPORT_SLOTS && !prev.includes(sport) ? [...prev, sport] : prev))
  }

  const handlePickLeague = (league: string, idx: number) => {
    const nextSelected = preferredLeagues.includes(league) ? preferredLeagues : [...preferredLeagues, league]
    setPreferredLeagues(nextSelected)
    animateSlotReplace(`l:${league}`, 'league', idx, () => {
      const replacement = pickNextAdaptiveLeague(preferredSports, visibleLeaguesRef.current, nextSelected, league)
      setVisibleLeagues((prev) => {
        if (!replacement) return prev.filter((x) => x !== league)
        const next = [...prev]
        const at = next.indexOf(league)
        if (at >= 0) next[at] = replacement
        return next
      })
      return replacement ? `l:${replacement}` : null
    })
  }

  const handleRemoveLeague = (league: string) => {
    setPreferredLeagues((prev) => prev.filter((l) => l !== league))
    setVisibleLeagues((prev) => (prev.length < LEAGUE_SLOTS && !prev.includes(league) ? [...prev, league] : prev))
  }

  const handlePickTeam = (team: string, idx: number) => {
    const nextSelected = favoriteTeams.includes(team) ? favoriteTeams : [...favoriteTeams, team]
    setFavoriteTeams(nextSelected)
    animateSlotReplace(`tm:${team}`, 'team', idx, () => {
      const replacement = pickNextAdaptiveTeam(preferredSports, preferredLeagues, visibleTeamsRef.current, nextSelected, team)
      setVisibleTeams((prev) => {
        if (!replacement) return prev.filter((x) => x !== team)
        const next = [...prev]
        const at = next.indexOf(team)
        if (at >= 0) next[at] = replacement
        return next
      })
      return replacement ? `tm:${replacement}` : null
    })
  }

  const handleRemoveTeam = (team: string) => {
    setFavoriteTeams((prev) => prev.filter((t) => t !== team))
    setVisibleTeams((prev) => (prev.length < TEAM_SLOTS && !prev.includes(team) ? [...prev, team] : prev))
  }

  const handlePickChannel = (ch: LiveChannelDTO, idx: number) => {
    const nextIds = pinnedChannelIds.includes(ch.id) ? pinnedChannelIds : [...pinnedChannelIds, ch.id]
    setPinnedChannelIds(nextIds)
    const pinnedObjs = nextIds.map((id) => channelById.get(id)).filter((x): x is LiveChannelDTO => Boolean(x))
    animateSlotReplace(`c:${ch.id}`, 'channel', idx, () => {
      const replacement = pickNextAdaptiveChannel(
        channelDeck,
        new Set(visibleChannelIdsRef.current),
        new Set(nextIds),
        pinnedObjs,
        ch,
      )
      setVisibleChannelIds((prev) => {
        if (!replacement) return prev.filter((id) => id !== ch.id)
        const next = [...prev]
        const at = next.indexOf(ch.id)
        if (at >= 0) next[at] = replacement.id
        return next
      })
      return replacement ? `c:${replacement.id}` : null
    })
  }

  const handleRemoveChannel = (id: string) => {
    setPinnedChannelIds((prev) => prev.filter((x) => x !== id))
    setVisibleChannelIds((prev) => (prev.length < CHANNEL_SLOTS && !prev.includes(id) ? [...prev, id] : prev))
  }

  const rotateMoreTitles = () => {
    const sel = new Set(likedTitleIds)
    const vis = new Set(visibleTitleIds)
    const unseen = titleDeck.filter((t) => !sel.has(t.id) && !vis.has(t.id))
    const next = unseen.length >= 4 ? unseen.slice(0, TITLE_SLOTS) : titleDeck.filter((t) => !sel.has(t.id)).slice(0, TITLE_SLOTS)
    setVisibleTitleIds(next.map((t) => t.id))
  }

  const rotateMoreChannels = () => {
    const sel = new Set(pinnedChannelIds)
    const vis = new Set(visibleChannelIds)
    const unseen = channelDeck.filter((c) => !sel.has(c.id) && !vis.has(c.id))
    const next = unseen.length >= 4 ? unseen.slice(0, CHANNEL_SLOTS) : channelDeck.filter((c) => !sel.has(c.id)).slice(0, CHANNEL_SLOTS)
    setVisibleChannelIds(next.map((c) => c.id))
  }

  const steps = useMemo<WizardStepKey[]>(() => {
    const out: WizardStepKey[] = ['pages']
    if (hasVod && genrePool.length > 0) out.push('genres')
    if (hasVod && titleDeck.length > 0) out.push('titles')
    if (hasSports || hasLiveTv) out.push('sports_live')
    return out
  }, [hasVod, genrePool.length, titleDeck.length, hasSports, hasLiveTv])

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
      subtitle: 'Selected pages fill your menu and Home screen. Unselected pages stay hidden — you can always add them back in Settings.',
    },
    genres: {
      eyebrow: 'STEP 2 • PICK YOUR GENRES',
      title: 'Which genres do you enjoy most?',
      subtitle: 'Picked genres fade out and instantly swap in related options from our full catalog.',
    },
    titles: {
      eyebrow: 'STEP 3 • TASTE SEEDS',
      title: 'Tap titles you have watched or liked',
      subtitle: 'Each pick fades out and brings in similar recommendations so you can keep shaping your taste.',
    },
    sports_live: {
      eyebrow: `STEP ${steps.length} • LIVE & SPORTS`,
      title: 'Choose your favourite sports, teams & channels',
      subtitle: 'Selecting a sport adapts the leagues, teams, and channels below automatically.',
    },
  }

  const header = stepMeta[currentStep]
  const visibleTitleItems = visibleTitleIds.map((id) => titleById.get(id)).filter((x): x is ApiMediaItem => Boolean(x))
  const visibleChannelItems = visibleChannelIds.map((id) => channelById.get(id)).filter((x): x is LiveChannelDTO => Boolean(x))

  const renderPickedTray = (label: string, items: Array<{ key: string; text: string; onRemove: () => void }>) => {
    if (items.length === 0) return null
    return (
      <div class="onboarding-picked-tray" aria-label={label}>
        <span class="onboarding-picked-label">{label} ({items.length})</span>
        {items.map((it) => (
          <button key={it.key} type="button" class="onboarding-picked-pill" onClick={it.onRemove}>
            ✓ {it.text} ×
          </button>
        ))}
      </div>
    )
  }

  return (
    <div ref={rootRef} class="onboarding-overlay" role="dialog" aria-modal="true" aria-label="Personalize StreamOS">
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
            <>
              {renderPickedTray(
                'Selected genres',
                preferredGenres.map((g) => ({ key: g, text: g, onRemove: () => handleRemoveGenre(g) })),
              )}
              <div class="onboarding-section-head">
                <span class="onboarding-section-label">{genrePool.length} genres available</span>
                <button
                  type="button"
                  class="onboarding-more-btn"
                  onClick={() =>
                    setVisibleGenres((prev) => pickNextBatchStrings(genrePool, prev, preferredGenres, GENRE_SLOTS))
                  }
                >
                  ↻ More options
                </button>
              </div>
              <div class="onboarding-chip-grid">
                {visibleGenres.map((genre, idx) => {
                  const slotKey = `g:${genre}`
                  const cls = `onboarding-chip${exitingKeys[slotKey] ? ' is-exiting' : ''}${enteringKeys[slotKey] ? ' is-entering' : ''}`
                  return (
                    <button
                      key={slotKey}
                      type="button"
                      data-slot-group="genre"
                      data-slot-idx={idx}
                      class={cls}
                      onClick={() => handlePickGenre(genre, idx)}
                    >
                      + {genre}
                    </button>
                  )
                })}
              </div>
            </>
          )}

          {currentStep === 'titles' && (
            <>
              {renderPickedTray(
                'Liked titles',
                likedTitleIds
                  .map((id) => titleById.get(id))
                  .filter((x): x is ApiMediaItem => Boolean(x))
                  .map((it) => ({ key: it.id, text: it.title, onRemove: () => handleRemoveTitle(it.id) })),
              )}
              <div class="onboarding-section-head">
                <span class="onboarding-section-label">{titleDeck.length} titles in your pool</span>
                <button type="button" class="onboarding-more-btn" onClick={rotateMoreTitles}>
                  ↻ More options
                </button>
              </div>
              <div class="onboarding-titles-grid">
                {visibleTitleItems.map((item, idx) => {
                  const slotKey = `t:${item.id}`
                  const isLocal = includeLocalContent && isItemLocalForRegion(item, effectiveRegion)
                  const imgSrc = sanitizeImageUrl(item.poster || item.backdrop)
                  const cls = `onboarding-title-card${exitingKeys[slotKey] ? ' is-exiting' : ''}${enteringKeys[slotKey] ? ' is-entering' : ''}`
                  return (
                    <button
                      key={slotKey}
                      type="button"
                      data-slot-group="title"
                      data-slot-idx={idx}
                      class={cls}
                      onClick={() => handlePickTitle(item, idx)}
                    >
                      <div class="onboarding-title-art">
                        {imgSrc && <img src={imgSrc} alt={item.title} loading="lazy" decoding="async" />}
                        {isLocal && <span class="onboarding-local-pill">Local</span>}
                        <span class="onboarding-title-badge">+ Pick</span>
                      </div>
                      <div class="onboarding-title-name">{item.title}</div>
                    </button>
                  )
                })}
              </div>
            </>
          )}

          {currentStep === 'sports_live' && (
            <div class="onboarding-live-sections">
              {hasSports && (
                <>
                  <div class="onboarding-section">
                    <div class="onboarding-section-head">
                      <span class="onboarding-section-label">Favourite Sports ({ONBOARDING_SPORTS_OPTIONS.length})</span>
                      <button
                        type="button"
                        class="onboarding-more-btn"
                        onClick={() =>
                          setVisibleSports((prev) =>
                            pickNextBatchStrings(ONBOARDING_SPORTS_OPTIONS, prev, preferredSports, SPORT_SLOTS),
                          )
                        }
                      >
                        ↻ More options
                      </button>
                    </div>
                    {renderPickedTray(
                      'Sports',
                      preferredSports.map((s) => ({ key: s, text: s, onRemove: () => handleRemoveSport(s) })),
                    )}
                    <div class="onboarding-chip-grid">
                      {visibleSports.map((sport, idx) => {
                        const slotKey = `s:${sport}`
                        const cls = `onboarding-chip${exitingKeys[slotKey] ? ' is-exiting' : ''}${enteringKeys[slotKey] ? ' is-entering' : ''}`
                        return (
                          <button
                            key={slotKey}
                            type="button"
                            data-slot-group="sport"
                            data-slot-idx={idx}
                            class={cls}
                            onClick={() => handlePickSport(sport, idx)}
                          >
                            + {sport}
                          </button>
                        )
                      })}
                    </div>
                  </div>

                  <div class="onboarding-section">
                    <div class="onboarding-section-head">
                      <span class="onboarding-section-label">Favourite Leagues ({leaguesPool.length})</span>
                      <button
                        type="button"
                        class="onboarding-more-btn"
                        onClick={() =>
                          setVisibleLeagues((prev) =>
                            pickNextBatchStrings(leaguesPool, prev, preferredLeagues, LEAGUE_SLOTS),
                          )
                        }
                      >
                        ↻ More options
                      </button>
                    </div>
                    {renderPickedTray(
                      'Leagues',
                      preferredLeagues.map((l) => ({ key: l, text: l, onRemove: () => handleRemoveLeague(l) })),
                    )}
                    <div class="onboarding-chip-grid">
                      {visibleLeagues.map((league, idx) => {
                        const slotKey = `l:${league}`
                        const cls = `onboarding-chip${exitingKeys[slotKey] ? ' is-exiting' : ''}${enteringKeys[slotKey] ? ' is-entering' : ''}`
                        return (
                          <button
                            key={slotKey}
                            type="button"
                            data-slot-group="league"
                            data-slot-idx={idx}
                            class={cls}
                            onClick={() => handlePickLeague(league, idx)}
                          >
                            + {league}
                          </button>
                        )
                      })}
                    </div>
                  </div>

                  <div class="onboarding-section">
                    <div class="onboarding-section-head">
                      <span class="onboarding-section-label">Favourite Teams ({teamsPool.length})</span>
                      <button
                        type="button"
                        class="onboarding-more-btn"
                        onClick={() =>
                          setVisibleTeams((prev) => pickNextBatchStrings(teamsPool, prev, favoriteTeams, TEAM_SLOTS))
                        }
                      >
                        ↻ More options
                      </button>
                    </div>
                    {renderPickedTray(
                      'Teams',
                      favoriteTeams.map((t) => ({ key: t, text: t, onRemove: () => handleRemoveTeam(t) })),
                    )}
                    <div class="onboarding-chip-grid">
                      {visibleTeams.map((team, idx) => {
                        const slotKey = `tm:${team}`
                        const cls = `onboarding-chip${exitingKeys[slotKey] ? ' is-exiting' : ''}${enteringKeys[slotKey] ? ' is-entering' : ''}`
                        return (
                          <button
                            key={slotKey}
                            type="button"
                            data-slot-group="team"
                            data-slot-idx={idx}
                            class={cls}
                            onClick={() => handlePickTeam(team, idx)}
                          >
                            + {team}
                          </button>
                        )
                      })}
                    </div>
                  </div>
                </>
              )}

              {hasLiveTv && channelDeck.length > 0 && (
                <div class="onboarding-section">
                  <div class="onboarding-section-head">
                    <span class="onboarding-section-label">Pin Live TV Channels ({channelDeck.length})</span>
                    <button type="button" class="onboarding-more-btn" onClick={rotateMoreChannels}>
                      ↻ More options
                    </button>
                  </div>
                  {renderPickedTray(
                    'Pinned',
                    pinnedChannelIds
                      .map((id) => channelById.get(id))
                      .filter((x): x is LiveChannelDTO => Boolean(x))
                      .map((ch) => ({
                        key: ch.id,
                        text: cleanChannelDisplayName(ch.name),
                        onRemove: () => handleRemoveChannel(ch.id),
                      })),
                  )}
                  <div class="onboarding-chip-grid">
                    {visibleChannelItems.map((ch, idx) => {
                      const slotKey = `c:${ch.id}`
                      const label = cleanChannelDisplayName(ch.name)
                      const isLocalCh = includeLocalContent && isChannelLocalForRegion(ch, effectiveRegion)
                      const cls = `onboarding-chip${exitingKeys[slotKey] ? ' is-exiting' : ''}${enteringKeys[slotKey] ? ' is-entering' : ''}`
                      return (
                        <button
                          key={slotKey}
                          type="button"
                          data-slot-group="channel"
                          data-slot-idx={idx}
                          class={cls}
                          onClick={() => handlePickChannel(ch, idx)}
                        >
                          + {label}
                          {isLocalCh ? ' · Local' : ''}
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
