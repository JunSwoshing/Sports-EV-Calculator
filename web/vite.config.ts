import { defineConfig } from 'vite'
import { fileURLToPath, URL } from 'node:url'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

// https://vite.dev/config/
export default defineConfig({
  // Relative base so the static build works under a GitHub Pages project path
  // (https://<user>.github.io/<repo>/) as well as at a domain root. No SPA
  // router here, so relative asset URLs resolve correctly in both cases.
  base: './',
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      // The frontend imports the validated math straight from /core.
      '@core': fileURLToPath(new URL('../core', import.meta.url)),
    },
  },
  server: {
    // Allow the dev server to read the sibling /core package outside web root.
    fs: { allow: [fileURLToPath(new URL('..', import.meta.url))] },
  },
})
