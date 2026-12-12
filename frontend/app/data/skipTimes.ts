export interface SkipIntervalDTO {
  type: 'op' | 'ed' | string
  startTime: number
  endTime: number
  label: string
}

const AUTO_SKIP_PREF_KEY = 'streamos_autoskip_oped_v1'

export function loadAutoSkipPref(): boolean {
  if (typeof localStorage === 'undefined') return false
  try {
    return localStorage.getItem(AUTO_SKIP_PREF_KEY) === '1'
  } catch {
    return false
  }
}

export function saveAutoSkipPref(enabled: boolean): void {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(AUTO_SKIP_PREF_KEY, enabled ? '1' : '0')
  } catch {
    // Ignore storage errors
  }
}

/**
 * Returns the active OP/ED skip interval enclosing currentTime (with small end margin).
 */
export function findActiveSkipInterval(currentTime: number, intervals: SkipIntervalDTO[]): SkipIntervalDTO | null {
  if (!Number.isFinite(currentTime) || currentTime < 0 || !Array.isArray(intervals) || intervals.length === 0) {
    return null
  }
  for (const iv of intervals) {
    if (iv.endTime <= iv.startTime + 5) continue
    if (currentTime >= iv.startTime && currentTime < iv.endTime - 1.5) {
      return iv
    }
  }
  return null
}
