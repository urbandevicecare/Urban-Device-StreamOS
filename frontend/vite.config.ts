import build from '@hono/vite-build/cloudflare-workers'
import adapter from '@hono/vite-dev-server/cloudflare'
import honox from 'honox/vite'
import { defineConfig } from 'vite'

export default defineConfig(({ mode }) => {
  if (mode === 'client') {
    return {
      build: {
        manifest: true,
        rollupOptions: {
          input: ['/app/client.ts'],
          output: {
            entryFileNames: 'static/assets/client-[hash].js',
            chunkFileNames: 'static/assets/[name]-[hash].js',
            assetFileNames: 'static/assets/[name]-[hash][extname]',
          },
        },
        emptyOutDir: true,
      },
    }
  }

  return {
    plugins: [
      honox({
        devServer: { adapter },
      }),
      build(),
    ],
  }
})
