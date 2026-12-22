import {
  defineVitestMonorepoConfig,
  getSharedConfig,
} from '@naturalcycles/dev-lib/cfg/vitest.config.js'
import tailwindcss from '@tailwindcss/vite'

const sharedConfig = getSharedConfig()

// oxlint-disable-next-line no-default-export
export default defineVitestMonorepoConfig({
  test: {
    projects: [
      {
        test: {
          ...sharedConfig,
          name: 'server',
          include: ['src/server/**/*.test.ts', 'src/shared/**/*.test.ts'],
        },
      },
      {
        // The React Router plugin injects a runtime preamble that a component test has no framework to
        // provide, so tests build with plain esbuild JSX instead.
        plugins: [tailwindcss()],
        test: {
          ...sharedConfig,
          name: 'ui',
          include: ['src/ui/**/*.test.{ts,tsx}'],
          // Several files vi.mock a module that another file in the same worker has already
          // imported, and some modules read the page's globals once at import.
          isolate: true,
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
})
