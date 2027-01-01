import 'hono'
import type { NativePlayerState } from './data/nativePlayer'

declare module 'hono' {
  interface ContextRenderer {
    (
      content: string | Promise<string>,
      props?: { title?: string },
    ): Response | Promise<Response>
  }
}

export interface AndroidHubBridge {
  switchToYouTubeTV?: () => void
  exitApp?: () => void
  openSwitcher?: () => void
  tapPlayerCenter?: () => void
  tapPlayerAt?: (xRatio: number, yRatio: number) => void
  setIframePassthrough?: (enabled: boolean) => void
  getStreamOsUrl?: () => string
  configureStreamOsUrl?: () => void
  resolveSportsReplayStream?: (rawUrl: string) => string
  resolveEpisodeStream?: (callbackId: string, provider: string, episodeTarget: string, refererUrl: string) => void
  playNativeStream?: (url: string, headersJson: string, startPositionMs: number, isLive: boolean) => void
  controlNativeStream?: (action: string, value: number) => void
  stopNativeStream?: () => void
  updateWatchNext?: (
    id: string,
    title: string,
    subtitle: string,
    imageUrl: string,
    deepLinkPath: string,
    kind: string,
    positionMs: number,
    durationMs: number,
  ) => void
  syncWatchNextMyList?: (itemsJson: string) => void
  removeWatchNextItem?: (internalId: string) => void
}

declare global {
  interface Window {
    AndroidHub?: AndroidHubBridge
    __onAndroidHubResult?: (callbackId: string, payload: unknown) => void
    __onNativePlayerState?: (state: NativePlayerState) => void
    handleBack?: () => boolean
    hubTogglePlayPause?: () => void
    hubSeekRelative?: (seconds: number) => void
    __streamos_dpad?: (direction: 'up' | 'down' | 'left' | 'right') => boolean
    __streamos_activate?: () => 'activated' | 'native' | 'none'
    __streamos_openTvMenu?: () => boolean
    __streamos_closeTvMenu?: (restoreFocus?: boolean) => boolean
    __streamos_toggleTvMenu?: () => boolean
    __streamos_dismissPlayerHud?: () => boolean
  }
}
