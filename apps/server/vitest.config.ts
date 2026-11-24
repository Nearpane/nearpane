import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// SWC compiles the tests and the app with decorator metadata, which Nest's
// dependency injection needs (esbuild, Vite's default, doesn't emit it).
export default defineConfig({
  plugins: [swc.vite({ module: { type: 'es6' } })],
  test: {
    include: ['test/**/*.test.ts'],
    globalSetup: ['test/setup-db.ts'],
    testTimeout: 15_000,
    fileParallelism: false,
  },
});
