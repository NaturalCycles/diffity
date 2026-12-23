# Structure

diffity is one hosted server: `src/server` serves the review UI (`src/ui`) and the MCP endpoint. See
the README for what it does, its environment and the deploy.

One package at the repository root. Tests are `*.test.ts` / `*.test.tsx` files next to the code they
test.

| Directory           |                                                                                                                                                                                                                 |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/shared/parser` | Unified diff parsing, shared by the server and the UI                                                                                                                                                           |
| `src/shared/api`    | The wire types and request parsers of the UI's `/s/:sid/api/*` routes                                                                                                                                           |
| `src/ui`            | The review page (React Router in SPA mode, Vite, Tailwind); builds into `build/ui`, which the server build copies to `dist/ui`                                                                                  |
| `src/server`        | Express: IAP or dev login, OAuth for MCP clients, the MCP tools and the `review` prompt (`src/server/review-prompt.md`), the UI's API, GitHub App connect and posting, Postgres (PGlite without `DATABASE_URL`) |
| `scripts/build.ts`  | The esbuild bundle of the server into `dist/index.js`                                                                                                                                                           |

The server and the UI import `src/shared` by relative paths. `tsconfig.json` checks the server,
`src/shared` and `scripts`; `src/ui/tsconfig.json` checks the UI and `src/shared`.

# Language

Use standard technical English in all outputs. Write in plain, literal English with direct sentence
structure. Each sentence should be understandable linearly on the first reading. Put the main
subject and claim early, and place qualifications close to what they modify. Avoid metaphors,
similes, figurative language, rhetorical devices, conversational word order, parenthetical detours,
delayed qualifications, and ambiguous sentence structure. Prefer ordinary technical vocabulary over
clever or expressive phrasing. Do not simplify established technical terms.

# Development Guide

## Build & Test Commands

- Full validation (build, typecheck, oxlint, oxfmt, tests): `pnpm check`. Locally it also applies
  oxlint's fixes and formats the files; in CI (`CI=true`) it only checks.
- Run single test file: `pnpm test fileName.test.ts`
- One vitest project: `pnpm test --project server`, `pnpm test --project ui`
- `pnpm build` builds the UI, then the server bundle. `pnpm dev` builds once, then runs the server
  from source and restarts it on change (it needs the README's localhost environment).

Server tests run on in-memory PGlite; nothing needs a database or network. The `ui` vitest project
runs each test file isolated, because several files `vi.mock` modules that other files import.

Use `pnpm check` to validate the work before handing it over. Never use npm or npx - use pnpm or
pnpx instead.

## Code Style & Standards

**Function ordering:** Follow top-down "newspaper style" - callers above callees. If function A
calls function B, A must appear above B in the file. Entry points and high-level logic at the top,
helper functions below.

**Descriptive callback parameters:** full names in callbacks, never single-letter or shorthand —
`threads.filter(thread => ...)`, not `.filter(t => ...)`. Applies to one-liners too.

**Options argument:** `opt`, never `opts`.

**Comments:** Default to no comment. Add one only for a non-obvious current state: an external
constraint, or a deliberate choice that looks like a mistake. No change history in code or docs.

**Mutating arguments:** If a function mutates any of its arguments, its JSDoc must say so and name
the mutated argument.

**Arrays:** `arr.slice()` to copy, `arr.toSorted()` / `arr.toReversed()` to sort or reverse without
mutating.

**Tests:** A test title starts with "should" and says what the code does. Existing titles predate
this rule and keep their wording; new tests follow it. Keep suites flat, with one purpose per test.

**Linting:** In-place rule overrides are permitted where the code needs them, with a one-line
reason.

## Repository rules

- Node 26. The version lives only in the root `package.json`; the server build embeds it.
- Every session, thread, comment and tour belongs to one user: a store query takes the user id, and
  another user's id answers as not found. The one exception is `ReviewService.viewSession`: a user
  whose GitHub token can read the repository sees another user's session read-only by its full id,
  and the UI API refuses every request of theirs but reads, `POST /copy` and `PATCH /decisions`,
  which changes only their own decisions. Keep the isolation tests passing.
- Schema changes are new numbered migrations in `src/server/db.ts`; never edit an applied one.
- Every user-visible change adds an entry at the top of `src/server/changelog.ts` in the same pull
  request, with the next id: a title of a few words and one or two terse plain sentences on what it
  means for the user. No internal terms, no pull request numbers.
- Every user-visible feature has one line in `docs/features.md` that names one automated test (file
  and exact title) that fails when the feature breaks. Add the line with the feature.
