import assert from 'node:assert/strict'
import test from 'node:test'
import { computeTimelineLayoutSlots } from './epg.ts'

test('computeTimelineLayoutSlots eliminates overlapping EPG blocks and short-bulletin collisions', () => {
  const baseMs = Date.parse('2026-12-13T18:00:00Z')
  const slots = [
    // Duplicate near-identical start window -> keep richer one
    {
      id: 'dup_weak',
      title: 'Evening News',
      startTime: new Date(baseMs).toISOString(),
      endTime: new Date(baseMs + 30 * 60000).toISOString(),
    },
    {
      id: 'dup_rich',
      title: 'Evening News HD',
      description: 'Live headlines and weather.',
      backdrop: 'https://img.example/news.jpg',
      startTime: new Date(baseMs).toISOString(),
      endTime: new Date(baseMs + 30 * 60000).toISOString(),
    },
    // Overlapping slot starting at +20m instead of +30m -> trims previous block cleanly
    {
      id: 'overlap_next',
      title: 'Sports Flash',
      startTime: new Date(baseMs + 20 * 60000).toISOString(),
      endTime: new Date(baseMs + 28 * 60000).toISOString(), // only 8m short bulletin
    },
    // Immediately following at +28m
    {
      id: 'prime_show',
      title: 'Prime Drama',
      startTime: new Date(baseMs + 28 * 60000).toISOString(),
      endTime: new Date(baseMs + 90 * 60000).toISOString(),
    },
  ]

  const layout = computeTimelineLayoutSlots(slots, baseMs, 360, 6, baseMs + 5 * 60000)
  assert.equal(layout.length, 3)
  assert.equal(layout[0].slot.id, 'dup_rich')
  assert.equal(layout[1].slot.id, 'overlap_next')
  assert.equal(layout[2].slot.id, 'prime_show')

  for (let i = 0; i + 1 < layout.length; i++) {
    const curEndPx = layout[i].geom.leftPx + layout[i].geom.widthPx
    assert.ok(
      curEndPx <= layout[i + 1].geom.leftPx,
      `expected slot ${i} end (${curEndPx}px) <= slot ${i + 1} start (${layout[i + 1].geom.leftPx}px)`,
    )
  }
})
