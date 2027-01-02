import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { findActiveVttCues, mergeSubtitleTracks, parseWebVTT } from './subtitles.ts'

describe('subtitles WebVTT parser and track merger', () => {
  it('parses WebVTT and SRT-style timestamps, strips tags, and decodes entities', () => {
    const sample = `\uFEFFWEBVTT

00:00:01.000 --> 00:00:03.500 align:center
<i>Hello &amp; welcome!</i>
Line two

00:05,250 --> 00:08,000
{\\an8}Don&apos;t miss &quot;this&quot;
`
    const cues = parseWebVTT(sample)
    assert.equal(cues.length, 2)
    assert.equal(cues[0].start, 1)
    assert.equal(cues[0].end, 3.5)
    assert.equal(cues[0].text, 'Hello & welcome!\nLine two')
    assert.equal(cues[1].start, 5.25)
    assert.equal(cues[1].text, 'Don\'t miss "this"')

    assert.deepEqual(findActiveVttCues(cues, 2.0), ['Hello & welcome!\nLine two'])
    assert.deepEqual(findActiveVttCues(cues, 4.0), [])
    assert.deepEqual(findActiveVttCues(cues, 6.0), ['Don\'t miss "this"'])
  })

  it('merges embedded, Viu, and Wyzie subtitle tracks English-first without duplicates', () => {
    const merged = mergeSubtitleTracks(
      [{ index: 0, label: 'English', language: 'en', selected: true }],
      [
        { id: 'viu-1', label: 'English', language: 'en', url: '/api/v1/subtitles/vtt?url=1', source: 'viu' },
        { id: 'wyzie-1', label: 'English (CC)', language: 'en', url: '/api/v1/subtitles/vtt?url=2', source: 'wyzie' },
        { id: 'wyzie-2', label: 'French', language: 'fr', url: '/api/v1/subtitles/vtt?url=3', source: 'wyzie' },
      ],
      'wyzie-1',
    )
    assert.equal(merged.length, 3)
    assert.equal(merged[0].id, 'emb:0')
    assert.equal(merged[0].selected, false)
    assert.equal(merged[1].id, 'wyzie-1')
    assert.equal(merged[1].selected, true)
    assert.equal(merged[2].language, 'fr')
  })
})
