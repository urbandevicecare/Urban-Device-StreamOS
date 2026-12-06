export interface IframeTelemetry {
  ready: boolean
  paused: boolean
  ended: boolean
  currentTime: number
  duration: number
  bufferedEnd: number
  muted: boolean
  volume: number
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
  | 'ping'

export interface ParsedIframeMessage {
  telemetry?: Partial<IframeTelemetry>
  needTap?: boolean
}

/**
 * Enhances known embed URLs for TV mode (e.g. autoplay + JS API enabled)
 * while leaving laptop/desktop URLs untouched so native player controls behave naturally.
 */
export function enhanceIframeEmbedUrl(rawUrl: string, tvMode: boolean): string {
  if (!rawUrl || !tvMode) return rawUrl
  try {
    const parsed = new URL(rawUrl)
    const host = parsed.hostname.toLowerCase()
    if (host.includes('dailymotion.com')) {
      if (!parsed.searchParams.has('autoplay')) {
        parsed.searchParams.set('autoplay', '1')
      }
      if (!parsed.searchParams.has('ui-highlight')) {
        parsed.searchParams.set('ui-highlight', 'ffffff')
      }
      return parsed.toString()
    }
    if (host.includes('youtube.com') || host.includes('youtube-nocookie.com')) {
      if (parsed.pathname.includes('/embed/')) {
        parsed.searchParams.set('enablejsapi', '1')
        parsed.searchParams.set('autoplay', '1')
        return parsed.toString()
      }
    }
    if (host.includes('player.vimeo.com')) {
      parsed.searchParams.set('api', '1')
      parsed.searchParams.set('autoplay', '1')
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

  const bridge = asRecord(data.__streamos_iframe_telemetry)
  if (bridge && bridge.ready === true) {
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
        reqId: typeof bridge.reqId === 'string' ? bridge.reqId : undefined,
        ts: asNum(bridge.ts) ?? Date.now(),
        source: 'webview-bridge',
      },
    }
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

  if (evName === 'play' || evName === 'playing') {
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

  if (evName === 'ended' || evName === 'finish' || evName === 'video_end') {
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
 * 2) Optional standard player.js / YouTube embed fallback commands when running in external TV browsers.
 */
export function buildIframeCommandMessages(
  cmd: IframeCommandType,
  value: number | undefined,
  hideNativeUi: boolean,
  currentTime: number,
  includeEmbedApiFallbacks: boolean,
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

  if (!includeEmbedApiFallbacks || cmd === 'ping') {
    return out
  }

  if (cmd === 'play' || cmd === 'pause') {
    out.push({ context: 'player.js', version: '0.0.12', method: cmd })
    out.push(JSON.stringify({ event: 'command', func: cmd === 'play' ? 'playVideo' : 'pauseVideo', args: [] }))
  } else if (cmd === 'seekTo' && typeof value === 'number') {
    const t = Math.max(0, value)
    out.push({ context: 'player.js', version: '0.0.12', method: 'setCurrentTime', value: t })
    out.push(JSON.stringify({ event: 'command', func: 'seekTo', args: [t, true] }))
  } else if (cmd === 'seekRelative' && typeof value === 'number') {
    const t = Math.max(0, currentTime + value)
    out.push({ context: 'player.js', version: '0.0.12', method: 'setCurrentTime', value: t })
    out.push(JSON.stringify({ event: 'command', func: 'seekTo', args: [t, true] }))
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
