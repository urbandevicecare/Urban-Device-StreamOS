let activeGeneration = 0
const activeStopCallbacks = new Set<() => void>()

export interface StoppableHlsLike {
  stopLoad?: () => void
  detachMedia?: () => void
  destroy?: () => void
}

export interface StoppableMediaElementLike {
  muted: boolean
  pause: () => void
  srcObject?: unknown
  removeAttribute: (name: string) => void
  load: () => void
}

export interface StoppableIframeLike {
  src?: string
}

export function getPlaybackGeneration(): number {
  return activeGeneration
}

export function registerActivePlayback(stopFn: () => void): () => void {
  activeStopCallbacks.add(stopFn)
  let unregistered = false
  return () => {
    if (unregistered) return
    unregistered = true
    activeStopCallbacks.delete(stopFn)
  }
}

export function stopAllActivePlayback(): void {
  activeGeneration += 1
  if (activeStopCallbacks.size === 0) return
  const snapshot = Array.from(activeStopCallbacks)
  activeStopCallbacks.clear()
  for (const stopFn of snapshot) {
    try {
      stopFn()
    } catch {
      // Ignore cleanup failures from already-disposed media instances
    }
  }
}

export function isSafeToStartMedia(opts: {
  cancelled: boolean
  isConnected: boolean
  generation: number
}): boolean {
  return !opts.cancelled && opts.isConnected && opts.generation === activeGeneration
}

export function teardownHlsInstance(hls: StoppableHlsLike | null | undefined): void {
  if (!hls) return
  try {
    hls.stopLoad?.()
  } catch {
    // ignore
  }
  try {
    hls.detachMedia?.()
  } catch {
    // ignore
  }
  try {
    hls.destroy?.()
  } catch {
    // ignore
  }
}

export function teardownMediaElement(video: StoppableMediaElementLike | null | undefined): void {
  if (!video) return
  try {
    video.muted = true
    video.pause()
  } catch {
    // ignore
  }
  try {
    if ('srcObject' in video) {
      video.srcObject = null
    }
  } catch {
    // ignore
  }
  try {
    video.removeAttribute('src')
    video.load()
  } catch {
    // ignore
  }
}

export function teardownIframeElement(iframe: StoppableIframeLike | null | undefined): void {
  if (!iframe) return
  try {
    iframe.src = 'about:blank'
  } catch {
    // ignore
  }
}
