import { defineConfig } from 'vite';

// Approximation of the Forge Custom UI content security policy, so CSP problems show up locally
// before a deploy. 'unsafe-inline' styles match `permissions.content.styles` in manifest.yml.
// The real Forge policy also allows some Atlassian hosts; nothing here relies on them.
const FORGE_LIKE_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "font-src 'self' data:",
  "worker-src 'none'",
].join('; ');

export default defineConfig({
  base: './',
  server: { fs: { allow: ['../..'] } },
  preview: { headers: { 'Content-Security-Policy': FORGE_LIKE_CSP } },
  build: { outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 2000 },
});
