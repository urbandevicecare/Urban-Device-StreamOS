export interface IframeSubtitleTrack {
  index: number
  label: string
  language?: string
  active: boolean
}

export interface IframeTelemetry {
  ready: boolean
  paused: boolean
  ended: boolean
  currentTime: number
  duration: number
  bufferedEnd: number
  muted: boolean
  volume: number
  subtitleTracks?: IframeSubtitleTrack[]
  reqId?: string
  ts: number
  source: 'webview-bridge' | 'embed-api'
}

export type IframeCommandType =
  | 'play'
  | 'pause'
  | 'toggle'
  | 'seekRelative'
  | 'seekTo'
  | 'muteToggle'
  | 'unmute'
  | 'setSubtitleTrack'
  | 'ping'

export interface ParsedIframeMessage {
  telemetry?: Partial<IframeTelemetry>
  needTap?: boolean
  errorReason?: string
  sourceUsedId?: string
  forwardedKey?: string
}

const SANDBOX_INCOMPATIBLE_HOST_RE =
  /youtube\.com|youtube-nocookie\.com|dailymotion\.com|rumble\.com|ok\.ru|vk\.com|vimeo\.com|lulustream|luluvdo|lulu\.st|lplaygo\.|yurn\.online|misterdonghua\.|streamruby\.|megaplay\.buzz|vidlink\.pro|cinemaos\.tech|vidcore\.(?:net|io)|play\.xpass\.top/i

const DOOD_CLONE_HOST_RE = /my3cloud\.com|playmogo\.com|dood|ds2play|d000d|dooodster|doply/i

const CINEHD_EMBED_HOST_RE = /vidcore\.(?:net|io)|cinemaos\.tech|vidlink\.pro|cinesrc\.st|play\.xpass\.top/i

export function isCineHdEmbedHost(rawUrl: string): boolean {
  return CINEHD_EMBED_HOST_RE.test(rawUrl)
}

/**
 * Returns true only when StreamOS can genuinely drive an iframe's playback controls
 * (injected Android WebView bridge, CineSrc's command postMessage API, or TV CineHD/YouTube).
 * Prevents passive third-party postMessage telemetry (e.g. ok.ru, rumble.com, filemoon.sx)
 * from showing a broken custom HUD or locking out native controls on desktop browsers.
 */
