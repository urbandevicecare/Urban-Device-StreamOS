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
