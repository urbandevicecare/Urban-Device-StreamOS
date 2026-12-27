export interface NativePlayerAudioTrack {
  index: number
  label: string
  language: string
  channels: number
  selected: boolean
}

export interface NativePlayerSubtitleTrack {
  index: number
  label: string
  language: string
  selected: boolean
}

export interface NativePlayerState {
  currentTime: number
  duration: number
  buffered: number
  isPlaying: boolean
  paused: boolean
  ended?: boolean
  ready?: boolean
  isLive?: boolean
  muted?: boolean
  volume?: number
  audioTracks?: NativePlayerAudioTrack[]
  subtitleTracks?: NativePlayerSubtitleTrack[]
  videoWidth?: number
  videoHeight?: number
  error?: string | null
}

const DIRECT_STREAM_EXT_RE = /\.(?:m3u8|mpd|mp4|m4v|ts|mov|mkv|webm)(?:[?#]|$)/i
const DIRECT_PROXY_PATH_RE = /^\/api\/v1\/(?:user\/viu\/play|user\/iptv\/|sports\/proxy|abr\/)/i

export function isNativeExoPlayerAvailable(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.AndroidHub?.playNativeStream === 'function' &&
    typeof window.AndroidHub?.controlNativeStream === 'function' &&
    typeof window.AndroidHub?.stopNativeStream === 'function'
  )
}

export function canUseNativeExoPlayer(url: string | undefined, sourceType?: string): boolean {
  if (!isNativeExoPlayerAvailable()) return false
  if (!url) return false
  const trimmed = url.trim()
  if (!trimmed) return false
  if (sourceType === 'iframe') return false
  if (sourceType === 'hls' || sourceType === 'direct_url' || sourceType === 'video') {
    return true
  }
  if (DIRECT_STREAM_EXT_RE.test(trimmed)) return true
  if (DIRECT_PROXY_PATH_RE.test(trimmed)) return true
  try {
    const parsed = new URL(trimmed, 'https://streamos.local')
    return DIRECT_PROXY_PATH_RE.test(parsed.pathname) || DIRECT_STREAM_EXT_RE.test(parsed.pathname)
  } catch {
    return false
  }
}

export function resolveAbsoluteNativeStreamUrl(url: string, origin: string): string {
  const trimmed = url.trim()
  if (!trimmed) return ''
  if (/^https?:\/\//i.test(trimmed)) return trimmed
  if (trimmed.startsWith('//')) {
    const scheme = origin.startsWith('http://') ? 'http:' : 'https:'
    return `${scheme}${trimmed}`
  }
  const cleanOrigin = origin.replace(/\/+$/, '')
  if (trimmed.startsWith('/')) {
    return `${cleanOrigin}${trimmed}`
  }
  return `${cleanOrigin}/${trimmed}`
}
