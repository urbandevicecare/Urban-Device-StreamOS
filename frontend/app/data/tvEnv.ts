const TV_UA_PATTERN =
  /streamostv|android tv|smarttv|smart-tv|googletv|tizen|web0s|webos|firetv|aftb|aftm|aftt|appletv|bravia|viera|playstation|cobalt|leanback|chromecast|shield|mibox|mi box|nexus player/i

/**
 * Checks whether a User-Agent string identifies a TV / living-room WebView.
 */
export function isTvUserAgent(ua: string): boolean {
  return TV_UA_PATTERN.test(ua || '')
}

/**
 * Returns true when running inside the Android TV APK or a TV browser in tv-mode.
 */
export function isTvEnvironment(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false
  if (window.AndroidHub) return true
  if (document.documentElement.classList.contains('tv-mode')) return true
  return isTvUserAgent(navigator.userAgent || '')
}

/**
 * Returns instant ('auto') scrolling on TV and smooth scrolling elsewhere.
 */
export function tvScrollBehavior(): ScrollBehavior {
  return isTvEnvironment() ? 'auto' : 'smooth'
}

/**
 * Switches from StreamOS back to YouTube TV inside the Android TV WebView shell.
 * Invokes `@JavascriptInterface` methods with `window.AndroidHub` preserved as `this`
 * so Chromium GinJavaBridge never throws `TypeError: Illegal invocation`.
 */
export function switchToYouTubeTvApp(): boolean {
  if (typeof window === 'undefined' || !window.AndroidHub) return false
  const hub = window.AndroidHub
  if (typeof hub.switchToYouTubeTV === 'function') {
    try {
      hub.switchToYouTubeTV()
      return true
    } catch {
      // Fall through to openSwitcher fallback
    }
  }
  if (typeof hub.openSwitcher === 'function') {
    try {
      hub.openSwitcher()
      return true
    } catch {
      return false
    }
  }
  return false
}

/**
 * Sorts episodes chronologically (ascending by season, then episode number) for Prev/Next stepping.
 */
export function sortEpisodesAscending<T extends { season?: number; ep: number }>(episodes: readonly T[]): T[] {
  return [...episodes].sort((a, b) => {
    const seasonDiff = (a.season ?? 1) - (b.season ?? 1)
    return seasonDiff !== 0 ? seasonDiff : a.ep - b.ep
  })
}
