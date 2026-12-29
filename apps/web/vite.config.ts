import { fileURLToPath, URL } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { blog } from './blog/plugin.ts';

// In development, the API's paths go to the Nest server (pnpm dev:server).
const api = process.env.RDESK_API ?? 'http://127.0.0.1:8080';

export default defineConfig({
  plugins: [react(), tailwindcss(), blog()],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  // prerender.ts reads it for the landing page's files, then removes it.
  build: { manifest: true },
  server: {
    proxy: {
      '/api': api,
      '/healthz': api,
      '/download': api,
      '/install.sh': api,
      '/ws': { target: api.replace(/^http/, 'ws'), ws: true },
    },
  },
});
