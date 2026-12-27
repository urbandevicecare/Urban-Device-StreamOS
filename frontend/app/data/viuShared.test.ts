import test from 'node:test'
import assert from 'node:assert/strict'
import { formatLinkedViuAccount, shouldIncludePrivateProxyFallback, upsertUserIPTVSource } from './viuShared.ts'
import type { UserIPTVSourceDTO } from './apiClient.ts'

test('formatLinkedViuAccount prioritizes @username, then displayName, then email', () => {
  assert.deepEqual(
    formatLinkedViuAccount({
      userId: '1',
      email: 'alex@example.com',
      username: '@Alex_01',
      displayName: 'Alex',
    }),
    { primary: '@Alex_01', secondary: 'alex@example.com' },
  )

  assert.deepEqual(
    formatLinkedViuAccount({
      userId: '2',
      email: 'sam@example.com',
      displayName: 'Sam',
    }),
    { primary: 'Sam', secondary: 'sam@example.com' },
  )

  assert.deepEqual(
    formatLinkedViuAccount({
      userId: '3',
      email: 'pat@example.com',
      displayName: 'PAT@EXAMPLE.COM',
    }),
    { primary: 'pat@example.com', secondary: '' },
  )

  assert.deepEqual(
    formatLinkedViuAccount({
      userId: '4',
      email: 'lee@example.com',
    }),
    { primary: 'lee@example.com', secondary: '' },
  )
})

test('upsertUserIPTVSource replaces matching source id in place and prepends new ids', () => {
  const existing: UserIPTVSourceDTO[] = [
    { id: 's1', label: 'Viu 1', sourceKind: 'viu', isActive: true, linkedAccountsCount: 1 },
    { id: 's2', label: 'Xtream', sourceKind: 'xtream', isActive: true },
  ]

  const updated = upsertUserIPTVSource(existing, {
    id: 's1',
    label: 'Viu 1',
    sourceKind: 'viu',
    isActive: true,
    linkedAccountsCount: 3,
  })
  assert.equal(updated.length, 2)
  assert.equal(updated[0]?.linkedAccountsCount, 3)
  assert.equal(updated[1]?.id, 's2')

  const added = upsertUserIPTVSource(updated, {
    id: 's3',
    label: 'New M3U',
    sourceKind: 'm3u',
    isActive: true,
  })
  assert.equal(added.length, 3)
  assert.equal(added[0]?.id, 's3')
})

test('shouldIncludePrivateProxyFallback hides proxy mirror on Android TV APK and keeps it for VIDAA/web', () => {
  const direct = 'https://cdn.example.com/live/master.m3u8'
  const proxy = '/api/v1/user/iptv/stream?url=https%3A%2F%2Fcdn.example.com%2Flive%2Fmaster.m3u8'

  assert.equal(
    shouldIncludePrivateProxyFallback({ hasAndroidHub: true, streamUrl: direct, fallbackUrl: proxy }),
    false,
  )
  assert.equal(
    shouldIncludePrivateProxyFallback({ hasAndroidHub: false, streamUrl: direct, fallbackUrl: proxy }),
    true,
  )
  assert.equal(
    shouldIncludePrivateProxyFallback({ hasAndroidHub: false, streamUrl: direct, fallbackUrl: '' }),
    false,
  )
  assert.equal(
    shouldIncludePrivateProxyFallback({ hasAndroidHub: false, streamUrl: direct, fallbackUrl: '   ' }),
    false,
  )
  assert.equal(
    shouldIncludePrivateProxyFallback({ hasAndroidHub: false, streamUrl: direct, fallbackUrl: direct }),
    false,
  )
  assert.equal(
    shouldIncludePrivateProxyFallback({ hasAndroidHub: false, streamUrl: direct, fallbackUrl: null }),
    false,
  )
})
