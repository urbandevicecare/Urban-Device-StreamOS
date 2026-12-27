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

/**
 * Deterministic Back-button state machine for TV browsing shells.
 * Distinguishes dismissing overlays, stepping back through page history,
 * revealing the floating navigation drawer, and double-Back exiting at root.
 */
export function resolveTvBackAction(state: TvBackNavState): TvBackDecision {
  if (state.hasOpenDialog) return 'close_dialog'
  if (state.hasActiveWatch) return 'close_watch'
  if (state.searchOpen) return 'close_search'

  if (!state.menuOpen) {
    if (state.nav !== 'all' && state.hasTabHistory && state.scrollY <= 120) {
      return 'pop_history'
    }
    return 'open_menu'
  }

  if (state.hasTabHistory) return 'pop_history'
  if (state.nav !== 'all') return 'go_home'
  if (state.exitConfirmPending) return 'exit_app'
  return 'confirm_exit'
}
