import { useEffect, useRef, useState } from 'hono/jsx'

interface ServerControlMenuProps {
  mirrors: string[]
  mirrorLabels?: string[]
  activeIdx: number
  serverLocked: boolean
  isLive?: boolean
  abrActive?: boolean
  abrLoading?: boolean
  onEnableABR?: () => void
  onSelectMirror: (idx: number) => void
  onToggleLock: () => void
  onReloadCurrent?: () => void
}

export default function ServerControlMenu({
  mirrors,
  mirrorLabels,
  activeIdx,
  serverLocked,
  isLive = false,
  abrActive = false,
  abrLoading = false,
  onEnableABR,
  onSelectMirror,
  onToggleLock,
  onReloadCurrent,
}: ServerControlMenuProps) {
  const [open, setOpen] = useState(false)
  const [alignLeft, setAlignLeft] = useState(false)
  const rootRef = useRef<HTMLDivElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)

  const togglePopover = () => {
    setOpen((prev) => {
      const next = !prev
      if (next && rootRef.current && typeof window !== 'undefined') {
        const rect = rootRef.current.getBoundingClientRect()
        setAlignLeft(rect.left < 240)
        window.requestAnimationFrame(() => {
          const item = rootRef.current?.querySelector<HTMLElement>(
            '.cinema-server-item.active, .cinema-server-item, .cinema-server-lock-btn',
          )
          item?.focus({ preventScroll: true })
        })
      }
      return next
    })
  }

  useEffect(() => {
    if (!open || typeof document === 'undefined') return
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false)
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setOpen(false)
        window.requestAnimationFrame(() => triggerRef.current?.focus({ preventScroll: true }))
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open])

  if (mirrors.length <= 1 && !isLive && !onReloadCurrent) {
    return null
  }

  const activeShortLabel = mirrors.length > 1 ? `S${activeIdx + 1}` : 'Live'

  return (
    <div ref={rootRef} class="cinema-server-wrap">
      <button
        ref={triggerRef}
        type="button"
        class={`btn-secondary compact-btn cinema-server-trigger${serverLocked ? ' is-locked' : ''}${open ? ' is-open' : ''}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Server ${activeIdx + 1}${serverLocked ? ' (Locked)' : ' (Auto-switch on buffer)'}`}
        title={
          serverLocked
            ? `Locked on ${mirrors.length > 1 ? `Server ${activeIdx + 1}` : 'current feed'} — click to change or unlock`
            : `Source: ${mirrors.length > 1 ? `Server ${activeIdx + 1}` : 'Live'} (Auto-switch on) — click to change or lock`
        }
        onClick={togglePopover}
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
          <rect x="2" y="3" width="20" height="7" rx="2" />
          <rect x="2" y="14" width="20" height="7" rx="2" />
          <circle cx="6.5" cy="6.5" r="1" fill="currentColor" stroke="none" />
          <circle cx="6.5" cy="17.5" r="1" fill="currentColor" stroke="none" />
        </svg>
        <span>{activeShortLabel}</span>
        {serverLocked && (
          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true">
            <rect x="5" y="11" width="14" height="10" rx="2" />
            <path d="M8 11V7a4 4 0 0 1 8 0v4" />
          </svg>
        )}
      </button>

      {open && (
        <div
          class={`cinema-server-popover${alignLeft ? ' is-align-left' : ''}`}
          role="menu"
          aria-label="Playback server and buffering controls"
        >
          <div class="cinema-server-popover-hdr">
            <span>{mirrors.length > 1 ? `Servers (${mirrors.length})` : 'Stream Source'}</span>
            <span class={`cinema-server-mode-tag${serverLocked ? ' is-locked' : ''}`}>
              {serverLocked ? 'Pinned' : 'Auto-switch'}
            </span>
          </div>

          {mirrors.length > 1 && (
            <div class="cinema-server-list">
              {mirrors.map((_, idx) => {
                const isActive = idx === activeIdx
                const customLabel = mirrorLabels?.[idx]?.trim()
                const display =
                  customLabel && !/^mirror\s*\d+$/i.test(customLabel) && !/^server\s*\d+$/i.test(customLabel)
                    ? `Server ${idx + 1} · ${customLabel}`
                    : `Server ${idx + 1}`
                return (
                  <button
                    key={idx}
                    type="button"
                    role="menuitemradio"
                    aria-checked={isActive}
                    class={`cinema-server-item${isActive ? ' active' : ''}`}
                    onClick={() => {
                      onSelectMirror(idx)
                      setOpen(false)
                    }}
                  >
                    <span class="cinema-server-dot" aria-hidden="true" />
                    <span class="cinema-server-item-label">{display}</span>
                    {isActive && <span class="cinema-server-check">✓</span>}
                  </button>
                )
              })}
            </div>
          )}

          <div class="cinema-server-actions">
            <button
              type="button"
              class={`cinema-server-lock-btn${serverLocked ? ' active' : ''}`}
              onClick={() => onToggleLock()}
            >
              <span>{serverLocked ? '🔒 Stay on this server' : '🔄 Auto-switch if stalled'}</span>
              <span class="cinema-server-lock-sub">
                {serverLocked ? 'Tap to re-enable auto-switch' : 'Tap to stick even when buffering'}
              </span>
            </button>

            {onReloadCurrent && (
              <button
                type="button"
                class="cinema-server-reload-btn"
                onClick={() => {
                  onReloadCurrent()
                  setOpen(false)
                }}
              >
                ↻ Reload current feed
              </button>
            )}

            {onEnableABR && (
              <button
                type="button"
                class={`cinema-server-reload-btn${abrActive ? ' active' : ''}`}
                disabled={abrLoading || abrActive}
                onClick={() => {
                  onEnableABR()
                  setOpen(false)
                }}
              >
                {abrActive ? '✓ ABR Adaptive Quality Active' : abrLoading ? '⏳ Starting ABR Transcoder…' : '⚡ ABR Auto Quality (360p–1080p)'}
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
