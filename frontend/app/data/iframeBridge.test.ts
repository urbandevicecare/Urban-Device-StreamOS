import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import {
  buildIframeCommandMessages,
  canDriveIframeCustomControls,
  enhanceIframeEmbedUrl,
  inferMediaSourceType,
  isCineHdEmbedHost,
  parseIframeMessage,
  resolveLatchedIframeResumeSeconds,
  shouldSandboxIframeEmbed,
  shouldUseNativeIframeControlsOnTv,
} from './iframeBridge.ts'

describe('End-to-End Iframe Bridge (iframe_bridge.js <-> iframeBridge.ts)', () => {
  it('autostarts async video unmuted, hides chrome, and executes all parent TV remote commands', () => {
    const testDir = path.dirname(fileURLToPath(import.meta.url))
    const bridgePath = path.resolve(testDir, '../../../android-tv/app/src/main/assets/iframe_bridge.js')
    const bridgeCode = fs.readFileSync(bridgePath, 'utf8')

    const postedToTop: unknown[] = []
    const messageListeners: Array<(ev: { data: unknown }) => void> = []
    const appendedHeadNodes: Array<{ id?: string; textContent?: string }> = []
    const appendedShadowNodes: Array<{ textContent?: string }> = []

    const videoListeners = new Map<string, Array<() => void>>()
    let playCallCount = 0
    const mockVideo = {
      tagName: 'VIDEO',
      isConnected: true,
      readyState: 4,
      currentSrc: 'https://cdn.example.com/video.m3u8',
      src: 'https://cdn.example.com/video.m3u8',
      paused: true,
      ended: false,
      muted: true, // simulates embed initializing video muted
      volume: 1,
      currentTime: 25,
      duration: 600,
      videoWidth: 1920,
      videoHeight: 1080,
      buffered: { length: 1, end: () => 120 },
      addEventListener(name: string, fn: () => void) {
        const list = videoListeners.get(name) ?? []
        list.push(fn)
        videoListeners.set(name, list)
      },
      play() {
        playCallCount++
        this.paused = false
        for (const fn of videoListeners.get('play') ?? []) fn()
        return Promise.resolve()
      },
      pause() {
        this.paused = true
        for (const fn of videoListeners.get('pause') ?? []) fn()
      },
    }

    const fakeVideos: Array<typeof mockVideo> = []
    const fakeShadowRoot = {
      querySelectorAll: () => [],
      appendChild(node: { textContent?: string }) {
        appendedShadowNodes.push(node)
      },
    }
    class FakeElement {
      attachShadow(_init: unknown) {
        return fakeShadowRoot
      }
    }
    class FakeMediaElement {
      play() {
        return Promise.resolve()
      }
      load() {}
    }

    const sandboxWindow: Record<string, unknown> = {
      frames: [],
      location: { hostname: 'geo.dailymotion.com' },
      addEventListener(type: string, fn: (ev: { data: unknown }) => void) {
        if (type === 'message') messageListeners.push(fn)
      },
      top: {
        location: { hostname: 'streamos.urbandevicecare.co.uk' },
        postMessage(msg: unknown) {
          postedToTop.push(msg)
        },
      },
    }

    let scheduledInterval: (() => void) | null = null
    const ctx = vm.createContext({
      window: sandboxWindow,
      Element: FakeElement,
      HTMLMediaElement: FakeMediaElement,
      document: {
        readyState: 'complete',
        head: {
          appendChild(node: { id?: string; textContent?: string }) {
            appendedHeadNodes.push(node)
          },
        },
        documentElement: { appendChild() {} },
        createElement: () => ({ id: '', textContent: '' }),
        querySelectorAll: (sel: string) => (sel === 'video' ? fakeVideos : []),
        querySelector: () => null,
      },
      setInterval(fn: () => void) {
        scheduledInterval = fn
        return 1
      },
      clearInterval() {},
      setTimeout(fn: () => void) {
        fn()
        return 1
      },
      Date,
      Math,
      Number,
      Boolean,
      Set,
      Object,
      Array,
    })

    vm.runInContext(bridgeCode, ctx)

    // Create a shadow root before video mounts
    const elem = new FakeElement() as unknown as { attachShadow: (init: unknown) => unknown }
    elem.attachShadow({ mode: 'closed' })

    // Parent sends hideNativeUi ping before <video> exists
    for (const msg of buildIframeCommandMessages('ping', undefined, true, 0, false)) {
      for (const listener of messageListeners) listener({ data: msg })
    }
    assert.equal(appendedHeadNodes.length, 2)
    assert.ok(appendedHeadNodes.some((n) => n.id === '__streamos_ad_only'))
    assert.ok(appendedHeadNodes.some((n) => n.id === '__streamos_clean_embed' && n.textContent?.includes('.dmp_Controls')))
    assert.equal(appendedShadowNodes.length, 2)

    // Now embed creates <video> asynchronously (initially paused + muted)
    fakeVideos.push(mockVideo)
    assert.ok(scheduledInterval)
    ;(scheduledInterval as () => void)()

    // Must have autostarted unmuted!
    assert.equal(playCallCount, 1)
    assert.equal(mockVideo.paused, false)
    assert.equal(mockVideo.muted, false)
    assert.equal(mockVideo.volume, 1)

    // Telemetry emitted back to top must parse cleanly via iframeBridge.ts
    assert.ok(postedToTop.length >= 1)
    const initialTel = parseIframeMessage(postedToTop[postedToTop.length - 1])
    assert.equal(initialTel?.telemetry?.ready, true)
    assert.equal(initialTel?.telemetry?.paused, false)
    assert.equal(initialTel?.telemetry?.muted, false)
    assert.equal(initialTel?.telemetry?.source, 'webview-bridge')

    // Parent sends seekRelative(+10) via custom TV controls
    for (const msg of buildIframeCommandMessages('seekRelative', 10, true, 25, false)) {
      for (const listener of messageListeners) listener({ data: msg })
    }
    assert.equal(mockVideo.currentTime, 35)

    // Parent sends toggle -> pauses video
    for (const msg of buildIframeCommandMessages('toggle', undefined, true, 35, false)) {
      for (const listener of messageListeners) listener({ data: msg })
    }
    assert.equal(mockVideo.paused, true)

    // Subsequent scan timer tick must NOT auto-resume after user paused
    ;(scheduledInterval as () => void)()
    assert.equal(mockVideo.paused, true)

    // Parent sends toggle again -> resumes video unmuted
    for (const msg of buildIframeCommandMessages('toggle', undefined, true, 35, false)) {
      for (const listener of messageListeners) listener({ data: msg })
    }
    assert.equal(mockVideo.paused, false)
    assert.equal(mockVideo.muted, false)

    // Parent sends muteToggle -> mutes video and stays muted on scan tick
    for (const msg of buildIframeCommandMessages('muteToggle', undefined, true, 35, false)) {
      for (const listener of messageListeners) listener({ data: msg })
    }
    assert.equal(mockVideo.muted, true)
    ;(scheduledInterval as () => void)()
    assert.equal(mockVideo.muted, true)

    // Parent sends seekTo(180) -> seeks to 180s and reports in telemetry
    for (const msg of buildIframeCommandMessages('seekTo', 180, true, 35, false)) {
      for (const listener of messageListeners) listener({ data: msg })
    }
    assert.equal(mockVideo.currentTime, 180)
    const finalTel = parseIframeMessage(postedToTop[postedToTop.length - 1])
    assert.equal(finalTel?.telemetry?.currentTime, 180)

    // TV Dailymotion URL preserves native controls while autoplaying unmuted and decluttering chrome
    const enhanced = enhanceIframeEmbedUrl('https://geo.dailymotion.com/player/xdcdz.html?video=k2jDdTG7KxVp4dNqK2i', true)
    assert.ok(enhanced.includes('autoplay=1'))
    assert.ok(enhanced.includes('mute=0'))
    assert.equal(enhanced.includes('controls=0'), false)
    assert.ok(enhanced.includes('queue-enable=false'))
    assert.ok(enhanced.includes('sharing-enable=false'))
    assert.ok(enhanced.includes('ui-start-screen-info=false'))
    assert.ok(enhanced.includes('api=postMessage'))

    // Legacy Dailymotion /embed/video/ and player-ID-less /player.html URLs rewrite to /player/xhojl.html to avoid 403
    const legacyDm = enhanceIframeEmbedUrl('https://www.dailymotion.com/embed/video/k3THya19aNOP9YOh0lk', true)
    assert.ok(legacyDm.startsWith('https://geo.dailymotion.com/player/xhojl.html?'))
    assert.ok(legacyDm.includes('video=k3THya19aNOP9YOh0lk'))
    const genericGeoDm = enhanceIframeEmbedUrl('https://geo.dailymotion.com/player.html?video=k3THya19aNOP9YOh0lk', false)
    assert.ok(genericGeoDm.startsWith('https://geo.dailymotion.com/player/xhojl.html?'))
    assert.ok(genericGeoDm.includes('video=k3THya19aNOP9YOh0lk'))

    // LuciferDonghua mirrors (OK.ru, Rumble, VK) include autoplay hints
    assert.ok(enhanceIframeEmbedUrl('https://ok.ru/videoembed/123456', true).includes('autoplay=1'))
    assert.ok(enhanceIframeEmbedUrl('https://rumble.com/embed/v7h6v16/?pub=4pc9ma', true).includes('autoplay=2'))
    assert.ok(enhanceIframeEmbedUrl('https://vk.com/video_ext.php?oid=1&id=2', true).includes('autoplay=1'))

    // Popups attempted via window.open inside injected embeds remain permanently blocked
    assert.equal(typeof sandboxWindow.open, 'function')
    assert.equal((sandboxWindow.open as (url: string) => unknown)('https://ad.example/pop'), null)
  })

  it('never sandboxes anime, donghua, movie, series, or Lulustream iframes', () => {
    for (const url of [
      'https://lplaygo.com/e/h3g7pm9vhopj',
      'https://lulustream.com/e/abc123',
      'https://yurn.online/embed/bkaegy296yff',
      'https://geo.dailymotion.com/player/xdcdz.html?video=kfI1Fcko6kUClUNmxxM',
      'https://rumble.com/embed/v7h6v16/?pub=4pc9ma',
      'https://misterdonghua.in/#dcztla',
      'https://ok.ru/videoembed/123456',
    ]) {
      assert.equal(shouldSandboxIframeEmbed(url, false, false), false, `Expected unsandboxed video embed: ${url}`)
      assert.equal(shouldSandboxIframeEmbed(url, false, true), false, `Expected unsandboxed TV embed: ${url}`)
    }
    assert.equal(shouldSandboxIframeEmbed('https://www.youtube-nocookie.com/embed/abc', true, false), false)
    assert.equal(shouldSandboxIframeEmbed('https://vidara.to/f/WorFND5', true, false), true)

    // Sandbox-compatible CineHD servers (cinesrc) stay sandboxed (omitting allow-popups),
    // while sandbox-detecting CineHD servers (vidcore.io, vidlink.pro, cinemaos.tech, play.xpass.top) stay unsandboxed.
    for (const cineUrl of [
      'https://cinesrc.st/embed/tv/1396?s=2&e=4',
      'https://cinesrc.st/embed/movie/550?prioritize=true&lastserver=tempest',
    ]) {
      assert.equal(isCineHdEmbedHost(cineUrl), true)
      assert.equal(shouldSandboxIframeEmbed(cineUrl, false, false), true, `Expected sandboxed CineHD desktop embed: ${cineUrl}`)
      assert.equal(shouldSandboxIframeEmbed(cineUrl, false, true), true, `Expected sandboxed CineHD TV embed: ${cineUrl}`)
    }

    for (const unsandboxedCineUrl of [
      'https://vidcore.io/movie/550',
      'https://vidcore.net/movie/550',
      'https://cinemaos.tech/player/550',
      'https://vidlink.pro/movie/550',
      'https://vidlink.pro/tv/1396/2/4',
      'https://play.xpass.top/e/movie/550',
    ]) {
      assert.equal(isCineHdEmbedHost(unsandboxedCineUrl), true)
      assert.equal(shouldSandboxIframeEmbed(unsandboxedCineUrl, false, false), false, `Expected unsandboxed CineHD desktop embed: ${unsandboxedCineUrl}`)
      assert.equal(shouldSandboxIframeEmbed(unsandboxedCineUrl, false, true), false, `Expected unsandboxed CineHD TV embed: ${unsandboxedCineUrl}`)
      assert.equal(shouldSandboxIframeEmbed(unsandboxedCineUrl, true, false), false, `Expected SANDBOX_INCOMPATIBLE_HOST_RE override: ${unsandboxedCineUrl}`)
    }

    assert.equal(
      enhanceIframeEmbedUrl('https://vidlink.pro/movie/550', false),
      'https://vidlink.pro/movie/550?autoplay=true&primaryColor=e50914',
    )
    assert.equal(
      enhanceIframeEmbedUrl('https://cinesrc.st/embed/tv/1396?s=2&e=4&prioritize=true&lastserver=tempest', false, 125, '720p'),
      'https://cinesrc.st/embed/tv/1396?s=2&e=4&prioritize=true&lastserver=tempest&autoplay=true&controls=false&autonext=false&back=close&color=%23e50914&quality=720p&t=125&continueprompt=false',
    )
    assert.equal(enhanceIframeEmbedUrl('https://vidcore.io/movie/550', false), 'https://vidcore.io/movie/550')

    // Latched iframe resume stays fixed during live timeupdate ticks (preventing 1s embed reload loops)
    let latched = resolveLatchedIframeResumeSeconds({ mountKey: '', seconds: 0 }, 'm44018|srv1|1080p|0', 0, 0)
    assert.equal(latched.seconds, 0)
    latched = resolveLatchedIframeResumeSeconds(latched, 'm44018|srv1|1080p|0', 0, 5)
    assert.equal(latched.seconds, 0)
    latched = resolveLatchedIframeResumeSeconds(latched, 'm44018|srv1|1080p|0', 0, 6)
    assert.equal(latched.seconds, 0)
    latched = resolveLatchedIframeResumeSeconds(latched, 'm44018|srv1|720p|0', 0, 42)
    assert.equal(latched.seconds, 42)
    latched = resolveLatchedIframeResumeSeconds(latched, 'm1396|1|2|srv1|720p|0', 0, 0)
    assert.equal(latched.seconds, 0)

    // CineSrc official telemetry + command generation
    assert.equal(parseIframeMessage({ type: 'cinesrc:play' })?.telemetry?.paused, false)
    assert.equal(parseIframeMessage({ type: 'cinesrc:pause' })?.telemetry?.paused, true)
    const srcUsed = parseIframeMessage({ type: 'cinesrc:sourceused', sourceId: 'flux' })
    assert.equal(srcUsed?.sourceUsedId, 'flux')
    assert.equal(srcUsed?.telemetry?.ready, true)
    const cineTime = parseIframeMessage({ type: 'cinesrc:timeupdate', currentTime: 88, duration: 1800 })
    assert.equal(cineTime?.telemetry?.currentTime, 88)
    assert.equal(cineTime?.telemetry?.duration, 1800)
    assert.equal(parseIframeMessage({ type: 'cinesrc:error', error: 'Source unavailable' })?.errorReason, 'Source unavailable')
    assert.equal(parseIframeMessage({ type: 'cinesrc:response', command: 'getDuration', result: 2400 })?.telemetry?.duration, 2400)

    const cineCmds = buildIframeCommandMessages('toggle', undefined, true, 90, true, 'https://cinesrc.st/embed/movie/550', { paused: true })
    assert.deepEqual(cineCmds[1], { type: 'cinesrc:command', command: 'play', args: [] })
    const cineTvOnly = buildIframeCommandMessages('play', undefined, true, 0, true, 'https://cinesrc.st/embed/movie/550', undefined, true)
    assert.equal(cineTvOnly.length, 1)
    const cineSeek = buildIframeCommandMessages('seekRelative', 10, true, 90, true, 'https://cinesrc.st/embed/movie/550')
    assert.deepEqual(cineSeek[1], { type: 'cinesrc:command', command: 'seek', args: [100] })
    const cinePing = buildIframeCommandMessages('ping', undefined, true, 0, true, 'https://cinesrc.st/embed/movie/550')
    assert.equal(cinePing.length, 5)

    const parsedPlay = parseIframeMessage({
      type: 'PLAYER_EVENT',
      data: { event: 'timeupdate', currentTime: 142.5, duration: 5400 },
    })
    assert.deepEqual(parsedPlay?.telemetry?.ready, true)
    assert.equal(parsedPlay?.telemetry?.currentTime, 142.5)
    assert.equal(parsedPlay?.telemetry?.duration, 5400)
    assert.equal(parsedPlay?.telemetry?.source, 'embed-api')

    assert.equal(inferMediaSourceType('/api/v1/sports/proxy?url=https%3A%2F%2Fcdn.example.com%2Fmaster.m3u8&ref=def&exp=1&sig=2', 'iframe'), 'hls')
    assert.equal(inferMediaSourceType('/api/v1/sports/proxy?url=https%3A%2F%2Fwww.animegg.org%2Fplay%2F558244%2Fvideo.mp4%3Ffor%3D1&ref=def&exp=1&sig=2', 'iframe'), 'direct_url')
    assert.equal(inferMediaSourceType('https://cdn.example.com/master.m3u8?t=1', 'iframe'), 'hls')
    assert.equal(inferMediaSourceType('/api/v1/stream/proxy?url=abc', 'iframe'), 'direct_url')
    assert.deepEqual(parseIframeMessage({ __streamos_iframe_key: 'ArrowRight' }), { forwardedKey: 'ArrowRight' })
    assert.deepEqual(parseIframeMessage({ __streamos_iframe_key: 'Enter' }), { forwardedKey: 'Enter' })
    assert.equal(inferMediaSourceType('https://rumble.com/embed/v7h6v16/?pub=4pc9ma', 'hls'), 'iframe')
    assert.equal(inferMediaSourceType('https://geo.dailymotion.com/player/xdcdz.html?video=1', 'hls'), 'iframe')
  })

  it('clicks start overlay when paused video exists and removes inert/!important lock during native tap', () => {
    const testDir = path.dirname(fileURLToPath(import.meta.url))
    const bridgePath = path.resolve(testDir, '../../../android-tv/app/src/main/assets/iframe_bridge.js')
    const bridgeCode = fs.readFileSync(bridgePath, 'utf8')

    let overlayClicked = false
    const mockPausedVideo = {
      tagName: 'VIDEO',
      isConnected: true,
      readyState: 0,
      currentSrc: '',
      src: '',
      paused: true,
      ended: false,
      muted: false,
      volume: 1,
      currentTime: 0,
      duration: 0,
      buffered: { length: 0, end: () => 0 },
      addEventListener() {},
      play() {
        return Promise.reject(new Error('NotAllowedError'))
      },
      pause() {},
    }
    const overlayBtn = {
      tagName: 'BUTTON',
      click() {
        overlayClicked = true
      },
    }
    class LocalFakeElement {
      attachShadow() {
        return { querySelectorAll: () => [], appendChild() {} }
      }
    }
    class LocalFakeMediaElement {
      play() {
        return Promise.resolve()
      }
      load() {}
    }
    const overlayBridgeListeners: Array<(ev: { data: unknown }) => void> = []
    const overlayCtx = vm.createContext({
      window: {
        frames: [],
        location: { hostname: 'geo.dailymotion.com' },
        addEventListener(type: string, fn: (ev: { data: unknown }) => void) {
          if (type === 'message') overlayBridgeListeners.push(fn)
        },
        top: { location: { hostname: 'streamos.urbandevicecare.co.uk' }, postMessage() {} },
      },
      Element: LocalFakeElement,
      HTMLMediaElement: LocalFakeMediaElement,
      document: {
        readyState: 'complete',
        head: { appendChild() {} },
        documentElement: { appendChild() {} },
        createElement: () => ({ id: '', textContent: '' }),
        querySelectorAll: (sel: string) => (sel === 'video' ? [mockPausedVideo] : []),
        querySelector: (sel: string) => (sel === '.dmp_StartScreen button' ? overlayBtn : null),
      },
      setInterval: () => 1,
      clearInterval() {},
      setTimeout: () => 1,
      Date,
      Math,
      Number,
      Boolean,
      Set,
      Object,
      Array,
    })
    vm.runInContext(bridgeCode, overlayCtx)
    for (const msg of buildIframeCommandMessages('play', undefined, true, 0, false)) {
      for (const listener of overlayBridgeListeners) listener({ data: msg })
    }
    assert.equal(overlayClicked, true)

    const stageSrc = fs.readFileSync(path.resolve(testDir, '../islands/MediaPlayerStage.tsx'), 'utf8')
    assert.ok(stageSrc.includes("iframe.removeAttribute('inert')"))
    assert.ok(stageSrc.includes("iframe.style.setProperty('pointer-events', 'auto', 'important')"))
  })

  it('parses iframe subtitleTracks telemetry and generates setSubtitleTrack commands', () => {
    const parsed = parseIframeMessage({
      __streamos_iframe_telemetry: {
        ready: true,
        paused: false,
        ended: false,
        currentTime: 12,
        duration: 600,
        bufferedEnd: 40,
        muted: false,
        volume: 1,
        subtitleTracks: [
          { index: 0, label: 'English', language: 'en', active: true },
          { index: 1, label: 'Spanish', language: 'es', active: false },
        ],
      },
    })
    assert.equal(parsed?.telemetry?.subtitleTracks?.length, 2)
    assert.equal(parsed?.telemetry?.subtitleTracks?.[0].label, 'English')
    assert.equal(parsed?.telemetry?.subtitleTracks?.[0].active, true)

    const cmds = buildIframeCommandMessages('setSubtitleTrack', 1, true, 12, true, 'https://geo.dailymotion.com/player/x.html')
    assert.equal((cmds[0] as { __streamos_iframe_cmd: { cmd: string; value: number } }).__streamos_iframe_cmd.cmd, 'setSubtitleTrack')
    assert.equal((cmds[0] as { __streamos_iframe_cmd: { cmd: string; value: number } }).__streamos_iframe_cmd.value, 1)

    const offCine = buildIframeCommandMessages('setSubtitleTrack', -1, true, 12, true, 'https://cinesrc.st/embed/movie/550')
    assert.deepEqual(offCine[1], { type: 'cinesrc:command', command: 'disableSubtitles', args: [] })
  })

  it('notifies parent need_tap and attempts safe center click when play arrives before video mounts', () => {
    const testDir = path.dirname(fileURLToPath(import.meta.url))
    const bridgePath = path.resolve(testDir, '../../../android-tv/app/src/main/assets/iframe_bridge.js')
    const bridgeCode = fs.readFileSync(bridgePath, 'utf8')

    let centerClicked = false
    const posted: unknown[] = []
    const listeners: Array<(ev: { data: unknown }) => void> = []
    class FakeEl {
      attachShadow() {
        return { querySelectorAll: () => [], appendChild() {} }
      }
    }
    class FakeMedia {
      play() { return Promise.resolve() }
      load() {}
    }
    const ctx = vm.createContext({
      window: {
        frames: [],
        innerWidth: 1280,
        innerHeight: 720,
        location: { hostname: 'misterdonghua.in' },
        addEventListener(type: string, fn: (ev: { data: unknown }) => void) {
          if (type === 'message') listeners.push(fn)
        },
        top: {
          location: { hostname: 'streamos.urbandevicecare.co.uk' },
          postMessage(msg: unknown) { posted.push(msg) },
        },
      },
      Element: FakeEl,
      HTMLMediaElement: FakeMedia,
      document: {
        readyState: 'complete',
        head: { appendChild() {} },
        documentElement: { appendChild() {} },
        createElement: () => ({ id: '', textContent: '' }),
        querySelectorAll: () => [],
        querySelector: () => null,
        elementFromPoint: () => ({
          tagName: 'DIV',
          closest: () => null,
          click() { centerClicked = true },
        }),
      },
      setInterval: () => 1,
      clearInterval() {},
      setTimeout: () => 1,
      Date, Math, Number, Boolean, Set, Object, Array,
    })
    vm.runInContext(bridgeCode, ctx)
    for (const msg of buildIframeCommandMessages('play', undefined, true, 0, false)) {
      for (const l of listeners) l({ data: msg })
    }
    assert.equal(centerClicked, true)
    assert.equal(posted.some((m) => (m as { __streamos_iframe_need_tap?: boolean }).__streamos_iframe_need_tap === true), true)
  })

  it('uses native iframe controls on third-party TV embeds while keeping ads stripped and CineHD/YouTube on custom HUD', () => {
    for (const nativeUrl of [
      'https://geo.dailymotion.com/player/xdcdz.html?video=k2gpWxpS4cCAgOO5Gay',
      'https://rumble.com/embed/v7ifjak/?pub=4pc9ma',
      'https://ok.ru/videoembed/123456',
      'https://luplaylu.com/e/enh6b1ibzkbt',
      'https://www.animegg.org/embed/12345',
    ]) {
      assert.equal(shouldUseNativeIframeControlsOnTv(nativeUrl), true, `Expected native controls on ${nativeUrl}`)
    }
    for (const hudUrl of [
      '',
      'https://cinesrc.st/embed/movie/550',
      'https://vidcore.net/embed/tv/1396/1/1',
      'https://vidlink.pro/movie/550',
      'https://cinemaos.tech/player/550',
      'https://play.xpass.top/embed/550',
      'https://www.youtube.com/embed/dQw4w9WgXcQ',
      'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ',
    ]) {
      assert.equal(shouldUseNativeIframeControlsOnTv(hudUrl), false, `Expected custom TV HUD on ${hudUrl}`)
    }

    // Verify iframe_bridge.js removes HIDE_CONTROLS_CSS when hideNativeUi is false while keeping AD_ONLY_CSS
    const testDir = path.dirname(fileURLToPath(import.meta.url))
    const bridgePath = path.resolve(testDir, '../../../android-tv/app/src/main/assets/iframe_bridge.js')
    const bridgeCode = fs.readFileSync(bridgePath, 'utf8')
    const nodesById = new Map<string, { id: string; textContent: string; parentNode?: unknown }>()
    const head = {
      appendChild(el: { id: string; textContent: string; parentNode?: unknown }) {
        el.parentNode = head
        if (el.id) nodesById.set(el.id, el)
      },
      removeChild(el: { id: string }) {
        if (el.id) nodesById.delete(el.id)
      },
    }
    const listeners: Array<(ev: { data: unknown }) => void> = []
    class FakeEl {
      attachShadow() {
        return { querySelectorAll: () => [], appendChild() {} }
      }
    }
    class FakeMedia {
      play() { return Promise.resolve() }
      load() {}
    }
    const ctx = vm.createContext({
      window: {
        frames: [],
        innerWidth: 1280,
        innerHeight: 720,
        location: { hostname: 'geo.dailymotion.com' },
        addEventListener(type: string, fn: (ev: { data: unknown }) => void) {
          if (type === 'message') listeners.push(fn)
        },
        top: { location: { hostname: 'streamos.urbandevicecare.co.uk' }, postMessage() {} },
      },
      Element: FakeEl,
      HTMLMediaElement: FakeMedia,
      document: {
        readyState: 'complete',
        head,
        documentElement: head,
        getElementById: (id: string) => nodesById.get(id) ?? null,
        createElement: () => ({ id: '', textContent: '' }),
        querySelectorAll: () => [],
        querySelector: () => null,
      },
      setInterval: () => 1,
      clearInterval() {},
      setTimeout: () => 1,
      Date, Math, Number, Boolean, Set, Object, Array,
    })
    vm.runInContext(bridgeCode, ctx)
    assert.ok(nodesById.has('__streamos_ad_only'), 'AD_ONLY_CSS must be injected from frame 1')
    assert.equal(nodesById.has('__streamos_clean_embed'), false, 'HIDE_CONTROLS_CSS must not hide controls by default')

    for (const l of listeners) l({ data: { __streamos_iframe_cmd: { cmd: 'ping', hideNativeUi: true } } })
    assert.ok(nodesById.has('__streamos_clean_embed'))

    for (const l of listeners) l({ data: { __streamos_iframe_cmd: { cmd: 'ping', hideNativeUi: false } } })
    assert.equal(nodesById.has('__streamos_clean_embed'), false, 'HIDE_CONTROLS_CSS must be removed when hideNativeUi is false')
    assert.ok(nodesById.has('__streamos_ad_only'), 'AD_ONLY_CSS must stay active when showing native controls')

    // Android TV APK (hasAndroidHubBridge = true) uses custom YouTube HUD even on Dailymotion
    assert.equal(
      shouldUseNativeIframeControlsOnTv('https://geo.dailymotion.com/player/xdcdz.html?video=k2gpWxpS4cCAgOO5Gay', true),
      false,
    )
    assert.equal(
      shouldUseNativeIframeControlsOnTv('https://geo.dailymotion.com/player/xdcdz.html?video=k2gpWxpS4cCAgOO5Gay', false),
      true,
    )
    assert.ok(
      enhanceIframeEmbedUrl('https://geo.dailymotion.com/player/xdcdz.html?video=k2gpWxpS4cCAgOO5Gay', true, 0, '', true).includes('controls=0'),
      'Android TV APK must request controls=0 on Dailymotion',
    )
    assert.equal(
      enhanceIframeEmbedUrl('https://geo.dailymotion.com/player/xdcdz.html?video=k2gpWxpS4cCAgOO5Gay', true, 0, '', false).includes('controls=0'),
      false,
      'VIDAA / browser without AndroidHub must keep Dailymotion native controls',
    )
  })

  it('ignores Dailymotion IMA ad videos, auto-clicks button.button_play, and binds real <video id="video">', () => {
    const testDir = path.dirname(fileURLToPath(import.meta.url))
    const bridgePath = path.resolve(testDir, '../../../android-tv/app/src/main/assets/iframe_bridge.js')
    const bridgeCode = fs.readFileSync(bridgePath, 'utf8')

    let realPlayCalls = 0
    let realPauseCalls = 0
    let adPlayCalls = 0
    let playButtonClicked = 0
    const posted: unknown[] = []
    const listeners: Array<(ev: { data: unknown }) => void> = []
    const timeouts: Array<() => void> = []

    const realVideo = {
      tagName: 'VIDEO',
      id: 'video',
      title: '',
      src: '',
      currentSrc: '',
      paused: true,
      ended: false,
      muted: false,
      volume: 1,
      readyState: 0,
      duration: 0,
      currentTime: 0,
      buffered: { length: 0, end: () => 0 },
      videoWidth: 0,
      videoHeight: 0,
      isConnected: true,
      getAttribute: (k: string) => (k === 'title' ? '' : null),
      closest: () => null,
      getBoundingClientRect: () => ({ width: 1280, height: 720 }),
      addEventListener() {},
      play() {
        realPlayCalls += 1
        realVideo.paused = false
        return Promise.resolve()
      },
      pause() {
        realPauseCalls += 1
        realVideo.paused = true
      },
    }

    const makeAdVideo = () => ({
      tagName: 'VIDEO',
      id: '',
      title: 'Advertisement',
      src: '',
      currentSrc: '',
      paused: true,
      ended: false,
      muted: false,
      volume: 1,
      readyState: 0,
      duration: 0,
      currentTime: 0,
      buffered: { length: 0, end: () => 0 },
      videoWidth: 0,
      videoHeight: 0,
      isConnected: true,
      getAttribute: (k: string) => (k === 'title' ? 'Advertisement' : null),
      closest: (sel: string) => (sel.includes('ima_slot') ? {} : null),
      getBoundingClientRect: () => ({ width: 0, height: 0 }),
      addEventListener() {},
      play() {
        adPlayCalls += 1
        return Promise.resolve()
      },
      pause() {},
    })

    const adVideo1 = makeAdVideo()
    const adVideo2 = makeAdVideo()
    const startBtn = {
      tagName: 'BUTTON',
      className: 'button_play video_button_action',
      closest: () => null,
      click() {
        playButtonClicked += 1
        realVideo.src = 'blob:https://geo.dailymotion.com/ep115'
        realVideo.currentSrc = realVideo.src
        realVideo.readyState = 4
        realVideo.duration = 996
        realVideo.videoWidth = 1280
        realVideo.videoHeight = 720
        realVideo.paused = false
      },
    }

    const head = { appendChild() {}, removeChild() {} }
    class FakeEl {
      attachShadow() {
        return { querySelectorAll: () => [], appendChild() {} }
      }
    }
    class FakeMedia {
      play() { return Promise.resolve() }
      load() {}
    }
    const ctx = vm.createContext({
      window: {
        frames: [],
        innerWidth: 1280,
        innerHeight: 720,
        location: { hostname: 'geo.dailymotion.com' },
        addEventListener(type: string, fn: (ev: { data: unknown }) => void) {
          if (type === 'message') listeners.push(fn)
        },
        top: {
          location: { hostname: 'streamos.urbandevicecare.co.uk' },
          postMessage(msg: unknown) {
            posted.push(msg)
          },
        },
      },
      Element: FakeEl,
      HTMLMediaElement: FakeMedia,
      document: {
        readyState: 'complete',
        head,
        documentElement: head,
        getElementById: () => null,
        createElement: () => ({ id: '', textContent: '' }),
        querySelectorAll: (sel: string) => (sel === 'video' ? [realVideo, adVideo1, adVideo2] : []),
        querySelector: (sel: string) => (sel === 'button.button_play' ? startBtn : null),
      },
      setInterval: () => 1,
      clearInterval() {},
      setTimeout: (fn: () => void) => {
        timeouts.push(fn)
        return timeouts.length
      },
      Date, Math, Number, Boolean, Set, Object, Array,
    })
    vm.runInContext(bridgeCode, ctx)

    // Trigger first fast startup tick (250ms) -> must click button.button_play to load stream
    if (timeouts[0]) timeouts[0]()
    assert.equal(playButtonClicked, 1, 'Expected iframe_bridge.js to click Dailymotion button.button_play')
    assert.equal(adPlayCalls, 0, 'Expected IMA advertisement videos never to be played')

    // Send parent HUD seek/pause/play commands -> must drive real <video id="video">
    for (const l of listeners) l({ data: { __streamos_iframe_cmd: { cmd: 'seekTo', value: 120, hideNativeUi: true } } })
    assert.equal(realVideo.currentTime, 120)
    for (const l of listeners) l({ data: { __streamos_iframe_cmd: { cmd: 'pause', hideNativeUi: true } } })
    assert.equal(realPauseCalls, 1)
    assert.equal(realVideo.paused, true)
    for (const l of listeners) l({ data: { __streamos_iframe_cmd: { cmd: 'play', hideNativeUi: true } } })
    assert.equal(realPlayCalls, 1)
    assert.equal(realVideo.paused, false)
    assert.ok(
      posted.some((m) => (m as { __streamos_iframe_telemetry?: { duration?: number } }).__streamos_iframe_telemetry?.duration === 996),
      'Expected real telemetry duration=996 from <video id="video">',
    )
  })

  it('prevents custom HUD from obstructing non-bridged third-party embeds on PC and PC fullscreen', () => {
    const pcThirdPartyUrls = [
      'https://ok.ru/videoembed/7034710002228',
      'https://rumble.com/embed/v3wwj21/?pub=2lg4eg',
      'https://filemoon.sx/e/k4x75h8kd50o/AnimeXin_vip_soul_land_movie_eng',
      'https://geo.dailymotion.com/player/xhojl.html?video=k3THya19aNOP9YOh0lk',
    ]

    for (const url of pcThirdPartyUrls) {
      assert.equal(
        canDriveIframeCustomControls({
          rawUrl: url,
          hasAndroidHubBridge: false,
          telemetrySource: 'embed-api',
          tvMode: false,
        }),
        false,
        `PC inline must not show custom HUD over ${url}`,
      )
      assert.equal(
        canDriveIframeCustomControls({
          rawUrl: url,
          hasAndroidHubBridge: false,
          telemetrySource: 'embed-api',
          tvMode: true,
        }),
        false,
        `PC fullscreen without AndroidHub must not lock ${url}`,
      )
      assert.equal(
        canDriveIframeCustomControls({
          rawUrl: url,
          hasAndroidHubBridge: true,
          tvMode: true,
        }),
        true,
        `Android TV APK must keep custom HUD for ${url}`,
      )
      assert.equal(
        canDriveIframeCustomControls({
          rawUrl: url,
          hasAndroidHubBridge: false,
          telemetrySource: 'webview-bridge',
          tvMode: true,
        }),
        true,
        `WebView-bridged embed must allow custom HUD for ${url}`,
      )
    }

    assert.equal(
      canDriveIframeCustomControls({
        rawUrl: 'https://cinesrc.st/embed/movie/550',
        hasAndroidHubBridge: false,
        tvMode: false,
      }),
      true,
      'CineSrc supports command postMessage API on PC',
    )
    assert.equal(
      canDriveIframeCustomControls({
        rawUrl: 'https://www.youtube.com/embed/dQw4w9WgXcQ',
        hasAndroidHubBridge: false,
        tvMode: true,
      }),
      true,
      'YouTube embed in TV mode keeps custom HUD support',
    )

    const testDir = path.dirname(fileURLToPath(import.meta.url))
    const stageSrc = fs.readFileSync(path.resolve(testDir, '../islands/MediaPlayerStage.tsx'), 'utf8')
    assert.ok(
      stageSrc.includes('const showYoutubeHud = !passthroughMode && canControlCustomHud && (tvMode || isCineHd || bridgeReady)'),
      'showYoutubeHud must be gated by canControlCustomHud',
    )
    assert.ok(
      stageSrc.includes('const lockIframeSurface = (tvMode && !passthroughMode && canControlCustomHud) || skipShieldActive || (showYoutubeHud && bridgeReady)'),
      'lockIframeSurface must be gated by canControlCustomHud',
    )
  })
})
