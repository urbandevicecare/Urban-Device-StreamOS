import assert from 'node:assert/strict'
import test from 'node:test'
import {
  buildProviderAlertSignature,
  clearDismissedProviderAlerts,
  dismissProviderAlert,
  isProviderAlertDismissed,
} from './providerAlerts.ts'

function createMemoryStorage() {
  const map = new Map<string, string>()
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v)
    },
    removeItem: (k: string) => {
      map.delete(k)
    },
  }
}

test('provider alert dismissal persists across reloads for same failure and resurfaces for new failure', () => {
  const store = createMemoryStorage()
  const viuErr = [{ id: 'src-1', status: 'unavailable', error: '401 expired' }]

  assert.equal(isProviderAlertDismissed(viuErr, store), false)
  dismissProviderAlert(viuErr, store)
  assert.equal(isProviderAlertDismissed(viuErr, store), true)

  // Ordering changes or same alerts remain dismissed
  assert.equal(buildProviderAlertSignature(viuErr), 'src-1:401 expired')

  // New failure triggers a fresh non-dismissed alert
  const anotherErr = [
    ...viuErr,
    { id: 'src-2', status: 'unavailable', error: 'timeout' },
  ]
  assert.equal(isProviderAlertDismissed(anotherErr, store), false)

  clearDismissedProviderAlerts(store)
  assert.equal(isProviderAlertDismissed(viuErr, store), false)
})