export function canDriveIframeCustomControls(opts: {
  rawUrl: string
  hasAndroidHubBridge: boolean
  telemetrySource?: IframeTelemetry['source']
  tvMode: boolean
}): boolean {
  const trimmed = (opts.rawUrl ?? '').trim()
  if (!trimmed) return false
  if (opts.telemetrySource === 'webview-bridge' || opts.hasAndroidHubBridge) return true
  if (/cinesrc\./i.test(trimmed)) return true
  if (opts.tvMode && (isCineHdEmbedHost(trimmed) || /youtube(?:-nocookie)?\.com\/embed\//i.test(trimmed))) {
    return true
  }
  return false
}

/**
 * Returns true for third-party iframe hosts (Dailymotion, Rumble, OK.ru, Lulustream/luplaylu,
 * AnimeGG, etc.) that should keep their default native controls visible & D-Pad-operable on TV
 * browsers without `AndroidHub` script injection (e.g. VIDAA).
 * On the Android TV APK (`hasAndroidHubBridge === true`), `iframe_bridge.js` is injected at
 * document_start into every cross-origin iframe, so StreamOS keeps its custom YouTube-style TV HUD.
 */
export function shouldUseNativeIframeControlsOnTv(rawUrl: string, hasAndroidHubBridge = false): boolean {
  if (hasAndroidHubBridge) return false
  const trimmed = (rawUrl ?? '').trim()
  if (!trimmed) return false
  if (isCineHdEmbedHost(trimmed)) return false
  if (/youtube(?:-nocookie)?\.com\/embed\//i.test(trimmed)) return false
  return true
}

/**
 * Latches an iframe resume timestamp per mountKey so live playback `timeupdate` re-renders
 * never mutate `&t=` on `<iframe src>` and reload the embed mid-playback.
 */
export function resolveLatchedIframeResumeSeconds(
  prev: { mountKey: string; seconds: number },
  nextMountKey: string,
  propResumeSeconds: number,
  carriedSeconds: number,
): { mountKey: string; seconds: number } {
  if (prev.mountKey === nextMountKey) {
    return prev
  }
  const base = Number.isFinite(propResumeSeconds) && propResumeSeconds > 0 ? Math.floor(propResumeSeconds) : 0
  const carried = Number.isFinite(carriedSeconds) && carriedSeconds > 0 ? Math.floor(carriedSeconds) : 0
  return {
    mountKey: nextMountKey,
    seconds: Math.max(base, carried),
  }
}

/**
 * Sandbox sandbox-compatible CineHD embeds (`vidcore.net`, `cinesrc.st`) and untrusted third-party
 * sports replay/highlight fallback embeds (omitting allow-popups so popover/new-tab ads are blocked).
 * Sandbox-detecting CineHD hosts (`vidlink.pro`, `cinemaos.tech`) as well as anime, donghua,
 * Lulustream, Dailymotion, Rumble, OK.ru, and YouTube embeds remain unsandboxed.
 */
export function shouldSandboxIframeEmbed(rawUrl: string, isSportsFallback: boolean, tvMode: boolean): boolean {
  if (SANDBOX_INCOMPATIBLE_HOST_RE.test(rawUrl)) return false
  if (CINEHD_EMBED_HOST_RE.test(rawUrl)) return true
  if (!isSportsFallback) return false
  if (tvMode && DOOD_CLONE_HOST_RE.test(rawUrl)) return false
  return true
}

export type MediaSourceKind = 'iframe' | 'hls' | 'direct_url' | 'video'

/**
 * Infers the correct player mode for each individual mirror URL (handles mixed lists containing
 * both embed iframes like Dailymotion/Rumble and extracted ad-free HLS/MP4 proxy streams).
 */
export function inferMediaSourceType(url: string, fallback: MediaSourceKind = 'iframe'): MediaSourceKind {
  const lower = url.trim().toLowerCase()
  if (!lower) return fallback
  if (lower.startsWith('/api/v1/sports/proxy')) {
    try {
      const innerUrl = (new URL(url, 'https://streamos.local').searchParams.get('url') ?? '').toLowerCase()
      if ((innerUrl.includes('.mp4') || innerUrl.includes('.webm')) && !innerUrl.includes('.m3u8')) {
        return 'direct_url'
      }
    } catch {
      // Fallback to hls
    }
    return 'hls'
  }
  if (/\.m3u8(?:$|\?)/.test(lower)) {
    return 'hls'
  }
  if (lower.startsWith('/api/v1/stream/proxy') || /\.(?:mp4|webm|m4v)(?:$|\?)/.test(lower)) {
    return 'direct_url'
  }
  if (/dailymotion\.com|rumble\.com|ok\.ru|vk\.com|vimeo\.com|youtube\.com|youtube-nocookie\.com/i.test(lower)) {
    return 'iframe'
  }
  return fallback
}

/**
 * Enhances known embed URLs so embedded videos autostart with sound when selected,
 * and hides native embed chrome on TV while enabling cross-origin postMessage APIs.
 */
export function enhanceIframeEmbedUrl(
  rawUrl: string,
  tvMode: boolean,
  resumeSeconds = 0,
  qualityParam = '',
  hasAndroidHubBridge = false,
): string {
  if (!rawUrl) return rawUrl
  try {
    const parsed = new URL(rawUrl)
    const host = parsed.hostname.toLowerCase()
    const keepNativeControls = tvMode && shouldUseNativeIframeControlsOnTv(rawUrl, hasAndroidHubBridge)
    if (host.includes('dailymotion.com')) {
      let target = parsed
      const legacyMatch = parsed.pathname.match(/^\/embed\/video\/([A-Za-z0-9]+)/i)
      if (legacyMatch) {
        target = new URL('https://geo.dailymotion.com/player/xhojl.html')
        parsed.searchParams.forEach((v, k) => {
          target.searchParams.set(k, v)
        })
        target.searchParams.set('video', legacyMatch[1])
      } else if (
        host === 'geo.dailymotion.com' &&
        parsed.pathname.toLowerCase() === '/player.html' &&
        parsed.searchParams.get('video')
      ) {
        target.pathname = '/player/xhojl.html'
      }
      target.searchParams.set('autoplay', '1')
      target.searchParams.set('mute', '0')
      target.searchParams.set('api', 'postMessage')
      target.searchParams.set('queue-enable', 'false')
      target.searchParams.set('sharing-enable', 'false')
      target.searchParams.set('ui-start-screen-info', 'false')
      if (tvMode && !keepNativeControls) {
        target.searchParams.set('controls', '0')
        if (!target.searchParams.has('ui-highlight')) {
          target.searchParams.set('ui-highlight', 'ffffff')
        }
      } else if (!target.searchParams.has('ui-highlight')) {
        target.searchParams.set('ui-highlight', 'ffffff')
      }
      return target.toString()
    }
    if (host.includes('ok.ru')) {
      parsed.searchParams.set('autoplay', '1')
      return parsed.toString()
    }
    if (host.includes('rumble.com')) {
      if (!parsed.searchParams.has('autoplay')) {
        parsed.searchParams.set('autoplay', '2')
      }
      return parsed.toString()
    }
    if (host.includes('vk.com') || host.includes('vkvideo.ru')) {
      parsed.searchParams.set('autoplay', '1')
      return parsed.toString()
    }
    if (host.includes('youtube.com') || host.includes('youtube-nocookie.com')) {
      if (parsed.pathname.includes('/embed/')) {
        parsed.searchParams.set('enablejsapi', '1')
        parsed.searchParams.set('autoplay', '1')
        parsed.searchParams.set('mute', '0')
        if (tvMode) {
          parsed.searchParams.set('controls', '0')
        }
        return parsed.toString()
      }
    }
    if (host.includes('player.vimeo.com')) {
      parsed.searchParams.set('api', '1')
      parsed.searchParams.set('autoplay', '1')
      parsed.searchParams.set('muted', '0')
      if (tvMode && !keepNativeControls) {
        parsed.searchParams.set('controls', '0')
      }
      return parsed.toString()
    }
    if (host.includes('vidlink.pro')) {
      parsed.searchParams.set('autoplay', 'true')
      if (!parsed.searchParams.has('primaryColor')) {
        parsed.searchParams.set('primaryColor', 'e50914')
      }
      return parsed.toString()
    }
    if (host.includes('cinesrc.')) {
      parsed.searchParams.set('autoplay', 'true')
      parsed.searchParams.set('controls', 'false')
      parsed.searchParams.set('autonext', 'false')
      parsed.searchParams.set('back', 'close')
      parsed.searchParams.set('color', '#e50914')
      const cleanQuality = qualityParam.trim().toLowerCase()
      if (cleanQuality && cleanQuality !== 'auto') {
        parsed.searchParams.set('quality', cleanQuality)
      }
      if (Number.isFinite(resumeSeconds) && resumeSeconds > 5) {
        parsed.searchParams.set('t', String(Math.floor(resumeSeconds)))
        parsed.searchParams.set('continueprompt', 'false')
      }
      return parsed.toString()
    }
    if (host.includes('cinemaos.tech')) {
      parsed.searchParams.set('autoplay', 'true')
      return parsed.toString()
    }
  } catch {
    // Preserve raw URL if invalid
  }
  return rawUrl
}

function asRecord(val: unknown): Record<string, unknown> | null {
  if (val && typeof val === 'object' && !Array.isArray(val)) {
    return val as Record<string, unknown>
  }
  if (typeof val === 'string' && val.startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(val)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>
      }
    } catch {
      return null
    }
  }
  return null
}

