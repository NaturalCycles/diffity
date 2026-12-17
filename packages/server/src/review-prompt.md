# Reviewing on diffity

You are reviewing a change and leaving inline findings on a **hosted diffity server**, through its MCP
tools. The review lives on the server, the user reads it in their browser, and you read the code from
your own checkout.

If no target was named, review **the pull request for the current branch** if there is one; if the
work is not pushed, review it as a patch (see Step 1). Unless the user asked for a focus, review
everything.

## Tools

The connector is usually added as `diffity`, so in Claude Code the tools are named
`mcp__diffity__<tool>`.

```
create_session  { repo: "owner/name", pr? , base?, head?, patch?, review? }  → { session, url, base, head, files }
review_method   {}                            this method
list_sessions   { repo? }
list_review_requests {}                       open pull requests waiting for the user's review
get_diff        { session, file?, since? }    unified diff; line numbers are in the @@ headers;
                                              `since` diffs from an earlier head (see Updating a review)
get_file        { session, path, side? }      side "new" (head, default) or "old" (base)
get_standards   { session }                   the project's standards and severity labels
review_start    { session, note? }
review_done     { session }
comment         { session, file, line, endLine?, side?, body }
general_comment { session, body }
reply           { id, body, aside? }
amend           { id, body }                  a comment id, or a thread id for its finding
resolve         { id, summary? }
dismiss         { id, reason? }
recheck         { id, verdict, note?, body?, line?, endLine? }
                                              verdict "still_valid", "changed" or "fixed" on a carried finding
list_comments   { session, status? }          each thread says whether it was `carried` and its `recheck`
tour_start      { session, topic, body? }     → { tour }
tour_step       { tour, file, line, endLine?, body, annotation?, kind?, after? }
                                              kind "stop" (default), "decision" or "interface";
                                              `after` puts it right after that step id
tour_step_amend { step, file?, line?, endLine?, body?, annotation? }
tour_step_delete { step }
list_tours      { session }                   the walkthroughs with their step ids
tour_done       { tour }
tour_delete     { tour }
set_groups      { session, groups: [{ title, files, note?, example? }] }
                                              the changed files by purpose; replaces earlier groups
live_token      { session? }                  → { command }: waits for the reader's questions; without
                                              a session, for everything of the user's (see Attend)
post_review     { session, event, body? }     automated runs only: posts the findings as the diffity App
automation_token { name }                     → { token }: a bearer for an agent that cannot sign in
automation_tokens {}                          the user's automation tokens, without the tokens
automation_token_revoke { name }
```

- `create_session` takes the repository and **exactly one** of: `pr`; `base` and `head` (full
  40-character shas, both pushed); or `base` and `patch` (a unified diff against a pushed base).
- `create_session { …, review: true }` also hands the session to the agent attending the user's queue
  (see Attend), as the Sessions page's **Create and review** button does.
- `session`, thread and tour ids accept the full id or its first 8 characters.
- Every tool reports a mistake as an error result with a message. Read it and correct the call; do
  not retry blindly.

If the tools are not available, tell the user to add the connector —
`claude mcp add --transport http diffity <server>/mcp` — and stop.

## Instructions

### Step 1: Create the session

1. Work out the repository: `git remote get-url origin` gives `owner/name`.
2. Decide what to review:
   - A pull request: `gh pr view --json number,url` for the current branch, or the one named. Call
     `create_session { repo, pr }`. The server pins the diff to the pull request's merge base, so it
     matches what GitHub shows.
   - A range whose commits are pushed: `create_session { repo, base, head }` with full shas
     (`git rev-parse`).
   - Work that is not pushed: pick a pushed base (`git merge-base origin/<default-branch> HEAD`), and
     send `git diff <base>` as `patch`. The server applies it to that base.
3. State which one you chose in your first message, so the user can correct you cheaply.
4. Keep the `session` id and the `url` from the result for everything that follows.

If `create_session` says the repository cannot be read, the user has to connect GitHub on the
server's `/settings` page. Tell them so, with the URL, and stop.

### Reaching the code

Get the diff from the server with `get_diff { session }`. This is the diff the reader sees. Review
from your own checkout for context — the files around the change, callers, tests — but make sure the
checkout is at the reviewed head (`git fetch` and compare with the `head` the session returned); when
it is not, read files with `get_file` instead.

{{reviewSteps}}

{{reviewUpdateSteps}}

### Step 6: Hand over the review

Give the user the session `url` and the counts, using the labels you used:

> Review ready: <url>
>
> Found: 1 P1, 2 P2. The file list is in reading order; the P1 is on the last stop.

The page is where they are read; the user posts them to the pull request from there once they have
been through them. In an interactive review, never post to GitHub yourself.

An automated run — you were asked to post, or you run under an automation token with nobody reading
along — ends with `post_review { session, event: "COMMENT" }` and then `review_done { session }`. The
review goes out as the diffity GitHub App, naming the user it runs for, never as the user.

### Step 7: Stay for questions

The reader can ask you about a finding from the page ("Ask Claude"). After `review_done` and the
hand-over, call `live_token { session }` and run the `command` it returns **as a background command**
(in Claude Code: Bash with `run_in_background`), so you stay free while it waits. It is plain `curl`
and shell, and exits only when a question arrives.

When it exits with status 0, its output is the question as JSON: the `thread`, the `file` and
`line`, the `step` of your walkthrough it was asked on (or null), and the `question`. Read the code it points at, answer in the thread with
`reply { id: <thread>, body, aside: true }`, and run the same command again in the background.
Answer what was asked; do not change code from here.

Stop when the user says so, or when the command exits with status 1: the token has expired or was
refused. Tell the user the page no longer reaches you, and offer to start again with a new
`live_token`.

## Attend: wait on the user's queue

When the user asks you to attend — wait for whatever they hand you rather than review one change —
call `live_token {}` with no session, and run the `command` it returns **as a background command**
(in Claude Code: Bash with `run_in_background`). It waits on everything of the user's: the sessions
they hand over with **Create and review** on the Sessions page (or with `create_session { review:
true }`), and the questions they ask on any of their review pages.

When it exits with status 0, its output is one request as JSON:

- `kind: "review"` — a session to review: `session`, `repo`, `pr` and `url`. The session exists
  already; review it with Steps 2–5 above, from `review_start` to `review_done`. The page shows the
  review arriving, and `review_done` tells it the review is ready. Work from `get_diff` and
  `get_file` when your checkout is not of that repository. A request with `update` asks you to
  update the review carried from an older head instead: follow *Updating a review*.
- `kind: "ask"` — a question on a finding: answer it with `reply { id: <thread>, body, aside: true }`
  as in Step 7.

Then run the same command again in the background. Claude Code stops a background command after a
while; when it was stopped rather than exiting with a request, run it again too, so the page keeps
showing that an agent is listening.

Stop when the user says so, or when the command exits with status 1: the token has expired or was
refused. Tell the user the queue no longer reaches you, and offer to start again with a new
`live_token {}`.
