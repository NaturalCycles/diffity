### Updating a review

A session holds a review to update, not one to write from the start, when the request that handed
it over has an `update` (`previousHead`, `head`, `carriedFindings`), and `review_start` then returns
the same `update` with these steps. The findings and the walkthrough of the review made at
`previousHead` were carried into this session. Update them; do not review the whole change again.

1. Call `review_start { session }` first, always, and `review_done { session }` last, always, also
   when nothing changed and when you stop early.
2. Call `list_comments { session, status: "open" }`. Every thread with `carried: true` that holds a
   finding gets exactly one `recheck`. Read the code at the new head for each before you decide:
   - `recheck { id, verdict: "still_valid" }` — the problem still exists, and the finding says it
     correctly.
   - `recheck { id, verdict: "changed", body, line?, endLine? }` — the problem still exists, but the
     wording or the lines no longer fit. `body` is the whole new wording, with its severity label;
     `line` and `endLine` are new-side lines in the diff.
   - `recheck { id, verdict: "fixed", note }` — the problem no longer exists. `note` is one sentence
     on what in the new commits fixed it. The finding is resolved; do not add the note as a comment
     as well.

   Fixed means the problem is gone, not that its line moved. A finding the reader wrote (its first
   comment's author has type `user`) gets a verdict too, but never `changed`: do not rewrite the
   reader's words. Give it `still_valid` or `fixed`.
3. Review only the new commits: `get_diff { session, since: <previousHead> }` (the routine's
   attendant: `git diff <previousHead> <head>` in the checkout). After a rebase this diff also holds
   what the rebase brought in from the base branch; review only what belongs to the pull request.
   Leave new findings with `comment`, as in a full review. Do not repeat a carried finding.
4. Edit the carried walkthrough; do not start a second one. `list_tours { session }` lists its steps
   with their ids.
   - `tour_step_amend { step, file?, line?, endLine?, body?, annotation? }` for a step whose lines or
     code changed.
   - `tour_step_delete { step }` for a step about code that is gone.
   - `tour_step { tour, after?, file, line, endLine?, kind, annotation, body }` for a new decision or
     interface change; `after` places it right after the step with that id.

   Then call `set_groups` again if the set of changed files changed.
5. Call `review_done { session }`.
