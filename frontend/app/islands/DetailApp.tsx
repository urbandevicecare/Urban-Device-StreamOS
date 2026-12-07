import { useEffect, useRef, useState } from 'hono/jsx'
import { ApiClient, type AnimeEpisodeDTO, type ApiMediaItem, type TraktNextEpisodeDTO } from '../data/apiClient'
import type { Episode } from '../data/catalog'
import type { ActivePlayerPayload } from './MediaPlayerStage'
import WatchPlayerView from './WatchPlayerView'

interface DetailAppProps {
  item: ApiMediaItem
  suggestions: ApiMediaItem[]
  nextEpisode?: TraktNextEpisodeDTO
}

function setAmbient(color: string) {
  if (typeof document !== 'undefined') {
    if (document.documentElement.classList.contains('tv-mode')) return
    document.documentElement.style.setProperty('--ambient-color', color)
  }
}

export default function DetailApp({ item, suggestions, nextEpisode }: DetailAppProps) {
  const seasons = item.episodes ? [...new Set(item.episodes.map((ep) => ep.season))] : []
  const [activeSeason, setActiveSeason] = useState<number>(seasons[0] ?? 1)
  const [episodePage, setEpisodePage] = useState<number>(0)
  const [episodeQuery, setEpisodeQuery] = useState<string>('')
  const [episodesState, setEpisodesState] = useState<Array<Episode & { target?: string }>>(item.episodes ?? [])
  const [swipeState, setSwipeState] = useState<{ key: string; dx: number } | null>(null)
  const swipeOriginRef = useRef<{ key: string; startX: number; season: number; ep: number } | null>(null)
  const [isLoggedIn, setIsLoggedIn] = useState<boolean>(false)
  const [inMyList, setInMyList] = useState<boolean>(false)
  const [isFavorite, setIsFavorite] = useState<boolean>(false)
  const [userRating, setUserRating] = useState<number>(0)
  const [showProgressMap, setShowProgressMap] = useState<Record<string, { progressPct: number; completed: boolean }>>({})
  const [nextUnwatched, setNextUnwatched] = useState<{ season: number; episode: number; title?: string } | null>(null)
  const [activeWatch, setActiveWatch] = useState<ActivePlayerPayload | null>(null)

  useEffect(() => {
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
          if (res.details?.episodes?.length) {
            setEpisodesState(
              res.details.episodes.map((e: AnimeEpisodeDTO) => ({
                season: 1,
                ep: e.numericNum || 1,
                title: e.title,
                duration: e.timeAgo || '24m',
                progress: 0,
                target: e.target,
              })),
            )
          }
        })
        .catch(() => {})
    }
  }, [item.id, item.ambient, item.provider, item.detailUrl])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (activeWatch) return
      if (document.activeElement?.tagName === 'INPUT' || document.activeElement?.tagName === 'SELECT') return
      if (e.key === 'Escape') {
        window.location.href = '/'
      }
    }
    window.addEventListener('keydown', onKeyDown)
    if (!activeWatch) {
      window.handleBack = () => {
        window.location.href = '/'
        return true
      }
    }
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      if (!activeWatch) {
        delete window.handleBack
      }
    }
  }, [activeWatch])

  const metaParts: (string | number)[] = [item.rating, item.year]
  if (item.seasonsCount) metaParts.push(`${item.seasonsCount} Season${item.seasonsCount > 1 ? 's' : ''}`)
  if (item.episodesCount > 1) metaParts.push(`${item.episodesCount} Episodes`)
  if (item.duration) metaParts.push(item.duration)

  const openPlayer = async (
    data: { title: string; subtitle: string; progress: number; timeText: string },
    ep?: Episode & { target?: string },
  ) => {
    const targetEp = ep ?? episodesState[0]
    const fallbackSrc = item.sources?.find(
      (s) => !targetEp || (s.season === targetEp.season && s.episode === targetEp.ep),
    ) ?? item.sources?.[0]

    let streamUrl = fallbackSrc?.url
    let sourceType = fallbackSrc?.sourceType
    let mirrors: string[] | undefined = streamUrl ? [streamUrl] : undefined

    if (targetEp?.target && (item.provider === 'ah' || item.provider === 'ld')) {
      try {
        const res = await ApiClient.resolveAnimeStream(item.provider, targetEp.target, item.detailUrl ?? '')
        if (res.stream?.urls?.length) {
          streamUrl = res.stream.urls[0]
          sourceType = res.stream.streamType
          mirrors = res.stream.urls
        }
      } catch {
        // WatchPlayerView can also resolve/report cleanly
      }
    }

    void ApiClient.recordProgress({
      mediaItemId: item.id,
      season: targetEp?.season ?? activeSeason,
      episode: targetEp?.ep ?? 1,
      progressPct: Math.max(15, data.progress || 15),
    }).catch(() => {})

    setActiveWatch({
      ...data,
      backdrop: item.backdrop || item.poster,
      mediaItemId: item.id,
      mediaItem: item,
      episodes: episodesState,
      activeEpNum: targetEp?.ep ?? 1,
      streamUrl,
      sourceType,
      mirrors,
    })
    if (typeof window !== 'undefined') {
      window.scrollTo({ top: 0, behavior: 'smooth' })
    }
  }

  if (activeWatch) {
    return (
      <main class="view-container">
        <WatchPlayerView
          initial={activeWatch}
          liveChannels={[]}
          relatedItems={suggestions}
          isLoggedIn={isLoggedIn}
          inMyList={inMyList}
          onToggleMyList={(id) => {
            setInMyList((prev) => !prev)
            void ApiClient.toggleList(id, 'mylist').catch(() => {})
          }}
          onSelectChannel={() => {}}
          onSelectItem={(nextItem) => {
            window.location.href = `/title/${nextItem.id}`
          }}
          onItemDeactivated={() => {
            window.location.href = '/'
          }}
          onClose={() => setActiveWatch(null)}
        />
      </main>
    )
  }

  return (
    <>
      <main class="detail-view" aria-label="Title details">
        <div class="detail-hero">
          <div class="detail-backdrop">
            <img src={item.backdrop || item.poster} alt={item.title} />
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

            <div class="hero-actions">
              {(() => {
                const targetNextEp = nextUnwatched
                  ? episodesState.find((ep) => ep.season === nextUnwatched.season && ep.ep === nextUnwatched.episode) ??
                    episodesState[0]
                  : episodesState[0]
                const playLabel =
                  nextUnwatched && episodesState.length > 0
                    ? `Play Next: S${nextUnwatched.season} E${nextUnwatched.episode}`
                    : 'PLAY'
                return (
                  <button
                    type="button"
                    class="btn-primary"
                    onClick={() =>
                      openPlayer(
                        {
                          title: item.title,
                          subtitle: targetNextEp
                            ? `S${targetNextEp.season} E${targetNextEp.ep} • ${targetNextEp.title}`
                            : item.episodes
                              ? `Season ${activeSeason}`
                              : item.type,
                          progress: 25,
                          timeText: item.duration ? `32:10 / ${item.duration}` : '07:12 / 24:00',
                        },
                        targetNextEp,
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
                    class="season-select"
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

        {/* Episodes Section (if available) */}
        {episodesState.length > 0 && (() => {
          const seasonEps = episodesState.filter((ep) => ep.season === activeSeason)
          const PAGE_SIZE = 25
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
            <section class="detail-section">
              <div class="section-header">
                <h2 class="section-title">Episodes ({seasonEps.length})</h2>
                <div class="episode-controls">
                  {seasons.length > 1 ? (
                    <select
                      class="season-select"
                      aria-label="Select season"
                      value={String(activeSeason)}
                      onChange={(e) => {
                        setActiveSeason(Number((e.target as HTMLSelectElement).value))
                        setEpisodePage(0)
                        setEpisodeQuery('')
                      }}
                    >
                      {seasons.map((s) => (
                        <option key={s} value={String(s)}>
                          Season {s}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <span class="badge-tag">Season {activeSeason}</span>
                  )}

                  {totalPages > 1 && !q && (
                    <div class="filter-pill" aria-label="Episode range">
                      {Array.from({ length: totalPages }, (_, idx) => {
                        const start = idx * PAGE_SIZE + 1
                        const end = Math.min((idx + 1) * PAGE_SIZE, seasonEps.length)
                        return (
                          <button
                            key={idx}
                            type="button"
                            class={`filter-btn${episodePage === idx ? ' active' : ''}`}
                            onClick={() => setEpisodePage(idx)}
                          >
                            {start}–{end}
                          </button>
                        )
                      })}
                    </div>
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
                <span class="ep-gesture-hint">Swipe right or right-click to toggle watched</span>
              </div>
              <div class="episodes-list">
                {filteredEps.map((ep) => {
                  const rowKey = `${ep.season}-${ep.ep}`
                  const synced = showProgressMap[rowKey]
                  const effProg = synced ? (synced.completed ? 100 : synced.progressPct) : ep.progress
                  const isWatched = effProg === 100
                  const inProgress = effProg > 0 && effProg < 100
                  const dx = swipeState?.key === rowKey ? swipeState.dx : 0
                  return (
                    <div
                      key={rowKey}
                      class={`episode-row${isWatched ? ' is-watched' : ''}`}
                      style={dx > 0 ? `transform: translateX(${dx}px)` : undefined}
                      title="Click to play • Swipe right or right-click to toggle watched"
                      onContextMenu={(e) => {
                        e.preventDefault()
                        toggleWatched(ep.season, ep.ep)
                      }}
                      onPointerDown={(e) => {
                        swipeOriginRef.current = { key: rowKey, startX: e.clientX, season: ep.season, ep: ep.ep }
                      }}
                      onPointerMove={(e) => {
                        if (!swipeOriginRef.current || swipeOriginRef.current.key !== rowKey) return
                        const delta = Math.max(0, Math.min(84, e.clientX - swipeOriginRef.current.startX))
                        if (delta > 6) setSwipeState({ key: rowKey, dx: delta })
                      }}
                      onPointerUp={(e) => {
                        if (!swipeOriginRef.current || swipeOriginRef.current.key !== rowKey) return
                        const delta = e.clientX - swipeOriginRef.current.startX
                        if (delta >= 52) {
                          toggleWatched(ep.season, ep.ep)
                        }
                        swipeOriginRef.current = null
                        setSwipeState(null)
                      }}
                      onPointerCancel={() => {
                        swipeOriginRef.current = null
                        setSwipeState(null)
                      }}
                    >
                      <button
                        type="button"
                        class="episode-row-main"
                        onClick={() => {
                          if (swipeState && swipeState.dx > 10) return
                          void openPlayer(
                            {
                              title: `${item.title} — S${ep.season} E${String(ep.ep).padStart(2, '0')}`,
                              subtitle: ep.title,
                              progress: ep.progress || 20,
                              timeText: `08:12 / ${ep.duration}`,
                            },
                            ep,
                          )
                        }}
                      >
                        <span class={`ep-indicator${isWatched ? ' watched' : inProgress ? ' in-progress' : ''}`}>
                          {isWatched ? '✓' : inProgress ? '▸' : ''}
                        </span>
                        <span class="ep-num">E{String(ep.ep).padStart(2, '0')}</span>
                        <span class="episode-title">{ep.title}</span>
                      </button>
                      <div class="episode-row-right">
                        {inProgress && <span class="ep-progress-text">{ep.progress}%</span>}
                        <span class="ep-duration">{ep.duration}</span>
                      </div>
                      <div class="ep-bottom-track">
                        <div class="ep-bottom-fill" style={`width: ${ep.progress}%`} />
                      </div>
                    </div>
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
                    <img src={sug.poster} alt={sug.title} loading="lazy" />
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
    </>
  )
}
