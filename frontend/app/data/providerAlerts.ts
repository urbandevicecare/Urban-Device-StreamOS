export interface ProviderAlertLike {
  id: string
  status?: string
  error?: string
}

const DISMISSED_ALERT_STORAGE_KEY = 'streamos_dismissed_provider_alerts_v1'

export function buildProviderAlertSignature(alerts: ReadonlyArray<ProviderAlertLike>): string {
  const parts = alerts
    .filter((a) => a.status === 'unavailable' || Boolean(a.error))
    .map((a) => `${a.id}:${a.error || a.status || 'unavailable'}`)
    .sort()
  return parts.join('|')
}

export function isProviderAlertDismissed(
  alerts: ReadonlyArray<ProviderAlertLike>,
  storage: Pick<Storage, 'getItem'> | null = typeof localStorage !== 'undefined' ? localStorage : null,
): boolean {
  const sig = buildProviderAlertSignature(alerts)
  if (!sig || !storage) return false
  try {
    return storage.getItem(DISMISSED_ALERT_STORAGE_KEY) === sig
  } catch {
    return false
  }
}

export function dismissProviderAlert(
  alerts: ReadonlyArray<ProviderAlertLike>,
  storage: Pick<Storage, 'setItem'> | null = typeof localStorage !== 'undefined' ? localStorage : null,
): void {
  const sig = buildProviderAlertSignature(alerts)
  if (!sig || !storage) return
  try {
    storage.setItem(DISMISSED_ALERT_STORAGE_KEY, sig)
  } catch {
    // Ignore storage errors
  }
}

export function clearDismissedProviderAlerts(
  storage: Pick<Storage, 'removeItem'> | null = typeof localStorage !== 'undefined' ? localStorage : null,
): void {
  if (!storage) return
  try {
    storage.removeItem(DISMISSED_ALERT_STORAGE_KEY)
  } catch {
    // Ignore storage errors
  }
}
