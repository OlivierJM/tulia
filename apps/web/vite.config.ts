import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { faviconSvg } from '@keelson/brand';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// The favicon is generated from the brand package so the mark lives in one place.
writeFileSync(fileURLToPath(new URL('./public/favicon.svg', import.meta.url)), `${faviconSvg()}\n`);

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    proxy: {
      '/api': {
        target: process.env.KEELSON_API_URL ?? 'http://127.0.0.1:3000',
        changeOrigin: false,
      },
      '/healthz': { target: process.env.KEELSON_API_URL ?? 'http://127.0.0.1:3000' },
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
    chunkSizeWarningLimit: 600,
  },
});
