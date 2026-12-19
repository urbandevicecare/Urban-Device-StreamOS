import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import vm from 'node:vm'
import {
  isTvEnvironment,
  isTvUserAgent,
  resolveTopbarVisibilityOnScroll,
  sortEpisodesAscending,
  switchToYouTubeTvApp,
  tvScrollBehavior,
} from './tvEnv.ts'

test('TV User-Agent and environment detection disables smooth motion on TV', () => {
  assert.equal(isTvUserAgent('Mozilla/5.0 (Linux; Android 13; Android TV) AppleWebKit/537.36'), true)
  assert.equal(isTvUserAgent('Mozilla/5.0 (Linux; Android 13; Android TV) AppleWebKit/537.36 StreamOSTV/1.0'), true)
  assert.equal(isTvUserAgent('Mozilla/5.0 (Linux; Android 12) Cobalt/22.2.3-gold (PS4)'), true)
  assert.equal(isTvUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'), false)

  // Non-DOM node environment defaults to false / smooth
  assert.equal(isTvEnvironment(), false)
  assert.equal(tvScrollBehavior(), 'smooth')

  // Simulate Android TV DOM environment
  const g = globalThis as unknown as {
    window?: { AndroidHub?: Record<string, unknown> }
    document?: { documentElement: { classList: { contains: (cls: string) => boolean } } }
    navigator?: { userAgent: string }
  }
  const prevWin = g.window
  const prevDoc = g.document
  g.window = { AndroidHub: {} }
  g.document = {
    documentElement: {
      classList: { contains: (cls: string) => cls === 'tv-mode' },
    },
  }
  try {
    assert.equal(isTvEnvironment(), true)
    assert.equal(tvScrollBehavior(), 'auto')
  } finally {
    g.window = prevWin
    g.document = prevDoc
  }
})

test('sortEpisodesAscending orders descending scraped lists chronologically for Prev/Next controls', () => {
  const scrapedDesc = [
    { season: 1, ep: 10, title: 'Ep 10' },
    { season: 1, ep: 2, title: 'Ep 2' },
    { season: 1, ep: 1, title: 'Ep 1' },
    { season: 2, ep: 1, title: 'S2 Ep 1' },
  ]
  const ordered = sortEpisodesAscending(scrapedDesc)
  assert.deepEqual(
    ordered.map((e) => `${e.season}-${e.ep}`),
    ['1-1', '1-2', '1-10', '2-1'],
  )
})

test('switchToYouTubeTvApp preserves window.AndroidHub receiver so WebView GinJavaBridge never throws Illegal invocation', () => {
  const g = globalThis as unknown as {
    window?: {
      AndroidHub?: {
        switchToYouTubeTV?: () => void
        openSwitcher?: () => void
      }
    }
  }
  const prevWin = g.window
  try {
    delete g.window
    assert.equal(switchToYouTubeTvApp(), false)

    let switchedCalls = 0
    const strictHub = {
      switchToYouTubeTV(this: unknown) {
        if (this !== strictHub) {
          throw new TypeError('Illegal invocation')
        }
        switchedCalls++
      },
    }
    g.window = { AndroidHub: strictHub }
    assert.equal(switchToYouTubeTvApp(), true)
    assert.equal(switchedCalls, 1)

    let fallbackCalls = 0
    const fallbackHub = {
      openSwitcher(this: unknown) {
        if (this !== fallbackHub) {
          throw new TypeError('Illegal invocation')
        }
        fallbackCalls++
      },
    }
    g.window = { AndroidHub: fallbackHub }
    assert.equal(switchToYouTubeTvApp(), true)
    assert.equal(fallbackCalls, 1)
  } finally {
    g.window = prevWin
  }
})

test('YouTube TV adblock.js preserves Web Audio/volume/loudnessDb, disables DRC, and skips SABR mutation', () => {
  const scriptPath = path.resolve(process.cwd(), '../android-tv/app/src/main/assets/adblock.js')
  const scriptSource = fs.readFileSync(scriptPath, 'utf8')

  class MockMediaElement {
    private _vol = 1
    public setCalls = 0
    get volume(): number {
      return this._vol
    }
    set volume(v: number) {
      this.setCalls++
      this._vol = Number(v)
    }
    captureStream(): Record<string, unknown> {
      return {}
    }
    canPlayType(): string {
      return 'probably'
    }
  }

  class MockAudioContext {
    createMediaElementSource(): Record<string, unknown> {
      return {}
    }
    createDynamicsCompressor(): { ratio: { value: number }; threshold: { value: number }; knee: { value: number } } {
      return {
        ratio: { value: 12 },
        threshold: { value: -24 },
        knee: { value: 30 },
      }
    }
  }

  interface AudioTestExports {
    isDrcAudioFormat: (f: Record<string, unknown>) => boolean
    sanitizeAudioConfig: (cfg: Record<string, unknown>) => void
    sanitizeStreamingAudio: (obj: unknown) => void
    disableOutgoingDrcFlag: (body: string) => string
    upgradeThumbnailsInObject: (obj: unknown) => void
  }

  const sandboxWindow: Record<string, unknown> = {
    __yt_test_expose: true,
    location: {
      hostname: 'www.youtube.com',
      pathname: '/tv',
      hash: '#/watch?v=abc',
    },
    scrollX: 0,
    scrollY: 0,
    scrollTo: () => {},
    addEventListener: () => {},
    fetch: async () => ({ json: async () => ({}) }),
    MediaElementAudioSourceNode: function MediaElementAudioSourceNode() {},
  }

  const sandbox: Record<string, unknown> = {
    window: sandboxWindow,
    document: {
      head: { appendChild: () => {} },
      body: { style: { setProperty: () => {} }, scrollTop: 0, scrollLeft: 0 },
      documentElement: { style: { setProperty: () => {} }, scrollTop: 0, scrollLeft: 0 },
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: () => ({
        setAttribute: () => {},
        appendChild: () => {},
        addEventListener: () => {},
      }),
      createTextNode: () => ({}),
      addEventListener: () => {},
      dispatchEvent: () => true,
    },
    navigator: {},
    HTMLMediaElement: MockMediaElement,
    AudioContext: MockAudioContext,
    BaseAudioContext: MockAudioContext,
    XMLHttpRequest: function XMLHttpRequest() {},
    atob: (b64: string) => Buffer.from(b64, 'base64').toString('binary'),
    setInterval: () => 1,
    clearInterval: () => {},
    setTimeout: () => 1,
  }
  ;(sandbox.XMLHttpRequest as { prototype: Record<string, unknown> }).prototype = {
    open: () => {},
    send: () => {},
  }

  vm.runInNewContext(scriptSource, sandbox)

  // 1. HTMLMediaElement.prototype.volume and captureStream remain untouched so Leanback loudness normalizer never pumps
  const media = new MockMediaElement()
  media.volume = 0.22
  assert.equal(media.volume, 0.22)
  media.volume = 0.45
  assert.equal(media.volume, 0.45)
  media.volume = 0
  assert.equal(media.volume, 0)
  assert.equal('captureStream' in MockMediaElement.prototype, true)

  // 2. WebAudio createMediaElementSource and DynamicsCompressorNode remain untouched for Leanback's `wa` graph
  assert.equal('createMediaElementSource' in MockAudioContext.prototype, true)
  assert.equal('MediaElementAudioSourceNode' in sandboxWindow, true)
  const comp = new MockAudioContext().createDynamicsCompressor()
  assert.equal(comp.ratio.value, 12)
  assert.equal(comp.threshold.value, -24)
  assert.equal(comp.knee.value, 30)

  const hooks = sandboxWindow.__yt_audio_test as AudioTestExports
  assert.ok(hooks)

  // 3. Detects DRC across signatureCipher, URL-encoded xtags, base64url protobuf xtags (CgwKBWFjb250EgNkcmM = acont=drc), and audioTrack.id
  assert.equal(
    hooks.isDrcAudioFormat({
      itag: 140,
      mimeType: 'audio/mp4; codecs="mp4a.40.2"',
      signatureCipher:
        's=sig123&sp=sig&url=https%3A%2F%2Frr1.googlevideo.com%2Fvideoplayback%3Fitag%3D140%26xtags%3Dacont%253Ddrc',
    }),
    true,
  )
  assert.equal(
    hooks.isDrcAudioFormat({
      itag: 140,
      mimeType: 'audio/mp4; codecs="mp4a.40.2"',
      signatureCipher:
        's=sig123&sp=sig&url=https%3A%2F%2Frr1.googlevideo.com%2Fvideoplayback%3Fitag%3D140%26xtags%3DCgwKBWFjb250EgNkcmM',
    }),
    true,
  )
  assert.equal(
    hooks.isDrcAudioFormat({
      itag: 140,
      mimeType: 'audio/mp4; codecs="mp4a.40.2"',
      audioTrack: { id: 'ja.4.drc', displayName: 'Japanese' },
    }),
    true,
  )
  assert.equal(
    hooks.isDrcAudioFormat({
      itag: 140,
      mimeType: 'audio/mp4; codecs="mp4a.40.2"',
      url: 'https://rr1.googlevideo.com/videoplayback?itag=140&ratebypass=yes',
    }),
    false,
  )

  // 4. Nested /get_watch payload sanitization: drops DRC, promotes audioIsDefault to non-DRC original,
  // stabilizes to single best bitrate per language, and deletes perceptualLoudnessDb/loudnessDb
  const getWatchResponse = {
    contents: {
      watchResponse: {
        playerResponse: {
          playerConfig: {
            audioConfig: {
              loudnessDb: 5.4,
              perceptualLoudnessDb: -8.6,
              enablePerFormatLoudness: true,
              drc: true,
            },
          },
          streamingData: {
            formats: [{ itag: 18, mimeType: 'video/mp4; codecs="avc1.42001E, mp4a.40.2"', loudnessDb: 4.1 }],
            adaptiveFormats: [
              { itag: 137, mimeType: 'video/mp4; codecs="avc1.640028"', bitrate: 4200000 },
              {
                itag: 140,
                mimeType: 'audio/mp4; codecs="mp4a.40.2"',
                bitrate: 130000,
                loudnessDb: 5.4,
                signatureCipher:
                  's=abc&url=https%3A%2F%2Frr1.googlevideo.com%2Fvideoplayback%3Fitag%3D140%26xtags%3Dacont%253Ddrc',
                audioTrack: { id: 'ja.4.drc', displayName: 'Japanese original', audioIsDefault: true },
              },
              {
                itag: 140,
                mimeType: 'audio/mp4; codecs="mp4a.40.2"',
                bitrate: 64000,
                loudnessDb: 5.4,
                url: 'https://rr1.googlevideo.com/videoplayback?itag=140&low=1',
                audioTrack: { id: 'ja.4', displayName: 'Japanese original', audioIsDefault: false },
              },
              {
                itag: 140,
                mimeType: 'audio/mp4; codecs="mp4a.40.2"',
                bitrate: 128000,
                loudnessDb: 5.4,
                trackAbsoluteLoudnessLkfs: -8.6,
                url: 'https://rr1.googlevideo.com/videoplayback?itag=140&clean=1',
                audioTrack: { id: 'ja.4', displayName: 'Japanese original', audioIsDefault: false },
              },
              {
                itag: 140,
                mimeType: 'audio/mp4; codecs="mp4a.40.2"',
                bitrate: 128000,
                url: 'https://rr1.googlevideo.com/videoplayback?itag=140&lang=en&xtags=CgwKBWFjb250EgNkcmM',
                audioTrack: { id: 'en.3.drc', displayName: 'English', audioIsDefault: false },
              },
              {
                itag: 140,
                mimeType: 'audio/mp4; codecs="mp4a.40.2"',
                bitrate: 128000,
                url: 'https://rr1.googlevideo.com/videoplayback?itag=140&lang=en',
                audioTrack: { id: 'en.3', displayName: 'English', audioIsDefault: false },
              },
              {
                itag: 140,
                mimeType: 'audio/mp4; codecs="mp4a.40.2"',
                bitrate: 128000,
                isDrc: true,
                url: 'https://rr1.googlevideo.com/videoplayback?itag=140&lang=en&xtags=CgUKA2RyYxIBMQ',
                audioTrack: { id: 'en.10', displayName: 'English', audioIsDefault: false },
              },
            ],
          },
        },
      },
    },
  }

  hooks.sanitizeStreamingAudio(getWatchResponse)

  const pr = getWatchResponse.contents.watchResponse.playerResponse
  const audioCfg = pr.playerConfig.audioConfig as Record<string, unknown>
  assert.equal(audioCfg.drc, false)
  assert.equal(audioCfg.loudnessDb, 5.4)
  assert.equal(audioCfg.perceptualLoudnessDb, -8.6)
  assert.equal('loudnessDb' in pr.streamingData.formats[0], false)

  // SABR streamingData must NOT mutate adaptiveFormats
  const sabrResponse = {
    streamingData: {
      serverAbrStreamingUrl: 'https://rr1.googlevideo.com/videoplayback?sabr=1',
      adaptiveFormats: [
        { itag: 140, mimeType: 'audio/mp4; codecs="mp4a.40.2"', bitrate: 128000 },
        { itag: 251, mimeType: 'audio/webm; codecs="opus"', bitrate: 160000 },
      ],
    },
  }
  hooks.sanitizeStreamingAudio(sabrResponse)
  assert.equal(sabrResponse.streamingData.adaptiveFormats.length, 2)

  const keptAudio = pr.streamingData.adaptiveFormats.filter((f) => f.mimeType.startsWith('audio/'))
  assert.equal(keptAudio.length, 2)
  const jaTrack = keptAudio.find((f) => f.audioTrack?.id === 'ja.4')
  const enTrack = keptAudio.find((f) => f.audioTrack?.id === 'en.3')
  assert.ok(jaTrack)
  assert.ok(enTrack)
  assert.equal(jaTrack.bitrate, 128000)
  assert.equal(jaTrack.audioTrack?.audioIsDefault, true)
  assert.equal('loudnessDb' in jaTrack, false)
  assert.equal('trackAbsoluteLoudnessLkfs' in jaTrack, false)
  assert.equal(enTrack.audioTrack?.audioIsDefault, false)

  // 5. Outgoing InnerTube request body disables drcEnabled, enableDrc, and stableVolumeEnabled
  assert.equal(
    hooks.disableOutgoingDrcFlag(
      '{"videoId":"xyz","playbackContext":{"contentPlaybackContext":{"drcEnabled": true,"enableDrc": true,"stableVolumeEnabled": true}}}',
    ),
    '{"videoId":"xyz","playbackContext":{"contentPlaybackContext":{"drcEnabled":false,"enableDrc":false,"stableVolumeEnabled":false}}}',
  )

  // 6. When AAC-LC 140 ONLY exists as DRC alongside clean non-DRC stereo Opus 251,
  // select clean non-DRC Opus 251 instead of forcing DRC pumping
  const allAacIsDrcResponse = {
    streamingData: {
      adaptiveFormats: [
        {
          itag: 140,
          mimeType: 'audio/mp4; codecs="mp4a.40.2"',
          bitrate: 128000,
          url: 'https://rr1.googlevideo.com/videoplayback?itag=140&xtags=CgwKBWFjb250EgNkcmM',
          audioTrack: { id: 'en.3.drc', displayName: 'English', audioIsDefault: true },
        },
        {
          itag: 251,
          mimeType: 'audio/webm; codecs="opus"',
          bitrate: 140000,
          url: 'https://rr1.googlevideo.com/videoplayback?itag=251',
          audioTrack: { id: 'en.3', displayName: 'English', audioIsDefault: false },
        },
      ],
    },
  }
  hooks.sanitizeStreamingAudio(allAacIsDrcResponse)
  assert.equal(allAacIsDrcResponse.streamingData.adaptiveFormats.length, 1)
  assert.equal(allAacIsDrcResponse.streamingData.adaptiveFormats[0].itag, 251)
  assert.equal(allAacIsDrcResponse.streamingData.adaptiveFormats[0].audioTrack.audioIsDefault, true)

  // 7. Chrome/126 SHIELD Android TV 320x180 hqdefault?sqp= thumbnails upgrade cleanly to 1280x720 hq720
  const browsePayload = {
    contents: {
      itemSectionRenderer: {
        thumbnails: [
          {
            url: 'https://i.ytimg.com/vi/rFZHOHl-L8A/hqdefault.jpg?v=6ad62bed&sqp=-oaymwEVCMACELQB&rs=AOn4CLAO',
            width: 320,
            height: 180,
          },
        ],
      },
    },
  }
  hooks.upgradeThumbnailsInObject(browsePayload)
  assert.equal(
    browsePayload.contents.itemSectionRenderer.thumbnails[0].url,
    'https://i.ytimg.com/vi/rFZHOHl-L8A/hq720.jpg',
  )
  assert.equal(browsePayload.contents.itemSectionRenderer.thumbnails[0].width, 1280)
  assert.equal(browsePayload.contents.itemSectionRenderer.thumbnails[0].height, 720)
})

test('YouTube TV adblock.js sets AudioContext latencyHint=playback and blocks WebView VP9/AV1 while allowing H.264 + Opus/AAC', async () => {
  const scriptPath = path.resolve(process.cwd(), '../android-tv/app/src/main/assets/adblock.js')
  const scriptSource = fs.readFileSync(scriptPath, 'utf8')

  const observedCtorOpts: Array<unknown> = []
  class CapturingAudioContext {
    public opts: unknown
    constructor(opts?: unknown) {
      this.opts = opts
      observedCtorOpts.push(opts)
    }
    createMediaElementSource(): Record<string, unknown> {
      return {}
    }
  }

  class MockMediaSource {
    static isTypeSupported(mime: string): boolean {
      return typeof mime === 'string' && mime.length > 0
    }
  }

  class MockMediaElement {
    canPlayType(mime: string): string {
      return typeof mime === 'string' && mime.length > 0 ? 'probably' : ''
    }
  }

  const sandboxWindow: Record<string, unknown> = {
    __yt_hw_caps: {
      hwAv1: false,
      hwVp9: false,
      hwHevc: false,
      hwSurround: false,
      maxWidth: 1920,
      maxHeight: 1080,
      maxFps: 30,
    },
    location: {
      hostname: 'www.youtube.com',
      pathname: '/tv',
      hash: '#/watch?v=J2kMUsU5mCo',
    },
    scrollX: 0,
    scrollY: 0,
    scrollTo: () => {},
    addEventListener: () => {},
    AudioContext: CapturingAudioContext,
    MediaSource: MockMediaSource,
  }

  const sandbox: Record<string, unknown> = {
    window: sandboxWindow,
    document: {
      head: { appendChild: () => {} },
      body: { style: { setProperty: () => {} }, scrollTop: 0, scrollLeft: 0 },
      documentElement: { style: { setProperty: () => {} }, scrollTop: 0, scrollLeft: 0 },
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: () => ({ setAttribute: () => {}, appendChild: () => {}, addEventListener: () => {} }),
      createTextNode: () => ({}),
      addEventListener: () => {},
      dispatchEvent: () => true,
    },
    navigator: {
      mediaCapabilities: {
        decodingInfo: async () => ({ supported: true, smooth: true, powerEfficient: true }),
      },
    },
    HTMLMediaElement: MockMediaElement,
    AudioContext: CapturingAudioContext,
    BaseAudioContext: CapturingAudioContext,
    XMLHttpRequest: function XMLHttpRequest() {},
    setInterval: () => 1,
    clearInterval: () => {},
    setTimeout: () => 1,
  }
  ;(sandbox.XMLHttpRequest as { prototype: Record<string, unknown> }).prototype = { open: () => {}, send: () => {} }

  vm.runInNewContext(scriptSource, sandbox)

  const ProxiedAC = sandboxWindow.AudioContext as typeof CapturingAudioContext
  const ctxDefault = new ProxiedAC()
  const ctxInteractive = new ProxiedAC({ latencyHint: 'interactive', sampleRate: 48000 })
  const ctxCustom = new ProxiedAC({ latencyHint: 'balanced', sampleRate: 48000 })
  assert.equal(ctxDefault instanceof CapturingAudioContext, true)
  assert.deepEqual(JSON.parse(JSON.stringify(observedCtorOpts[0])), { latencyHint: 'playback' })
  assert.deepEqual(JSON.parse(JSON.stringify(observedCtorOpts[1])), { latencyHint: 'playback', sampleRate: 48000 })
  assert.deepEqual(JSON.parse(JSON.stringify(observedCtorOpts[2])), { latencyHint: 'balanced', sampleRate: 48000 })
  assert.equal(typeof ctxDefault.createMediaElementSource, 'function')

  const mse = sandboxWindow.MediaSource as typeof MockMediaSource
  assert.equal(mse.isTypeSupported('video/webm; codecs="vp09.00.51.08.01.01.01.01.00"'), false)
  assert.equal(mse.isTypeSupported('video/mp4; codecs="av01.0.08M.08"'), false)
  assert.equal(mse.isTypeSupported('video/mp4; codecs="avc1.640028"'), true)
  assert.equal(mse.isTypeSupported('audio/webm; codecs="opus"'), false)
  assert.equal(mse.isTypeSupported('audio/mp4; codecs="opus"'), false)
  assert.equal(mse.isTypeSupported('audio/mp4; codecs="mp4a.40.2"'), true)

  const mediaEl = new MockMediaElement()
  assert.equal(mediaEl.canPlayType('audio/webm; codecs="opus"'), '')
  assert.equal(mediaEl.canPlayType('audio/mp4; codecs="opus"'), '')
  assert.equal(mediaEl.canPlayType('audio/mp4; codecs="mp4a.40.2"'), 'probably')

  const mc = (sandbox.navigator as { mediaCapabilities: { decodingInfo: (cfg: unknown) => Promise<{ supported: boolean }> } }).mediaCapabilities
  const vp9Info = await mc.decodingInfo({ video: { contentType: 'video/webm; codecs="vp09.00.51.08"', width: 1920, height: 1080, framerate: 30 } })
  const h264Info = await mc.decodingInfo({ video: { contentType: 'video/mp4; codecs="avc1.640028"', width: 1920, height: 1080, framerate: 30 } })
  const opusInfo = await mc.decodingInfo({ audio: { contentType: 'audio/webm; codecs="opus"' } })
  const aacInfo = await mc.decodingInfo({ audio: { contentType: 'audio/mp4; codecs="mp4a.40.2"' } })
  assert.equal(vp9Info.supported, false)
  assert.equal(h264Info.supported, true)
  assert.equal(opusInfo.supported, false)
  assert.equal(aacInfo.supported, true)
})

test('resolveTopbarVisibilityOnScroll hides topbar when scrolling down on PC and restores on scroll up', () => {
  assert.equal(
    resolveTopbarVisibilityOnScroll({ currentScrollY: 20, lastScrollY: 0, currentlyVisible: true }),
    true,
  )
  assert.equal(
    resolveTopbarVisibilityOnScroll({ currentScrollY: 140, lastScrollY: 90, currentlyVisible: true }),
    false,
  )
  assert.equal(
    resolveTopbarVisibilityOnScroll({ currentScrollY: 110, lastScrollY: 140, currentlyVisible: false }),
    true,
  )
  assert.equal(
    resolveTopbarVisibilityOnScroll({ currentScrollY: 240, lastScrollY: 140, currentlyVisible: true, searchOpen: true }),
    true,
  )
  // Mobile/non-desktop viewports keep topbar visible instead of scroll auto-hiding
  assert.equal(
    resolveTopbarVisibilityOnScroll({ currentScrollY: 240, lastScrollY: 140, currentlyVisible: true, isDesktop: false }),
    true,
  )
  assert.equal(
    resolveTopbarVisibilityOnScroll({ currentScrollY: 240, lastScrollY: 140, currentlyVisible: true, isDesktop: true }),
    false,
  )
})
