import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'server',
          include: ['src/server/**/*.test.ts', 'src/shared/**/*.test.ts'],
          testTimeout: 30_000,
          hookTimeout: 60_000,
        },
      },
      {
        // The React Router plugin injects a runtime preamble that a component test has no framework to
        // provide, so tests build with plain esbuild JSX instead.
        plugins: [tailwindcss()],
        test: {
          name: 'ui',
          include: ['src/ui/**/*.test.{ts,tsx}'],
          // Component tests render for real: a render-time ReferenceError has nothing else catching it.
          environment: 'jsdom',
          // Node's own localStorage global is undefined without a storage file, and it shadows jsdom's.
          execArgv: ['--no-webstorage'],
          // A user-event test renders and types for real; on a loaded machine that passes 5 s.
          testTimeout: 20_000,
        },
      },
    ],
  },
});
