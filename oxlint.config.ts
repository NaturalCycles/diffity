import { defineOxlintConfig } from '@naturalcycles/dev-lib/cfg/oxlint.config.js'

// oxlint-disable-next-line no-default-export
export default defineOxlintConfig({
  ignorePatterns: ['.react-router', 'build'],
  rules: {
    // Repeats dev-lib's `opts`: this list replaces the shared one. Spell out `account`, and name an
    // accumulator for what it holds
    'id-denylist': [2, 'opts', 'acc', 'pa'],
    // Without dev-lib's `Date` and `Intl` entries: this repository does not depend on js-lib, whose
    // localTime and Intl2 they point to
    'no-restricted-globals': [2, 'event', '__dirname', '__filename'],
    // These suggest js-lib's `_last` and `_assert`, and this repository does not depend on js-lib
    'nc/prefer-last': 0,
    'nc/prefer-assert': 0,
    // Without dev-lib's "should" prefix: the existing test titles predate it. New tests start with
    // "should" (AGENTS.md)
    'vitest/valid-title': 2,
  },
  overrides: [
    // There is no logger: the server writes to stdout and stderr, which Cloud Run collects. These
    // files are where it logs
    {
      files: ['src/server/**'],
      rules: {
        'no-console': 2,
      },
    },
    {
      files: [
        'src/server/cleanup.ts',
        'src/server/github.ts',
        'src/server/index.ts',
        'src/server/routine.ts',
        'src/server/server.ts',
        'src/server/service.ts',
      ],
      rules: {
        'no-console': 0,
      },
    },
    {
      files: ['src/ui/**'],
      rules: {
        // Components return JSX and hooks return large inferred objects; annotating them repeats
        // what TypeScript infers
        'typescript/explicit-function-return-type': 0,
        // dev-lib's options plus `attributes: false`: React ignores what an event or callback prop
        // returns, and CommentForm waits on a returned promise on purpose
        'typescript/no-misused-promises': [
          2,
          { checksVoidReturn: { arguments: false, properties: false, attributes: false } },
        ],
      },
    },
    {
      // React Router and Vite load these modules by their default export
      files: [
        'react-router.config.ts',
        'vite.config.ts',
        'src/ui/root.tsx',
        'src/ui/entry.server.tsx',
        'src/ui/routes.ts',
        'src/ui/routes/**',
      ],
      rules: {
        'import/no-default-export': 0,
      },
    },
    {
      // The ui vitest project runs each file isolated (vitest.config.ts), so a vi.mock does not
      // leak into other files
      files: ['src/ui/**/*.test.{ts,tsx}'],
      rules: {
        'vitest/no-restricted-vi-methods': 0,
      },
    },
  ],
})