function asNum(val: unknown): number | undefined {
  if (typeof val === 'number' && Number.isFinite(val)) return val
  if (typeof val === 'string' && val.trim() !== '') {
    const n = Number(val)
    if (Number.isFinite(n)) return n
  }
  return undefined
}

/**
 * Parses verified real telemetry coming from either:
 * 1) YoutubeTVWeb's injected cross-origin subframe bridge (`__streamos_iframe_telemetry`), or
 * 2) Standard embed APIs (player.js, Vimeo, YouTube, Dailymotion) emitting real playback state.
 */
export function parseIframeMessage(rawData: unknown): ParsedIframeMessage | null {
  const data = asRecord(rawData)
  if (!data) return null

  if (data.__streamos_iframe_need_tap === true) {
    return { needTap: true }
  }

  if (typeof data.__streamos_iframe_key === 'string' && data.__streamos_iframe_key) {
    return { forwardedKey: data.__streamos_iframe_key }
  }

  const bridge = asRecord(data.__streamos_iframe_telemetry)
  if (bridge && bridge.ready === true) {
    const rawSubs = Array.isArray(bridge.subtitleTracks) ? bridge.subtitleTracks : undefined
    const subtitleTracks: IframeSubtitleTrack[] | undefined = rawSubs
      ? rawSubs
          .map((item, fallbackIdx): IframeSubtitleTrack | null => {
            const rec = asRecord(item)
            if (!rec) return null
            const idx = asNum(rec.index) ?? fallbackIdx
            const label = typeof rec.label === 'string' && rec.label.trim() ? rec.label.trim() : `Track ${idx + 1}`
            const language = typeof rec.language === 'string' ? rec.language.trim() : ''
            return {
              index: Math.max(0, Math.floor(idx)),
              label,
              language,
              active: Boolean(rec.active),
            }
          })
          .filter((t): t is IframeSubtitleTrack => t !== null)
      : undefined
    return {
      telemetry: {
        ready: true,
        paused: Boolean(bridge.paused),
        ended: Boolean(bridge.ended),
        currentTime: Math.max(0, asNum(bridge.currentTime) ?? 0),
        duration: Math.max(0, asNum(bridge.duration) ?? 0),
        bufferedEnd: Math.max(0, asNum(bridge.bufferedEnd) ?? 0),
        muted: Boolean(bridge.muted),
        volume: asNum(bridge.volume) ?? 1,
        ...(subtitleTracks !== undefined ? { subtitleTracks } : {}),
        reqId: typeof bridge.reqId === 'string' ? bridge.reqId : undefined,
        ts: asNum(bridge.ts) ?? Date.now(),
        source: 'webview-bridge',
      },
    }
  }

  // CineSrc official postMessage telemetry (https://cinesrc.st/docs)
  if (typeof data.type === 'string' && data.type.startsWith('cinesrc:')) {
    const evType = data.type.slice('cinesrc:'.length).toLowerCase()
    const curTime = asNum(data.currentTime)
    const durTime = asNum(data.duration)
    const patch: Partial<IframeTelemetry> = {
      ready: true,
      ts: Date.now(),
      source: 'embed-api',
    }
    if (curTime !== undefined) patch.currentTime = Math.max(0, curTime)
    if (durTime !== undefined && durTime > 0) patch.duration = durTime

    if (evType === 'ready') {
      return { telemetry: { ...patch, paused: false, ended: false } }
    }
    if (evType === 'play' || evType === 'playing') {
      return { telemetry: { ...patch, paused: false, ended: false } }
    }
    if (evType === 'pause') {
      return { telemetry: { ...patch, paused: true } }
    }
    if (evType === 'timeupdate' || evType === 'seeking' || evType === 'seeked' || evType === 'loadedmetadata') {
      if (evType === 'timeupdate' && patch.paused === undefined) {
        patch.paused = false
      }
      return { telemetry: patch }
    }
    if (evType === 'volumechange') {
      const vol = asNum(data.volume)
      const mutedFlag = typeof data.muted === 'boolean' ? data.muted : (vol !== undefined ? vol === 0 : undefined)
      if (vol !== undefined) patch.volume = vol
      if (mutedFlag !== undefined) patch.muted = mutedFlag
      return { telemetry: patch }
    }
    if (evType === 'ended') {
      return { telemetry: { ...patch, paused: true, ended: true } }
    }
    if (evType === 'response') {
      const respCmd = typeof data.command === 'string' ? data.command : ''
      if (respCmd === 'getCurrentTime') {
        const resNum = asNum(data.result)
        if (resNum !== undefined) return { telemetry: { ...patch, currentTime: Math.max(0, resNum) } }
      } else if (respCmd === 'getDuration') {
        const resNum = asNum(data.result)
        if (resNum !== undefined && resNum > 0) return { telemetry: { ...patch, duration: resNum } }
      } else if (respCmd === 'getPaused' && typeof data.result === 'boolean') {
        return { telemetry: { ...patch, paused: data.result } }
      } else if (respCmd === 'getMuted' && typeof data.result === 'boolean') {
        return { telemetry: { ...patch, muted: data.result } }
      }
      return null
    }
    if (evType === 'sourceused') {
      const srcId = typeof data.sourceId === 'string' ? data.sourceId.trim() : ''
      return {
        sourceUsedId: srcId || undefined,
        telemetry: { ...patch, ready: true },
      }
    }
    if (evType === 'error') {
      return {
        errorReason: typeof data.error === 'string' && data.error.trim() ? data.error.trim() : 'cinesrc_error',
      }
    }
    return null
  }

  // CineHD / VidFast (PLAYER_EVENT) standard telemetry envelope
  if (data.type === 'PLAYER_EVENT') {
    const payload = asRecord(data.data)
    if (!payload) return null
    const rawEv = typeof payload.event === 'string' ? payload.event.toLowerCase() : ''
    const curTime = asNum(payload.currentTime)
    const durTime = asNum(payload.duration)
    if (rawEv === 'ready' || rawEv === 'playerstatus') {
      const pausedFlag = typeof payload.paused === 'boolean' ? payload.paused : true
      const mutedFlag = typeof payload.muted === 'boolean' ? payload.muted : undefined
      return {
        telemetry: {
          ready: true,
          paused: pausedFlag,
          ...(mutedFlag !== undefined ? { muted: mutedFlag } : {}),
          ...(curTime !== undefined ? { currentTime: Math.max(0, curTime) } : {}),
          ...(durTime !== undefined && durTime > 0 ? { duration: durTime } : {}),
          ts: Date.now(),
          source: 'embed-api',
        },
      }
    }
    if (rawEv === 'error' && payload.fatal === true) {
      return {
        errorReason: typeof payload.code === 'string' && payload.code.trim() ? payload.code.trim() : 'embed_fatal_error',
      }
    }
    if (rawEv === 'play' || rawEv === 'playing') {
      return {
        telemetry: {
          ready: true,
          paused: false,
          ended: false,
          ...(curTime !== undefined ? { currentTime: Math.max(0, curTime) } : {}),
          ...(durTime !== undefined && durTime > 0 ? { duration: durTime } : {}),
          ts: Date.now(),
          source: 'embed-api',
        },
      }
    }
    if (rawEv === 'pause') {
      return {
        telemetry: {
          ready: true,
          paused: true,
          ...(curTime !== undefined ? { currentTime: Math.max(0, curTime) } : {}),
          ...(durTime !== undefined && durTime > 0 ? { duration: durTime } : {}),
          ts: Date.now(),
          source: 'embed-api',
        },
      }
    }
    if (rawEv === 'ended' || rawEv === 'end') {
      return {
        telemetry: {
          ready: true,
          paused: true,
          ended: true,
          ...(curTime !== undefined ? { currentTime: Math.max(0, curTime) } : {}),
          ...(durTime !== undefined && durTime > 0 ? { duration: durTime } : {}),
          ts: Date.now(),
          source: 'embed-api',
        },
      }
    }
    if (rawEv === 'timeupdate' || rawEv === 'seeked') {
      return {
        telemetry: {
          ready: true,
          ...(curTime !== undefined ? { currentTime: Math.max(0, curTime) } : {}),
          ...(durTime !== undefined && durTime > 0 ? { duration: durTime } : {}),
          ts: Date.now(),
          source: 'embed-api',
        },
      }
    }
    return null
  }

  // Standard player.js / Vimeo / YouTube / Dailymotion postMessage telemetry
  const evName = typeof data.event === 'string' ? data.event.toLowerCase() : ''
  if (!evName) return null

  const valueObj = asRecord(data.value) ?? asRecord(data.data) ?? asRecord(data.info) ?? data
  const cur = asNum(valueObj.seconds) ?? asNum(valueObj.currentTime) ?? asNum(valueObj.time)
  const dur = asNum(valueObj.duration)

  if (evName === 'timeupdate' || evName === 'playprogress' || evName === 'infodelivery') {
    if (cur === undefined && dur === undefined) return null
    const patch: Partial<IframeTelemetry> = {
      ready: true,
      ts: Date.now(),
      source: 'embed-api',
    }
    if (cur !== undefined) patch.currentTime = Math.max(0, cur)
    if (dur !== undefined && dur > 0) patch.duration = dur
    const ps = asNum(valueObj.playerState)
    if (ps === 1) {
      patch.paused = false
      patch.ended = false
    } else if (ps === 2) {
      patch.paused = true
    } else if (ps === 0) {
      patch.paused = true
      patch.ended = true
    }
    return { telemetry: patch }
  }

  if (evName === 'play' || evName === 'playing' || evName === 'video_start') {
    return {
      telemetry: {
        ready: true,
        paused: false,
        ended: false,
        ...(cur !== undefined ? { currentTime: Math.max(0, cur) } : {}),
        ...(dur !== undefined && dur > 0 ? { duration: dur } : {}),
        ts: Date.now(),
        source: 'embed-api',
      },
    }
  }

  if (evName === 'pause') {
    return {
      telemetry: {
        ready: true,
        paused: true,
        ...(cur !== undefined ? { currentTime: Math.max(0, cur) } : {}),
        ...(dur !== undefined && dur > 0 ? { duration: dur } : {}),
        ts: Date.now(),
        source: 'embed-api',
      },
    }
  }

  if (evName === 'ended' || evName === 'end' || evName === 'finish' || evName === 'video_end') {
    return {
      telemetry: {
        ready: true,
        paused: true,
        ended: true,
        ...(cur !== undefined ? { currentTime: Math.max(0, cur) } : {}),
        ...(dur !== undefined && dur > 0 ? { duration: dur } : {}),
        ts: Date.now(),
        source: 'embed-api',
      },
    }
  }

  if (evName === 'playback_ready' || evName === 'apiready') {
    return {
      telemetry: {
        ready: true,
        ...(dur !== undefined && dur > 0 ? { duration: dur } : {}),
        ts: Date.now(),
        source: 'embed-api',
      },
    }
  }

  if (evName === 'volumechange' || evName === 'volume_changed') {
    const vol = asNum(valueObj.volume)
    const mutedFlag = typeof valueObj.muted === 'boolean' ? valueObj.muted : (vol !== undefined ? vol === 0 : undefined)
    if (vol === undefined && mutedFlag === undefined) return null
    return {
      telemetry: {
        ready: true,
        ...(mutedFlag !== undefined ? { muted: mutedFlag } : {}),
        ...(vol !== undefined ? { volume: vol } : {}),
        ts: Date.now(),
        source: 'embed-api',
      },
    }
  }

  if (evName === 'durationchange' && dur !== undefined && dur > 0) {
    return {
      telemetry: {
        ready: true,
        duration: dur,
        ts: Date.now(),
        source: 'embed-api',
      },
    }
  }

  return null
}

