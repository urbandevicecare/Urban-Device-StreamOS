import { useEffect, useRef, useState } from 'hono/jsx'
import { ApiClient, type ApiMediaItem } from '../data/apiClient'
import type { Episode } from '../data/catalog'
import {
  buildIframeCommandMessages,
  canDriveIframeCustomControls,
  enhanceIframeEmbedUrl,
  formatMediaClock,
  isCineHdEmbedHost,
  parseIframeMessage,
  resolveLatchedIframeResumeSeconds,
  shouldSandboxIframeEmbed,
  shouldUseNativeIframeControlsOnTv,
  type IframeCommandType,
  type IframeTelemetry,
} from '../data/iframeBridge'
import { resolvePlayableVideoUrl } from '../data/streamProxy'
import { resolveFullscreenPlayerBackAction } from '../data/tvBackNav'
import {
  buildHlsPlayerConfig,
  decideHlsFatalRecovery,
  pickCleanStereoAudioTrack,
  shouldIgnoreSpuriousMediaElementError,
} from '../data/hlsConfig'
import { findActiveSkipInterval, type SkipIntervalDTO } from '../data/skipTimes'
import { formatTimestampShort } from '../data/watchHistory'
import { isConstrainedTvEnvironment, isTvEnvironment } from '../data/tvEnv'
import {
  getPlaybackGeneration,
  isSafeToStartMedia,
  registerActivePlayback,
  stopAllActivePlayback,
  teardownHlsInstance,
  teardownIframeElement,
  teardownMediaElement,
  type StoppableHlsLike,
} from '../data/activePlayback'
import { fallbackToOriginalImageOnError, sanitizeImageUrl, upgradeHeroImageUrl } from '../data/imageUrl'
import {
  resolvePlaybackWatchdogTimeouts,
  shouldDeferStallSwitch,
} from '../data/serverSwitch'
import {
  getNavigatorDownlinkMbps,
  inferMirrorQualityHeight,
  loadPreferredStreamQuality,
  normalizeStreamQualityPref,
  pickHlsLevelForPreference,
  resolveCineSrcQualityParam,
  savePreferredStreamQuality,
  STREAM_QUALITY_OPTIONS,
  type StreamQualityPreference,
} from '../data/qualityPreference'
import {
  canUseNativeExoPlayer,
  resolveAbsoluteNativeStreamUrl,
  type NativePlayerAudioTrack,
  type NativePlayerState,
} from '../data/nativePlayer'
import { decideHudAutoHideAction } from '../data/playerMeta'
import {
  findActiveVttCues,
  mergeSubtitleTracks,
  parseWebVTT,
  type ExternalSubtitleTrack,
  type VttCue,
} from '../data/subtitles'

const externalVttCache = new Map<string, VttCue[]>()

export interface ActivePlayerPayload {
  title: string
  subtitle: string
  backdrop: string
  progress: number
  timeText: string
  resumeSeconds?: number
  reloadKey?: number
  channelId?: string
  league?: string
  mediaItemId?: string
  streamUrl?: string
  sourceType?: 'iframe' | 'hls' | 'direct_url' | 'video'
  mirrors?: string[]
  mirrorLabels?: string[]
  sportsReplayMirrors?: Array<{ label: string; url: string; embedUrl: string }>
  sportsHighlightVideoId?: string
  sportsHighlightFallbackUrl?: string
  autoFullscreen?: boolean
  mediaItem?: ApiMediaItem
  tmdbId?: number
  format?: string
  year?: number
  externalSubtitles?: ExternalSubtitleTrack[]
  episodes?: Array<Episode & { target?: string }>
  activeSeasonNum?: number
  activeEpNum?: number
  itemThumbnail?: string
  itemBadge?: string
  itemBadgeLive?: boolean
  description?: string
  nextUp?: {
    label: string
    meta: string
    title: string
  } | null
}

interface MediaPlayerStageProps {
  playerData: ActivePlayerPayload | null
  isTV?: boolean
  isFullscreen?: boolean
  inlineFocusScope?: boolean
  loading?: boolean
  errorMsg?: string
  serverLocked?: boolean
  canAutoSwitch?: boolean
  mirrors?: string[]
  mirrorLabels?: string[]
  activeMirrorIdx?: number
  hideServerChips?: boolean
  onSelectMirror?: (idx: number) => void
  onToggleLock?: () => void
  onReloadCurrent?: () => void
  skipIntervals?: SkipIntervalDTO[]
  autoSkipEnabled?: boolean
  onToggleAutoSkip?: () => void
  onTvHudVisibilityChange?: (visible: boolean) => void
  onToggleFullscreen?: () => void
  onPrevious?: () => void
  onNext?: () => void
  onEnded?: () => void
  onPlaybackOk?: (url: string) => void
  onPlaybackFailed?: (reason: string, url?: string) => void
  onProgressUpdate?: (info: {
    action: 'start' | 'pause' | 'stop'
    currentTime: number
    duration: number
    progressPct: number
    season?: number
    episode?: number
  }) => void
  actionLabel?: string
  onAction?: () => void
}

interface VideoPlaybackState {
  ready: boolean
  paused: boolean
  ended: boolean
  currentTime: number
  duration: number
  bufferedEnd: number
  muted: boolean
}

const INITIAL_VIDEO_STATE: VideoPlaybackState = {
  ready: false,
  paused: true,
  ended: false,
  currentTime: 0,
  duration: 0,
  bufferedEnd: 0,
  muted: false,
}

function mapMediaErrorCode(code?: number): string {
  switch (code) {
    case 1:
      return 'MEDIA_ERR_ABORTED'
    case 2:
      return 'MEDIA_ERR_NETWORK'
    case 3:
      return 'MEDIA_ERR_DECODE'
    case 4:
      return 'MEDIA_ERR_SRC_NOT_SUPPORTED'
    default:
      return 'media_element_error'
  }
}

export function canAutoTranscodeUnsupportedMedia(url: string | undefined, alreadyAttempted: boolean): boolean {
  if (alreadyAttempted || !url) return false
  const trimmed = url.trim()
  if (!trimmed || trimmed.startsWith('/api/v1/stream/abr/')) return false
  return (
    trimmed.startsWith('/api/v1/user/iptv/stream?') ||
    trimmed.startsWith('/api/v1/sports/proxy?') ||
    trimmed.startsWith('/api/v1/stream/proxy?') ||
    /^https?:\/\//i.test(trimmed)
  )
}

