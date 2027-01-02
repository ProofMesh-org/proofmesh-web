import type { ProxyOptions } from 'vite';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { fileURLToPath, URL } from 'node:url';
import { authAccountBypass } from './src/api/proxy';

/**
 * The React bundle is a pure static client: every byte of data comes from the
 * Host REST surface documented in REPORT.md §5 (API contract).
 * In development those paths are proxied to the standalone mock backend
 * (`npm run dev:mock`) or to a real ProofMesh Host via VITE_API_TARGET.
 */
const target = process.env.VITE_API_TARGET || 'http://127.0.0.1:8799';

const hostPaths = [
  '/api',
  '/mcp',
  '/install.sh',
  '/install.ps1',
  '/client.pyz',
  '/client.pyz.sha256',
  '^/client-bundle\\.json(?:\\?|$)',
];

function buildProxy(): Record<string, ProxyOptions> {
  const entries: Record<string, ProxyOptions> = Object.fromEntries(
    hostPaths.map((path) => [
      path,
      { target, changeOrigin: false, ws: false } as ProxyOptions,
    ]),
  );
  /* Same-origin contract: GET /auth/github/account renders the Web account page,
     while POST /auth/github/account and all other /auth/github/* routes go to Host. */
  entries['/auth'] = {
    target,
    changeOrigin: false,
    ws: false,
    bypass: authAccountBypass,
  };
  return entries;
}

export default defineConfig({
  plugins: [react()],
  server: {
    port: 4173,
    strictPort: false,
    proxy: buildProxy(),
  },
  preview: {
    port: 4174,
    proxy: buildProxy(),
  },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    target: 'es2022',
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (
            id.includes('/node_modules/react/') ||
            id.includes('/node_modules/react-dom/') ||
            id.includes('/node_modules/react-router/') ||
            id.includes('/node_modules/react-router-dom/') ||
            id.includes('/node_modules/scheduler/')
          ) {
            return 'react-vendor';
          }
          return undefined;
        },
      },
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['tests/setup.ts'],
    include: ['tests/**/*.test.{ts,tsx}'],
    css: false,
    /* Chained boot requests can take longer than vitest's 5000 ms default when
     * the suite runs under CPU contention; `tests/setup.ts` raises the Testing
     * Library wait window to match. No retries: every test must pass once. */
    testTimeout: 15000,
  },
});
