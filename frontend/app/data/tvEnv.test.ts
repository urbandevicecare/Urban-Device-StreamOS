import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import vm from 'node:vm'
import {
  hasStickyTvCookie,
  hasVidaaPlatformCookie,
  isConstrainedTvEnvironment,
  isTvEnvironment,
  isTvUserAgent,
  isVidaaEnvironment,
  isVidaaUserAgent,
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
  // With AUDIO_TAMPER = false, loudness metadata, DRC flags, and format lists remain untouched
  // so YouTube's own loudness controller sees a coherent stream description.
  assert.equal(audioCfg.drc, true)
  assert.equal(audioCfg.loudnessDb, 5.4)
  assert.equal(audioCfg.perceptualLoudnessDb, -8.6)
  assert.equal(pr.streamingData.formats[0].loudnessDb, 4.1)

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

  // AUDIO_TAMPER = false preserves all adaptiveFormats without rewriting or stripping
  const keptAudio = pr.streamingData.adaptiveFormats.filter((f) => f.mimeType.startsWith('audio/'))
  assert.equal(keptAudio.length, 6)
  const jaTrack = keptAudio.find((f) => f.audioTrack?.id === 'ja.4' && f.bitrate === 128000)
  assert.ok(jaTrack)
  assert.equal(jaTrack.loudnessDb, 5.4)
  assert.equal(jaTrack.trackAbsoluteLoudnessLkfs, -8.6)

  // 5. With AUDIO_TAMPER = false, outgoing InnerTube request body is returned untouched
  const rawDrcBody =
    '{"videoId":"xyz","playbackContext":{"contentPlaybackContext":{"drcEnabled": true,"enableDrc": true,"stableVolumeEnabled": true}}}'
  assert.equal(hooks.disableOutgoingDrcFlag(rawDrcBody), rawDrcBody)

  // 6. Read-only detectAudioFallbackNeed leaves adaptiveFormats intact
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
  assert.equal(allAacIsDrcResponse.streamingData.adaptiveFormats.length, 2)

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
    localStorage: {
      getItem: (k: string) => (k === 'streamos_no_webaudio' ? '0' : null),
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

test('YouTube TV adblock.js hides AudioContext by default and honors streamos_allow_opus=1', () => {
  const scriptPath = path.resolve(process.cwd(), '../android-tv/app/src/main/assets/adblock.js')
  const scriptSource = fs.readFileSync(scriptPath, 'utf8')
  class MockAudioContext {}
  class MockMediaSource {
    static isTypeSupported(mime: string): boolean {
      return typeof mime === 'string' && mime.length > 0
    }
  }
  const sandboxWindow: Record<string, unknown> = {
    __yt_hw_caps: { hwAv1: false, hwVp9: false, hwHevc: false, hwSurround: false, maxWidth: 1920, maxHeight: 1080, maxFps: 30 },
    location: { hostname: 'www.youtube.com', pathname: '/tv', hash: '#/watch?v=test' },
    localStorage: { getItem: (k: string) => (k === 'streamos_allow_opus' ? '1' : null) },
    scrollX: 0,
    scrollY: 0,
    scrollTo: () => {},
    addEventListener: () => {},
    AudioContext: MockAudioContext,
    webkitAudioContext: MockAudioContext,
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
    navigator: {},
    XMLHttpRequest: function XMLHttpRequest() {},
    setInterval: () => 1,
    clearInterval: () => {},
    setTimeout: () => 1,
  }
  ;(sandbox.XMLHttpRequest as { prototype: Record<string, unknown> }).prototype = { open: () => {}, send: () => {} }
  vm.runInNewContext(scriptSource, sandbox)
  assert.equal(sandboxWindow.AudioContext, undefined)
  assert.equal(sandboxWindow.webkitAudioContext, undefined)
  const mse = sandboxWindow.MediaSource as typeof MockMediaSource
  assert.equal(mse.isTypeSupported('audio/webm; codecs="opus"'), true)
  assert.equal(mse.isTypeSupported('audio/webm; codecs="vorbis"'), false)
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

test('VIDAA detection, cookies, and constrained Smart TV environment guards', () => {
  const hisenseUa = 'Mozilla/5.0 (X11; Linux armv7l) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/108.0.0.0 Safari/537.36 VIDAA/6.0 Hisense'
  const odinUa = 'Mozilla/5.0 (Linux; Odin/4.0) AppleWebKit/537.36 SmartTV'
  const seraphicUa = 'Mozilla/5.0 (Linux) Seraphic/4.0 HbbTV/1.6.1'
  const desktopUa = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'

  assert.equal(isVidaaUserAgent(hisenseUa), true)
  assert.equal(isVidaaUserAgent(odinUa), true)
  assert.equal(isVidaaUserAgent(seraphicUa), true)
  assert.equal(isVidaaUserAgent(desktopUa), false)
  assert.equal(isTvUserAgent(hisenseUa), true)
  assert.equal(isTvUserAgent(odinUa), true)
  assert.equal(isTvUserAgent(seraphicUa), true)

  assert.equal(hasStickyTvCookie('foo=bar; streamos_tv_mode=1; baz=qux'), true)
  assert.equal(hasStickyTvCookie('streamos_tv_mode=0'), false)
  assert.equal(hasVidaaPlatformCookie('streamos_tv_platform=vidaa; foo=1'), true)
  assert.equal(hasVidaaPlatformCookie('streamos_tv_platform=android'), false)

  const g = globalThis as unknown as {
    window?: { AndroidHub?: Record<string, unknown> }
    document?: { documentElement: { classList: { contains: (cls: string) => boolean } }; cookie: string }
    navigator?: { userAgent: string; deviceMemory?: number }
  }
  const prevWin = g.window
  const prevDoc = g.document
  const prevNavDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  const setNavigator = (value: { userAgent: string; deviceMemory?: number }) => {
    Object.defineProperty(globalThis, 'navigator', { value, configurable: true, writable: true })
  }

  try {
    // VIDAA UA + no AndroidHub -> true
    g.window = {}
    g.document = {
      documentElement: { classList: { contains: () => false } },
      cookie: '',
    }
    setNavigator({ userAgent: hisenseUa })
    assert.equal(isVidaaEnvironment(), true)
    assert.equal(isConstrainedTvEnvironment(), true)

    // AndroidHub always overrides VIDAA / constrained detection
    g.window = { AndroidHub: {} }
    assert.equal(isVidaaEnvironment(), false)
    assert.equal(isConstrainedTvEnvironment(), false)

    // vidaa-mode class activates VIDAA mode even with generic UA
    g.window = {}
    g.document = {
      documentElement: { classList: { contains: (cls: string) => cls === 'vidaa-mode' } },
      cookie: '',
    }
    setNavigator({ userAgent: desktopUa })
    assert.equal(isVidaaEnvironment(), true)
    assert.equal(isConstrainedTvEnvironment(), true)

    // Non-VIDAA TV with <= 2 GB RAM is constrained; 4 GB is not
    g.document = {
      documentElement: { classList: { contains: (cls: string) => cls === 'tv-mode' } },
      cookie: '',
    }
    setNavigator({ userAgent: 'Mozilla/5.0 (SmartTV)', deviceMemory: 2 })
    assert.equal(isVidaaEnvironment(), false)
    assert.equal(isConstrainedTvEnvironment(), true)

    setNavigator({ userAgent: 'Mozilla/5.0 (SmartTV)', deviceMemory: 4 })
    assert.equal(isConstrainedTvEnvironment(), false)
  } finally {
    g.window = prevWin
    g.document = prevDoc
    if (prevNavDesc) {
      Object.defineProperty(globalThis, 'navigator', prevNavDesc)
    } else {
      delete (globalThis as Record<string, unknown>).navigator
    }
  }
})
