import assert from 'node:assert/strict'
import test from 'node:test'
import {
  resolveFullscreenPlayerBackAction,
  resolveTvBackAction,
  type TvBackNavState,
} from './tvBackNav.ts'

function makeState(overrides: Partial<TvBackNavState> = {}): TvBackNavState {
  return {
    hasOpenDialog: false,
    hasActiveWatch: false,
    searchOpen: false,
    menuOpen: false,
    nav: 'all',
    hasTabHistory: false,
    scrollY: 0,
    exitConfirmPending: false,
    ...overrides,
  }
}

test('resolveTvBackAction prioritizes dialogs, active player, and search before menu/exit', () => {
  assert.equal(
    resolveTvBackAction(
      makeState({
        hasOpenDialog: true,
        hasActiveWatch: true,
        searchOpen: true,
        menuOpen: true,
        nav: 'movies',
        hasTabHistory: true,
      }),
    ),
    'close_dialog',
  )
  assert.equal(
    resolveTvBackAction(
      makeState({
        hasActiveWatch: true,
        searchOpen: true,
        menuOpen: true,
        nav: 'movies',
        hasTabHistory: true,
      }),
    ),
    'close_watch',
  )
  assert.equal(
    resolveTvBackAction(
      makeState({
        searchOpen: true,
        menuOpen: true,
        nav: 'movies',
        hasTabHistory: true,
      }),
    ),
    'close_search',
  )
})

test('resolveTvBackAction always opens side menu from major browse pages regardless of history or scroll', () => {
  for (const nav of ['all', 'movies', 'series', 'anime', 'channels', 'sports', 'mylist'] as const) {
    assert.equal(
      resolveTvBackAction(makeState({ nav, hasTabHistory: true, scrollY: 0 })),
      'open_menu',
    )
    assert.equal(
      resolveTvBackAction(makeState({ nav, hasTabHistory: true, scrollY: 400 })),
      'open_menu',
    )
    assert.equal(
      resolveTvBackAction(makeState({ nav, hasTabHistory: false, scrollY: 0 })),
      'open_menu',
    )
  }
})

test('resolveTvBackAction confirms exit and exits app on double-Back from open side menu', () => {
  assert.equal(
    resolveTvBackAction(
      makeState({ menuOpen: true, nav: 'series', hasTabHistory: true, exitConfirmPending: false }),
    ),
    'confirm_exit',
  )
  assert.equal(
    resolveTvBackAction(
      makeState({ menuOpen: true, nav: 'movies', hasTabHistory: false, exitConfirmPending: true }),
    ),
    'exit_app',
  )
  assert.equal(
    resolveTvBackAction(
      makeState({ menuOpen: true, nav: 'all', hasTabHistory: false, exitConfirmPending: false }),
    ),
    'confirm_exit',
  )
  assert.equal(
    resolveTvBackAction(
      makeState({ menuOpen: true, nav: 'all', hasTabHistory: false, exitConfirmPending: true }),
    ),
    'exit_app',
  )
})

test('resolveFullscreenPlayerBackAction dismisses settings, passthrough, and visible HUD before closing player', () => {
  assert.equal(
    resolveFullscreenPlayerBackAction({
      settingsOpen: true,
      passthroughMode: true,
      isDefaultNativeIframe: false,
      hudVisible: true,
    }),
    'close_settings',
  )
  assert.equal(
    resolveFullscreenPlayerBackAction({
      settingsOpen: false,
      passthroughMode: true,
      isDefaultNativeIframe: false,
      hudVisible: true,
    }),
    'exit_passthrough',
  )
  assert.equal(
    resolveFullscreenPlayerBackAction({
      settingsOpen: false,
      passthroughMode: true,
      isDefaultNativeIframe: true,
      hudVisible: true,
    }),
    'hide_hud',
  )
  assert.equal(
    resolveFullscreenPlayerBackAction({
      settingsOpen: false,
      passthroughMode: false,
      isDefaultNativeIframe: false,
      hudVisible: true,
    }),
    'hide_hud',
  )
  assert.equal(
    resolveFullscreenPlayerBackAction({
      settingsOpen: false,
      passthroughMode: false,
      isDefaultNativeIframe: false,
      hudVisible: false,
    }),
    'close_player',
  )
})
