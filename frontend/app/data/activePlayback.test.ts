import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  getPlaybackGeneration,
  isSafeToStartMedia,
  registerActivePlayback,
  stopAllActivePlayback,
  teardownHlsInstance,
  teardownIframeElement,
  teardownMediaElement,
} from './activePlayback.ts'

describe('activePlayback singleton teardown registry', () => {
  it('increments generation and invokes every registered stop callback once', () => {
    const gen0 = getPlaybackGeneration()
    let stopCalls = 0
    const unreg = registerActivePlayback(() => {
      stopCalls += 1
    })

    assert.equal(
      isSafeToStartMedia({ cancelled: false, isConnected: true, generation: gen0 }),
      true,
    )

    stopAllActivePlayback()
    const gen1 = getPlaybackGeneration()
    assert.equal(gen1, gen0 + 1)
    assert.equal(stopCalls, 1)

    // Calling unregister afterwards is idempotent and second stopAll does not double-invoke
    unreg()
    stopAllActivePlayback()
    assert.equal(stopCalls, 1)

    // Old generation must be rejected so async hls.js imports never fall through to native <video>
    assert.equal(
      isSafeToStartMedia({ cancelled: false, isConnected: true, generation: gen0 }),
      false,
    )
    assert.equal(
      isSafeToStartMedia({ cancelled: true, isConnected: true, generation: getPlaybackGeneration() }),
      false,
    )
    assert.equal(
      isSafeToStartMedia({ cancelled: false, isConnected: false, generation: getPlaybackGeneration() }),
      false,
    )
  })

  it('safely tears down HLS, video, and iframe elements without throwing', () => {
    const events: string[] = []
    teardownHlsInstance({
      stopLoad: () => events.push('stopLoad'),
      detachMedia: () => events.push('detachMedia'),
      destroy: () => events.push('destroy'),
    })
    assert.deepEqual(events, ['stopLoad', 'detachMedia', 'destroy'])

    const fakeVideo = {
      muted: false,
      srcObject: { active: true },
      pause: () => events.push('pause'),
      removeAttribute: (attr: string) => events.push(`remove:${attr}`),
      load: () => events.push('load'),
    }
    teardownMediaElement(fakeVideo)
    assert.equal(fakeVideo.muted, true)
    assert.equal(fakeVideo.srcObject, null)
    assert.deepEqual(events.slice(3), ['pause', 'remove:src', 'load'])

    const fakeIframe = { src: 'https://example.com/embed/123' }
    teardownIframeElement(fakeIframe)
    assert.equal(fakeIframe.src, 'about:blank')
  })
})