/**
 * Builds postMessage command envelopes:
 * 1) Primary StreamOS subframe bridge command (`__streamos_iframe_cmd`) for YoutubeTVWeb
 * 2) Optional Dailymotion / player.js / YouTube embed fallback commands when running outside the WebView bridge.
 */
export function buildIframeCommandMessages(
  cmd: IframeCommandType,
  value: number | undefined,
  hideNativeUi: boolean,
  currentTime: number,
  includeEmbedApiFallbacks: boolean,
  targetUrl = '',
  currentState?: { paused?: boolean; muted?: boolean },
  preferWebviewBridgeOnly = false,
): unknown[] {
  const reqId = `${cmd}_${Date.now()}`
  const out: unknown[] = [
    {
      __streamos_iframe_cmd: {
        cmd,
        value,
        hideNativeUi,
        reqId,
        hop: 0,
      },
    },
  ]

  const isCineSrc = /cinesrc\./i.test(targetUrl)
  if (isCineSrc) {
    if (preferWebviewBridgeOnly) {
      return out
    }
    if (cmd === 'play') {
      out.push({ type: 'cinesrc:command', command: 'play', args: [] })
    } else if (cmd === 'pause') {
      out.push({ type: 'cinesrc:command', command: 'pause', args: [] })
    } else if (cmd === 'toggle') {
      out.push({
        type: 'cinesrc:command',
        command: currentState?.paused ? 'play' : 'pause',
        args: [],
      })
    } else if (cmd === 'muteToggle') {
      out.push({
        type: 'cinesrc:command',
        command: 'setMuted',
        args: [!(currentState?.muted ?? false)],
      })
    } else if (cmd === 'unmute') {
      out.push({ type: 'cinesrc:command', command: 'setMuted', args: [false] })
      out.push({ type: 'cinesrc:command', command: 'setVolume', args: [1] })
    } else if (cmd === 'seekTo' && typeof value === 'number') {
      out.push({ type: 'cinesrc:command', command: 'seek', args: [Math.max(0, value)] })
    } else if (cmd === 'seekRelative' && typeof value === 'number') {
      out.push({ type: 'cinesrc:command', command: 'seek', args: [Math.max(0, currentTime + value)] })
    } else if (cmd === 'setSubtitleTrack' && typeof value === 'number') {
      out.push({
        type: 'cinesrc:command',
        command: value < 0 ? 'disableSubtitles' : 'setSubtitleTrack',
        args: value < 0 ? [] : [value],
      })
    } else if (cmd === 'ping') {
      out.push({ type: 'cinesrc:command', command: 'getCurrentTime', args: [] })
      out.push({ type: 'cinesrc:command', command: 'getDuration', args: [] })
      out.push({ type: 'cinesrc:command', command: 'getPaused', args: [] })
      out.push({ type: 'cinesrc:command', command: 'getMuted', args: [] })
    }
    return out
  }

  if (!includeEmbedApiFallbacks || cmd === 'ping') {
    return out
  }

  if (cmd === 'play') {
    out.push({ command: 'play', parameters: [] })
    out.push({ command: 'volume', parameters: [1] })
    out.push({ context: 'player.js', version: '0.0.12', method: 'play' })
    out.push(JSON.stringify({ event: 'command', func: 'playVideo', args: [] }))
    out.push(JSON.stringify({ event: 'command', func: 'unMute', args: [] }))
  } else if (cmd === 'pause') {
    out.push({ command: 'pause', parameters: [] })
    out.push({ context: 'player.js', version: '0.0.12', method: 'pause' })
    out.push(JSON.stringify({ event: 'command', func: 'pauseVideo', args: [] }))
  } else if (cmd === 'toggle') {
    out.push({ command: 'togglePlay', parameters: [] })
  } else if (cmd === 'unmute') {
    out.push({ command: 'volume', parameters: [1] })
    out.push(JSON.stringify({ event: 'command', func: 'unMute', args: [] }))
  } else if (cmd === 'seekTo' && typeof value === 'number') {
    const t = Math.max(0, value)
    out.push({ command: 'seek', parameters: [t] })
    out.push({ context: 'player.js', version: '0.0.12', method: 'setCurrentTime', value: t })
    out.push(JSON.stringify({ event: 'command', func: 'seekTo', args: [t, true] }))
  } else if (cmd === 'seekRelative' && typeof value === 'number') {
    const t = Math.max(0, currentTime + value)
    out.push({ command: 'seek', parameters: [t] })
    out.push({ context: 'player.js', version: '0.0.12', method: 'setCurrentTime', value: t })
    out.push(JSON.stringify({ event: 'command', func: 'seekTo', args: [t, true] }))
  } else if (cmd === 'setSubtitleTrack' && typeof value === 'number') {
    if (value < 0) {
      out.push({ command: 'subtitles', parameters: [''] })
      out.push(JSON.stringify({ event: 'command', func: 'unloadModule', args: ['captions'] }))
    } else {
      out.push({ command: 'subtitles', parameters: [String(value)] })
      out.push(JSON.stringify({ event: 'command', func: 'loadModule', args: ['captions'] }))
    }
  }
  return out
}

export function formatMediaClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0:00'
  const total = Math.floor(seconds)
  const hrs = Math.floor(total / 3600)
  const mins = Math.floor((total % 3600) / 60)
  const secs = total % 60
  const pad2 = (n: number) => (n < 10 ? `0${n}` : `${n}`)
  return hrs > 0 ? `${hrs}:${pad2(mins)}:${pad2(secs)}` : `${mins}:${pad2(secs)}`
}
