import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * The API server binds to loopback and rejects a `Host` header it does not
 * recognise, so the development proxy must rewrite the host to the API's own
 * address. That is what `changeOrigin` does, and without it every proxied
 * request would come back 403.
 */
const API_TARGET = 'http://127.0.0.1:5178';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: API_TARGET,
        changeOrigin: true,
      },
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
