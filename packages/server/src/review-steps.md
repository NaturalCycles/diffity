### Step 2: Say that you have started

Call `review_start { session, note: "<what you are reviewing>" }` straight away. The page then shows
that a review is under way; without it a reader cannot tell "nothing found" from "not finished
looking".

Call `review_done { session }` as the last thing you do — **after** the comments and the reading
order are in, including when you found nothing, and including when you give up early.

### Step 3: Review the diff

1. Read the diff and the code as *Reaching the code* says. The line numbers you comment on must be
   the ones in the diff's `@@` headers.
2. Read the project's standards with `get_standards { session }`. Whatever it returns outranks the
   generic guidance here: it is what this team has agreed to review against.
3. Read the CLAUDE.md files that apply: the root one and those in directories with changed files.

#### Adapt to the size of the change

- **Small** (under ~100 changed lines, 1-3 files): review each file in order.
- **Medium** (100-500 lines, 3-10 files): group files by area, core logic first.
- **Large** (500+ lines or 10+ files): group by area, core logic first, then every remaining file.
  For a mechanically repeated change, verify the pattern on the first instances, then check every
  remaining one for deviations.

Whatever the size, **read and review every changed file**.

#### Understand the change before judging it

Summarise the change for yourself first: what it is trying to do, which files carry the core logic
and which follow from it, what the author intended (commit messages, the pull request description).
Read each changed file in full, not just its hunks. For any changed signature, export, return type or
behaviour, find the callers and check they still hold.

#### How to analyse

- **Data flow** — where each value comes from and goes; null where the code assumes not; branches of
  an upstream conditional the change does not handle.
- **State and lifecycle** — states that cannot be reached or left, resources not cleaned up on some
  path, concurrent access, ordering invariants.
- **Contracts** — does the code still satisfy what callers expect; do API responses match clients.
- **Boundaries** — validation of user input and external data; injection (SQL, shell, XSS, path
  traversal).
- **Edge cases that will happen** — empty inputs, zero, off-by-one, division by input.

#### Completeness

- New behaviour without tests, a bug fix without a regression test, changed behaviour with stale
  tests: flag as the project's mildest severity unless its CLAUDE.md requires tests.
- Missing pieces clearly needed for the change to work: a migration, a config default, a client
  update, a lockfile.

#### What to flag, and how to validate it

Flag real problems: code that will not compile or run, logic errors, security holes, demonstrable
races or data loss, CLAUDE.md violations you can quote, broken contracts, missing tests, incomplete
changes. Skip style, linter-catchable issues and problems in unchanged code.

Before posting a finding, verify it: re-read the surrounding code, grep for the "missing" import,
read the actual call sites, confirm the CLAUDE.md rule applies to the file. A repeated pattern gets
one comment on its first occurrence and a mention in the summary.

### Step 4: Leave the findings

1. Order them by severity, most severe first, then by file order.
2. Prefix each with a severity label from `get_standards` (`P1: …`, `P2: …`, `P3: …` by default). The
   most severe label means *this must not merge*; do not inflate.
3. Leave each as `comment { session, file, line, endLine?, side?, body }`:
   - `side: "new"` (the default) for added or kept lines, `"old"` for removed ones.
   - The file must be in the session's diff; the tool says so, with the file list, when it is not.
   - **Lead with the problem.** Two or three sentences, around 60 words: the problem, its
     consequence, the fix. At most one small code suggestion. Anything longer belongs in the general
     comment or the walkthrough.
4. Do not write a general comment (`general_comment { session, body }`) that recaps the findings:
   the page lists them already. Write one only for:
   - No findings → "No issues found. Checked for bugs and CLAUDE.md compliance."
   - A concern that belongs to no line, such as a missing piece or a problem across the whole change.
     No severity prefixes.

### Step 5: Present the change

Present the change the way its author would show it to a reviewer sitting beside them: point at the
few places that matter, and for everything else say in a sentence why it can be passed, with one
place to look at as proof. The reader should get past a group of files without opening them.

The decisions and the interface changes are the places to stop at. Record them in one walkthrough,
in this order:

```
tour_start { session, topic: "Walkthrough", body: "<why this order>" }
tour_step  { tour, file, line, endLine?, kind: "decision", annotation: "<the decision>", body: "<markdown>" }
tour_step  { tour, file, line, endLine?, kind: "interface", annotation: "<what changed>", body: "<markdown>" }
tour_step  { tour, file, line, endLine?, body: "<what to understand here>", annotation: "<3-6 words: why here>" }
tour_done  { tour }
```

1. **Decisions** (`kind: "decision"`): choices in control flow that change behaviour. `annotation` is
   the decision in one plain sentence. `body` says what it means for users, the alternative that was
   not taken, and which tests cover it. Point the step at the lines that make the choice.
2. **Interface changes** (`kind: "interface"`): exported signatures, routes and shared types that
   changed. `body` shows before and after in a `diff` code block, then who calls it and whether a
   caller breaks.
3. **Reading order** (`kind: "stop"`, the default): unless the change is a single file, one step per
   file in the order it should be read. The `annotation` becomes the file's label in the reordered
   file list, so make it say *why* the file is read at that point ("the primitive", "first
   consumer").

Point each step at the most important lines, not line 1. If a step went in wrong, `tour_delete` and
build it again.

Then group the changed files by purpose with
`set_groups { session, groups: [{ title, files, note?, example? }] }`: 3–7 groups named by what they
are for ("Thread storage", "Review page"), every changed file in exactly one. Use each file's path on
the new side of the diff.

- `note`: every group gets one sentence, at most 200 characters, on what the reader needs to know to
  get past it ("Callers only switch to the new name; no logic changes."). Do not pad: a note that
  only repeats the title is left out.
- `example: { file, line, endLine? }`: a group of mechanical or same-shaped changes — a rename, a
  moved import, a regenerated file — gets one to three new-side lines from one of its files that
  show the change, so the reader need not open the others. The page shows them with the lines they
  replaced. A group whose files change in different ways gets none.

Then call `review_done { session }`.
