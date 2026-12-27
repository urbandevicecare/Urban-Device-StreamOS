/**
 * Resolves the current Vite client bundle hash for cache-busting and web-app update checks.
 */
export function resolveWebBuildId(): string {
  const meta = import.meta as unknown as {
    env?: { PROD?: boolean }
    glob?: (pattern: string, options: { eager: boolean }) => Record<string, { default?: Record<string, { file?: string }> }>
  }
  if (!meta.env?.PROD || typeof meta.glob !== 'function') return 'dev'
  try {
    const manifests = meta.glob('/dist/.vite/manifest.json', { eager: true })
    for (const mod of Object.values(manifests)) {
      const clientFile = mod?.default?.['app/client.ts']?.file
      const m = clientFile?.match(/client-([a-zA-Z0-9_-]+)\.js/)
      if (m?.[1]) return m[1]
    }
  } catch {
    // fallback to dev id
  }
  return 'dev'
}

export function resolveBuildCssHref(buildId: string = resolveWebBuildId()): string {
  return buildId !== 'dev' ? `/static/styles.css?v=${buildId}` : '/static/styles.css'
}
