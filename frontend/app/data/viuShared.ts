import type { LinkedViuAccountDTO, UserIPTVSourceDTO } from './apiClient.ts'

export function formatLinkedViuAccount(acct: LinkedViuAccountDTO): { primary: string; secondary: string } {
  const email = (acct.email || '').trim()
  const username = (acct.username || '').trim().replace(/^@+/, '')
  const displayName = (acct.displayName || '').trim()

  if (username) {
    return {
      primary: `@${username}`,
      secondary: email,
    }
  }
  if (displayName && displayName.toLowerCase() !== email.toLowerCase()) {
    return {
      primary: displayName,
      secondary: email,
    }
  }
  return {
    primary: email || 'Account',
    secondary: '',
  }
}

export function upsertUserIPTVSource(
  list: UserIPTVSourceDTO[],
  next: UserIPTVSourceDTO,
): UserIPTVSourceDTO[] {
  const idx = list.findIndex((item) => item.id === next.id)
  if (idx === -1) {
    return [next, ...list]
  }
  const updated = list.slice()
  updated[idx] = next
  return updated
}

/**
 * Only exposes the VPS `(Proxy)` backup mirror outside the Android TV APK
 * (e.g., Hisense VIDAA and standard web browsers where CORS/mixed-content can occur).
 */
export function shouldIncludePrivateProxyFallback(opts: {
  hasAndroidHub: boolean
  streamUrl: string
  fallbackUrl?: string | null
}): boolean {
  if (opts.hasAndroidHub) return false
  const fb = (opts.fallbackUrl ?? '').trim()
  return Boolean(fb && fb !== opts.streamUrl)
}
