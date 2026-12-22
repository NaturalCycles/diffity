# Working on diffity

diffity is one hosted server: `src/server` serves the review UI (`src/ui`) and the MCP endpoint.
See the README for what it does, its environment and the deploy.

## Layout

One package at the repository root. Tests are `*.test.ts` / `*.test.tsx` files next to the code
they test.

| Directory | |
|---|---|
| `src/shared/parser` | Unified diff parsing, shared by the server and the UI |
| `src/shared/api` | The wire types and request parsers of the UI's `/s/:sid/api/*` routes |
| `src/ui` | The review page (React Router in SPA mode, Vite, Tailwind); builds into `build/ui`, which the server build copies to `dist/ui` |
| `src/server` | Express: IAP or dev login, OAuth for MCP clients, the MCP tools and the `review` prompt (`src/server/review-prompt.md`), the UI's API, GitHub App connect and posting, Postgres (PGlite without `DATABASE_URL`) |
| `scripts/build.ts` | The esbuild bundle of the server into `dist/index.js` |

The server and the UI import `src/shared` by relative paths. `tsconfig.json` checks the server,
`src/shared` and `scripts`; `tsconfig.ui.json` checks the UI and `src/shared`.

## Commands

From the repository root:

```bash
pnpm install
pnpm build          # the UI, then the server bundle; the server build copies in the UI
pnpm test           # typecheck, then all tests
pnpm dev            # build once, then the server from source, restarted on change (needs the README's localhost env)
```

One vitest project: `pnpm exec vitest run --project server`, `pnpm exec vitest run --project ui`.
Server tests run on in-memory PGlite; nothing needs a database or network.

## Conventions

- Node 26. The version lives only in the root `package.json`; the server build embeds it.
- Every session, thread, comment and tour belongs to one user: a store query takes the user id, and
  another user's id answers as not found. The one exception is `ReviewService.viewSession`: a user
  whose GitHub token can read the repository sees another user's session read-only by its full id,
  and the UI API refuses every request of theirs but reads and `POST /copy`. Keep the isolation
  tests passing.
- Schema changes are new numbered migrations in `src/server/db.ts`; never edit an applied one.
- Comments explain a non-obvious current state only; no change history in code or docs.
- Every user-visible change adds an entry at the top of `src/server/changelog.ts` in the same
  pull request, with the next id: a title of a few words and one or two terse plain sentences on what
  it means for the user. No internal terms, no pull request numbers.
