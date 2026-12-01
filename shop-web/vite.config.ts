import { resolve } from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// Two pages: the storefront (index.html, every public URL) and the admin (admin.html, /admin/*).
// The shop server serves both from dist/ (shop/src/web.ts).
export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    rollupOptions: { input: { store: resolve(import.meta.dirname, 'index.html'), admin: resolve(import.meta.dirname, 'admin.html') } },
  },
  server: {
    port: 5180,
    proxy: { '/api': 'http://localhost:4100', '/media': 'http://localhost:4100', '/sitemap.xml': 'http://localhost:4100', '/robots.txt': 'http://localhost:4100' },
  },
});
