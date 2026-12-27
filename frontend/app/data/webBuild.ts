/**
 * Resolves the current Vite client bundle hash for cache-busting and web-app update checks.
 * Uses direct `import.meta.env.PROD` and `import.meta.glob(...)` syntax so Vite statically
 * inlines the manifest hash into the Cloudflare Worker SSR bundle.
 */
export function resolveWebBuildId(): string {
  if (!import.meta.env.PROD) return 'dev'
  try {
    const manifests = import.meta.glob('/dist/.vite/manifest.json', { eager: true }) as Record<
      string,
      { default?: Record<string, { file?: string }> }
    >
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
