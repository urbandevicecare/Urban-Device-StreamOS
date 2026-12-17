import 'hono'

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
  openSwitcher?: () => void
  tapPlayerCenter?: () => void
  getStreamOsUrl?: () => string
  configureStreamOsUrl?: () => void
  resolveSportsReplayStream?: (rawUrl: string) => string
  resolveEpisodeStream?: (callbackId: string, provider: string, episodeTarget: string, refererUrl: string) => void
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
}

declare global {
  interface Window {
    AndroidHub?: AndroidHubBridge
    __onAndroidHubResult?: (callbackId: string, payload: unknown) => void
    handleBack?: () => boolean
    hubTogglePlayPause?: () => void
    hubSeekRelative?: (seconds: number) => void
    __streamos_dpad?: (direction: 'up' | 'down' | 'left' | 'right') => boolean
    __streamos_activate?: () => 'activated' | 'native' | 'none'
  }
}
