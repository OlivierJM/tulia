import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import { faviconSvg } from '@tulia/brand';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// The favicon is generated from the brand package so the mark lives in one place.
// public/ only holds generated files, so it does not exist in a fresh checkout.
mkdirSync(fileURLToPath(new URL('./public', import.meta.url)), { recursive: true });
writeFileSync(fileURLToPath(new URL('./public/favicon.svg', import.meta.url)), `${faviconSvg()}\n`);

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    proxy: {
      '/api': {
        target: process.env.TULIA_API_URL ?? 'http://127.0.0.1:3000',
        changeOrigin: false,
      },
      '/healthz': { target: process.env.TULIA_API_URL ?? 'http://127.0.0.1:3000' },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
    chunkSizeWarningLimit: 600,
    // landing.html is the public page the API serves at / to signed-out visitors.
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL('./index.html', import.meta.url)),
        landing: fileURLToPath(new URL('./landing.html', import.meta.url)),
      },
    },
  },
});
