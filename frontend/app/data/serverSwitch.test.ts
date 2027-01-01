import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  buildCompactServerChips,
  buildLiveChannelMirrors,
  extractStreamQualityTag,
  resolveManualServerSelection,
  resolvePlaybackWatchdogTimeouts,
  shouldAutoSwitchServer,
  shouldDeferStallSwitch,
  shouldShowServerControls,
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

    const freeActive = { id: 'free_espn', name: 'ESPN HD', streamUrl: 'https://free.example/espn.m3u8', provider: 'free' }
    const mixedRes = buildLiveChannelMirrors(freeActive, [
      freeActive,
      { id: 'iptv_espn', name: 'ESPN FHD', streamUrl: 'https://iptv.example/espn.m3u8', provider: 'xtream' },
      { id: 'viu_espn', name: 'ESPN', streamUrl: '/api/v1/user/viu/play?kind=live&code=55', provider: 'viu' },
    ])
    assert.deepEqual(mixedRes.mirrors, [
      '/api/v1/user/viu/play?kind=live&code=55',
      'https://iptv.example/espn.m3u8',
      'https://free.example/espn.m3u8',
    ])
  })

  it('extracts SD / HD / UHD quality tiers and builds compact server chips', () => {
    assert.equal(extractStreamQualityTag('Sky Sports Main Event 4K'), 'UHD')
    assert.equal(extractStreamQualityTag('TNT Sports 1 FHD'), 'HD')
    assert.equal(extractStreamQualityTag('BBC One (SD)'), 'SD')
    assert.equal(extractStreamQualityTag('Backup Server 2'), null)

    assert.deepEqual(
      buildCompactServerChips(['u1', 'u2', 'u3'], ['Primary (SD)', 'Sky Sports HD', 'Sky Sports UHD']),
      ['SD', 'HD', 'UHD'],
    )
    assert.deepEqual(
      buildCompactServerChips(['u1', 'u2'], ['Server 1', '4K Feed'], 'NBC Sports HD'),
      ['HD', 'UHD'],
    )
    assert.deepEqual(
      buildCompactServerChips(['u1', 'u2', 'u3'], ['Server 1', 'Server 2', 'Server 3']),
      ['S1', 'S2', 'S3'],
    )
    assert.deepEqual(
      buildCompactServerChips(['u1', 'u2'], ['ESPN HD', 'ESPN Backup HD']),
      ['S1', 'S2'],
    )
    assert.deepEqual(buildCompactServerChips(['u1'], ['HD']), [])
  })

  it('shows server pickers only for Live TV and Sports, hiding them for VOD', () => {
    assert.equal(shouldShowServerControls({ isLive: false, isSports: false }), false)
    assert.equal(shouldShowServerControls({}), false)
    assert.equal(shouldShowServerControls({ isLive: true, isSports: false }), true)
    assert.equal(shouldShowServerControls({ isLive: false, isSports: true }), true)
  })

  it('gives slow Wi-Fi optimal load and buffering grace before auto-switching servers', () => {
    assert.deepEqual(resolvePlaybackWatchdogTimeouts({ isLive: false, serverLocked: false }), {
      initialLoadMs: 22000,
      stallSwitchMs: 22000,
      stallProgressGraceMs: 12000,
    })
    assert.deepEqual(resolvePlaybackWatchdogTimeouts({ isLive: true, serverLocked: false }), {
      initialLoadMs: 30000,
      stallSwitchMs: 18000,
      stallProgressGraceMs: 12000,
    })
    assert.deepEqual(resolvePlaybackWatchdogTimeouts({ isLive: false, serverLocked: true }), {
      initialLoadMs: 30000,
      stallSwitchMs: 22000,
      stallProgressGraceMs: 12000,
    })

    assert.equal(
      shouldDeferStallSwitch({ startBufferedEnd: 12.0, currentBufferedEnd: 14.5, graceUsed: false }),
      true,
    )
    assert.equal(
      shouldDeferStallSwitch({ startBufferedEnd: 12.0, currentBufferedEnd: 12.2, graceUsed: false }),
      false,
    )
    assert.equal(
      shouldDeferStallSwitch({ startBufferedEnd: 12.0, currentBufferedEnd: 20.0, graceUsed: true }),
      false,
    )
  })

  it('keeps stable keys on cinema-theater-wrap children so HUD auto-hide never remounts the player stage', () => {
    const testDir = path.dirname(fileURLToPath(import.meta.url))
    for (const islandName of ['DetailApp.tsx', 'WatchPlayerView.tsx']) {
      const src = fs.readFileSync(path.resolve(testDir, `../islands/${islandName}`), 'utf8')
      assert.ok(src.includes('key="hover-zone"'), `${islandName} must key hover-zone`)
      assert.ok(src.includes('key="topbar"'), `${islandName} must key topbar`)
      assert.ok(src.includes('key="stage"'), `${islandName} must key stage`)
      assert.ok(src.includes('cinema-topbar-thumb'), `${islandName} must render cinema-topbar-thumb`)
      assert.ok(src.includes('cinema-now-desc'), `${islandName} must render cinema-now-desc`)
      assert.equal(
        src.includes('{!tvHudVisible && !isTvEnvironment() && ('),
        false,
        `${islandName} must not conditionally mount hover-zone ahead of cinema-theater-stage`,
      )
    }
    const stageSrc = fs.readFileSync(path.resolve(testDir, '../islands/MediaPlayerStage.tsx'), 'utf8')
    assert.equal(
      stageSrc.includes('player-hud-info-overlay'),
      false,
      'MediaPlayerStage.tsx must not render duplicate top info overlay',
    )
    assert.ok(stageSrc.includes('yt-settings-glass-menu'), 'MediaPlayerStage.tsx must render glassy settings menu')
    assert.ok(stageSrc.includes('yt-settings-btn'), 'MediaPlayerStage.tsx must render gear settings icon button')
    assert.ok(stageSrc.includes('yt-fullscreen-btn'), 'MediaPlayerStage.tsx must render fullscreen icon button')

    for (const islandName of ['DetailApp.tsx', 'WatchPlayerView.tsx']) {
      const src = fs.readFileSync(path.resolve(testDir, `../islands/${islandName}`), 'utf8')
      assert.ok(src.includes('onToggleLock='), `${islandName} must pass onToggleLock to MediaPlayerStage`)
      assert.ok(src.includes('onReloadCurrent='), `${islandName} must pass onReloadCurrent to MediaPlayerStage`)
    }
  })
})
