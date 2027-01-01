import type { BrowseNavTab } from './browseProps'

export interface TvBackNavState {
  hasOpenDialog: boolean
  hasActiveWatch: boolean
  searchOpen: boolean
  menuOpen: boolean
  nav: BrowseNavTab
  hasTabHistory: boolean
  scrollY: number
  exitConfirmPending: boolean
}

export type TvBackDecision =
  | 'close_dialog'
  | 'close_watch'
  | 'close_search'
  | 'pop_history'
  | 'go_home'
  | 'open_menu'
  | 'close_menu'
  | 'confirm_exit'
  | 'exit_app'

export interface FullscreenPlayerBackState {
  settingsOpen: boolean
  passthroughMode: boolean
  isDefaultNativeIframe: boolean
  hudVisible: boolean
}

export type FullscreenPlayerBackDecision =
  | 'close_settings'
  | 'exit_passthrough'
  | 'hide_hud'
  | 'close_player'

/**
 * Deterministic Back-button state machine for TV browsing shells.
 * On major browse pages, Back jumps straight to the side menu (YouTube-style);
 * while on the side menu, double-Back exits the app. Browser history Back is
 * reserved for nested detail/fullscreen views.
 */
export function resolveTvBackAction(state: TvBackNavState): TvBackDecision {
  if (state.hasOpenDialog) return 'close_dialog'
  if (state.hasActiveWatch) return 'close_watch'
  if (state.searchOpen) return 'close_search'

  if (!state.menuOpen) {
    return 'open_menu'
  }

  if (state.exitConfirmPending) return 'exit_app'
  return 'confirm_exit'
}

/**
 * Deterministic Back-button priority inside fullscreen TV playback:
 * 1) close settings popup, 2) exit temporary iframe passthrough,
 * 3) dismiss visible controls/HUD first, 4) close the player when HUD is hidden.
 */
export function resolveFullscreenPlayerBackAction(
  state: FullscreenPlayerBackState,
): FullscreenPlayerBackDecision {
  if (state.settingsOpen) return 'close_settings'
  if (state.passthroughMode && !state.isDefaultNativeIframe) return 'exit_passthrough'
  if (state.hudVisible) return 'hide_hud'
  return 'close_player'
}