export default function MediaPlayerStage({
  playerData,
  isTV = false,
  isFullscreen = false,
  inlineFocusScope = false,
  loading,
  errorMsg,
  serverLocked = false,
  canAutoSwitch = false,
  mirrors = [],
  mirrorLabels,
  activeMirrorIdx = 0,
  hideServerChips = false,
  onSelectMirror,
  onToggleLock,
  onReloadCurrent,
  skipIntervals = [],
  autoSkipEnabled = false,
  onToggleAutoSkip,
  onTvHudVisibilityChange,
  onToggleFullscreen,
  onPrevious,
  onNext,
  onEnded,
  onPlaybackOk,
  onPlaybackFailed,
  onProgressUpdate,
  actionLabel,
  onAction,
}: MediaPlayerStageProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const tvScrubberRef = useRef<HTMLDivElement | null>(null)
  const tvPlayBtnRef = useRef<HTMLButtonElement | null>(null)
  const tvShieldRef = useRef<HTMLDivElement | null>(null)
  const tvHudRef = useRef<HTMLDivElement | null>(null)
  const tvControlsRowRef = useRef<HTMLDivElement | null>(null)
  const loadingStageRef = useRef<HTMLDivElement | null>(null)

  const [streamErr, setStreamErr] = useState('')
  const [iframeTelemetry, setIframeTelemetry] = useState<IframeTelemetry | null>(null)
  const [videoState, setVideoState] = useState<VideoPlaybackState>(INITIAL_VIDEO_STATE)
  const [hudVisible, setHudVisible] = useState<boolean>(true)
  const [seekBadge, setSeekBadge] = useState<string>('')
  const [passthroughMode, setPassthroughMode] = useState<boolean>(false)
  const [abrFallbackUrl, setAbrFallbackUrl] = useState<string>('')
  const [abrSwitching, setAbrSwitching] = useState<boolean>(false)
  const [settingsOpen, setSettingsOpen] = useState<boolean>(false)
  const [settingsView, setSettingsView] = useState<'main' | 'quality' | 'subtitles' | 'audio' | 'server' | 'playback'>('main')
  const [preferredQuality, setPreferredQuality] = useState<StreamQualityPreference>(() => loadPreferredStreamQuality())
  const [hlsLevels, setHlsLevels] = useState<Array<{ index: number; label: string }>>([])
  const [selectedHlsLevel, setSelectedHlsLevel] = useState<number>(-1)
  const [nativeAudioTracks, setNativeAudioTracks] = useState<NativePlayerAudioTrack[]>([])
  const [subtitleTracks, setSubtitleTracks] = useState<Array<{ index: number; label: string; language?: string; selected: boolean }>>([])
  const [fetchedExternalSubs, setFetchedExternalSubs] = useState<ExternalSubtitleTrack[]>([])
  const [subsLoading, setSubsLoading] = useState<boolean>(false)
  const [activeExternalSubId, setActiveExternalSubId] = useState<string | null>(null)
  const [activeVttCues, setActiveVttCues] = useState<VttCue[]>([])
  const [nativeCaptionTimeSec, setNativeCaptionTimeSec] = useState<number>(0)
  const nativeClockAnchorRef = useRef<{ timeSec: number; wallMs: number; playing: boolean }>({
    timeSec: 0,
    wallMs: 0,
    playing: false,
  })
  const autoCcAppliedKeyRef = useRef<string>('')
  const [ccPref, setCcPref] = useState<string>(() => {
    try {
      return typeof window !== 'undefined' ? window.localStorage.getItem('streamos_cc_pref_v1') || 'off' : 'off'
    } catch {
      return 'off'
    }
  })
  const [skipShieldActive, setSkipShieldActive] = useState<boolean>(false)
  const nativeActiveRef = useRef<boolean>(false)
  const nativeStateRef = useRef<NativePlayerState | null>(null)
  const abrAttemptedRef = useRef<string>('')
  const settingsDropupRef = useRef<HTMLDivElement | null>(null)
  const settingsBtnRef = useRef<HTMLButtonElement | null>(null)
  const settingsOpenRef = useRef<boolean>(false)
  settingsOpenRef.current = settingsOpen
  const settingsViewRef = useRef<'main' | 'quality' | 'subtitles' | 'audio' | 'server' | 'playback'>('main')
  settingsViewRef.current = settingsView
  const hlsInstanceRef = useRef<{
    currentLevel: number
    levels?: Array<{ height?: number; bitrate?: number }>
    subtitleTrack?: number
    subtitleDisplay?: boolean
    subtitleTracks?: Array<{ name?: string; lang?: string }>
  } | null>(null)
  const skipShieldTimerRef = useRef<number | null>(null)
  const hudVisibleRef = useRef<boolean>(true)
  const iframePlayCheckTimerRef = useRef<number | null>(null)

  const telemetryRef = useRef<IframeTelemetry | null>(null)
  const reportedRef = useRef<{ url: string; status: 'ok' | 'failed' } | null>(null)
  const watchdogRef = useRef<number | null>(null)
  const stallWatchdogRef = useRef<number | null>(null)
  const hudTimerRef = useRef<number | null>(null)
  const suppressHudFocusBumpRef = useRef<boolean>(false)
  const latestHudContextRef = useRef({
    loading,
    errorMsg,
    streamErr,
    playerData,
  })
  latestHudContextRef.current = { loading, errorMsg, streamErr, playerData }
  const seekTimerRef = useRef<number | null>(null)
  const tapTimerRef = useRef<number | null>(null)
  const lastProgressPingRef = useRef<number>(0)
  const lastIframeScrobbleRef = useRef<{ ts: number; paused?: boolean; stopped?: boolean }>({ ts: 0 })
  const tapAttemptsRef = useRef<number>(0)
  const lastTapTsRef = useRef<number>(0)
  const autoSkippedKeysRef = useRef<Set<string>>(new Set())
  const userPausedRef = useRef<boolean>(false)
  const userMutedRef = useRef<boolean>(false)
  const mountTsRef = useRef<number>(Date.now())
  const endedTriggeredRef = useRef<boolean>(false)
  const pendingResumeRef = useRef<number>(0)
  const resumeSeekAppliedRef = useRef<boolean>(true)
  const iframeResumeSentRef = useRef<boolean>(true)
  const onProgressUpdateRef = useRef(onProgressUpdate)
  onProgressUpdateRef.current = onProgressUpdate
  const serverLockedRef = useRef<boolean>(Boolean(serverLocked))
  serverLockedRef.current = Boolean(serverLocked)
  const canAutoSwitchRef = useRef<boolean>(Boolean(canAutoSwitch))
  canAutoSwitchRef.current = Boolean(canAutoSwitch)
  const tearingDownRef = useRef<boolean>(false)
  const hlsManagedRef = useRef<boolean>(false)
  const onEndedRef = useRef<(() => void) | undefined>(onEnded)
  onEndedRef.current = onEnded
  const onPreviousRef = useRef<(() => void) | undefined>(onPrevious)
  onPreviousRef.current = onPrevious
  const onNextRef = useRef<(() => void) | undefined>(onNext)
  onNextRef.current = onNext
  const activeMediaSessionRef = useRef<{ season: number; episode: number; streamUrl: string } | null>(null)
  const lastPlaybackPosRef = useRef<{ identity: string; seconds: number }>({ identity: '', seconds: 0 })
  const latchedIframeResumeRef = useRef<{ mountKey: string; seconds: number }>({ mountKey: '', seconds: 0 })

  const currentPlaybackIdentity = `${playerData?.mediaItemId ?? playerData?.title ?? ''}|${playerData?.channelId ?? ''}|${playerData?.activeSeasonNum ?? 1}|${playerData?.activeEpNum ?? 1}`
  if (lastPlaybackPosRef.current.identity !== currentPlaybackIdentity) {
    lastPlaybackPosRef.current = { identity: currentPlaybackIdentity, seconds: 0 }
  }

  const recordPlaybackPosSample = (curSec: number, durSec: number) => {
    if (!Number.isFinite(curSec) || curSec < 5) return
    if (Number.isFinite(durSec) && durSec > 20 && curSec >= durSec - 10) return
    if (lastPlaybackPosRef.current.identity === currentPlaybackIdentity) {
      lastPlaybackPosRef.current.seconds = Math.floor(curSec)
    }
  }

  const flashResumeBadge = (targetSec: number) => {
    if (targetSec <= 0) return
    setSeekBadge(`Resumed ${formatTimestampShort(targetSec)} (-10s)`)
    if (seekTimerRef.current !== null) {
      window.clearTimeout(seekTimerRef.current)
    }
    seekTimerRef.current = window.setTimeout(() => {
      setSeekBadge('')
      seekTimerRef.current = null
    }, 2400)
  }

  const triggerEndedOnce = () => {
    if (endedTriggeredRef.current) return
    endedTriggeredRef.current = true
    onEndedRef.current?.()
  }

  const tvMode = Boolean(isTV) || isTvEnvironment()
  const hasAndroidHubBridge = Boolean(typeof window !== 'undefined' && window.AndroidHub)
  const canControlCustomHud =
    playerData?.sourceType === 'iframe' && playerData?.streamUrl
      ? canDriveIframeCustomControls({
          rawUrl: playerData.streamUrl,
          hasAndroidHubBridge,
          telemetrySource: iframeTelemetry?.source,
          tvMode,
        })
      : true
  const isDefaultNativeIframe = Boolean(
    tvMode &&
      playerData?.sourceType === 'iframe' &&
      playerData?.streamUrl &&
      shouldUseNativeIframeControlsOnTv(playerData.streamUrl, hasAndroidHubBridge),
  )

  useEffect(() => {
    const active = Boolean(tvMode && playerData?.sourceType === 'iframe' && passthroughMode)
    window.AndroidHub?.setIframePassthrough?.(active)
    return () => {
      window.AndroidHub?.setIframePassthrough?.(false)
    }
  }, [tvMode, playerData?.sourceType, passthroughMode])

  // Keep any embedded VOD iframe non-focusable on TV unless Passthrough Mode is explicitly toggled
  useEffect(() => {
    const iframe = iframeRef.current
    if (!iframe) return
    if (tvMode && !passthroughMode && canControlCustomHud) {
      iframe.setAttribute('inert', '')
      iframe.tabIndex = -1
    } else {
      iframe.removeAttribute('inert')
      iframe.tabIndex = 0
    }
  }, [tvMode, passthroughMode, canControlCustomHud, playerData?.streamUrl, playerData?.sourceType])

  // Expose fullscreen HUD dismiss-first hook so WatchPlayerView / DetailApp Back hides controls before exiting
  useEffect(() => {
    if (typeof window === 'undefined' || !tvMode || !isFullscreen) return
    const dismissFn = () => {
      const action = resolveFullscreenPlayerBackAction({
        settingsOpen: settingsOpenRef.current,
        passthroughMode,
        isDefaultNativeIframe,
        hudVisible: hudVisibleRef.current,
      })
      if (action === 'close_settings') {
        setSettingsOpen(false)
        setSettingsView('main')
        window.requestAnimationFrame(() => settingsBtnRef.current?.focus({ preventScroll: true }))
        return true
      }
      if (action === 'exit_passthrough') {
        setPassthroughMode(false)
        window.requestAnimationFrame(() => {
          const target = tvScrubberRef.current ?? tvPlayBtnRef.current ?? tvShieldRef.current
          target?.focus({ preventScroll: true })
        })
        return true
      }
      if (action === 'hide_hud') {
        if (hudTimerRef.current !== null) {
          window.clearTimeout(hudTimerRef.current)
          hudTimerRef.current = null
        }
        suppressHudFocusBumpRef.current = true
        updateHudVisible(false)
        const fallbackTarget = tvShieldRef.current ?? tvScrubberRef.current
        fallbackTarget?.focus({ preventScroll: true })
        window.requestAnimationFrame(() => {
          suppressHudFocusBumpRef.current = false
        })
        return true
      }
      return false
    }
    window.__streamos_dismissPlayerHud = dismissFn
    return () => {
      if (window.__streamos_dismissPlayerHud === dismissFn) {
        delete window.__streamos_dismissPlayerHud
      }
    }
  }, [tvMode, isFullscreen, passthroughMode, isDefaultNativeIframe])

  // Close settings overlay or temporary passthrough mode first when TV Back button is pressed
  useEffect(() => {
    if (typeof window === 'undefined' || !tvMode) return
    if (!settingsOpen && (!passthroughMode || isDefaultNativeIframe)) return
    const prevHandleBack = window.handleBack
    window.handleBack = () => {
      if (settingsOpenRef.current) {
        setSettingsOpen(false)
        window.requestAnimationFrame(() => settingsBtnRef.current?.focus({ preventScroll: true }))
        return true
      }
      if (passthroughMode && !isDefaultNativeIframe) {
        setPassthroughMode(false)
        window.requestAnimationFrame(() => {
          const target = tvScrubberRef.current ?? tvPlayBtnRef.current ?? tvShieldRef.current
          target?.focus({ preventScroll: true })
        })
        return true
      }
      return prevHandleBack ? prevHandleBack() : false
    }
    return () => {
      window.handleBack = prevHandleBack
    }
  }, [tvMode, settingsOpen, passthroughMode, isDefaultNativeIframe])

  const clearStallWatchdog = () => {
    if (stallWatchdogRef.current !== null) {
      window.clearTimeout(stallWatchdogRef.current)
      stallWatchdogRef.current = null
    }
  }

  const clearWatchdog = () => {
    clearStallWatchdog()
    if (watchdogRef.current !== null) {
      window.clearTimeout(watchdogRef.current)
      watchdogRef.current = null
    }
  }

  const getBufferedEnd = (v: HTMLVideoElement | null): number => {
    if (!v) return 0
    try {
      if (v.buffered && v.buffered.length > 0) {
        return v.buffered.end(v.buffered.length - 1)
      }
    } catch {
      // ignore invalid buffered range
    }
    return 0
  }

  const armStallWatchdog = (activeUrl: string) => {
    if (serverLockedRef.current || stallWatchdogRef.current !== null) return
    const timeouts = resolvePlaybackWatchdogTimeouts({
      isLive: Boolean(playerData?.channelId) || playerData?.timeText === 'LIVE',
      serverLocked: serverLockedRef.current,
    })
    const startBuffered = getBufferedEnd(videoRef.current)
    const triggerFailover = () => {
      stallWatchdogRef.current = null
      const v = videoRef.current
      if (!v || v.paused || v.ended || serverLockedRef.current) return
      setStreamErr(
        canAutoSwitchRef.current
          ? hideServerChips
            ? 'Reconnecting stream…'
            : 'Buffering too long — switching server…'
          : 'Stream stalled or unavailable — try reloading or switching channel.',
      )
      reportFailedOnce('buffering_stalled', activeUrl)
    }
    stallWatchdogRef.current = window.setTimeout(() => {
      stallWatchdogRef.current = null
      const v = videoRef.current
      if (!v || v.paused || v.ended || serverLockedRef.current) return
      const curBuffered = getBufferedEnd(v)
      if (
        shouldDeferStallSwitch({
          startBufferedEnd: startBuffered,
          currentBufferedEnd: curBuffered,
          graceUsed: false,
        })
      ) {
        stallWatchdogRef.current = window.setTimeout(triggerFailover, timeouts.stallProgressGraceMs)
        return
      }
      triggerFailover()
    }, timeouts.stallSwitchMs)
  }

  const updateHudVisible = (visible: boolean) => {
    hudVisibleRef.current = visible
    setHudVisible(visible)
    if (!visible) {
      setSettingsOpen(false)
      setSettingsView('main')
    }
    onTvHudVisibilityChange?.(visible)
  }

  const scheduleHudHideCheck = (delayMs: number) => {
    if (typeof window === 'undefined') return
    if (hudTimerRef.current !== null) {
      window.clearTimeout(hudTimerRef.current)
      hudTimerRef.current = null
    }
    hudTimerRef.current = window.setTimeout(() => {
      hudTimerRef.current = null
      const active = typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null
      const menuBusy =
        settingsOpenRef.current ||
        Boolean(active?.closest('.yt-settings-dropup, .yt-settings-glass-menu, .cinema-server-popover'))
      const ctx = latestHudContextRef.current
      const v = videoRef.current
      const action = decideHudAutoHideAction({
        menuBusy,
        userPaused: userPausedRef.current,
        hasError: Boolean(ctx.errorMsg || ctx.streamErr),
        loading: Boolean(ctx.loading),
        ended: endedTriggeredRef.current,
        sourceType: ctx.playerData?.sourceType,
        hasStreamUrl: Boolean(ctx.playerData?.streamUrl),
        iframeTelemetryReady: Boolean(telemetryRef.current?.ready),
        iframePaused: Boolean(telemetryRef.current?.paused),
        iframeMountAgeMs: Date.now() - mountTsRef.current,
        nativePlaying: Boolean(
          nativeActiveRef.current && nativeStateRef.current?.isPlaying && !nativeStateRef.current?.paused,
        ),
        videoPlaying: Boolean(v && v.readyState >= 1 && !v.paused && !v.ended),
      })
      if (action === 'hide') {
        suppressHudFocusBumpRef.current = true
        updateHudVisible(false)
        if (active && active.closest('.player-tv-hud, .player-tv-controls-row, .cinema-topbar, .skip-oped-bar')) {
          const fallbackTarget = tvShieldRef.current ?? tvScrubberRef.current
          fallbackTarget?.focus({ preventScroll: true })
        }
        window.requestAnimationFrame(() => {
          suppressHudFocusBumpRef.current = false
        })
      } else if (action === 'retry') {
        scheduleHudHideCheck(1500)
      }
    }, delayMs)
  }

  const bumpTvHud = (autoHide = true, delayMs = 3800) => {
    updateHudVisible(true)
    if (hudTimerRef.current !== null) {
      window.clearTimeout(hudTimerRef.current)
      hudTimerRef.current = null
    }
    if (autoHide && !settingsOpenRef.current) {
      scheduleHudHideCheck(delayMs)
    }
  }

  const findPlayerStageContainer = (): HTMLElement | null => {
    if (typeof document === 'undefined') return null
    return (
      (tvScrubberRef.current ?? tvPlayBtnRef.current ?? tvControlsRowRef.current ?? tvShieldRef.current)?.closest<HTMLElement>(
        '.watch-tv-fullscreen, .cinema-theater-wrap, .player-stage',
      ) ?? document.querySelector<HTMLElement>('.watch-tv-fullscreen, .cinema-theater-wrap')
    )
  }

  const isVisibleFocusable = (el: HTMLElement): boolean => {
    const style = window.getComputedStyle(el)
    if (style.display === 'none' || style.visibility === 'hidden') return false
    const rect = el.getBoundingClientRect()
    return rect.width > 0 && rect.height > 0
  }

  const stepHorizontalFocus = (container: HTMLElement | null, current: HTMLElement, delta: -1 | 1): boolean => {
    if (!container) return false
    const items = Array.from(
      container.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], [tabindex="0"]'),
    ).filter(isVisibleFocusable)
    if (items.length === 0) return false
    const curIdx = items.indexOf(current)
    const nextIdx = curIdx === -1 ? (delta > 0 ? 0 : items.length - 1) : Math.max(0, Math.min(items.length - 1, curIdx + delta))
    const target = items[nextIdx]
    if (!target) return false
    bumpTvHud(true, 6500)
    target.focus({ preventScroll: true })
    return true
  }

  const focusTopbarButton = (preferRight = false): boolean => {
    const stageEl = findPlayerStageContainer()
    if (!stageEl) return false
    bumpTvHud(true, 6500)
    const skipBtn = stageEl.querySelector<HTMLElement>('.skip-oped-btn:not(:disabled)') ?? null
    if (!preferRight && skipBtn && isVisibleFocusable(skipBtn)) {
      focusHudControl(skipBtn, 6500)
      return true
    }
    const topbarButtons = Array.from(
      stageEl.querySelectorAll<HTMLElement>('.cinema-topbar button:not(:disabled), .cinema-topbar a[href]'),
    ).filter((el) => window.getComputedStyle(el).display !== 'none')
    if (topbarButtons.length === 0) {
      if (skipBtn && isVisibleFocusable(skipBtn)) {
        focusHudControl(skipBtn, 6500)
        return true
      }
      return false
    }
    const myListBtn = topbarButtons.find((el) => el.classList.contains('cinema-mylist-icon-btn')) ?? null
    const target = preferRight ? (myListBtn ?? topbarButtons[topbarButtons.length - 1]) : topbarButtons[0]
    target.focus({ preventScroll: true })
    if (typeof window !== 'undefined') {
      window.requestAnimationFrame(() => {
        if (hudVisibleRef.current && !settingsOpenRef.current) {
          target.focus({ preventScroll: true })
        }
      })
    }
    return true
  }

  const focusHudControl = (target: HTMLElement | null, delayMs = 3800) => {
    bumpTvHud(true, delayMs)
    if (!target) return
    target.focus({ preventScroll: true })
    if (typeof window !== 'undefined') {
      window.requestAnimationFrame(() => {
        target.focus({ preventScroll: true })
      })
    }
  }

  const armSkipClickShield = () => {
    setSkipShieldActive(true)
    if (typeof window === 'undefined') return
    if (skipShieldTimerRef.current !== null) {
      window.clearTimeout(skipShieldTimerRef.current)
    }
    skipShieldTimerRef.current = window.setTimeout(() => {
      skipShieldTimerRef.current = null
      setSkipShieldActive(false)
    }, 500)
  }

  const flashSeekBadge = (deltaSec: number) => {
    setSeekBadge(deltaSec < 0 ? `${deltaSec}s` : `+${deltaSec}s`)
    if (seekTimerRef.current !== null) {
      window.clearTimeout(seekTimerRef.current)
    }
    seekTimerRef.current = window.setTimeout(() => {
      setSeekBadge('')
      seekTimerRef.current = null
    }, 850)
  }

  const flashCustomToast = (text: string) => {
    setSeekBadge(text)
    if (seekTimerRef.current !== null) {
      window.clearTimeout(seekTimerRef.current)
    }
    seekTimerRef.current = window.setTimeout(() => {
      setSeekBadge('')
      seekTimerRef.current = null
    }, 1800)
  }

  const triggerNativeIframeTap = () => {
    if (!tvMode || (!window.AndroidHub?.tapPlayerAt && !window.AndroidHub?.tapPlayerCenter)) return
    const shield = tvShieldRef.current
    const hud = tvHudRef.current
    const iframe = iframeRef.current
    if (shield) shield.style.setProperty('pointer-events', 'none', 'important')
    if (hud) hud.style.setProperty('pointer-events', 'none', 'important')
    if (iframe) {
      iframe.removeAttribute('inert')
      iframe.style.setProperty('pointer-events', 'auto', 'important')
    }
    if (window.AndroidHub.tapPlayerAt && iframe) {
      const r = iframe.getBoundingClientRect()
      const vw = window.innerWidth || 1
      const vh = window.innerHeight || 1
      const xRatio = Math.max(0.05, Math.min(0.95, (r.left + r.width / 2) / vw))
      const yRatio = Math.max(0.05, Math.min(0.95, (r.top + r.height / 2) / vh))
      window.AndroidHub.tapPlayerAt(xRatio, yRatio)
    } else {
      window.AndroidHub.tapPlayerCenter?.()
    }
    if (tapTimerRef.current !== null) {
      window.clearTimeout(tapTimerRef.current)
    }
    tapTimerRef.current = window.setTimeout(() => {
      if (shield) shield.style.removeProperty('pointer-events')
      if (hud) hud.style.removeProperty('pointer-events')
      if (iframe) {
        iframe.style.removeProperty('pointer-events')
        if (tvMode && !passthroughMode) {
          iframe.setAttribute('inert', '')
          iframe.tabIndex = -1
        }
      }
      tapTimerRef.current = null
      window.focus()
      ;(tvScrubberRef.current ?? tvPlayBtnRef.current)?.focus({ preventScroll: true })
    }, 260)
  }

  const lastVideoStateSyncRef = useRef<number>(0)
  const syncVideoState = (throttleProgress = false) => {
    const v = videoRef.current
    if (!v) return
    const now = Date.now()
    const pausedNow = Boolean(v.paused)
    const endedNow = Boolean(v.ended)
    const mutedNow = Boolean(v.muted)
    if (
      throttleProgress &&
      pausedNow === videoState.paused &&
      endedNow === videoState.ended &&
      mutedNow === videoState.muted &&
      now - lastVideoStateSyncRef.current < (tvMode && !hudVisible ? 1000 : 250)
    ) {
      return
    }
    lastVideoStateSyncRef.current = now
    const dur = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : 0
    const cur = Number.isFinite(v.currentTime) && v.currentTime >= 0 ? v.currentTime : 0
    let bufferedEnd = 0
    try {
      if (v.buffered && v.buffered.length > 0) {
        bufferedEnd = v.buffered.end(v.buffered.length - 1)
      }
    } catch {
      // Ignore buffered range read error
    }
    recordPlaybackPosSample(cur, dur)
    setVideoState({
      ready: v.readyState >= 1 || dur > 0 || cur > 0,
      paused: pausedNow,
      ended: endedNow,
      currentTime: cur,
      duration: dur,
      bufferedEnd,
      muted: mutedNow,
    })
  }

  const emitProgress = (
    action: 'start' | 'pause' | 'stop',
    throttle = false,
    overrideSession?: { season: number; episode: number; streamUrl: string },
  ) => {
    const cb = onProgressUpdateRef.current
    const session = overrideSession ?? activeMediaSessionRef.current
    if (!cb || !session) return
    const curTime = nativeActiveRef.current
      ? (nativeStateRef.current?.currentTime ?? 0)
      : (videoRef.current?.currentTime ?? 0)
    const durTime = nativeActiveRef.current
      ? (nativeStateRef.current?.duration ?? 0)
      : (videoRef.current?.duration ?? 0)
    if (!Number.isFinite(durTime) || durTime <= 0) return
    if (action === 'start' && pendingResumeRef.current > 0 && !resumeSeekAppliedRef.current && curTime < 3) {
      return
    }
    if (curTime >= 3) {
      resumeSeekAppliedRef.current = true
      pendingResumeRef.current = 0
    }
    const now = Date.now()
    if (throttle && now - lastProgressPingRef.current < 5000) return
    lastProgressPingRef.current = now
    const progressPct = Math.max(0, Math.min(100, (curTime / durTime) * 100))
    cb({
      action,
      currentTime: curTime,
      duration: durTime,
      progressPct,
      season: session.season,
      episode: session.episode,
    })
  }

  const sendIframeCommand = (cmd: IframeCommandType, value?: number) => {
    const win = iframeRef.current?.contentWindow
    if (!win) return
    const targetUrl = playerData?.streamUrl ?? ''
    const cur = telemetryRef.current?.currentTime ?? 0
    const useFallbacks = telemetryRef.current?.source !== 'webview-bridge'
    const preferWebviewBridgeOnly = telemetryRef.current?.source === 'webview-bridge'
    const messages = buildIframeCommandMessages(
      cmd,
      value,
      tvMode && !passthroughMode,
      cur,
      useFallbacks,
      targetUrl,
      {
        paused: telemetryRef.current?.paused ?? true,
        muted: telemetryRef.current?.muted ?? false,
      },
      preferWebviewBridgeOnly,
    )
    for (const msg of messages) {
      try {
        win.postMessage(msg, '*')
      } catch {
        // Ignore cross-origin postMessage restrictions
      }
    }
  }

  const reportOkOnce = (url: string) => {
    clearWatchdog()
    if (reportedRef.current?.url === url && reportedRef.current.status === 'ok') return
    reportedRef.current = { url, status: 'ok' }
    onPlaybackOk?.(url)
  }

  const reportFailedOnce = (reason: string, url: string) => {
    clearWatchdog()
    if (reportedRef.current?.url === url && reportedRef.current.status === 'failed') return
    reportedRef.current = { url, status: 'failed' }
    onPlaybackFailed?.(reason, url)
  }

  const toggleIframePlayPause = () => {
    bumpTvHud(true)
    const wasPaused = telemetryRef.current ? telemetryRef.current.paused : true
    userPausedRef.current = !wasPaused
    if (iframePlayCheckTimerRef.current !== null) {
      window.clearTimeout(iframePlayCheckTimerRef.current)
      iframePlayCheckTimerRef.current = null
    }
    if (wasPaused) {
      if (!userMutedRef.current) sendIframeCommand('unmute')
      sendIframeCommand('play')
      if (!telemetryRef.current?.ready) {
        triggerNativeIframeTap()
        if (!/cinesrc\./i.test(playerData?.streamUrl ?? '')) {
          sendIframeCommand('toggle')
        }
      } else {
        iframePlayCheckTimerRef.current = window.setTimeout(() => {
          iframePlayCheckTimerRef.current = null
          if (!userPausedRef.current && (!telemetryRef.current?.ready || telemetryRef.current.paused)) {
            triggerNativeIframeTap()
            sendIframeCommand('play')
          }
        }, 450)
      }
    } else {
      sendIframeCommand('pause')
    }
  }

  const disableEmbeddedSubtitles = () => {
    if (nativeActiveRef.current) {
      window.AndroidHub?.controlNativeStream?.('setSubtitleTrack', -1)
    } else if (playerData?.sourceType === 'iframe') {
      sendIframeCommand('setSubtitleTrack', -1)
    } else if (hlsInstanceRef.current && Array.isArray(hlsInstanceRef.current.subtitleTracks) && hlsInstanceRef.current.subtitleTracks.length > 0) {
      hlsInstanceRef.current.subtitleTrack = -1
      hlsInstanceRef.current.subtitleDisplay = false
    } else if (videoRef.current?.textTracks) {
      const tracks = videoRef.current.textTracks
      for (let i = 0; i < tracks.length; i++) {
        tracks[i].mode = 'disabled'
      }
    }
    setSubtitleTracks((prev) => prev.map((t) => ({ ...t, selected: false })))
  }

  const persistCcPref = (pref: string) => {
    setCcPref(pref)
    try {
      window.localStorage.setItem('streamos_cc_pref_v1', pref)
    } catch {
      // ignore
    }
  }

  const selectExternalSubtitle = async (track: ExternalSubtitleTrack | null, silent = false) => {
    if (!track) {
      setActiveExternalSubId(null)
      setActiveVttCues([])
      if (!silent) {
        persistCcPref('off')
        flashCustomToast('CC: Off')
      }
      return
    }
    disableEmbeddedSubtitles()
    setActiveExternalSubId(track.id)
    if (!silent) {
      persistCcPref((track.language || track.label || 'en').toLowerCase())
      flashCustomToast(`CC: ${track.label}`)
    }
    const cached = externalVttCache.get(track.url)
    if (cached) {
      setActiveVttCues(cached)
      return
    }
    setActiveVttCues([])
    try {
      const resp = await fetch(track.url, { credentials: 'include' })
      if (!resp.ok) {
        if (!silent) flashCustomToast('Subtitle unavailable')
        return
      }
      const text = await resp.text()
      const cues = parseWebVTT(text)
      externalVttCache.set(track.url, cues)
      setActiveVttCues(cues)
    } catch {
      if (!silent) flashCustomToast('Failed to load subtitle')
    }
  }

  const selectSubtitleTrack = (targetIdx: number, label = 'Off') => {
    setActiveExternalSubId(null)
    setActiveVttCues([])
    const nextPref = targetIdx < 0 ? 'off' : (subtitleTracks.find((t) => t.index === targetIdx)?.language || label || 'on').toLowerCase()
    persistCcPref(nextPref)
    if (nativeActiveRef.current) {
      window.AndroidHub?.controlNativeStream?.('setSubtitleTrack', targetIdx)
    } else if (playerData?.sourceType === 'iframe') {
      sendIframeCommand('setSubtitleTrack', targetIdx)
    } else if (hlsInstanceRef.current && Array.isArray(hlsInstanceRef.current.subtitleTracks) && hlsInstanceRef.current.subtitleTracks.length > 0) {
      hlsInstanceRef.current.subtitleTrack = targetIdx
      hlsInstanceRef.current.subtitleDisplay = targetIdx >= 0
    } else if (videoRef.current?.textTracks) {
      const tracks = videoRef.current.textTracks
      for (let i = 0; i < tracks.length; i++) {
        tracks[i].mode = targetIdx >= 0 && i === targetIdx ? 'showing' : 'disabled'
      }
    }
    setSubtitleTracks((prev) => prev.map((t) => ({ ...t, selected: t.index === targetIdx })))
    flashCustomToast(targetIdx < 0 ? 'CC: Off' : `CC: ${label}`)
  }

  const syncHtml5TextTracks = () => {
    const v = videoRef.current
    if (!v || !v.textTracks || v.textTracks.length === 0) return
    const next: Array<{ index: number; label: string; language?: string; selected: boolean }> = []
    for (let i = 0; i < v.textTracks.length; i++) {
      const t = v.textTracks[i]
      if (!t || (t.kind && t.kind !== 'subtitles' && t.kind !== 'captions')) continue
      next.push({
        index: i,
        label: t.label || t.language?.toUpperCase() || `CC ${i + 1}`,
        language: t.language || '',
        selected: t.mode === 'showing',
      })
    }
    if (next.length > 0) {
      setSubtitleTracks(next)
    }
  }

  // Fetch external VOD subtitles (Wyzie Subs / TMDB) automatically for non-live titles
  const subLookupKey = !playerData?.channelId && playerData?.streamUrl
    ? `${playerData.mediaItemId ?? ''}|${playerData.tmdbId ?? playerData.mediaItem?.tmdbId ?? 0}|${playerData.title ?? ''}|${playerData.format ?? playerData.mediaItem?.format ?? ''}|${playerData.activeSeasonNum ?? 0}|${playerData.activeEpNum ?? 0}`
    : ''
  useEffect(() => {
    setActiveExternalSubId(null)
    setActiveVttCues([])
    setFetchedExternalSubs([])
    autoCcAppliedKeyRef.current = ''
    if (!subLookupKey || !playerData) {
      setSubsLoading(false)
      return
    }
    const isSportsClip = Boolean(
      playerData.sportsReplayMirrors?.length ||
        playerData.sportsHighlightVideoId ||
        playerData.sportsHighlightFallbackUrl,
    )
    if (isSportsClip) {
      setSubsLoading(false)
      return
    }
    let cancelled = false
    setSubsLoading(true)
    const fmt = playerData.format ?? playerData.mediaItem?.format ?? (playerData.activeEpNum ? 'series' : 'movie')
    const rawTitle = (playerData.mediaItem?.title || playerData.title || '').replace(/\s*[•·].*$/, '').trim()
    void ApiClient.getSubtitles({
      mediaId: playerData.mediaItemId || playerData.mediaItem?.id,
      tmdbId: playerData.tmdbId ?? playerData.mediaItem?.tmdbId,
      title: rawTitle,
      format: fmt,
      season: playerData.activeSeasonNum,
      episode: playerData.activeEpNum,
      year: playerData.year ?? playerData.mediaItem?.year,
    })
      .then((res) => {
        if (cancelled) return
        if (res?.ok && Array.isArray(res.subtitles)) {
          setFetchedExternalSubs(res.subtitles)
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setSubsLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [subLookupKey])

  const combinedExternalSubs: ExternalSubtitleTrack[] = (() => {
    const out: ExternalSubtitleTrack[] = []
    const seen = new Set<string>()
    for (const s of [...(playerData?.externalSubtitles ?? []), ...fetchedExternalSubs]) {
      if (!s?.url || seen.has(s.url)) continue
      seen.add(s.url)
      out.push(s)
    }
    return out
  })()

  const unifiedSubtitleTracks = mergeSubtitleTracks(subtitleTracks, combinedExternalSubs, activeExternalSubId)

  // Auto-enable user's preferred CC language on new VOD playback once tracks arrive
  useEffect(() => {
    if (!subLookupKey || ccPref === 'off' || autoCcAppliedKeyRef.current === subLookupKey) return
    if (unifiedSubtitleTracks.length === 0) return
    const pref = ccPref.toLowerCase()
    const match =
      unifiedSubtitleTracks.find((t) => t.language === pref || t.label.toLowerCase().includes(pref)) ??
      unifiedSubtitleTracks.find((t) => t.language === 'en' || t.label.toLowerCase().startsWith('english')) ??
      unifiedSubtitleTracks[0]
    if (!match) return
    autoCcAppliedKeyRef.current = subLookupKey
    if (match.kind === 'external' && match.url) {
      void selectExternalSubtitle(
        { id: match.id, label: match.label, language: match.language, url: match.url, source: match.source },
        true,
      )
    } else if (match.kind === 'embedded' && typeof match.embeddedIndex === 'number') {
      selectSubtitleTrack(match.embeddedIndex, match.label)
    }
  }, [subLookupKey, ccPref, unifiedSubtitleTracks.length])

  // Smooth 120ms caption timer while ExoPlayer renders video underneath TvWebView
  useEffect(() => {
    if (!activeExternalSubId || activeVttCues.length === 0 || !nativeActiveRef.current) return
    const id = window.setInterval(() => {
      const a = nativeClockAnchorRef.current
      const elapsed = a.playing ? Math.max(0, (Date.now() - a.wallMs) / 1000) : 0
      setNativeCaptionTimeSec(a.timeSec + elapsed)
    }, 120)
    return () => window.clearInterval(id)
  }, [activeExternalSubId, activeVttCues.length])

  const seekIframeRelative = (seconds: number) => {
    if (tvMode) bumpTvHud(true)
    flashSeekBadge(seconds)
    sendIframeCommand('seekRelative', seconds)
  }

  const toggleIframeMute = () => {
    if (tvMode) bumpTvHud(true)
    userMutedRef.current = !(telemetryRef.current?.muted ?? false)
    sendIframeCommand('muteToggle')
  }

  const toggleVideoPlayPause = () => {
    if (nativeActiveRef.current) {
      const hub = window.AndroidHub
      if (!hub?.controlNativeStream) return
      const isPaused = nativeStateRef.current ? Boolean(nativeStateRef.current.paused) : userPausedRef.current
      const nextPaused = !isPaused
      userPausedRef.current = nextPaused
      if (nativeStateRef.current) {
        nativeStateRef.current = { ...nativeStateRef.current, paused: nextPaused, isPlaying: !nextPaused }
      }
      setVideoState((prev) => ({ ...prev, paused: nextPaused }))
      bumpTvHud(!nextPaused, 3800)
      hub.controlNativeStream(nextPaused ? 'pause' : 'play', 0)
      return
    }
    const v = videoRef.current
    if (!v) return
    if (v.paused || v.ended) {
      userPausedRef.current = false
      bumpTvHud(true, 3800)
      void v.play().catch(() => {})
    } else {
      userPausedRef.current = true
      v.pause()
      bumpTvHud(false)
    }
  }

  const seekVideoRelative = (seconds: number) => {
    if (nativeActiveRef.current) {
      const hub = window.AndroidHub
      const state = nativeStateRef.current
      if (!hub?.controlNativeStream || !state || !Number.isFinite(state.duration) || state.duration <= 0) return
      bumpTvHud(true)
      flashSeekBadge(seconds)
      const next = Math.max(0, Math.min(state.duration, state.currentTime + seconds))
      hub.controlNativeStream('seek', next)
      return
    }
    const v = videoRef.current
    if (!v || !Number.isFinite(v.duration) || v.duration <= 0) return
    bumpTvHud(true)
    flashSeekBadge(seconds)
    v.currentTime = Math.max(0, Math.min(v.duration, v.currentTime + seconds))
    syncVideoState()
  }

  const seekVideoTo = (targetSec: number) => {
    if (nativeActiveRef.current) {
      const hub = window.AndroidHub
      const state = nativeStateRef.current
      if (!hub?.controlNativeStream || !state || !Number.isFinite(state.duration) || state.duration <= 0) return
      bumpTvHud(true)
      const next = Math.max(0, Math.min(state.duration, targetSec))
      hub.controlNativeStream('seek', next)
      return
    }
    const v = videoRef.current
    if (!v || !Number.isFinite(v.duration) || v.duration <= 0) return
    bumpTvHud(true)
    v.currentTime = Math.max(0, Math.min(v.duration, targetSec))
    syncVideoState()
  }

  const toggleVideoMute = () => {
    if (nativeActiveRef.current) {
      const hub = window.AndroidHub
      if (!hub?.controlNativeStream) return
      bumpTvHud(true)
      const nextMuted = !(nativeStateRef.current?.muted ?? userMutedRef.current)
      userMutedRef.current = nextMuted
      hub.controlNativeStream('setVolume', nextMuted ? 0 : 1)
      return
    }
    const v = videoRef.current
    if (!v) return
    bumpTvHud(true)
    v.muted = !v.muted
    userMutedRef.current = v.muted
    syncVideoState()
  }

  useEffect(() => {
    autoSkippedKeysRef.current.clear()
  }, [playerData?.streamUrl])

  useEffect(() => {
    if (!autoSkipEnabled || !playerData?.streamUrl || skipIntervals.length === 0) return
    const isIframe = playerData.sourceType === 'iframe'
    const curSec = isIframe ? (iframeTelemetry?.currentTime ?? 0) : videoState.currentTime
    const activeSkip = findActiveSkipInterval(curSec, skipIntervals)
    if (!activeSkip) return
    const skipKey = `${playerData.streamUrl}|${activeSkip.type}`
    if (autoSkippedKeysRef.current.has(skipKey)) return
    autoSkippedKeysRef.current.add(skipKey)
    if (isIframe) {
      if (tvMode) {
        bumpTvHud(true)
        sendIframeCommand('seekTo', activeSkip.endTime)
        flashCustomToast(activeSkip.type === 'ed' ? 'Auto-skipped Outro' : 'Auto-skipped Intro')
      }
      return
    }
    if (nativeActiveRef.current && nativeStateRef.current && nativeStateRef.current.duration > 0) {
      const target = Math.max(0, Math.min(nativeStateRef.current.duration - 1, activeSkip.endTime))
      window.AndroidHub?.controlNativeStream?.('seek', target)
      flashCustomToast(activeSkip.type === 'ed' ? 'Auto-skipped Outro' : 'Auto-skipped Intro')
      return
    }
    const v = videoRef.current
    if (v && Number.isFinite(v.duration) && v.duration > 0) {
      v.currentTime = Math.max(0, Math.min(v.duration - 1, activeSkip.endTime))
      syncVideoState()
      flashCustomToast(activeSkip.type === 'ed' ? 'Auto-skipped Outro' : 'Auto-skipped Intro')
    }
  }, [autoSkipEnabled, videoState.currentTime, iframeTelemetry?.currentTime, skipIntervals, playerData?.streamUrl, playerData?.sourceType, tvMode])

  // Synced Cross-Origin Iframe Telemetry Listener + Autostart With Sound + Real Scrobbling
  useEffect(() => {
    setIframeTelemetry(null)
    telemetryRef.current = null
    setPassthroughMode(isDefaultNativeIframe)
    setSeekBadge('')
    updateHudVisible(true)
    tapAttemptsRef.current = 0
    lastTapTsRef.current = 0
    userPausedRef.current = false
    userMutedRef.current = false
    endedTriggeredRef.current = false
    mountTsRef.current = Date.now()
    lastIframeScrobbleRef.current = { ts: 0 }
    let lastAutoPlayNudgeAt = 0

    const url = playerData?.streamUrl
    const st = playerData?.sourceType
    if (!url || st !== 'iframe') return

    const iframeSession = {
      season: playerData?.activeSeasonNum ?? 1,
      episode: playerData?.activeEpNum ?? 1,
      streamUrl: url,
    }
    const iframeResumeTarget = Math.max(
      0,
      Math.floor(playerData?.resumeSeconds ?? 0),
      lastPlaybackPosRef.current.identity === currentPlaybackIdentity ? lastPlaybackPosRef.current.seconds : 0,
    )
    pendingResumeRef.current = iframeResumeTarget
    iframeResumeSentRef.current = iframeResumeTarget <= 0
    const isCineSrcEmbed = /cinesrc\./i.test(url)
    const stallWatchState = { sampleWallTs: Date.now(), sampleMediaTime: -1, strikes: 0 }

    const flushIframeProgress = () => {
      const cb = onProgressUpdateRef.current
      const tel = telemetryRef.current
      if (!cb || !tel || tel.duration <= 0 || tel.currentTime <= 0) return
      const pct = Math.max(0, Math.min(100, (tel.currentTime / tel.duration) * 100))
      cb({
        action: 'pause',
        currentTime: tel.currentTime,
        duration: tel.duration,
        progressPct: pct,
        season: iframeSession.season,
        episode: iframeSession.episode,
      })
    }

    const onMessage = (ev: MessageEvent) => {
      const parsed = parseIframeMessage(ev.data)
      if (!parsed) return

      if (parsed.errorReason) {
        if (isCineSrcEmbed) {
          setStreamErr(
            canAutoSwitchRef.current
              ? 'Server 1 had no stream — trying Server 2…'
              : 'Not currently hosted on Free CineHD — try connected Viu/IPTV or search another title.',
          )
        }
        reportFailedOnce(parsed.errorReason, url)
        return
      }

      if (parsed.forwardedKey && tvMode && !passthroughMode) {
        window.focus()
        if (parsed.forwardedKey === 'ArrowLeft') {
          seekIframeRelative(-10)
          tvScrubberRef.current?.focus({ preventScroll: true })
        } else if (parsed.forwardedKey === 'ArrowRight') {
          seekIframeRelative(10)
          tvScrubberRef.current?.focus({ preventScroll: true })
        } else if (parsed.forwardedKey === 'Enter' || parsed.forwardedKey === 'MediaPlayPause') {
          toggleIframePlayPause()
          tvScrubberRef.current?.focus({ preventScroll: true })
        } else if (parsed.forwardedKey === 'ArrowDown') {
          focusHudControl(tvPlayBtnRef.current ?? tvScrubberRef.current)
        } else if (parsed.forwardedKey === 'ArrowUp') {
          if (!focusTopbarButton(false)) {
            focusHudControl(tvScrubberRef.current ?? tvPlayBtnRef.current, 6500)
          }
        }
        return
      }

      if (parsed.needTap && tvMode && !userPausedRef.current) {
        const nowTap = Date.now()
        if (tapAttemptsRef.current < 2 && nowTap - lastTapTsRef.current >= 2200) {
          tapAttemptsRef.current += 1
          lastTapTsRef.current = nowTap
          triggerNativeIframeTap()
          window.setTimeout(() => {
            if (!userMutedRef.current) sendIframeCommand('unmute')
            if (!userPausedRef.current) sendIframeCommand('play')
          }, 300)
        }
      }

      if (parsed.telemetry) {
        const patch = parsed.telemetry
        const prev = telemetryRef.current
        const next: IframeTelemetry = {
          ready: patch.ready ?? prev?.ready ?? true,
          paused: patch.paused ?? prev?.paused ?? false,
          ended: patch.ended ?? prev?.ended ?? false,
          currentTime: patch.currentTime ?? prev?.currentTime ?? 0,
          duration: patch.duration && patch.duration > 0 ? patch.duration : (prev?.duration ?? 0),
          bufferedEnd: patch.bufferedEnd ?? prev?.bufferedEnd ?? 0,
          muted: patch.muted ?? prev?.muted ?? false,
          volume: patch.volume ?? prev?.volume ?? 1,
          reqId: patch.reqId ?? prev?.reqId,
          ts: patch.ts ?? Date.now(),
          source: patch.source ?? prev?.source ?? 'webview-bridge',
        }
        telemetryRef.current = next
        setIframeTelemetry(next)
        if (Array.isArray(patch.subtitleTracks)) {
          setSubtitleTracks(
            patch.subtitleTracks.map((t) => ({
              index: t.index,
              label: t.label,
              language: t.language,
              selected: Boolean(t.active),
            })),
          )
        }
        recordPlaybackPosSample(next.currentTime, next.duration)
        reportOkOnce(url)

        if (next.ready && pendingResumeRef.current > 0 && !iframeResumeSentRef.current) {
          iframeResumeSentRef.current = true
          const resumeTo = pendingResumeRef.current
          sendIframeCommand('seekTo', resumeTo)
          flashResumeBadge(resumeTo)
          window.setTimeout(() => {
            pendingResumeRef.current = 0
          }, 1500)
        }

        // Ensure initial autoplay starts unmuted and auto-hides HUD cleanly once playing
        const nowAuto = Date.now()
        if (next.ready && next.paused && !userPausedRef.current && nowAuto - mountTsRef.current < 10000 && nowAuto - lastAutoPlayNudgeAt >= 1200) {
          lastAutoPlayNudgeAt = nowAuto
          sendIframeCommand('play')
        }
        if (next.muted && !userMutedRef.current && nowAuto - mountTsRef.current < 10000) {
          sendIframeCommand('unmute')
        }
        if (tvMode && prev?.paused !== next.paused) {
          if (next.paused && userPausedRef.current) {
            bumpTvHud(false)
          } else if (!next.paused && hudVisibleRef.current && hudTimerRef.current === null) {
            scheduleHudHideCheck(3800)
          }
        }

        if (next.ended) {
          triggerEndedOnce()
        }

        // Feed real iframe telemetry into Watch History & Trakt scrobbling
        const progCb = onProgressUpdateRef.current
        if (progCb && next.duration > 0) {
          if (pendingResumeRef.current > 0 && !iframeResumeSentRef.current && next.currentTime < 3) {
            return
          }
          const pct = Math.max(0, Math.min(100, (next.currentTime / next.duration) * 100))
          const scrob = lastIframeScrobbleRef.current
          const now = Date.now()
          if ((next.ended || pct >= 95) && !scrob.stopped) {
            scrob.stopped = true
            scrob.paused = true
            scrob.ts = now
            progCb({
              action: 'stop',
              currentTime: next.currentTime,
              duration: next.duration,
              progressPct: pct,
              season: iframeSession.season,
              episode: iframeSession.episode,
            })
          } else if (scrob.paused !== next.paused) {
            scrob.paused = next.paused
            scrob.ts = now
            progCb({
              action: next.paused ? 'pause' : 'start',
              currentTime: next.currentTime,
              duration: next.duration,
              progressPct: pct,
              season: iframeSession.season,
              episode: iframeSession.episode,
            })
          } else if (!next.paused && now - scrob.ts >= 5000) {
            scrob.ts = now
            progCb({
              action: 'start',
              currentTime: next.currentTime,
              duration: next.duration,
              progressPct: pct,
              season: iframeSession.season,
              episode: iframeSession.episode,
            })
          }
        }
      }
    }

    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flushIframeProgress()
    }
    window.addEventListener('message', onMessage)
    window.addEventListener('pagehide', flushIframeProgress)
    document.addEventListener('visibilitychange', onVisibility)
    const pingTimer = window.setInterval(() => {
      const tel = telemetryRef.current
      if (isCineSrcEmbed) {
        // CineSrc handles autoplay via ?autoplay=true; avoid auto-sending cinesrc:command "play"
        // (whose returned Promise triggers DataCloneError inside CineSrc's postMessage listener).
        if (!tel?.ready && Date.now() - mountTsRef.current > 2500) {
          sendIframeCommand('ping')
        }
        return
      }
      if (!tel?.ready) {
        sendIframeCommand('ping')
      }
      if (
        !userPausedRef.current &&
        (!tel?.ready || tel.paused) &&
        Date.now() - mountTsRef.current < 12000
      ) {
        sendIframeCommand('unmute')
        sendIframeCommand('play')
      }
    }, 800)

    const healthTimer = window.setInterval(() => {
      if (serverLockedRef.current || passthroughMode) return
      const now = Date.now()
      const tel = telemetryRef.current
      if (isCineSrcEmbed && !tel?.ready) {
        if (now - mountTsRef.current >= 65000) {
          setStreamErr(
            canAutoSwitchRef.current
              ? 'Server 1 had no stream — trying Server 2…'
              : 'Not currently hosted on Free CineHD — try connected Viu/IPTV or search another title.',
          )
          reportFailedOnce('no_playable_stream', url)
        }
        return
      }
      if (tvMode && !isCineSrcEmbed && !tel?.ready) {
        if (now - mountTsRef.current >= 35000) {
          setStreamErr(
            canAutoSwitchRef.current
              ? 'Server slow to respond — switching server…'
              : 'Server slow to respond — try another server.',
          )
          reportFailedOnce('buffering_stalled', url)
        }
        return
      }
      if (tel?.ready && !tel.paused && !tel.ended && !userPausedRef.current && isCineSrcEmbed) {
        if (now - stallWatchState.sampleWallTs >= 8000) {
          if (stallWatchState.sampleMediaTime >= 0) {
            const advancedSec = tel.currentTime - stallWatchState.sampleMediaTime
            if (advancedSec < 2.0) {
              stallWatchState.strikes += 1
            } else if (advancedSec >= 4.0) {
              stallWatchState.strikes = 0
            }
          }
          stallWatchState.sampleWallTs = now
          stallWatchState.sampleMediaTime = tel.currentTime
          if (stallWatchState.strikes >= 3 && canAutoSwitchRef.current) {
            setStreamErr('Buffering too long — switching server…')
            reportFailedOnce('buffering_stalled', url)
          }
        }
      } else {
        stallWatchState.sampleWallTs = now
        if (tel?.ready) {
          stallWatchState.sampleMediaTime = tel.currentTime
        }
      }
    }, 2500)

    return () => {
      flushIframeProgress()
      window.removeEventListener('message', onMessage)
      window.removeEventListener('pagehide', flushIframeProgress)
      document.removeEventListener('visibilitychange', onVisibility)
      window.clearInterval(pingTimer)
      window.clearInterval(healthTimer)
      if (hudTimerRef.current !== null) {
        window.clearTimeout(hudTimerRef.current)
        hudTimerRef.current = null
      }
      if (seekTimerRef.current !== null) {
        window.clearTimeout(seekTimerRef.current)
        seekTimerRef.current = null
      }
      if (tapTimerRef.current !== null) {
        window.clearTimeout(tapTimerRef.current)
        tapTimerRef.current = null
      }
      if (iframePlayCheckTimerRef.current !== null) {
        window.clearTimeout(iframePlayCheckTimerRef.current)
        iframePlayCheckTimerRef.current = null
      }
    }
  }, [playerData?.streamUrl, playerData?.sourceType, playerData?.activeSeasonNum, playerData?.activeEpNum, tvMode, isDefaultNativeIframe])

  // Pause HUD auto-hide while the Settings menu is open and re-arm on close
  useEffect(() => {
    if (!tvMode) return
    if (settingsOpen) {
      if (hudTimerRef.current !== null) {
        window.clearTimeout(hudTimerRef.current)
        hudTimerRef.current = null
      }
    } else if (hudVisibleRef.current && !userPausedRef.current) {
      scheduleHudHideCheck(3800)
    }
  }, [tvMode, settingsOpen])

  // Close the glassy settings menu when clicking/tapping outside it
  useEffect(() => {
    if (!settingsOpen || typeof document === 'undefined') return
    const onPointerDown = (e: PointerEvent) => {
      if (settingsDropupRef.current && !settingsDropupRef.current.contains(e.target as Node)) {
        setSettingsOpen(false)
        setSettingsView('main')
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [settingsOpen])

  // Expose real transport controls to Android TV KeyHandler media keys (Play/Pause, Rewind, Fast-Forward)
  useEffect(() => {
    if (typeof window === 'undefined') return
    const st = playerData?.sourceType
    if (!playerData?.streamUrl) return

    window.hubTogglePlayPause = () => {
      if (st === 'iframe') {
        toggleIframePlayPause()
      } else {
        toggleVideoPlayPause()
      }
    }

    window.hubSeekRelative = (seconds: number) => {
      if (st === 'iframe') {
        seekIframeRelative(seconds)
      } else {
        seekVideoRelative(seconds)
      }
    }

    return () => {
      delete window.hubTogglePlayPause
      delete window.hubSeekRelative
    }
  }, [playerData?.streamUrl, playerData?.sourceType, tvMode, passthroughMode])

  // Trap TV focus inside the fullscreen player even while stream URLs are still resolving
  useEffect(() => {
    if (!tvMode || (!loading && !abrSwitching)) return
    const focusLoadingStage = () => {
      loadingStageRef.current?.focus({ preventScroll: true })
    }
    const rafId = window.requestAnimationFrame(focusLoadingStage)
    const timerId = window.setTimeout(focusLoadingStage, 60)
    return () => {
      window.cancelAnimationFrame(rafId)
      window.clearTimeout(timerId)
    }
  }, [tvMode, loading, abrSwitching])

  // Auto-focus YouTube-style scrubber when player mounts on TV, and guarantee D-Pad keys never get lost
  useEffect(() => {
    if (!tvMode || loading || !playerData?.streamUrl || passthroughMode) return
    const focusScrubberOrControl = () => {
      if (!hudVisibleRef.current || settingsOpenRef.current) return
      const active = document.activeElement as HTMLElement | null
      if (active?.closest('.player-tv-hud, .cinema-topbar, .skip-oped-bar, .yt-settings-glass-menu')) {
        return
      }
      const target = tvScrubberRef.current ?? tvPlayBtnRef.current ?? tvShieldRef.current
      target?.focus({ preventScroll: true })
    }
    const focusRaf = window.requestAnimationFrame(focusScrubberOrControl)
    const focusTimer = window.setTimeout(focusScrubberOrControl, 80)

    const st = playerData.sourceType
    const isIframeSource = st === 'iframe'
    const focusFirstTopbarAction = () => {
      focusTopbarButton(false)
    }

    const rescueTrappedIframeFocus = () => {
      if (!isIframeSource || !tvMode || passthroughMode) return
      const activeEl = document.activeElement as HTMLElement | null
      if (!activeEl || activeEl.tagName === 'IFRAME') {
        const target = tvScrubberRef.current ?? tvPlayBtnRef.current ?? tvShieldRef.current
        target?.focus({ preventScroll: true })
      }
    }

    const onWindowKeyDown = (e: KeyboardEvent) => {
      const active = document.activeElement as HTMLElement | null
      if (isIframeSource && active?.tagName === 'IFRAME') {
        rescueTrappedIframeFocus()
      }
      if (active) {
        if (inlineFocusScope && !isFullscreen && !active.closest('.player-stage')) {
          return
        }
        if (active.tagName === 'INPUT' || active.tagName === 'SELECT' || active.tagName === 'TEXTAREA') {
          return
        }
        if (active.closest('.yt-settings-glass-menu')) {
          bumpTvHud(false)
          if (e.key === 'Escape' || (e.key === 'ArrowLeft' && settingsViewRef.current !== 'main')) {
            e.preventDefault()
            e.stopPropagation()
            if (settingsViewRef.current !== 'main') {
              setSettingsView('main')
              window.requestAnimationFrame(() => {
                settingsDropupRef.current?.querySelector<HTMLButtonElement>('.yt-settings-item')?.focus({ preventScroll: true })
              })
            } else {
              setSettingsOpen(false)
              setSettingsView('main')
              focusHudControl(settingsBtnRef.current)
            }
          } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            const menuItems = Array.from(
              settingsDropupRef.current?.querySelectorAll<HTMLElement>('.yt-settings-glass-menu button:not(:disabled)') ?? [],
            )
            if (menuItems.length > 0) {
              const curIdx = menuItems.indexOf(active)
              const delta = e.key === 'ArrowDown' ? 1 : -1
              const nextIdx = curIdx === -1 ? 0 : (curIdx + delta + menuItems.length) % menuItems.length
              e.preventDefault()
              e.stopPropagation()
              menuItems[nextIdx]?.focus({ preventScroll: true })
            }
          }
          return
        }
        if (hudVisibleRef.current && active.closest('.cinema-topbar')) {
          bumpTvHud(true, 6500)
          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            e.preventDefault()
            e.stopPropagation()
            stepHorizontalFocus(active.closest<HTMLElement>('.cinema-topbar'), active, e.key === 'ArrowRight' ? 1 : -1)
          } else if (e.key === 'ArrowDown') {
            e.preventDefault()
            e.stopPropagation()
            const stageEl = findPlayerStageContainer()
            const skipBtn = stageEl?.querySelector<HTMLElement>('.skip-oped-btn:not(:disabled)') ?? null
            focusHudControl(
              (skipBtn && isVisibleFocusable(skipBtn) ? skipBtn : null) ??
                tvScrubberRef.current ??
                tvPlayBtnRef.current ??
                tvShieldRef.current,
              6500,
            )
          }
          return
        }
        if (hudVisibleRef.current && active.closest('.skip-oped-bar')) {
          bumpTvHud(true, 6500)
          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            e.preventDefault()
            e.stopPropagation()
            stepHorizontalFocus(active.closest<HTMLElement>('.skip-oped-bar'), active, e.key === 'ArrowRight' ? 1 : -1)
          } else if (e.key === 'ArrowUp') {
            e.preventDefault()
            e.stopPropagation()
            focusTopbarButton(false)
          } else if (e.key === 'ArrowDown') {
            e.preventDefault()
            e.stopPropagation()
            focusHudControl(tvScrubberRef.current ?? tvPlayBtnRef.current ?? tvShieldRef.current, 6500)
          }
          return
        }
        if (
          (hudVisibleRef.current && active.closest('.player-tv-controls-row')) ||
          (!isFullscreen &&
            (active.closest('.cinema-episodes-panel') ||
              active.closest('.cinema-sidebar') ||
              active.closest('.detail-hero-actions-row')))
        ) {
          if (active.closest('.player-tv-controls-row')) {
            bumpTvHud(true, 6500)
            if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !settingsOpenRef.current) {
              e.preventDefault()
              e.stopPropagation()
              stepHorizontalFocus(tvControlsRowRef.current, active, e.key === 'ArrowRight' ? 1 : -1)
            } else if (e.key === 'ArrowUp' && !settingsOpenRef.current) {
              e.preventDefault()
              e.stopPropagation()
              const preferRight = Boolean(active.closest('.yt-controls-right'))
              if (tvScrubberRef.current && !preferRight) {
                focusHudControl(tvScrubberRef.current, 6500)
              } else if (!focusTopbarButton(preferRight) && tvScrubberRef.current) {
                focusHudControl(tvScrubberRef.current, 6500)
              }
            }
          }
          return
        }
      } else if (inlineFocusScope && !isFullscreen) {
        return
      }

      if (e.key === 'ArrowLeft' || e.key === 'MediaRewind' || e.keyCode === 412) {
        e.preventDefault()
        if (st === 'iframe') seekIframeRelative(-10)
        else seekVideoRelative(-10)
        tvScrubberRef.current?.focus({ preventScroll: true })
      } else if (e.key === 'ArrowRight' || e.key === 'MediaFastForward' || e.keyCode === 417) {
        e.preventDefault()
        if (st === 'iframe') seekIframeRelative(10)
        else seekVideoRelative(10)
        tvScrubberRef.current?.focus({ preventScroll: true })
      } else if (e.key === 'MediaPlay' || e.keyCode === 415) {
        e.preventDefault()
        bumpTvHud(true)
        if (st === 'iframe') {
          sendIframeCommand('play')
        } else if (nativeActiveRef.current) {
          if (nativeStateRef.current?.paused || userPausedRef.current) toggleVideoPlayPause()
        } else if (videoRef.current?.paused) {
          toggleVideoPlayPause()
        }
      } else if (e.key === 'MediaPause' || e.keyCode === 19) {
        e.preventDefault()
        bumpTvHud(false)
        if (st === 'iframe') {
          sendIframeCommand('pause')
        } else if (nativeActiveRef.current) {
          if (!nativeStateRef.current?.paused && !userPausedRef.current) toggleVideoPlayPause()
        } else if (videoRef.current && !videoRef.current.paused) {
          toggleVideoPlayPause()
        }
      } else if (e.key === 'MediaStop' || e.keyCode === 413) {
        e.preventDefault()
        window.handleBack?.()
      } else if (e.key === ' ' || e.key === 'MediaPlayPause' || e.keyCode === 179 || e.key === 'Enter') {
        e.preventDefault()
        if (st === 'iframe') toggleIframePlayPause()
        else toggleVideoPlayPause()
      } else if (e.key === 'MediaTrackPrevious' && onPreviousRef.current) {
        e.preventDefault()
        bumpTvHud(true)
        onPreviousRef.current()
      } else if (e.key === 'MediaTrackNext' && onNextRef.current) {
        e.preventDefault()
        bumpTvHud(true)
        onNextRef.current()
      } else if (e.key === 'ArrowDown') {
        e.preventDefault()
        focusHudControl(tvPlayBtnRef.current ?? tvScrubberRef.current)
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        focusFirstTopbarAction()
      }
    }

    const onHudFocusIn = (e: FocusEvent) => {
      if (suppressHudFocusBumpRef.current) return
      const target = e.target as HTMLElement | null
      if (isIframeSource && target?.tagName === 'IFRAME') {
        rescueTrappedIframeFocus()
        return
      }
      if (target && target.closest('.player-tv-hud, .skip-oped-bar, .cinema-topbar')) {
        bumpTvHud(true, 6500)
      }
    }

    const onWindowBlurRescue = () => {
      window.setTimeout(() => {
        const activeEl = document.activeElement as HTMLElement | null
        if (activeEl?.tagName === 'IFRAME') {
          window.focus()
          rescueTrappedIframeFocus()
        }
      }, 0)
    }

    document.addEventListener('focusin', onHudFocusIn)
    window.addEventListener('keydown', onWindowKeyDown)
    if (isIframeSource) {
      window.addEventListener('blur', onWindowBlurRescue)
    }
    return () => {
      window.cancelAnimationFrame(focusRaf)
      window.clearTimeout(focusTimer)
      document.removeEventListener('focusin', onHudFocusIn)
      window.removeEventListener('keydown', onWindowKeyDown)
      if (isIframeSource) {
        window.removeEventListener('blur', onWindowBlurRescue)
      }
    }
  }, [tvMode, loading, playerData?.streamUrl, playerData?.sourceType, passthroughMode, inlineFocusScope, isFullscreen])

  useEffect(() => {
    setAbrFallbackUrl('')
    setAbrSwitching(false)
    abrAttemptedRef.current = ''
  }, [playerData?.streamUrl, playerData?.reloadKey])

  useEffect(() => {
    const url = playerData?.streamUrl
    const st = playerData?.sourceType
    if (!url || st !== 'iframe') return
    const unregisterIframe = registerActivePlayback(() => {
      teardownIframeElement(iframeRef.current)
    })
    return () => {
      unregisterIframe()
      teardownIframeElement(iframeRef.current)
    }
  }, [playerData?.streamUrl, playerData?.sourceType, playerData?.reloadKey])

  useEffect(() => {
    setStreamErr('')
    setVideoState(INITIAL_VIDEO_STATE)
    setSeekBadge('')
    bumpTvHud(true)
    userPausedRef.current = false
    userMutedRef.current = false
    endedTriggeredRef.current = false
    tearingDownRef.current = false
    hlsManagedRef.current = false
    clearWatchdog()
    const video = videoRef.current
    const url = abrFallbackUrl || playerData?.streamUrl
    const st = abrFallbackUrl ? 'hls' : playerData?.sourceType
    if (!video || !video.isConnected || !url || st === 'iframe') return

    stopAllActivePlayback()
    const myGen = getPlaybackGeneration()

    const session = {
      season: playerData?.activeSeasonNum ?? 1,
      episode: playerData?.activeEpNum ?? 1,
      streamUrl: url,
    }
    activeMediaSessionRef.current = session

    const targetResume = Math.max(0, Math.floor(playerData?.resumeSeconds ?? 0))
    pendingResumeRef.current = targetResume
    resumeSeekAppliedRef.current = targetResume <= 0

    let hlsInstance: StoppableHlsLike | null = null
    let retryTimer: number | null = null
    let cancelled = false
    const isLiveChannel = Boolean(playerData?.channelId)

    const stopThisPlayback = () => {
      cancelled = true
      tearingDownRef.current = true
      hlsManagedRef.current = false
      clearWatchdog()
      if (retryTimer !== null) {
        window.clearTimeout(retryTimer)
        retryTimer = null
      }
      teardownHlsInstance(hlsInstance)
      hlsInstance = null
      teardownHlsInstance(hlsInstanceRef.current as StoppableHlsLike | null)
      hlsInstanceRef.current = null
      teardownMediaElement(video)
    }
    const unregisterPlayback = registerActivePlayback(stopThisPlayback)

    const tryApplyResumeSeek = () => {
      if (cancelled || resumeSeekAppliedRef.current || targetResume <= 0) return
      const dur = video.duration
      if (!Number.isFinite(dur) || dur <= 12) return
      resumeSeekAppliedRef.current = true
      pendingResumeRef.current = 0
      if (targetResume < dur - 5) {
        try {
          video.currentTime = targetResume
          syncVideoState()
          flashResumeBadge(targetResume)
        } catch {
          resumeSeekAppliedRef.current = false
          pendingResumeRef.current = targetResume
        }
      }
    }

    const flushVideoOnLeave = () => {
      emitProgress('pause', false, session)
    }
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flushVideoOnLeave()
    }
    video.addEventListener('loadedmetadata', tryApplyResumeSeek)
    video.addEventListener('canplay', tryApplyResumeSeek)
    window.addEventListener('pagehide', flushVideoOnLeave)
    document.addEventListener('visibilitychange', onVisibility)

    reportedRef.current = null
    setHlsLevels([])
    setSelectedHlsLevel(-1)
    setNativeAudioTracks([])
    setSubtitleTracks([])
    hlsInstanceRef.current = null
    nativeActiveRef.current = false
    nativeStateRef.current = null

    const playbackUrl = resolvePlayableVideoUrl(url)
    if (canUseNativeExoPlayer(playbackUrl, st)) {
      const hub = window.AndroidHub
      const absUrl = resolveAbsoluteNativeStreamUrl(playbackUrl, window.location.origin)
      let nativeCancelled = false
      const prevNativeHandler = window.__onNativePlayerState
      nativeActiveRef.current = true
      document.documentElement.classList.add('native-player-active')

      const stopNativeThis = () => {
        if (nativeCancelled) return
        nativeCancelled = true
        tearingDownRef.current = true
        clearWatchdog()
        nativeActiveRef.current = false
        nativeStateRef.current = null
        document.documentElement.classList.remove('native-player-active')
        if (window.__onNativePlayerState === handleNativeState) {
          window.__onNativePlayerState = prevNativeHandler
        }
        try {
          hub?.stopNativeStream?.()
        } catch {
          // ignore
        }
      }

      const handleNativeState = (state: NativePlayerState) => {
        if (nativeCancelled || !state) return
        nativeStateRef.current = state
        const cur = Number.isFinite(state.currentTime) && state.currentTime >= 0 ? state.currentTime : 0
        const dur = Number.isFinite(state.duration) && state.duration > 0 ? state.duration : 0
        const buf = Number.isFinite(state.buffered) && state.buffered >= 0 ? state.buffered : 0
        if (Array.isArray(state.audioTracks)) {
          setNativeAudioTracks(state.audioTracks)
        }
        if (Array.isArray(state.subtitleTracks)) {
          setSubtitleTracks(state.subtitleTracks)
        }
        nativeClockAnchorRef.current = {
          timeSec: cur,
          wallMs: Date.now(),
          playing: Boolean(state.isPlaying && !state.paused),
        }
        setVideoState({
          ready: Boolean(state.ready || dur > 0 || cur > 0 || state.isPlaying),
          paused: Boolean(state.paused),
          ended: Boolean(state.ended),
          currentTime: cur,
          duration: dur,
          bufferedEnd: buf,
          muted: Boolean(state.muted),
        })
        if (state.error) {
          setStreamErr(`Stream error (${state.error}). Try switching mirror or channel.`)
          reportFailedOnce(String(state.error), url)
          return
        }
        if (state.isPlaying || state.ready) {
          clearWatchdog()
          setStreamErr('')
          reportOkOnce(url)
          recordPlaybackPosSample(cur, dur)
          emitProgress('start', true, session)
          if (state.isPlaying && !state.paused && !userPausedRef.current && !settingsOpenRef.current && hudVisibleRef.current && hudTimerRef.current === null) {
            scheduleHudHideCheck(3800)
          }
        }
        if (state.ended) {
          emitProgress('stop', false, session)
          triggerEndedOnce()
        }
      }

      const flushNativeOnLeave = () => {
        emitProgress('pause', false, session)
      }
      const onNativeVisibility = () => {
        if (document.visibilityState === 'hidden') flushNativeOnLeave()
      }

      window.__onNativePlayerState = handleNativeState
      window.addEventListener('pagehide', flushNativeOnLeave)
      document.addEventListener('visibilitychange', onNativeVisibility)
      const unregisterNative = registerActivePlayback(stopNativeThis)

      const nativeTimeouts = resolvePlaybackWatchdogTimeouts({
        isLive: isLiveChannel,
        serverLocked: serverLockedRef.current,
      })
      watchdogRef.current = window.setTimeout(() => {
        if (nativeCancelled || !isSafeToStartMedia({ cancelled: nativeCancelled, isConnected: video.isConnected, generation: myGen })) return
        const stNow = nativeStateRef.current
        if (stNow && (stNow.isPlaying || stNow.ready || stNow.currentTime > 0)) return
        setStreamErr('Stream timed out while loading.')
        reportFailedOnce('playback_timeout', url)
      }, nativeTimeouts.initialLoadMs)

      try {
        hub?.playNativeStream?.(absUrl, JSON.stringify({}), targetResume * 1000, isLiveChannel)
      } catch {
        setStreamErr('Unable to start native TV player.')
        reportFailedOnce('native_launch_error', url)
      }

      return () => {
        flushNativeOnLeave()
        if (activeMediaSessionRef.current === session) {
          activeMediaSessionRef.current = null
        }
        unregisterNative()
        stopNativeThis()
        window.removeEventListener('pagehide', flushNativeOnLeave)
        document.removeEventListener('visibilitychange', onNativeVisibility)
      }
    }

    const loadTimeouts = resolvePlaybackWatchdogTimeouts({
      isLive: isLiveChannel,
      serverLocked: serverLockedRef.current,
    })
    watchdogRef.current = window.setTimeout(() => {
      if (!isSafeToStartMedia({ cancelled, isConnected: video.isConnected, generation: myGen })) return
      const v = videoRef.current
      if (v && (v.readyState >= 2 || v.buffered.length > 0 || (!v.paused && v.currentTime > 0))) {
        return
      }
      setStreamErr('Stream timed out while loading.')
      reportFailedOnce('playback_timeout', url)
    }, loadTimeouts.initialLoadMs)

    const setup = async () => {
      if (!isSafeToStartMedia({ cancelled, isConnected: video.isConnected, generation: myGen })) return
      const playbackUrl = resolvePlayableVideoUrl(url)
      if (st === 'hls' || playbackUrl.toLowerCase().includes('.m3u8')) {
        try {
          const mod = await import('hls.js')
          if (!isSafeToStartMedia({ cancelled, isConnected: video.isConnected, generation: myGen })) return
          const Hls = mod.default
          if (Hls.isSupported()) {
            const hls = new Hls(
              buildHlsPlayerConfig({
                isLive: isLiveChannel,
                isTV: tvMode,
                isConstrainedTv: isConstrainedTvEnvironment(),
              }),
            )
            hlsInstance = hls
            hlsInstanceRef.current = hls
            let networkRecoveries = 0
            let mediaRecoveries = 0
            hlsManagedRef.current = true
            const applyPreferredAudioTrack = () => {
              if (!isSafeToStartMedia({ cancelled, isConnected: video.isConnected, generation: myGen })) return
              const tracks = Array.isArray(hls.audioTracks) ? hls.audioTracks : []
              const bestAudioIdx = pickCleanStereoAudioTrack(tracks)
              if (bestAudioIdx >= 0 && bestAudioIdx !== hls.audioTrack) {
                hls.audioTrack = bestAudioIdx
              }
            }
            hls.loadSource(playbackUrl)
            hls.attachMedia(video)
            hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, () => {
              applyPreferredAudioTrack()
            })
            if (Hls.Events.SUBTITLE_TRACKS_UPDATED) {
              hls.on(Hls.Events.SUBTITLE_TRACKS_UPDATED, () => {
                if (!isSafeToStartMedia({ cancelled, isConnected: video.isConnected, generation: myGen })) return
                const rawSubs = Array.isArray(hls.subtitleTracks) ? hls.subtitleTracks : []
                const mapped = rawSubs.map((t: { name?: string; lang?: string }, idx: number) => ({
                  index: idx,
                  label: t.name || t.lang?.toUpperCase() || `CC ${idx + 1}`,
                  language: t.lang || '',
                  selected: hls.subtitleTrack === idx && Boolean(hls.subtitleDisplay),
                }))
                setSubtitleTracks(mapped)
              })
            }
            hls.on(Hls.Events.MANIFEST_PARSED, () => {
              if (!isSafeToStartMedia({ cancelled, isConnected: video.isConnected, generation: myGen })) return
              applyPreferredAudioTrack()
              const rawLevels = Array.isArray(hls.levels) ? hls.levels : []
              const seenHeights = new Set<number>()
              const parsedLevels: Array<{ index: number; label: string; sortKey: number }> = []
              rawLevels.forEach((lvl: { height?: number; bitrate?: number }, idx: number) => {
                const h = Number(lvl?.height || 0)
                if (h > 0) {
                  if (seenHeights.has(h)) return
                  seenHeights.add(h)
                  parsedLevels.push({ index: idx, label: `${h}p`, sortKey: h })
                } else {
                  const kbps = Math.round((Number(lvl?.bitrate || 0) || 0) / 1000)
                  parsedLevels.push({ index: idx, label: kbps > 0 ? `${kbps}k` : `L${idx + 1}`, sortKey: kbps })
                }
              })
              parsedLevels.sort((a, b) => b.sortKey - a.sortKey)
              setHlsLevels(parsedLevels.length > 1 ? parsedLevels.map(({ index, label }) => ({ index, label })) : [])
              const stickyPref = loadPreferredStreamQuality()
              setPreferredQuality(stickyPref)
              if (stickyPref !== 'auto' && rawLevels.length > 1) {
                const targetIdx = pickHlsLevelForPreference(rawLevels, stickyPref)
                if (targetIdx >= 0) {
                  hls.currentLevel = targetIdx
                  setSelectedHlsLevel(targetIdx)
                }
              }
              tryApplyResumeSeek()
              if (!isSafeToStartMedia({ cancelled, isConnected: video.isConnected, generation: myGen })) return
              video.muted = userMutedRef.current
              void video.play().catch(() => {})
            })
            hls.on(Hls.Events.FRAG_BUFFERED, () => {
              if (!video.paused && video.currentTime > 0) {
                networkRecoveries = 0
                mediaRecoveries = 0
              }
            })
            hls.on(
              Hls.Events.ERROR,
              (
                _ev: unknown,
                data: { fatal?: boolean; type?: string; details?: string; response?: { code?: number } },
              ) => {
                if (!isSafeToStartMedia({ cancelled, isConnected: video.isConnected, generation: myGen })) return
                const httpCode = data?.response?.code
                if (!data?.fatal && httpCode === 511 && data?.details === 'manifestLoadError') {
                  hls.stopLoad()
                  clearWatchdog()
                  if (canAutoSwitchRef.current && !serverLockedRef.current) {
                    setStreamErr('')
                    reportFailedOnce('http_511', url)
                  } else {
                    setStreamErr(
                      'IPTV provider rejected stream (HTTP 511 — max connections reached, IP restriction, or expired line). Try switching server or channel.',
                    )
                    reportFailedOnce('http_511', url)
                  }
                  return
                }
                if (!data?.fatal) return
                const decision = decideHlsFatalRecovery({
                  errorType: String(data.type ?? ''),
                  httpStatus: httpCode,
                  networkRecoveries,
                  mediaRecoveries,
                })
                if (decision.action === 'retry_network') {
                  networkRecoveries += 1
                  if (retryTimer !== null) window.clearTimeout(retryTimer)
                  retryTimer = window.setTimeout(() => {
                    retryTimer = null
                    if (isSafeToStartMedia({ cancelled, isConnected: video.isConnected, generation: myGen })) {
                      hls.startLoad()
                    }
                  }, decision.delayMs)
                  return
                }
                if (decision.action === 'recover_media') {
                  mediaRecoveries += 1
                  hls.recoverMediaError()
                  return
                }
                if (decision.action === 'swap_and_recover_media') {
                  mediaRecoveries += 1
                  hls.swapAudioCodec()
                  hls.recoverMediaError()
                  return
                }
                const detail = data.details || 'hls_fatal_error'
                const rawUrl = playerData?.streamUrl ?? ''
                const isHttpRejection = Boolean(httpCode && httpCode >= 400)
                if (
                  !isHttpRejection &&
                  (detail === 'manifestParsingError' ||
                    detail === 'manifestLoadError' ||
                    detail === 'bufferAddCodecError' ||
                    detail === 'fragParsingError') &&
                  canAutoTranscodeUnsupportedMedia(url, abrAttemptedRef.current === rawUrl)
                ) {
                  abrAttemptedRef.current = rawUrl
                  clearWatchdog()
                  setStreamErr('')
                  setAbrSwitching(true)
                  teardownHlsInstance(hls)
                  void ApiClient.startABRStream(url, undefined, 'compat')
                    .then((res) => {
                      if (!isSafeToStartMedia({ cancelled, isConnected: video.isConnected, generation: myGen })) return
                      if (res.ok && res.masterUrl) {
                        setAbrFallbackUrl(res.masterUrl)
                        setAbrSwitching(false)
                        return
                      }
                      setAbrSwitching(false)
                      if (canAutoSwitchRef.current && !serverLockedRef.current) {
                        setStreamErr('')
                        reportFailedOnce(detail, url)
                        return
                      }
                      setStreamErr(`Stream error (${detail}). Try switching mirror or channel.`)
                      reportFailedOnce(detail, url)
                    })
                    .catch(() => {
                      if (!isSafeToStartMedia({ cancelled, isConnected: video.isConnected, generation: myGen })) return
                      setAbrSwitching(false)
                      if (canAutoSwitchRef.current && !serverLockedRef.current) {
                        setStreamErr('')
                        reportFailedOnce(detail, url)
                        return
                      }
                      setStreamErr(`Stream error (${detail}). Try switching mirror or channel.`)
                      reportFailedOnce(detail, url)
                    })
                  return
                }
                if (canAutoSwitchRef.current && !serverLockedRef.current) {
                  clearWatchdog()
                  setStreamErr('')
                  reportFailedOnce(httpCode === 511 ? 'http_511' : detail, url)
                  return
                }
                setStreamErr(
                  httpCode === 511
                    ? 'IPTV provider rejected stream (HTTP 511 — max connections reached, IP restriction, or expired line). Try switching server or channel.'
                    : httpCode && httpCode >= 400
                      ? `Channel stream offline or rejected by upstream provider (HTTP ${httpCode}).`
                      : `Stream error (${detail}). Try switching mirror or channel.`,
                )
                reportFailedOnce(httpCode === 511 ? 'http_511' : detail, url)
              },
            )
            return
          }
        } catch {
          // Fall through to native HLS / direct video
        }
        if (!isSafeToStartMedia({ cancelled, isConnected: video.isConnected, generation: myGen })) return
        if (video.canPlayType('application/vnd.apple.mpegurl')) {
          video.muted = userMutedRef.current
          video.src = playbackUrl
          void video.play().catch(() => {})
          return
        }
      }
      if (!isSafeToStartMedia({ cancelled, isConnected: video.isConnected, generation: myGen })) return
      video.muted = userMutedRef.current
      video.src = playbackUrl
      void video.play().catch(() => {})
    }

    void setup()

    return () => {
      flushVideoOnLeave()
      if (activeMediaSessionRef.current === session) {
        activeMediaSessionRef.current = null
      }
      unregisterPlayback()
      stopThisPlayback()
      video.removeEventListener('loadedmetadata', tryApplyResumeSeek)
      video.removeEventListener('canplay', tryApplyResumeSeek)
      window.removeEventListener('pagehide', flushVideoOnLeave)
      document.removeEventListener('visibilitychange', onVisibility)
      setHlsLevels([])
      if (skipShieldTimerRef.current !== null) {
        window.clearTimeout(skipShieldTimerRef.current)
        skipShieldTimerRef.current = null
      }
    }
  }, [playerData?.streamUrl, playerData?.sourceType, playerData?.reloadKey, playerData?.activeSeasonNum, playerData?.activeEpNum, abrFallbackUrl])

  const renderSkipOverlay = (curSec: number, onSkipTo: (targetSec: number, label: string) => void) => {
    const activeSkip = findActiveSkipInterval(curSec, skipIntervals)
    if (!activeSkip) return null
    const swallowSkipPointer = (e: Event) => {
      e.preventDefault()
      e.stopPropagation()
      armSkipClickShield()
    }
    return (
      <div
        class="skip-oped-bar"
        onPointerDown={swallowSkipPointer}
        onMouseDown={swallowSkipPointer}
        onTouchStart={swallowSkipPointer}
      >
        <button
          type="button"
          class="skip-oped-btn interactive-card"
          onPointerDown={swallowSkipPointer}
          onMouseDown={swallowSkipPointer}
          onTouchStart={swallowSkipPointer}
          onClick={(e) => {
            e.preventDefault()
            e.stopPropagation()
            armSkipClickShield()
            onSkipTo(activeSkip.endTime, activeSkip.label)
          }}
        >
          {activeSkip.label} →
        </button>
        {onToggleAutoSkip && (
          <button
            type="button"
            class={`skip-auto-chip${autoSkipEnabled ? ' active' : ''}`}
            title="Toggle automatic intro and outro skipping"
            onPointerDown={swallowSkipPointer}
            onMouseDown={swallowSkipPointer}
            onTouchStart={swallowSkipPointer}
            onClick={(e) => {
              e.preventDefault()
              e.stopPropagation()
              armSkipClickShield()
              onToggleAutoSkip()
            }}
          >
            Auto {autoSkipEnabled ? 'ON' : 'OFF'}
          </button>
        )}
      </div>
    )
  }

  if (!playerData) return null

  if (loading || abrSwitching) {
    return (
      <div
        ref={loadingStageRef}
        tabIndex={tvMode ? 0 : undefined}
        class="player-stage player-stage-theater"
      >
        {playerData.backdrop && (
          <img
            src={upgradeHeroImageUrl(playerData.backdrop)}
            alt=""
            class="player-bg-dim"
            loading="lazy"
            decoding="async"
            onError={(e: Event) => fallbackToOriginalImageOnError(e.currentTarget as HTMLImageElement, playerData.backdrop)}
          />
        )}
        <div class="player-status-overlay">
          <div class="player-spinner" />
          <span>{abrSwitching ? 'Transcoding stream for browser playback…' : 'Resolving live stream…'}</span>
        </div>
      </div>
    )
  }

  const combinedErr = errorMsg || streamErr

  const renderYoutubeMinimalHud = (opts: {
    ready: boolean
    paused: boolean
    muted: boolean
    isLive: boolean
    curSec: number
    durSec: number
    bufPct: number
    fillPct: number
    onTogglePlay: () => void
    onSeekRelative: (seconds: number) => void
    onSeekTo: (targetSec: number) => void
    onToggleMute: () => void
    onEnterEmbedUi?: () => void
    disableCenterShield?: boolean
    forceServerChips?: boolean
  }) => {
    const canSeek = opts.durSec > 0 && !opts.isLive
    const clockText = opts.isLive
      ? 'LIVE'
      : opts.ready
        ? `${formatMediaClock(opts.curSec)} / ${opts.durSec > 0 ? formatMediaClock(opts.durSec) : '--:--'}`
        : opts.disableCenterShield
          ? 'YouTube HUD'
          : 'Loading…'

    const handleScrubberClick = (e: MouseEvent) => {
      if (!canSeek) return
      const el = e.currentTarget as HTMLDivElement
      const rect = el.getBoundingClientRect()
      if (rect.width <= 0) return
      const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
      opts.onSeekTo(ratio * opts.durSec)
    }

    return (
      <>
        {!opts.disableCenterShield && (
          <div
            ref={tvShieldRef}
            class="player-tv-shield"
            tabIndex={-1}
            aria-label="TV Remote Control Stage"
            onClick={opts.onTogglePlay}
          />
        )}

        {seekBadge && (
          <div class="yt-tv-seek-toast" aria-live="polite">
            {seekBadge}
          </div>
        )}

        {activeExternalSubId && activeVttCues.length > 0 && (() => {
          const capTime = nativeActiveRef.current ? nativeCaptionTimeSec : opts.curSec
          const lines = findActiveVttCues(activeVttCues, capTime)
          if (lines.length === 0) return null
          return (
            <div class={`yt-subtitle-overlay${hudVisible ? ' has-hud' : ''}`} aria-live="off">
              {lines.map((line, i) => (
                <div key={`cue-${i}`} class="yt-subtitle-line">
                  {line}
                </div>
              ))}
            </div>
          )
        })()}

        <div
          ref={tvHudRef}
          class={`player-tv-hud yt-minimal${hudVisible ? '' : ' is-hidden'}`}
          onFocusCapture={() => {
            if (!suppressHudFocusBumpRef.current) bumpTvHud(true)
          }}
        >
          <div class="player-tv-hud-top">
            <span class="player-tv-clock">
              {opts.isLive && <span class="yt-live-dot">● </span>}
              {clockText}
            </span>
          </div>

          {!opts.isLive && (
            <div
              ref={tvScrubberRef}
              class="player-tv-scrubber yt-scrubber"
              role="slider"
              tabIndex={0}
              aria-label="Seek timeline"
              aria-disabled={!canSeek}
              aria-valuemin={0}
              aria-valuemax={Math.round(opts.durSec)}
              aria-valuenow={Math.round(opts.curSec)}
              onClick={handleScrubberClick}
              onKeyDown={(e) => {
                if (e.key === 'ArrowLeft') {
                  e.preventDefault()
                  e.stopPropagation()
                  opts.onSeekRelative(-10)
                } else if (e.key === 'ArrowRight') {
                  e.preventDefault()
                  e.stopPropagation()
                  opts.onSeekRelative(10)
                } else if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  e.stopPropagation()
                  opts.onTogglePlay()
                } else if (e.key === 'ArrowDown') {
                  e.preventDefault()
                  e.stopPropagation()
                  focusHudControl(tvPlayBtnRef.current)
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault()
                  e.stopPropagation()
                  focusTopbarButton(false)
                }
              }}
            >
              <div class="player-tv-scrubber-track yt-track">
                <div class="player-tv-scrubber-buffered" style={`width: ${opts.bufPct}%`} />
                <div class="player-tv-scrubber-fill yt-fill" style={`width: ${opts.fillPct}%`} />
              </div>
              {canSeek && <div class="yt-scrubber-thumb" style={`left: ${opts.fillPct}%`} />}
            </div>
          )}

          <div
            ref={tvControlsRowRef}
            class="player-tv-controls-row yt-controls-row"
            onFocusCapture={() => {
              if (!suppressHudFocusBumpRef.current) bumpTvHud(true)
            }}
            onKeyDown={(e) => {
              bumpTvHud(true, 6500)
              if (e.key === 'ArrowUp' && !settingsOpenRef.current) {
                e.preventDefault()
                e.stopPropagation()
                const activeEl = e.target as HTMLElement | null
                const preferRight = Boolean(activeEl?.closest('.yt-controls-right'))
                if (!opts.isLive && tvScrubberRef.current && !preferRight) {
                  focusHudControl(tvScrubberRef.current, 6500)
                } else if (!opts.isLive && tvScrubberRef.current && preferRight) {
                  if (!focusTopbarButton(true)) {
                    focusHudControl(tvScrubberRef.current, 6500)
                  }
                } else {
                  focusTopbarButton(preferRight)
                }
              }
            }}
          >
            <div class="yt-controls-center">
              <button
                type="button"
                class="yt-tv-icon-btn"
                aria-label="Previous"
                disabled={!onPrevious}
                onClick={() => {
                  bumpTvHud(true)
                  onPrevious?.()
                }}
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M6 6h2v12H6zm3.5 6 8.5 6V6z" />
                </svg>
              </button>

              <button
                ref={tvPlayBtnRef}
                type="button"
                class="yt-tv-icon-btn primary"
                aria-label={opts.paused ? 'Play' : 'Pause'}
                onClick={opts.onTogglePlay}
              >
                {opts.paused ? (
                  <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor">
                    <path d="M8 5v14l11-7z" />
                  </svg>
                ) : (
                  <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor">
                    <path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z" />
                  </svg>
                )}
              </button>

              <button
                type="button"
                class="yt-tv-icon-btn"
                aria-label="Next"
                disabled={!onNext}
                onClick={() => {
                  bumpTvHud(true)
                  onNext?.()
                }}
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
                  <path d="m6 18 8.5-6L6 6v12zM16 6v12h2V6h-2z" />
                </svg>
              </button>

              <button
                type="button"
                class="yt-tv-icon-btn"
                aria-label={opts.muted ? 'Unmute' : 'Mute'}
                onClick={opts.onToggleMute}
              >
                {opts.muted ? (
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
                    <path d="M16.5 12c0-1.77-1.02-3.29-2.5-4.03v2.21l2.45 2.45c.03-.2.05-.41.05-.63zm2.5 0c0 .94-.2 1.82-.54 2.64l1.51 1.51C20.63 14.91 21 13.5 21 12c0-4.28-2.99-7.86-7-8.77v2.06c2.89.86 5 3.54 5 6.71zM4.27 3L3 4.27 7.73 9H3v6h4l5 5v-6.73l4.25 4.25c-.67.52-1.42.93-2.25 1.18v2.06c1.38-.31 2.63-.95 3.69-1.81L19.73 21 21 19.73l-9-9L4.27 3zM12 4L9.91 6.09 12 8.18V4z" />
                  </svg>
                ) : (
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
                    <path d="M3 9v6h4l5 5V4L7 9H3zm13.5 3c0-1.77-1.02-3.29-2.5-4.03v8.05c1.48-.73 2.5-2.25 2.5-4.02zM14 3.23v2.06c2.89.86 5 3.54 5 6.71s-2.11 5.85-5 6.71v2.06c4.01-.91 7-4.49 7-8.77s-2.99-7.86-7-8.77z" />
                  </svg>
                )}
              </button>
            </div>

            {(() => {
              const inTvApp = isTvEnvironment()
              const hasServers = mirrors.length > 1 && Boolean(onSelectMirror)
              const hasHlsQuality = hlsLevels.length > 1 && hlsInstanceRef.current !== null
              const isCineSrcIframe = playerData?.sourceType === 'iframe' && /cinesrc\./i.test(playerData?.streamUrl ?? '')
              const showFullscreenIcon = Boolean(onToggleFullscreen && !inTvApp)
              const qualityMirrorOptions = mirrors
                .map((url, idx) => {
                  const lbl = mirrorLabels?.[idx]?.trim() || ''
                  const h = inferMirrorQualityHeight(lbl, url)
                  return { idx, label: lbl, height: h }
                })
                .filter((x) => x.height > 0)
              const hasMirrorQualities = qualityMirrorOptions.length > 1
              const hasQualityOptions = hasHlsQuality || hasMirrorQualities || isCineSrcIframe
              const hasSubtitleSection = !opts.isLive || unifiedSubtitleTracks.length > 0
              const hasAudioOptions = nativeAudioTracks.length > 1
              const hasServerSection = Boolean(hasServers || onToggleLock || onReloadCurrent)
              const hasPlaybackSection = Boolean(onToggleAutoSkip || opts.onEnterEmbedUi)
              const hasSettingsOptions = Boolean(
                hasQualityOptions ||
                hasSubtitleSection ||
                hasAudioOptions ||
                hasServerSection ||
                hasPlaybackSection,
              )
              if (!hasSettingsOptions && !showFullscreenIcon) return null
              const activeQualityLabel =
                selectedHlsLevel === -1
                  ? preferredQuality === 'auto'
                    ? 'Auto'
                    : `${preferredQuality}`
                  : (hlsLevels.find((l) => l.index === selectedHlsLevel)?.label ?? 'Auto')
              const activeSubTrack = unifiedSubtitleTracks.find((t) => t.selected)
              const activeSubLabel = activeSubTrack
                ? activeSubTrack.label
                : unifiedSubtitleTracks.length > 0
                  ? 'Off'
                  : subsLoading
                    ? 'Loading…'
                    : 'None'
              const activeAudioLabel = nativeAudioTracks.find((t) => t.selected)?.label || 'Default'
              const serverSummary = serverLocked
                ? `Pinned S${activeMirrorIdx + 1}`
                : hasServers
                  ? `S${activeMirrorIdx + 1}/${mirrors.length}`
                  : 'Auto'
              const focusFirstMenuBtn = () => {
                if (typeof window === 'undefined') return
                window.requestAnimationFrame(() => {
                  const target = settingsDropupRef.current?.querySelector<HTMLButtonElement>(
                    '.yt-settings-item.active, .yt-settings-item',
                  )
                  target?.focus({ preventScroll: true })
                })
              }
              const goSettingsView = (next: 'main' | 'quality' | 'subtitles' | 'audio' | 'server' | 'playback') => {
                bumpTvHud(false)
                setSettingsView(next)
                focusFirstMenuBtn()
              }
              return (
                <div class="yt-controls-right">
                  {showFullscreenIcon && onToggleFullscreen && (
                    <button
                      type="button"
                      class="yt-tv-icon-btn yt-fullscreen-btn"
                      aria-label={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
                      title={isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
                      onClick={() => {
                        setSettingsOpen(false)
                        setSettingsView('main')
                        bumpTvHud(true)
                        onToggleFullscreen()
                      }}
                    >
                      {isFullscreen ? (
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true">
                          <polyline points="20 10 14 10 14 4" />
                          <line x1="21" y1="3" x2="14" y2="10" />
                          <polyline points="4 14 10 14 10 20" />
                          <line x1="3" y1="21" x2="10" y2="14" />
                        </svg>
                      ) : (
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true">
                          <polyline points="14 3 21 3 21 10" />
                          <line x1="14" y1="10" x2="21" y2="3" />
                          <polyline points="10 21 3 21 3 14" />
                          <line x1="10" y1="14" x2="3" y2="21" />
                        </svg>
                      )}
                    </button>
                  )}
                  {hasSettingsOptions && (
                    <div
                      ref={settingsDropupRef}
                      class="yt-tv-server-dropup yt-settings-dropup"
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') {
                          e.preventDefault()
                          e.stopPropagation()
                          if (settingsView !== 'main') {
                            goSettingsView('main')
                          } else {
                            setSettingsOpen(false)
                            setSettingsView('main')
                            focusHudControl(settingsBtnRef.current)
                          }
                        }
                      }}
                    >
                      {settingsOpen && (
                        <div class="yt-settings-glass-menu" role="menu" aria-label="Player settings">
                          {settingsView === 'main' ? (
                            <>
                              <div class="yt-settings-header">
                                <span>Settings</span>
                                {ccPref !== 'off' && activeSubTrack && <span class="yt-settings-status">CC</span>}
                              </div>
                              <div class="yt-settings-list">
                                {hasQualityOptions && (
                                  <button type="button" role="menuitem" class="yt-settings-item" onClick={() => goSettingsView('quality')}>
                                    <span class="yt-settings-item-label">Quality</span>
                                    <span class="yt-settings-pill">{activeQualityLabel} <span class="yt-settings-chevron">›</span></span>
                                  </button>
                                )}
                                {hasSubtitleSection && (
                                  <button type="button" role="menuitem" class="yt-settings-item" onClick={() => goSettingsView('subtitles')}>
                                    <span class="yt-settings-item-label">Subtitles / CC</span>
                                    <span class="yt-settings-pill">{activeSubLabel} <span class="yt-settings-chevron">›</span></span>
                                  </button>
                                )}
                                {hasAudioOptions && (
                                  <button type="button" role="menuitem" class="yt-settings-item" onClick={() => goSettingsView('audio')}>
                                    <span class="yt-settings-item-label">Audio Track</span>
                                    <span class="yt-settings-pill">{activeAudioLabel} <span class="yt-settings-chevron">›</span></span>
                                  </button>
                                )}
                                {hasServerSection && (
                                  <button type="button" role="menuitem" class="yt-settings-item" onClick={() => goSettingsView('server')}>
                                    <span class="yt-settings-item-label">Server &amp; Feed</span>
                                    <span class={`yt-settings-pill${serverLocked ? ' is-on' : ''}`}>{serverSummary} <span class="yt-settings-chevron">›</span></span>
                                  </button>
                                )}
                                {hasPlaybackSection && (
                                  <button type="button" role="menuitem" class="yt-settings-item" onClick={() => goSettingsView('playback')}>
                                    <span class="yt-settings-item-label">Playback</span>
                                    <span class="yt-settings-pill">{autoSkipEnabled ? 'Auto-Skip' : 'More'} <span class="yt-settings-chevron">›</span></span>
                                  </button>
                                )}
                              </div>
                            </>
                          ) : (
                            <>
                              <button type="button" class="yt-settings-back-btn" onClick={() => goSettingsView('main')}>
                                ‹ {settingsView === 'quality' ? 'Quality' : settingsView === 'subtitles' ? 'Subtitles / CC' : settingsView === 'audio' ? 'Audio Track' : settingsView === 'server' ? 'Server & Feed' : 'Playback'}
                              </button>

                              {settingsView === 'quality' && hasQualityOptions && (
                                <div class="yt-settings-list">
                                  <button
                                    type="button"
                                    role="menuitemradio"
                                    aria-checked={preferredQuality === 'auto' && selectedHlsLevel === -1}
                                    class={`yt-settings-item${preferredQuality === 'auto' && selectedHlsLevel === -1 ? ' active' : ''}`}
                                    onClick={() => {
                                      savePreferredStreamQuality('auto')
                                      setPreferredQuality('auto')
                                      if (hlsInstanceRef.current) hlsInstanceRef.current.currentLevel = -1
                                      setSelectedHlsLevel(-1)
                                      setSettingsOpen(false)
                                      setSettingsView('main')
                                      flashCustomToast('Quality: Auto')
                                      focusHudControl(settingsBtnRef.current)
                                    }}
                                  >
                                    <span class="yt-settings-item-left">
                                      <span class="yt-settings-dot" aria-hidden="true" />
                                      <span class="yt-settings-item-label">Auto (Network Speed)</span>
                                    </span>
                                    {preferredQuality === 'auto' && selectedHlsLevel === -1 && <span class="yt-settings-check" aria-hidden="true">✓</span>}
                                  </button>
                                  {hasMirrorQualities && onSelectMirror
                                    ? qualityMirrorOptions.map((qm) => {
                                        const prefKey = normalizeStreamQualityPref(`${qm.height}`)
                                        const isSelected = qm.idx === activeMirrorIdx || preferredQuality === prefKey
                                        const tierName = qm.height >= 2160 ? '4K UHD' : `${qm.height}p`
                                        return (
                                          <button
                                            key={`mq-${qm.idx}`}
                                            type="button"
                                            role="menuitemradio"
                                            aria-checked={isSelected}
                                            class={`yt-settings-item${isSelected ? ' active' : ''}`}
                                            onClick={() => {
                                              savePreferredStreamQuality(prefKey)
                                              setPreferredQuality(prefKey)
                                              setSettingsOpen(false)
                                              setSettingsView('main')
                                              flashCustomToast(`Quality locked: ${tierName}`)
                                              focusHudControl(settingsBtnRef.current)
                                              onSelectMirror(qm.idx)
                                            }}
                                          >
                                            <span class="yt-settings-item-left">
                                              <span class="yt-settings-dot" aria-hidden="true" />
                                              <span class="yt-settings-item-label">{tierName}{qm.label ? ` · ${qm.label}` : ''}</span>
                                            </span>
                                            {isSelected && <span class="yt-settings-check" aria-hidden="true">✓</span>}
                                          </button>
                                        )
                                      })
                                    : isCineSrcIframe && !hasHlsQuality
                                      ? STREAM_QUALITY_OPTIONS.filter((opt) => opt.key !== 'auto').map((opt) => {
                                          const isSelected = preferredQuality === opt.key
                                          return (
                                            <button
                                              key={`cq-${opt.key}`}
                                              type="button"
                                              role="menuitemradio"
                                              aria-checked={isSelected}
                                              class={`yt-settings-item${isSelected ? ' active' : ''}`}
                                              onClick={() => {
                                                savePreferredStreamQuality(opt.key)
                                                setPreferredQuality(opt.key)
                                                setSettingsOpen(false)
                                                setSettingsView('main')
                                                flashCustomToast(`Quality: ${opt.label}`)
                                                focusHudControl(settingsBtnRef.current)
                                              }}
                                            >
                                              <span class="yt-settings-item-left">
                                                <span class="yt-settings-dot" aria-hidden="true" />
                                                <span class="yt-settings-item-label">{opt.label}</span>
                                              </span>
                                              {isSelected && <span class="yt-settings-check" aria-hidden="true">✓</span>}
                                            </button>
                                          )
                                        })
                                      : hlsLevels.map((lvl) => {
                                          const prefKey = normalizeStreamQualityPref(lvl.label)
                                          const isSelected = selectedHlsLevel === lvl.index || (preferredQuality !== 'auto' && preferredQuality === prefKey)
                                          return (
                                            <button
                                              key={`q-${lvl.index}`}
                                              type="button"
                                              role="menuitemradio"
                                              aria-checked={isSelected}
                                              class={`yt-settings-item${isSelected ? ' active' : ''}`}
                                              onClick={() => {
                                                savePreferredStreamQuality(prefKey)
                                                setPreferredQuality(prefKey)
                                                if (hlsInstanceRef.current) hlsInstanceRef.current.currentLevel = lvl.index
                                                setSelectedHlsLevel(lvl.index)
                                                setSettingsOpen(false)
                                                setSettingsView('main')
                                                flashCustomToast(`Quality: ${lvl.label}`)
                                                focusHudControl(settingsBtnRef.current)
                                              }}
                                            >
                                              <span class="yt-settings-item-left">
                                                <span class="yt-settings-dot" aria-hidden="true" />
                                                <span class="yt-settings-item-label">{lvl.label}</span>
                                              </span>
                                              {isSelected && <span class="yt-settings-check" aria-hidden="true">✓</span>}
                                            </button>
                                          )
                                        })}
                                </div>
                              )}

                              {settingsView === 'subtitles' && (
                                <div class="yt-settings-list">
                                  <button
                                    type="button"
                                    role="menuitemradio"
                                    aria-checked={!activeSubTrack}
                                    class={`yt-settings-item${!activeSubTrack ? ' active' : ''}`}
                                    onClick={() => {
                                      void selectExternalSubtitle(null)
                                      selectSubtitleTrack(-1, 'Off')
                                      setSettingsOpen(false)
                                      setSettingsView('main')
                                      focusHudControl(settingsBtnRef.current)
                                    }}
                                  >
                                    <span class="yt-settings-item-left">
                                      <span class="yt-settings-dot" aria-hidden="true" />
                                      <span class="yt-settings-item-label">Off</span>
                                    </span>
                                    {!activeSubTrack && <span class="yt-settings-check" aria-hidden="true">✓</span>}
                                  </button>
                                  {unifiedSubtitleTracks.length === 0 ? (
                                    <div class="yt-settings-empty">
                                      {subsLoading ? 'Searching subtitles…' : 'No subtitles found for this title.'}
                                    </div>
                                  ) : (
                                    unifiedSubtitleTracks.map((tr) => (
                                      <button
                                        key={`sub-${tr.id}`}
                                        type="button"
                                        role="menuitemradio"
                                        aria-checked={tr.selected}
                                        class={`yt-settings-item${tr.selected ? ' active' : ''}`}
                                        onClick={() => {
                                          if (tr.kind === 'external' && tr.url) {
                                            void selectExternalSubtitle({
                                              id: tr.id,
                                              label: tr.label,
                                              language: tr.language,
                                              url: tr.url,
                                              source: tr.source,
                                            })
                                          } else if (tr.kind === 'embedded' && typeof tr.embeddedIndex === 'number') {
                                            selectSubtitleTrack(tr.embeddedIndex, tr.label)
                                          }
                                          setSettingsOpen(false)
                                          setSettingsView('main')
                                          focusHudControl(settingsBtnRef.current)
                                        }}
                                      >
                                        <span class="yt-settings-item-left">
                                          <span class="yt-settings-dot" aria-hidden="true" />
                                          <span class="yt-settings-item-label">
                                            {tr.label}
                                            {tr.source === 'viu' ? ' • Viu' : ''}
                                          </span>
                                        </span>
                                        {tr.selected && <span class="yt-settings-check" aria-hidden="true">✓</span>}
                                      </button>
                                    ))
                                  )}
                                  {opts.onEnterEmbedUi && (
                                    <button
                                      type="button"
                                      role="menuitem"
                                      class="yt-settings-item"
                                      onClick={() => {
                                        setSettingsOpen(false)
                                        setSettingsView('main')
                                        opts.onEnterEmbedUi?.()
                                      }}
                                    >
                                      <span class="yt-settings-item-label">Open Embed CC Menu</span>
                                      <span class="yt-settings-pill">↗</span>
                                    </button>
                                  )}
                                </div>
                              )}

                              {settingsView === 'audio' && hasAudioOptions && (
                                <div class="yt-settings-list">
                                  {nativeAudioTracks.map((track) => (
                                    <button
                                      key={`aud-${track.index}`}
                                      type="button"
                                      role="menuitemradio"
                                      aria-checked={track.selected}
                                      class={`yt-settings-item${track.selected ? ' active' : ''}`}
                                      onClick={() => {
                                        window.AndroidHub?.controlNativeStream?.('setAudioTrack', track.index)
                                        setSettingsOpen(false)
                                        setSettingsView('main')
                                        flashCustomToast(`Audio: ${track.label}`)
                                        focusHudControl(settingsBtnRef.current)
                                      }}
                                    >
                                      <span class="yt-settings-item-left">
                                        <span class="yt-settings-dot" aria-hidden="true" />
                                        <span class="yt-settings-item-label">
                                          {track.label}
                                          {track.channels > 2 ? ` (${track.channels - 1}.1)` : ''}
                                        </span>
                                      </span>
                                      {track.selected && <span class="yt-settings-check" aria-hidden="true">✓</span>}
                                    </button>
                                  ))}
                                </div>
                              )}

                              {settingsView === 'server' && hasServerSection && (
                                <div class="yt-settings-list">
                                  {hasServers && onSelectMirror && mirrors.map((_, idx) => {
                                    const isActive = idx === activeMirrorIdx
                                    const customLabel = mirrorLabels?.[idx]?.trim()
                                    const display =
                                      customLabel && !/^mirror\s*\d+$/i.test(customLabel) && !/^server\s*\d+$/i.test(customLabel)
                                        ? `Server ${idx + 1} · ${customLabel}`
                                        : `Server ${idx + 1}`
                                    return (
                                      <button
                                        key={`srv-${idx}`}
                                        type="button"
                                        role="menuitemradio"
                                        aria-checked={isActive}
                                        class={`yt-settings-item${isActive ? ' active' : ''}`}
                                        onClick={() => {
                                          setSettingsOpen(false)
                                          setSettingsView('main')
                                          focusHudControl(settingsBtnRef.current)
                                          onSelectMirror(idx)
                                        }}
                                      >
                                        <span class="yt-settings-item-left">
                                          <span class="yt-settings-dot" aria-hidden="true" />
                                          <span class="yt-settings-item-label">{display}</span>
                                        </span>
                                        {isActive && <span class="yt-settings-check" aria-hidden="true">✓</span>}
                                      </button>
                                    )
                                  })}
                                  {onToggleLock && (
                                    <button
                                      type="button"
                                      role="menuitemcheckbox"
                                      aria-checked={serverLocked}
                                      class={`yt-settings-item${serverLocked ? ' active' : ''}`}
                                      onClick={() => {
                                        bumpTvHud(true)
                                        onToggleLock()
                                      }}
                                    >
                                      <span class="yt-settings-item-label">
                                        {serverLocked ? 'Stay on this server' : 'Auto-switch if stalled'}
                                      </span>
                                      <span class={`yt-settings-pill${serverLocked ? ' is-on' : ''}`}>
                                        {serverLocked ? 'Locked' : 'Auto'}
                                      </span>
                                    </button>
                                  )}
                                  {onReloadCurrent && (
                                    <button
                                      type="button"
                                      role="menuitem"
                                      class="yt-settings-item"
                                      onClick={() => {
                                        setSettingsOpen(false)
                                        setSettingsView('main')
                                        focusHudControl(settingsBtnRef.current)
                                        onReloadCurrent()
                                      }}
                                    >
                                      <span class="yt-settings-item-label">Reload current feed</span>
                                      <span class="yt-settings-pill">↻</span>
                                    </button>
                                  )}
                                </div>
                              )}

                              {settingsView === 'playback' && hasPlaybackSection && (
                                <div class="yt-settings-list">
                                  {onToggleAutoSkip && (
                                    <button
                                      type="button"
                                      role="menuitemcheckbox"
                                      aria-checked={autoSkipEnabled}
                                      class={`yt-settings-item${autoSkipEnabled ? ' active' : ''}`}
                                      onClick={() => {
                                        bumpTvHud(true)
                                        onToggleAutoSkip()
                                      }}
                                    >
                                      <span class="yt-settings-item-label">Auto-Skip Intro / Outro</span>
                                      <span class={`yt-settings-pill${autoSkipEnabled ? ' is-on' : ''}`}>
                                        {autoSkipEnabled ? 'ON' : 'OFF'}
                                      </span>
                                    </button>
                                  )}
                                  {opts.onEnterEmbedUi && (
                                    <button
                                      type="button"
                                      role="menuitem"
                                      class="yt-settings-item"
                                      onClick={() => {
                                        setSettingsOpen(false)
                                        setSettingsView('main')
                                        opts.onEnterEmbedUi?.()
                                      }}
                                    >
                                      <span class="yt-settings-item-label">Embed Player UI</span>
                                      <span class="yt-settings-pill">↗</span>
                                    </button>
                                  )}
                                </div>
                              )}
                            </>
                          )}
                        </div>
                      )}
                      <button
                        ref={settingsBtnRef}
                        type="button"
                        class={`yt-tv-icon-btn yt-settings-btn${settingsOpen ? ' is-open' : ''}${serverLocked ? ' is-locked' : ''}`}
                        aria-haspopup="menu"
                        aria-expanded={settingsOpen}
                        aria-label="Player settings"
                        title="Settings"
                        onClick={() => {
                          setSettingsView('main')
                          setSettingsOpen((prev) => {
                            const next = !prev
                            bumpTvHud(true)
                            if (next && typeof window !== 'undefined') {
                              window.requestAnimationFrame(() => {
                                const target = settingsDropupRef.current?.querySelector<HTMLButtonElement>(
                                  '.yt-settings-item.active, .yt-settings-item',
                                )
                                target?.focus({ preventScroll: true })
                              })
                            }
                            return next
                          })
                        }}
                      >
                        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                          <circle cx="12" cy="12" r="3" />
                          <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
                        </svg>
                      </button>
                    </div>
                  )}
                </div>
              )
            })()}
          </div>
        </div>
      </>
    )
  }

  if (playerData.streamUrl && playerData.sourceType === 'iframe') {
    const rawIframeUrl = playerData.streamUrl
    const isCineSrc = /cinesrc\./i.test(rawIframeUrl)
    const cineSrcQualityParam = isCineSrc
      ? resolveCineSrcQualityParam(preferredQuality, getNavigatorDownlinkMbps())
      : ''
    const iframeMountKey = `${currentPlaybackIdentity}|${rawIframeUrl}|${isCineSrc ? cineSrcQualityParam : ''}|${playerData.reloadKey ?? 0}`
    latchedIframeResumeRef.current = resolveLatchedIframeResumeSeconds(
      latchedIframeResumeRef.current,
      iframeMountKey,
      playerData.resumeSeconds ?? 0,
      lastPlaybackPosRef.current.identity === currentPlaybackIdentity ? lastPlaybackPosRef.current.seconds : 0,
    )
    const effectiveIframeUrl = enhanceIframeEmbedUrl(
      rawIframeUrl,
      tvMode,
      latchedIframeResumeRef.current.seconds,
      cineSrcQualityParam,
      hasAndroidHubBridge,
    )
    const isSportsContext = Boolean(
      playerData.sportsReplayMirrors?.length ||
      playerData.sportsHighlightVideoId ||
      playerData.sportsHighlightFallbackUrl,
    )
    const shouldSandbox = shouldSandboxIframeEmbed(rawIframeUrl, isSportsContext, tvMode)
    const bridgeReady = Boolean(iframeTelemetry?.ready)
    const isCineHd = isCineHdEmbedHost(rawIframeUrl)
    const showYoutubeHud = !passthroughMode && canControlCustomHud && (tvMode || isCineHd || bridgeReady)
    const lockIframeSurface = (tvMode && !passthroughMode && canControlCustomHud) || skipShieldActive || (showYoutubeHud && bridgeReady)
    const curSec = iframeTelemetry?.currentTime ?? 0
    const durSec = iframeTelemetry?.duration ?? 0
    const fillPct = durSec > 0 ? Math.max(0, Math.min(100, (curSec / durSec) * 100)) : 0
    const bufPct = durSec > 0 ? Math.max(0, Math.min(100, ((iframeTelemetry?.bufferedEnd ?? 0) / durSec) * 100)) : 0
    const isPaused = iframeTelemetry ? iframeTelemetry.paused : true
    const isMuted = Boolean(iframeTelemetry?.muted)

    return (
      <div
        class="player-stage player-stage-theater"
        onMouseEnter={() => bumpTvHud(true)}
        onMouseMove={() => bumpTvHud(true)}
        onKeyDown={(e) => {
          if (tvMode || passthroughMode || !canControlCustomHud) return
          const activeTag = (document.activeElement as HTMLElement | null)?.tagName
          if (activeTag === 'INPUT' || activeTag === 'SELECT' || activeTag === 'TEXTAREA') return
          if (e.key === ' ' || e.key === 'k') {
            e.preventDefault()
            toggleIframePlayPause()
          } else if (e.key === 'ArrowLeft') {
            e.preventDefault()
            seekIframeRelative(-10)
          } else if (e.key === 'ArrowRight') {
            e.preventDefault()
            seekIframeRelative(10)
          } else if (e.key === 'm' || e.key === 'M') {
            e.preventDefault()
            toggleIframeMute()
          } else if ((e.key === 'f' || e.key === 'F') && onToggleFullscreen) {
            e.preventDefault()
            onToggleFullscreen()
          }
        }}
      >
        <iframe
          key={`${rawIframeUrl}|${shouldSandbox ? 1 : 0}|${isCineSrc ? cineSrcQualityParam : ''}|${playerData.reloadKey ?? 0}`}
          ref={iframeRef}
          src={effectiveIframeUrl}
          title={playerData.title}
          tabIndex={lockIframeSurface ? -1 : 0}
          class={
            tvMode && passthroughMode
              ? 'player-iframe player-iframe-native-passthrough'
              : lockIframeSurface
                ? 'player-iframe player-iframe-tv-locked'
                : 'player-iframe'
          }
          allow="autoplay; fullscreen; encrypted-media; picture-in-picture; screen-wake-lock"
          sandbox={shouldSandbox ? 'allow-scripts allow-same-origin allow-presentation' : undefined}
          referrerPolicy={shouldSandbox ? 'origin' : undefined}
          onLoad={() => {
            bumpTvHud(true)
            if (isDefaultNativeIframe) {
              iframeRef.current?.focus({ preventScroll: true })
            }
            if (!isCineSrc) {
              reportOkOnce(rawIframeUrl)
            }
            if (isCineSrc) {
              window.setTimeout(() => {
                if (!telemetryRef.current?.ready) {
                  sendIframeCommand('ping')
                }
              }, 800)
              return
            }
            window.setTimeout(() => {
              sendIframeCommand('ping')
              sendIframeCommand('unmute')
              sendIframeCommand('play')
            }, 300)
            window.setTimeout(() => {
              if (!userPausedRef.current && (!telemetryRef.current?.ready || telemetryRef.current.paused)) {
                sendIframeCommand('unmute')
                sendIframeCommand('play')
              }
            }, 1100)
            if (tvMode) {
              window.setTimeout(() => {
                if (
                  !userPausedRef.current &&
                  tapAttemptsRef.current === 0 &&
                  (!telemetryRef.current?.ready || telemetryRef.current.paused)
                ) {
                  tapAttemptsRef.current = 1
                  lastTapTsRef.current = Date.now()
                  triggerNativeIframeTap()
                  window.setTimeout(() => {
                    if (!userMutedRef.current) sendIframeCommand('unmute')
                    if (!userPausedRef.current) sendIframeCommand('play')
                  }, 300)
                }
              }, 1900)
            }
          }}
          onError={() => reportFailedOnce('iframe_load_error', rawIframeUrl)}
        />

        {!showYoutubeHud && seekBadge && (
          <div class="yt-tv-seek-toast" aria-live="polite">
            {seekBadge}
          </div>
        )}

        {showYoutubeHud &&
          renderYoutubeMinimalHud({
            ready: bridgeReady,
            paused: isPaused,
            muted: isMuted,
            isLive: false,
            curSec,
            durSec,
            bufPct,
            fillPct,
            disableCenterShield: !tvMode && !bridgeReady,
            forceServerChips: isCineHd && !hideServerChips,
            onTogglePlay: toggleIframePlayPause,
            onSeekRelative: seekIframeRelative,
            onSeekTo: (targetSec) => {
              bumpTvHud(true)
              sendIframeCommand('seekTo', targetSec)
            },
            onToggleMute: toggleIframeMute,
            onEnterEmbedUi: () => setPassthroughMode(true),
          })}

        {showYoutubeHud &&
          renderSkipOverlay(curSec, (targetSec, label) => {
            bumpTvHud(true)
            sendIframeCommand('seekTo', targetSec)
            flashCustomToast(label === 'Skip Outro' ? 'Skipped Outro' : 'Skipped Intro')
          })}

        {passthroughMode && !isDefaultNativeIframe && canControlCustomHud && (tvMode || isCineHd || bridgeReady) && (
          <button
            type="button"
            class="player-tv-btn primary player-passthrough-exit"
            onClick={() => {
              setPassthroughMode(false)
              bumpTvHud(true)
              sendIframeCommand('ping')
            }}
          >
            ← YouTube Controls
          </button>
        )}

        {combinedErr && (
          <div class="player-status-overlay">
            <span>{combinedErr}</span>
            {actionLabel && onAction && (
              <button type="button" class="btn-primary compact-btn player-next-ch-btn" onClick={onAction}>
                {actionLabel}
              </button>
            )}
          </div>
        )}
      </div>
    )
  }

  if (playerData.streamUrl) {
    const activeUrl = abrFallbackUrl || playerData.streamUrl
    const curSec = videoState.currentTime
    const durSec = videoState.duration
    const canSeek = Number.isFinite(durSec) && durSec > 0
    const fillPct = canSeek ? Math.max(0, Math.min(100, (curSec / durSec) * 100)) : 0
    const bufPct = canSeek ? Math.max(0, Math.min(100, (videoState.bufferedEnd / durSec) * 100)) : 0
    const isLiveStream = Boolean(playerData.channelId) || playerData.timeText === 'LIVE'

    return (
      <div
        class="player-stage player-stage-theater"
        onMouseMove={() => bumpTvHud(true)}
        onDoubleClick={() => onToggleFullscreen?.()}
        onKeyDown={(e) => {
          if (tvMode) return
          const activeTag = (document.activeElement as HTMLElement | null)?.tagName
          if (activeTag === 'INPUT' || activeTag === 'SELECT' || activeTag === 'TEXTAREA') return
          if (e.key === ' ' || e.key === 'k') {
            e.preventDefault()
            toggleVideoPlayPause()
          } else if (e.key === 'ArrowLeft') {
            e.preventDefault()
            seekVideoRelative(-10)
          } else if (e.key === 'ArrowRight') {
            e.preventDefault()
            seekVideoRelative(10)
          } else if (e.key === 'm' || e.key === 'M') {
            e.preventDefault()
            toggleVideoMute()
          } else if ((e.key === 'f' || e.key === 'F') && onToggleFullscreen) {
            e.preventDefault()
            onToggleFullscreen()
          }
        }}
      >
        <video
          ref={videoRef}
          class="player-video"
          controls={false}
          autoPlay
          playsInline
          poster={playerData.backdrop || undefined}
          onLoadedMetadata={() => {
            syncVideoState(false)
            syncHtml5TextTracks()
          }}
          onDurationChange={() => syncVideoState(false)}
          onLoadedData={() => {
            clearWatchdog()
            syncVideoState(false)
            syncHtml5TextTracks()
          }}
          onCanPlay={() => {
            clearWatchdog()
            syncVideoState(false)
          }}
          onPlay={() => {
            syncVideoState(false)
            if (hudVisibleRef.current && hudTimerRef.current === null) {
              scheduleHudHideCheck(3800)
            }
          }}
          onPlaying={() => {
            clearStallWatchdog()
            setStreamErr('')
            reportOkOnce(activeUrl)
            syncVideoState(false)
            if (hudVisibleRef.current && hudTimerRef.current === null) {
              scheduleHudHideCheck(3800)
            }
            emitProgress('start')
          }}
          onWaiting={() => {
            const v = videoRef.current
            if (v && !v.paused && !v.ended) {
              armStallWatchdog(activeUrl)
            }
          }}
          onStalled={() => {
            const v = videoRef.current
            if (v && !v.paused && !v.ended) {
              armStallWatchdog(activeUrl)
            }
          }}
          onPause={() => {
            clearStallWatchdog()
            syncVideoState()
            if (userPausedRef.current) {
              bumpTvHud(false)
            }
            emitProgress('pause')
          }}
          onEnded={() => {
            clearStallWatchdog()
            syncVideoState()
            bumpTvHud(false)
            emitProgress('stop')
            triggerEndedOnce()
          }}
          onTimeUpdate={() => {
            clearStallWatchdog()
            if (videoRef.current && videoRef.current.currentTime > 0) {
              clearWatchdog()
            }
            syncVideoState(true)
            emitProgress('start', true)
          }}
          onProgress={() => syncVideoState(true)}
          onVolumeChange={() => syncVideoState(false)}
          onError={() => {
            const vEl = videoRef.current
            const errCode = vEl?.error?.code
            const hasSrc = Boolean(vEl?.getAttribute('src') || vEl?.currentSrc)
            if (
              shouldIgnoreSpuriousMediaElementError({
                tearingDown: tearingDownRef.current,
                hasSrc,
                isHlsManaged: hlsManagedRef.current,
                mediaErrorCode: errCode,
              })
            ) {
              return
            }
            const codeStr = mapMediaErrorCode(errCode)
            const rawUrl = playerData?.streamUrl ?? ''
            if (
              (codeStr === 'MEDIA_ERR_SRC_NOT_SUPPORTED' || codeStr === 'MEDIA_ERR_DECODE') &&
              canAutoTranscodeUnsupportedMedia(activeUrl, abrAttemptedRef.current === rawUrl)
            ) {
              abrAttemptedRef.current = rawUrl
              clearWatchdog()
              setStreamErr('')
              setAbrSwitching(true)
              void ApiClient.startABRStream(activeUrl, undefined, 'compat')
                .then((res) => {
                  if (res.ok && res.masterUrl) {
                    setAbrFallbackUrl(res.masterUrl)
                    setAbrSwitching(false)
                    return
                  }
                  setAbrSwitching(false)
                  setStreamErr(`Unable to load video stream (${codeStr}).`)
                  reportFailedOnce(codeStr, activeUrl)
                })
                .catch(() => {
                  setAbrSwitching(false)
                  setStreamErr(`Unable to load video stream (${codeStr}).`)
                  reportFailedOnce(codeStr, activeUrl)
                })
              return
            }
            if (canAutoSwitchRef.current && !serverLockedRef.current) {
              clearWatchdog()
              setStreamErr('')
              reportFailedOnce(codeStr, activeUrl)
              return
            }
            setStreamErr(`Unable to load video stream (${codeStr}).`)
            reportFailedOnce(codeStr, activeUrl)
          }}
        />

        {!combinedErr &&
          renderSkipOverlay(curSec, (targetSec, label) => {
            seekVideoTo(targetSec)
            flashCustomToast(label === 'Skip Outro' ? 'Skipped Outro' : 'Skipped Intro')
          })}
        {!combinedErr &&
          renderYoutubeMinimalHud({
            ready: videoState.ready,
            paused: videoState.paused,
            muted: videoState.muted,
            isLive: isLiveStream,
            curSec,
            durSec,
            bufPct,
            fillPct,
            onTogglePlay: toggleVideoPlayPause,
            onSeekRelative: seekVideoRelative,
            onSeekTo: seekVideoTo,
            onToggleMute: toggleVideoMute,
          })}
        {combinedErr && (
          <div class="player-status-overlay">
            <span>{combinedErr}</span>
            {actionLabel && onAction && (
              <button type="button" class="btn-primary compact-btn player-next-ch-btn" onClick={onAction}>
                {actionLabel}
              </button>
            )}
          </div>
        )}
      </div>
    )
  }

  return (
    <div class="player-stage player-stage-theater">
      {playerData.backdrop && (
        <img
          src={upgradeHeroImageUrl(playerData.backdrop)}
          alt=""
          class="player-bg-dim"
          loading="lazy"
          decoding="async"
          onError={(e: Event) => fallbackToOriginalImageOnError(e.currentTarget as HTMLImageElement, playerData.backdrop)}
        />
      )}
      <div class="player-status-overlay">
        <span>{combinedErr || 'No playable source attached to this title yet. Master Admin can add a stream URL in Account.'}</span>
        {actionLabel && onAction && (
          <button type="button" class="btn-primary compact-btn player-next-ch-btn" onClick={onAction}>
            {actionLabel}
          </button>
        )}
      </div>
    </div>
  )
}
