export interface ExternalSubtitleTrack {
  id: string
  label: string
  language: string
  url: string
  source?: string
}

export interface UnifiedSubtitleTrack {
  id: string
  kind: 'embedded' | 'external'
  embeddedIndex?: number
  url?: string
  label: string
  language: string
  source?: string
  selected: boolean
}

export interface VttCue {
  start: number
  end: number
  text: string
}

const VTT_TIME_RE = /(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{3})/

function parseVttTimestamp(raw: string): number {
  const m = VTT_TIME_RE.exec(raw.trim())
  if (!m) return NaN
  const hrs = m[1] ? Number.parseInt(m[1], 10) : 0
  const mins = Number.parseInt(m[2], 10)
  const secs = Number.parseInt(m[3], 10)
  const ms = Number.parseInt(m[4], 10)
  if (!Number.isFinite(hrs) || !Number.isFinite(mins) || !Number.isFinite(secs) || !Number.isFinite(ms)) {
    return NaN
  }
  return hrs * 3600 + mins * 60 + secs + ms / 1000
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
}

function sanitizeCueText(raw: string): string {
  const noAssTags = raw.replace(/\{\\[^}]*\}/g, '')
  const noHtmlTags = noAssTags.replace(/<[^>]+>/g, '')
  return decodeHtmlEntities(noHtmlTags)
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n')
}

export function parseWebVTT(raw: string): VttCue[] {
  if (!raw || typeof raw !== 'string') return []
  const cleaned = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim()
  if (!cleaned) return []
  const blocks = cleaned.split(/\n{2,}/)
  const cues: VttCue[] = []
  for (const block of blocks) {
    const lines = block.split('\n')
    let arrowIdx = -1
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].includes('-->')) {
        arrowIdx = i
        break
      }
    }
    if (arrowIdx < 0) continue
    const timeParts = lines[arrowIdx].split('-->')
    if (timeParts.length < 2) continue
    const start = parseVttTimestamp(timeParts[0])
    const endPart = timeParts[1].trim().split(/\s+/)[0] ?? ''
    const end = parseVttTimestamp(endPart)
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue
    const text = sanitizeCueText(lines.slice(arrowIdx + 1).join('\n'))
    if (!text) continue
    cues.push({ start, end, text })
  }
  cues.sort((a, b) => a.start - b.start)
  return cues
}

export function findActiveVttCues(cues: readonly VttCue[], currentTimeSec: number): string[] {
  if (cues.length === 0 || !Number.isFinite(currentTimeSec)) return []
  const out: string[] = []
  for (let i = 0; i < cues.length; i++) {
    const c = cues[i]
    if (c.start > currentTimeSec) break
    if (currentTimeSec >= c.start && currentTimeSec <= c.end) {
      out.push(c.text)
    }
  }
  return out
}

function isEnglishTrack(track: { language?: string; label: string }): boolean {
  const lang = (track.language ?? '').trim().toLowerCase()
  const label = track.label.trim().toLowerCase()
  return lang === 'en' || lang === 'eng' || lang.startsWith('en-') || label.startsWith('english')
}

export function mergeSubtitleTracks(
  embedded: ReadonlyArray<{ index: number; label: string; language?: string; selected: boolean }>,
  external: readonly ExternalSubtitleTrack[],
  activeExternalId: string | null,
): UnifiedSubtitleTrack[] {
  const out: UnifiedSubtitleTrack[] = []
  const seenKeys = new Set<string>()

  const buildDedupeKey = (lang: string, label: string): string => {
    const isCc = /\b(?:cc|sdh)\b/i.test(label)
    const baseLang = (lang || label).trim().toLowerCase().slice(0, 3)
    return `${baseLang}:${isCc ? 'cc' : 'std'}`
  }

  for (const em of embedded) {
    const id = `emb:${em.index}`
    const lang = (em.language ?? '').trim().toLowerCase()
    const key = buildDedupeKey(lang, em.label)
    seenKeys.add(key)
    out.push({
      id,
      kind: 'embedded',
      embeddedIndex: em.index,
      label: em.label,
      language: lang,
      source: 'stream',
      selected: !activeExternalId && Boolean(em.selected),
    })
  }

  for (const ex of external) {
    if (!ex?.url) continue
    const lang = (ex.language ?? '').trim().toLowerCase()
    const key = buildDedupeKey(lang, ex.label)
    if (seenKeys.has(key) && activeExternalId !== ex.id) continue
    seenKeys.add(key)
    out.push({
      id: ex.id,
      kind: 'external',
      url: ex.url,
      label: ex.label,
      language: lang,
      source: ex.source,
      selected: activeExternalId === ex.id,
    })
  }

  out.sort((a, b) => {
    const ea = isEnglishTrack(a) ? 0 : 1
    const eb = isEnglishTrack(b) ? 0 : 1
    if (ea !== eb) return ea - eb
    const srcRank = (t: UnifiedSubtitleTrack) => (t.source === 'viu' ? 0 : t.kind === 'embedded' ? 1 : 2)
    return srcRank(a) - srcRank(b)
  })
  return out
}
