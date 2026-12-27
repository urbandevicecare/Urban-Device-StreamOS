export const VIDAA_UA_PATTERN = /vidaa|hisense|odin|seraphic|hbbtv|nettv|opera tv/i

const TV_UA_PATTERN =
  /streamostv|android tv|smarttv|smart-tv|googletv|tizen|web0s|webos|firetv|aftb|aftm|aftt|appletv|bravia|viera|playstation|cobalt|leanback|chromecast|shield|mibox|mi box|nexus player|vidaa|hisense|odin|seraphic|hbbtv|nettv|opera tv/i

/**
 * Checks whether a User-Agent string identifies a TV / living-room WebView.
 */
export function isTvUserAgent(ua: string): boolean {
  return TV_UA_PATTERN.test(ua || '')
}

/**
 * Checks whether a User-Agent string identifies a Hisense VIDAA / HbbTV Smart TV browser.
 */
export function isVidaaUserAgent(ua: string | null | undefined): boolean {
  return VIDAA_UA_PATTERN.test(ua || '')
}

/**
 * Returns true when the sticky TV mode cookie (`streamos_tv_mode=1`) is set.
 */
export function hasStickyTvCookie(cookieHeader: string | null | undefined): boolean {
  return /(?:^|;\s*)streamos_tv_mode=1(?:;|$)/.test(cookieHeader || '')
}

/**
 * Returns true when the VIDAA platform cookie (`streamos_tv_platform=vidaa`) is set.
 */
export function hasVidaaPlatformCookie(cookieHeader: string | null | undefined): boolean {
  return /(?:^|;\s*)streamos_tv_platform=vidaa(?:;|$)/.test(cookieHeader || '')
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
 * Returns true when running on Hisense VIDAA OS (or explicitly launched via `/vidaa`),
 * and never inside the Android TV APK shell (`window.AndroidHub`).
 */
export function isVidaaEnvironment(): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false
  if (window.AndroidHub) return false
  if (document.documentElement.classList.contains('vidaa-mode')) return true
  if (typeof navigator !== 'undefined' && isVidaaUserAgent(navigator.userAgent || '')) return true
  return hasVidaaPlatformCookie(document.cookie || '')
}

/**
 * Returns true for memory-constrained Smart TV browsers (VIDAA or non-APK TVs reporting <= 2 GB RAM).
 */
export function isConstrainedTvEnvironment(): boolean {
  if (typeof window === 'undefined' || window.AndroidHub) return false
  if (isVidaaEnvironment()) return true
  if (!isTvEnvironment() || typeof navigator === 'undefined') return false
  const deviceMemory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory
  return typeof deviceMemory === 'number' && deviceMemory <= 2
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

export const DESKTOP_TOPBAR_MIN_WIDTH = 901

export function isDesktopViewport(): boolean {
  if (typeof window === 'undefined' || isTvEnvironment()) {
    return false
  }
  return window.innerWidth >= DESKTOP_TOPBAR_MIN_WIDTH
}

/**
 * Determines whether the PC sticky topbar should remain visible or slide away on scroll.
 */
export function resolveTopbarVisibilityOnScroll(params: {
  currentScrollY: number
  lastScrollY: number
  currentlyVisible: boolean
  isTv?: boolean
  isDesktop?: boolean
  searchOpen?: boolean
}): boolean {
  const {
    currentScrollY,
    lastScrollY,
    currentlyVisible,
    isTv = false,
    isDesktop = true,
    searchOpen = false,
  } = params
  if (isTv || !isDesktop || searchOpen || currentScrollY <= 48) {
    return true
  }
  const delta = currentScrollY - lastScrollY
  if (delta > 8 && currentScrollY > 72) {
    return false
  }
  if (delta < -6) {
    return true
  }
  return currentlyVisible
}
