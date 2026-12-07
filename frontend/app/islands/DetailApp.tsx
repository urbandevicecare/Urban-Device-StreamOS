import { useEffect, useRef, useState } from 'hono/jsx'
import { ApiClient, type AnimeEpisodeDTO, type ApiMediaItem, type TraktNextEpisodeDTO } from '../data/apiClient'
import type { Episode } from '../data/catalog'
import { resolveEpisodePlayback } from '../data/episodeResolver'
import { isTvEnvironment, sortEpisodesAscending, tvScrollBehavior } from '../data/tvEnv'
import FilterSelect from './FilterSelect'
import MediaPlayerStage, { type ActivePlayerPayload } from './MediaPlayerStage'

interface DetailAppProps {
  item: ApiMediaItem
  suggestions: ApiMediaItem[]
  nextEpisode?: TraktNextEpisodeDTO
}

function setAmbient(color: string) {
  if (typeof document !== 'undefined') {
    if (isTvEnvironment()) return
    document.documentElement.style.setProperty('--ambient-color', color)
  }
}

export default function DetailApp({ item, suggestions, nextEpisode }: DetailAppProps) {
  const seasons = item.episodes ? [...new Set(item.episodes.map((ep) => ep.season))] : []
  const [activeSeason, setActiveSeason] = useState<number>(seasons[0] ?? 1)
  const [episodePage, setEpisodePage] = useState<number>(0)
  const [episodeQuery, setEpisodeQuery] = useState<string>('')
  const [episodesState, setEpisodesState] = useState<Array<Episode & { target?: string }>>(item.episodes ?? [])
  const [isLoggedIn, setIsLoggedIn] = useState<boolean>(false)
  const [inMyList, setInMyList] = useState<boolean>(false)
  const [isFavorite, setIsFavorite] = useState<boolean>(false)
  const [userRating, setUserRating] = useState<number>(0)
  const [showProgressMap, setShowProgressMap] = useState<Record<string, { progressPct: number; completed: boolean }>>({})
  const [nextUnwatched, setNextUnwatched] = useState<{ season: number; episode: number; title?: string } | null>(null)

  const [playerState, setPlayerState] = useState<ActivePlayerPayload | null>(null)
  const [activeEpNum, setActiveEpNum] = useState<number>(1)
  const [mirrors, setMirrors] = useState<string[]>([])
  const [activeMirrorIdx, setActiveMirrorIdx] = useState<number>(0)
  const [resolving, setResolving] = useState<boolean>(false)
  const [playerError, setPlayerError] = useState<string>('')
  const [playerFullscreen, setPlayerFullscreen] = useState<boolean>(false)
  const [tvHudVisible, setTvHudVisible] = useState<boolean>(true)
  const autoplayPendingRef = useRef<boolean>(false)
  const retriedAhRef = useRef<boolean>(false)
  const playerSlotRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search)
      autoplayPendingRef.current = params.get('autoplay') === '1'
    }
    setAmbient(item.ambient || 'rgba(88, 108, 148, 0.28)')
    void ApiClient.getMe()
      .then(async (me) => {
        const loggedIn = Boolean(me.authenticated && me.user)
        setIsLoggedIn(loggedIn)
        if (!loggedIn) return
        const [listsRes, progRes, ratRes] = await Promise.allSettled([
          ApiClient.getLists(),
          ApiClient.getShowProgress(item.id),
          ApiClient.getRating(item.id),
        ])
        if (listsRes.status === 'fulfilled' && listsRes.value) {
          if (listsRes.value.myList) setInMyList(listsRes.value.myList.includes(item.id))
          if (listsRes.value.favorites) setIsFavorite(listsRes.value.favorites.includes(item.id))
        }
        if (progRes.status === 'fulfilled' && progRes.value) {
          const map: Record<string, { progressPct: number; completed: boolean }> = {}
          for (const ep of progRes.value.episodes ?? []) {
            map[`${ep.season}-${ep.episode}`] = { progressPct: ep.progressPct, completed: ep.completed }
          }
          setShowProgressMap(map)
          setNextUnwatched(progRes.value.nextUnwatched ?? null)
        }
        if (ratRes.status === 'fulfilled' && ratRes.value) {
          setUserRating(ratRes.value.rating || 0)
        }
      })
      .catch(() => {})

    if ((item.provider === 'ah' || item.provider === 'ld') && item.detailUrl) {
      void ApiClient.getAnimeDetails(item.provider, item.detailUrl)
        .then((res) => {
          const mapped = (res.details?.episodes ?? []).map((e: AnimeEpisodeDTO) => ({
            season: 1,
            ep: e.numericNum || 1,
            title: e.title,
            duration: e.timeAgo || '24m',
            progress: 0,
            target: e.target,
          }))
          if (mapped.length > 0) {
            setEpisodesState(mapped)
          }
        })
        .catch(() => {})
    }
  }, [item.id, item.ambient, item.provider, item.detailUrl])

  const closePlayer = () => {
    if (typeof document !== 'undefined' && document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {})
    }
    setPlayerFullscreen(false)
    setPlayerState(null)
    setPlayerError('')
    setResolving(false)
  }

  const toggleFullscreen = () => {
    if (playerFullscreen) {
      if (typeof document !== 'undefined' && document.fullscreenElement) {
        void document.exitFullscreen().catch(() => {})
      }
      setPlayerFullscreen(false)
      return
    }
    setPlayerFullscreen(true)
    if (!isTvEnvironment() && !window.AndroidHub && playerSlotRef.current?.requestFullscreen) {
      void playerSlotRef.current.requestFullscreen().catch(() => {})
    }
  }

  useEffect(() => {
    const onFsChange = () => {
      if (typeof document !== 'undefined' && !document.fullscreenElement) {
        setPlayerFullscreen(false)
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (document.activeElement?.tagName === 'INPUT' || document.activeElement?.tagName === 'SELECT') return
      if (e.key === 'Escape') {
        if (playerFullscreen) {
          toggleFullscreen()
        } else if (playerState) {
          closePlayer()
        } else {
          window.location.href = '/'
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    document.addEventListener('fullscreenchange', onFsChange)
    window.handleBack = () => {
      if (playerFullscreen) {
        toggleFullscreen()
        return true
      }
      if (playerState) {
        closePlayer()
        return true
      }
      window.location.href = '/'
      return true
    }
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('fullscreenchange', onFsChange)
      delete window.handleBack
    }
  }, [playerState, playerFullscreen])

  const metaParts: (string | number)[] = [item.rating, item.year]
  if (item.seasonsCount) metaParts.push(`${item.seasonsCount} Season${item.seasonsCount > 1 ? 's' : ''}`)
  if (item.episodesCount > 1) metaParts.push(`${item.episodesCount} Episodes`)
  if (item.duration) metaParts.push(item.duration)

  const startEpisodePlayback = async (
    data: { title: string; subtitle: string; progress: number; timeText: string },
    ep?: Episode & { target?: string },
  ) => {
    let activeEps = episodesState
    if (activeEps.length === 0 && (item.provider === 'ah' || item.provider === 'ld') && item.detailUrl) {
      setResolving(true)
      setPlayerError('')
      setPlayerState({
        ...data,
        backdrop: item.backdrop || item.poster,
        mediaItemId: item.id,
        mediaItem: item,
        episodes: [],
        activeEpNum: 1,
      })
      try {
        const res = await ApiClient.getAnimeDetails(item.provider, item.detailUrl)
        const mapped = (res.details?.episodes ?? []).map((e: AnimeEpisodeDTO) => ({
          season: 1,
          ep: e.numericNum || 1,
          title: e.title,
          duration: e.timeAgo || '24m',
          progress: 0,
          target: e.target,
        }))
        if (mapped.length > 0) {
          activeEps = mapped
          setEpisodesState(mapped)
        }
      } catch {
        // Fallback to direct mediaItem.sources below
      }
    }

    const orderedAsc = sortEpisodesAscending(activeEps)
    const targetEp = ep ?? orderedAsc[0] ?? activeEps[0]
    const epNum = targetEp?.ep ?? 1
    const epSeason = targetEp?.season ?? activeSeason

    retriedAhRef.current = false
    setActiveEpNum(epNum)
    setPlayerError('')
    setResolving(Boolean(targetEp?.target && (item.provider === 'ah' || item.provider === 'ld')))
    setPlayerState({
      ...data,
      subtitle: targetEp ? `S${targetEp.season} E${targetEp.ep} • ${targetEp.title}` : data.subtitle,
      backdrop: item.backdrop || item.poster,
      mediaItemId: item.id,
      mediaItem: item,
      episodes: activeEps,
      activeEpNum: epNum,
      streamUrl: undefined,
      sourceType: undefined,
      mirrors: undefined,
    })

    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: tvScrollBehavior() })
    }

    let resolvedEp = targetEp
    let outcome = await resolveEpisodePlayback({
      provider: item.provider,
      target: targetEp?.target,
      referer: item.detailUrl ?? '',
      mediaItem: item,
      episode: targetEp,
      fallbackSeason: epSeason,
      fallbackEpNum: epNum,
    })

    // When clicking general PLAY and Ep 1 has only dead embeds, fall back to latest episode or synced sources
    if (!ep && (!outcome.ok || outcome.urls.length === 0)) {
      const latestEp = activeEps[0]
      if (latestEp && latestEp.ep !== epNum && latestEp.target && (item.provider === 'ah' || item.provider === 'ld')) {
        const latestOutcome = await resolveEpisodePlayback({
          provider: item.provider,
          target: latestEp.target,
          referer: item.detailUrl ?? '',
          mediaItem: item,
          episode: latestEp,
          fallbackSeason: latestEp.season ?? epSeason,
          fallbackEpNum: latestEp.ep,
        })
        if (latestOutcome.ok && latestOutcome.urls.length > 0) {
          resolvedEp = latestEp
          outcome = latestOutcome
          setActiveEpNum(latestEp.ep)
        }
      }
      if ((!outcome.ok || outcome.urls.length === 0) && item.sources && item.sources.length > 0) {
        const srcUrls = item.sources.map((s) => s.url).filter(Boolean)
        if (srcUrls.length > 0) {
          outcome = {
            ok: true,
            urls: srcUrls,
            sourceType: item.sources[0].sourceType,
          }
          const srcEp = item.sources[0].episode ?? epNum
          setActiveEpNum(srcEp)
        }
      }
    }

    setResolving(false)
    if (!outcome.ok || outcome.urls.length === 0) {
      setMirrors([])
      setPlayerError(outcome.errorMsg ?? 'No playable stream available.')
      return
    }
    setMirrors(outcome.urls)
    setActiveMirrorIdx(0)
    const activeNum = resolvedEp?.ep ?? epNum
    setPlayerState((prev) =>
      prev
        ? {
            ...prev,
            subtitle: resolvedEp ? `S${resolvedEp.season} E${resolvedEp.ep} • ${resolvedEp.title}` : prev.subtitle,
            streamUrl: outcome.urls[0],
            sourceType: outcome.sourceType,
            mirrors: outcome.urls,
            activeEpNum: activeNum,
          }
        : prev,
    )
  }

  useEffect(() => {
    if (!autoplayPendingRef.current || playerState) return
    const needsRemoteEps = (item.provider === 'ah' || item.provider === 'ld') && Boolean(item.detailUrl)
    if (needsRemoteEps && episodesState.length === 0) return

    autoplayPendingRef.current = false
    const orderedAsc = sortEpisodesAscending(episodesState)
    const targetEp = nextUnwatched
      ? episodesState.find((ep) => ep.season === nextUnwatched.season && ep.ep === nextUnwatched.episode) ?? orderedAsc[0]
      : orderedAsc[0]

    void startEpisodePlayback(
      {
        title: item.title,
        subtitle: targetEp
          ? `S${targetEp.season} E${targetEp.ep} • ${targetEp.title}`
          : item.episodes
            ? `Season ${activeSeason}`
            : item.type,
        progress: 15,
        timeText: item.duration || 'HD',
      },
      targetEp,
    )
  }, [episodesState.length, item.id])

  const orderedAsc = sortEpisodesAscending(episodesState)
  const curEpIdx = orderedAsc.findIndex((e) => e.ep === activeEpNum)
  const prevEp = curEpIdx > 0 ? orderedAsc[curEpIdx - 1] : undefined
  const nextEp = curEpIdx >= 0 && curEpIdx < orderedAsc.length - 1 ? orderedAsc[curEpIdx + 1] : undefined
  const nextSuggestion = !nextEp ? suggestions[0] : undefined

  const playEpisodeObj = (ep: Episode & { target?: string }) => {
    void startEpisodePlayback(
      {
        title: item.title,
        subtitle: `S${ep.season} E${ep.ep} • ${ep.title}`,
        progress: ep.progress || 15,
        timeText: ep.duration || 'HD',
      },
      ep,
    )
  }

  const handlePreviousMedia = prevEp ? () => playEpisodeObj(prevEp) : undefined
  const handleNextMedia = nextEp
    ? () => playEpisodeObj(nextEp)
    : nextSuggestion
      ? () => {
          window.location.href = `/title/${nextSuggestion.id}?autoplay=1`
        }
      : undefined

  const selectMirror = (idx: number) => {
    if (idx < 0 || idx >= mirrors.length) return
    setActiveMirrorIdx(idx)
    setPlayerState((prev) => (prev ? { ...prev, streamUrl: mirrors[idx] } : prev))
  }

  const handlePlaybackFailed = async (reason: string, failedUrl?: string) => {
    if (mirrors.length > activeMirrorIdx + 1) {
      selectMirror(activeMirrorIdx + 1)
      return
    }
    if (!retriedAhRef.current && item.provider === 'ah' && item.detailUrl) {
      retriedAhRef.current = true
      try {
        const det = await ApiClient.getAnimeDetails('ah', item.detailUrl)
        const targetEp = (det.details?.episodes ?? []).find((e) => (e.numericNum || 1) === activeEpNum)
        if (targetEp?.target) {
          await startEpisodePlayback(
            {
              title: item.title,
              subtitle: `S1 E${targetEp.numericNum || 1} • ${targetEp.title}`,
              progress: 15,
              timeText: targetEp.timeAgo || '24m',
            },
            {
              season: 1,
              ep: targetEp.numericNum || 1,
              title: targetEp.title,
              duration: targetEp.timeAgo || '24m',
              progress: 0,
              target: targetEp.target,
            },
          )
          return
        }
      } catch {
        // Fall through to failure telemetry
      }
    }
    void ApiClient.reportPlaybackHealth({
      kind: 'media',
      id: item.id,
      streamUrl: failedUrl || playerState?.streamUrl,
      status: 'failed',
      reason,
    })
      .then((res) => {
        if (res.deactivated || res.deleted) {
          setPlayerError('Offline stream detected — automatically hidden from catalog.')
        }
      })
      .catch(() => {})
  }

  const isPlayingInline = Boolean(playerState)

  return (
    <main class="detail-view" aria-label="Title details">
      <div class="detail-top-slot">
        {/* Poster / Backdrop Hero (closes from bottom when Play starts) */}
        <div class={`detail-stage-panel${isPlayingInline ? ' is-exited' : ''}`} aria-hidden={isPlayingInline}>
          <div class="detail-hero">
            <div class="detail-backdrop">
              <img src={item.backdrop || item.poster} alt={item.title} decoding="async" />
            </div>

            <div class="detail-header-bar">
              <a href="/" class="back-btn">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="m15 18-6-6 6-6" />
                </svg>
                Back
              </a>
            </div>

            <div class="detail-content">
              <div class="hero-badge-row">
                <span class="badge-tag">{item.type.toUpperCase()}</span>
                <span class="badge-genre">{item.genres.join(' • ').toUpperCase()}</span>
              </div>
              <h1 class="detail-title" tabindex={-1}>
                {item.title}
              </h1>
              <div class="hero-meta">{metaParts.join('  •  ')}</div>
              <p class="detail-desc">{item.desc}</p>

              <div class="detail-extra-meta">
                <span>
                  Studio: <strong>{item.studio}</strong>
                </span>
                <span>
                  Format: <strong>{item.quality}</strong>
                </span>
                {nextEpisode && (
                  <span>
                    Next Ep:{' '}
                    <strong>
                      S{nextEpisode.season}E{nextEpisode.episode}
                      {nextEpisode.firstAired ? ` • ${nextEpisode.firstAired.slice(0, 10)}` : ''}
                    </strong>
                  </span>
                )}
              </div>

              <div class="hero-actions detail-hero-actions-row">
                {(() => {
                  const defaultEp = nextUnwatched
                    ? episodesState.find((ep) => ep.season === nextUnwatched.season && ep.ep === nextUnwatched.episode) ??
                      orderedAsc[0]
                    : orderedAsc[0]
                  const playLabel =
                    nextUnwatched && episodesState.length > 0
                      ? `Play Next: S${nextUnwatched.season} E${nextUnwatched.episode}`
                      : 'PLAY'
                  return (
                    <button
                      type="button"
                      class="btn-primary"
                      onClick={() =>
                        void startEpisodePlayback(
                          {
                            title: item.title,
                            subtitle: defaultEp
                              ? `S${defaultEp.season} E${defaultEp.ep} • ${defaultEp.title}`
                              : item.episodes
                                ? `Season ${activeSeason}`
                                : item.type,
                            progress: 25,
                            timeText: item.duration || 'HD',
                          },
                          defaultEp,
                        )
                      }
                    >
                      <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                        <polygon points="5 3 19 12 5 21 5 3" />
                      </svg>
                      {playLabel}
                    </button>
                  )
                })()}

                {isLoggedIn ? (
                  <>
                    <button
                      type="button"
                      class="btn-secondary"
                      onClick={() => {
                        setInMyList(!inMyList)
                        void ApiClient.toggleList(item.id, 'mylist').catch(() => {})
                      }}
                    >
                      <span>{inMyList ? '✓' : '+'}</span> <span>{inMyList ? 'IN MY LIST' : 'MY LIST'}</span>
                    </button>
                    <button
                      type="button"
                      class={`btn-icon-circle${isFavorite ? ' active' : ''}`}
                      aria-label="Toggle favorite"
                      onClick={() => {
                        setIsFavorite(!isFavorite)
                        void ApiClient.toggleList(item.id, 'favorite').catch(() => {})
                      }}
                    >
                      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                        <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z" />
                      </svg>
                    </button>
                    <select
                      class="tv-filter-select"
                      aria-label="Rate this title"
                      value={String(userRating)}
                      onChange={(e) => {
                        const val = Number((e.target as HTMLSelectElement).value)
                        setUserRating(val)
                        void ApiClient.setRating(item.id, val).catch(() => {})
                      }}
                    >
                      <option value="0">{userRating > 0 ? 'Clear Rating' : '★ Rate'}</option>
                      {[10, 9, 8, 7, 6, 5, 4, 3, 2, 1].map((n) => (
                        <option key={n} value={String(n)}>
                          ★ {n}/10
                        </option>
                      ))}
                    </select>
                  </>
                ) : (
                  <a href={`/account?next=${encodeURIComponent(`/title/${item.id}`)}`} class="btn-secondary">
                    Sign in to Save
                  </a>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Theater Player Drawer (slides up in-place of the poster/title when Play is clicked) */}
        <div
          ref={playerSlotRef}
          class={`detail-player-drawer${isPlayingInline ? (playerFullscreen ? ' is-open watch-tv-fullscreen' : ' is-open') : ''}`}
          aria-hidden={!isPlayingInline}
        >
          {isPlayingInline && playerState && (
            <div class="cinema-theater-wrap">
              <div class={playerFullscreen ? `cinema-topbar tv-hud-overlay${tvHudVisible ? '' : ' is-hidden'}` : 'cinema-topbar'}>
                <div class="cinema-topbar-left">
                  <button
                    type="button"
                    class="btn-secondary compact-btn"
                    onClick={() => (playerFullscreen ? toggleFullscreen() : closePlayer())}
                  >
                    ← Back
                  </button>
                  <div class="cinema-topbar-titles">
                    <span class="cinema-now-title">{playerState.title}</span>
                    <span class="cinema-now-sub">{playerState.subtitle}</span>
                  </div>
                </div>
                <div class="cinema-topbar-right">
                  {mirrors.length > 1 && (
                    <div class="filter-pill" aria-label="Server mirrors">
                      {mirrors.map((_, idx) => (
                        <button
                          key={idx}
                          type="button"
                          class={`filter-btn${activeMirrorIdx === idx ? ' active' : ''}`}
                          onClick={() => selectMirror(idx)}
                        >
                          Server {idx + 1}
                        </button>
                      ))}
                    </div>
                  )}
                  {isLoggedIn && (
                    <button
                      type="button"
                      class="btn-secondary compact-btn"
                      onClick={() => {
                        setInMyList(!inMyList)
                        void ApiClient.toggleList(item.id, 'mylist').catch(() => {})
                      }}
                    >
                      {inMyList ? '✓ In My List' : '+ My List'}
                    </button>
                  )}
                  <button type="button" class="btn-secondary compact-btn" onClick={toggleFullscreen}>
                    {playerFullscreen ? 'Cinema View' : 'Fullscreen'}
                  </button>
                </div>
              </div>

              <div class="cinema-theater-stage">
                <MediaPlayerStage
                  playerData={playerState}
                  isTV={playerFullscreen || isTvEnvironment()}
                  isFullscreen={playerFullscreen}
                  inlineFocusScope={!playerFullscreen}
                  loading={resolving}
                  errorMsg={playerError}
                  onTvHudVisibilityChange={setTvHudVisible}
                  onToggleFullscreen={toggleFullscreen}
                  onPrevious={handlePreviousMedia}
                  onNext={handleNextMedia}
                  onPlaybackOk={(url) => {
                    void ApiClient.reportPlaybackHealth({
                      kind: 'media',
                      id: item.id,
                      streamUrl: url,
                      status: 'ok',
                    }).catch(() => {})
                  }}
                  onPlaybackFailed={(reason, url) => void handlePlaybackFailed(reason, url)}
                  onProgressUpdate={
                    isLoggedIn
                      ? (info) => {
                          void ApiClient.recordProgress({
                            mediaItemId: item.id,
                            season: 1,
                            episode: activeEpNum,
                            progressSeconds: Math.floor(info.currentTime),
                            durationSeconds: Math.floor(info.duration),
                            progressPct: Math.max(1, Math.min(100, Math.round(info.progressPct))),
                            action: info.action,
                          }).catch(() => {})
                        }
                      : undefined
                  }
                />
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Compact Pill-Shaped Episodes Panel (Right-click toggles watched) */}
      {episodesState.length > 0 && (() => {
        const seasonEps = episodesState.filter((ep) => ep.season === activeSeason)
        const PAGE_SIZE = 24
        const totalPages = Math.ceil(seasonEps.length / PAGE_SIZE)
        const q = episodeQuery.trim().toLowerCase()
        const filteredEps = q
          ? seasonEps.filter(
              (ep) =>
                String(ep.ep) === q ||
                `e${ep.ep}`.includes(q) ||
                ep.title.toLowerCase().includes(q),
            )
          : seasonEps.slice(episodePage * PAGE_SIZE, (episodePage + 1) * PAGE_SIZE)

        const toggleWatched = (season: number, epNum: number) => {
          const key = `${season}-${epNum}`
          const existingProg = showProgressMap[key]?.completed
            ? 100
            : (showProgressMap[key]?.progressPct ?? episodesState.find((ep) => ep.season === season && ep.ep === epNum)?.progress ?? 0)
          const nextWatched = existingProg !== 100
          setShowProgressMap((prev) => ({
            ...prev,
            [key]: { progressPct: nextWatched ? 100 : 0, completed: nextWatched },
          }))
          setEpisodesState((prev) =>
            prev.map((ep) =>
              ep.season === season && ep.ep === epNum
                ? { ...ep, progress: nextWatched ? 100 : 0 }
                : ep,
            ),
          )
          if (isLoggedIn) {
            void ApiClient.setEpisodeWatched(item.id, season, epNum, nextWatched).catch(() => {})
          }
        }

        return (
          <section class="detail-section cinema-episodes-panel">
            <div class="section-header">
              <h2 class="section-title">Episodes ({seasonEps.length})</h2>
              <div class="episode-controls">
                {seasons.length > 1 ? (
                  <FilterSelect
                    label="Select season"
                    value={String(activeSeason)}
                    options={seasons.map((s) => ({ value: String(s), label: `Season ${s}` }))}
                    onChange={(val) => {
                      setActiveSeason(Number(val))
                      setEpisodePage(0)
                      setEpisodeQuery('')
                    }}
                  />
                ) : (
                  <span class="badge-tag">Season {activeSeason}</span>
                )}

                {totalPages > 1 && !q && (
                  <FilterSelect
                    label="Episode range"
                    value={String(episodePage)}
                    options={Array.from({ length: totalPages }, (_, idx) => {
                      const start = idx * PAGE_SIZE + 1
                      const end = Math.min((idx + 1) * PAGE_SIZE, seasonEps.length)
                      return { value: String(idx), label: `Episodes ${start}–${end}` }
                    })}
                    onChange={(val) => setEpisodePage(Number(val))}
                  />
                )}

                {seasonEps.length > 12 && (
                  <input
                    type="search"
                    class="episode-jump-input"
                    placeholder="Jump to Ep # or title..."
                    aria-label="Jump to episode number or title"
                    value={episodeQuery}
                    onInput={(e) => setEpisodeQuery((e.target as HTMLInputElement).value)}
                  />
                )}
              </div>
            </div>
            <div class="cinema-episodes-grid detail-episodes-grid">
              {filteredEps.map((ep) => {
                const rowKey = `${ep.season}-${ep.ep}`
                const synced = showProgressMap[rowKey]
                const effProg = synced ? (synced.completed ? 100 : synced.progressPct) : ep.progress
                const isWatched = effProg === 100
                const inProgress = effProg > 0 && effProg < 100
                const isActive = isPlayingInline && ep.ep === activeEpNum
                return (
                  <button
                    key={rowKey}
                    type="button"
                    class={`cinema-ep-btn compact-ep-pill interactive-card${isActive ? ' active' : ''}${isWatched ? ' is-watched' : ''}`}
                    title={`${ep.title} • Click to play • Right-click to toggle watched`}
                    aria-label={`Episode ${ep.ep}: ${ep.title}`}
                    onContextMenu={(e) => {
                      e.preventDefault()
                      toggleWatched(ep.season, ep.ep)
                    }}
                    onClick={() => playEpisodeObj(ep)}
                  >
                    <span class="cinema-ep-num">
                      {isWatched ? '✓ ' : ''}EP {ep.ep}
                    </span>
                  </button>
                )
              })}
            </div>
          </section>
        )
      })()}

      {/* Suggestions Section */}
      <section class="detail-section">
        <div class="section-header">
          <h2 class="section-title">More Like This</h2>
        </div>
        <div class="suggestions-grid">
          {suggestions.map((sug) => {
            const detailText = sug.episodesCount > 1 ? `${sug.episodesCount} Episodes` : sug.duration || sug.type
            return (
              <a
                key={sug.id}
                href={`/title/${sug.id}`}
                class="poster-card interactive-card"
                onMouseEnter={() => setAmbient(sug.ambient)}
                onMouseLeave={() => setAmbient(item.ambient)}
              >
                <div class="card-frame movie-tall-frame">
                  <img src={sug.poster} alt={sug.title} loading="lazy" decoding="async" />
                  <div class="hover-overlay">
                    <div class="hover-overlay-meta">
                      {sug.year} • {sug.rating}
                    </div>
                    <div class="hover-overlay-sub">
                      {sug.genres.join(' • ')} • {detailText}
                    </div>
                  </div>
                </div>
                <div class="poster-name">{sug.title}</div>
              </a>
            )
          })}
        </div>
      </section>
    </main>
  )
}
