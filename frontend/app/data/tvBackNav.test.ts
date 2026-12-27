import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveTvBackAction, type TvBackNavState } from './tvBackNav.ts'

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

test('resolveTvBackAction prioritizes dialogs, active player, and search before menu/history', () => {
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

test('resolveTvBackAction pops history near top of a sub-tab and opens menu otherwise', () => {
  assert.equal(
    resolveTvBackAction(makeState({ nav: 'movies', hasTabHistory: true, scrollY: 0 })),
    'pop_history',
  )
  assert.equal(
    resolveTvBackAction(makeState({ nav: 'movies', hasTabHistory: true, scrollY: 120 })),
    'pop_history',
  )
  assert.equal(
    resolveTvBackAction(makeState({ nav: 'movies', hasTabHistory: true, scrollY: 121 })),
    'open_menu',
  )
  assert.equal(
    resolveTvBackAction(makeState({ nav: 'movies', hasTabHistory: false, scrollY: 0 })),
    'open_menu',
  )
  assert.equal(
    resolveTvBackAction(makeState({ nav: 'all', hasTabHistory: true, scrollY: 0 })),
    'open_menu',
  )
  assert.equal(
    resolveTvBackAction(makeState({ nav: 'all', hasTabHistory: false, scrollY: 0 })),
    'open_menu',
  )
})

test('resolveTvBackAction handles open menu: history pop, deep-link home, confirm exit, exit', () => {
  assert.equal(
    resolveTvBackAction(makeState({ menuOpen: true, nav: 'series', hasTabHistory: true })),
    'pop_history',
  )
  assert.equal(
    resolveTvBackAction(makeState({ menuOpen: true, nav: 'all', hasTabHistory: true })),
    'pop_history',
  )
  assert.equal(
    resolveTvBackAction(makeState({ menuOpen: true, nav: 'movies', hasTabHistory: false })),
    'go_home',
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
