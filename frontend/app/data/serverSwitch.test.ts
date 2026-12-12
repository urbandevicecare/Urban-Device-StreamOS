import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  buildLiveChannelMirrors,
  resolveManualServerSelection,
  shouldAutoSwitchServer,
} from './serverSwitch.ts'

describe('serverSwitch auto-switch vs lock balance', () => {
  it('auto-switches when unlocked and backup mirrors remain, but stays put when locked', () => {
    assert.equal(shouldAutoSwitchServer({ locked: false, activeIdx: 0, totalMirrors: 3 }), true)
    assert.equal(shouldAutoSwitchServer({ locked: false, activeIdx: 2, totalMirrors: 3 }), false)
    assert.equal(shouldAutoSwitchServer({ locked: true, activeIdx: 0, totalMirrors: 3 }), false)
  })

  it('auto-pins when the viewer manually switches back to an abandoned server', () => {
    assert.deepEqual(resolveManualServerSelection(0, 0, false), {
      nextIdx: 0,
      nextLocked: true,
      autoPinned: true,
    })
    assert.deepEqual(resolveManualServerSelection(2, 0, false), {
      nextIdx: 2,
      nextLocked: false,
      autoPinned: false,
    })
  })

  it('discovers sibling Live TV backup feeds with the same base station name', () => {
    const active = { id: 'c1', name: 'Sky Sports PL [HD]', streamUrl: 'https://cdn.example/pl1.m3u8', quality: 'HD' }
    const pool = [
      active,
      { id: 'c2', name: 'Sky Sports PL Backup', streamUrl: 'https://cdn.example/pl2.m3u8', quality: 'FHD' },
      { id: 'c3', name: 'Sky Sports PL', streamUrl: 'https://cdn.example/pl1.m3u8', quality: 'SD' }, // duplicate URL
      { id: 'c4', name: 'BBC One', streamUrl: 'https://cdn.example/bbc.m3u8', quality: 'HD' },
    ]
    const res = buildLiveChannelMirrors(active, pool)
    assert.deepEqual(res.mirrors, ['https://cdn.example/pl1.m3u8', 'https://cdn.example/pl2.m3u8'])
    assert.equal(res.labels[0], 'HD')
    assert.equal(res.labels[1], 'Sky Sports PL Backup')
  })
})
