// Older databases still reference the small placeholders bundled with the first seed.
const seedArt = new Map<string, [string, string]>([
  ['/static/assets/hero_berserk_clean.jpg', ['/static/assets/posters/berserk.jpg', '/static/assets/posters/berserk_banner.jpg']],
  ['/static/assets/poster_solo.jpg', ['/static/assets/posters/solo_leveling.jpg', '/static/assets/posters/solo_leveling_banner.jpg']],
  ['/static/assets/poster_ds.jpg', ['/static/assets/posters/demon_slayer.jpg', '/static/assets/posters/demon_slayer_banner.jpg']],
  ['/static/assets/series_frieren.jpg', ['/static/assets/posters/frieren.jpg', '/static/assets/posters/frieren_banner.jpg']],
  ['/static/assets/poster_jjk.jpg', ['/static/assets/posters/jjk.jpg', '/static/assets/posters/jjk.jpg']],
  ['/static/assets/poster_vinland.jpg', ['/static/assets/posters/vinland.jpg', '/static/assets/posters/vinland_banner.jpg']],
  ['/static/assets/poster_soulland.jpg', ['/static/assets/posters/soul_land.jpg', '/static/assets/posters/soul_land.jpg']],
  ['/static/assets/poster_renegade.jpg', ['/static/assets/posters/renegade.jpg', '/static/assets/banners/renegade-immortal.jpg']],
  ['/static/assets/series_shogun.jpg', ['/static/assets/posters/shogun.jpg', '/static/assets/posters/shogun.jpg']],
  ['/static/assets/series_severance.jpg', ['/static/assets/posters/severance.jpg', '/static/assets/posters/severance.jpg']],
  ['/static/assets/series_arcane.jpg', ['/static/assets/posters/arcane.jpg', '/static/assets/posters/arcane.jpg']],
  ['/static/assets/ser_tlou.jpg', ['/static/assets/posters/tlou.jpg', '/static/assets/posters/tlou.jpg']],
  ['/static/assets/ser_fallout.jpg', ['/static/assets/posters/fallout.jpg', '/static/assets/posters/fallout.jpg']],
  ['/static/assets/fav_dune.jpg', ['/static/assets/posters/dune.jpg', '/static/assets/posters/dune.jpg']],
  ['/static/assets/mov_oppenheimer.jpg', ['/static/assets/posters/oppenheimer.jpg', '/static/assets/posters/oppenheimer.jpg']],
  ['/static/assets/mov_spiderman.jpg', ['/static/assets/posters/spiderman.jpg', '/static/assets/posters/spiderman.jpg']],
  ['/static/assets/mov_spirited.jpg', ['/static/assets/posters/spirited.jpg', '/static/assets/banners/spirited-away.jpg']],
  ['/static/assets/mov_bladerunner.jpg', ['/static/assets/posters/bladerunner.jpg', '/static/assets/posters/bladerunner.jpg']],
  ['/static/assets/poster_suzume.jpg', ['/static/assets/posters/suzume.jpg', '/static/assets/banners/suzume.jpg']],
])

const FETCHTV_HOST_RE = /(?:^|\.)fetchtv\.com\.au$/i

/**
 * Normalizes image URLs for HTTPS pages so insecure http:// logos/icons/posters
 * and flaky EPG image hosts (e.g. fetchtv.com.au) never trigger Mixed Content
 * warnings or 404 console errors.
 */
export function sanitizeImageUrl(rawUrl?: string | null): string {
  const trimmed = (rawUrl ?? '').trim()
  if (!trimmed) return ''
  const local = seedArt.get(trimmed)
  if (local) return local[0]
  if (trimmed.startsWith('/') || trimmed.startsWith('data:') || trimmed.startsWith('blob:')) {
    return trimmed
  }
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return trimmed
  }
  if (parsed.protocol === 'http:') {
    return `/api/v1/image/proxy?url=${encodeURIComponent(trimmed)}`
  }
  if (parsed.protocol === 'https:' && FETCHTV_HOST_RE.test(parsed.hostname)) {
    return `/api/v1/image/proxy?url=${encodeURIComponent(trimmed)}`
  }
  return trimmed
}

/**
 * Hides decorative/EPG/channel images cleanly if the proxy returned the 1x1
 * transparent fallback PNG or if loading failed.
 */
export function hideIfFallbackImage(img: HTMLImageElement): void {
  if (img.naturalWidth <= 1 && img.naturalHeight <= 1) {
    img.style.display = 'none'
  }
}

/** Only request larger renditions for the full-size stage. */
export function stageImageUrl(raw?: string | null): string {
  const local = seedArt.get(raw?.trim() ?? '')
  if (local) return local[1]
  return sanitizeImageUrl(raw).replace(
    /^(https:\/\/image\.tmdb\.org\/t\/p\/)w(?:92|154|185|300|342|500|780)\/(?=[^?#]+$)/,
    '$1w1280/',
  )
}
