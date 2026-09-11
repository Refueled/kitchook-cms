import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

/**
 * Component tests only.
 *
 * The rest of this package is tested with `node:test`, which needs no transform
 * and runs the sources directly. Component tests need a real transform because
 * JSX is not type syntax, so they live in their own directory and run under
 * Vitest, which reuses the Vite already present here.
 */
export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    include: ['tests/components/**/*.test.tsx'],
    setupFiles: ['tests/components/setup.ts'],
    restoreMocks: true,
  },
});
