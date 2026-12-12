import assert from 'node:assert/strict'
import test from 'node:test'
import { findActiveSkipInterval } from './skipTimes.ts'

test('findActiveSkipInterval returns OP or ED interval when currentTime falls inside', () => {
  const intervals = [
    { type: 'op', startTime: 85, endTime: 175, label: 'Skip Intro' },
    { type: 'ed', startTime: 1310, endTime: 1400, label: 'Skip Outro' },
  ]

  assert.equal(findActiveSkipInterval(40, intervals), null)
  assert.equal(findActiveSkipInterval(90, intervals)?.label, 'Skip Intro')
  assert.equal(findActiveSkipInterval(174, intervals), null)
  assert.equal(findActiveSkipInterval(1325, intervals)?.label, 'Skip Outro')
})
