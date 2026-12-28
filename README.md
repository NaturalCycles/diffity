<img src="./public/brand.svg" width="80" />

# diffity

A hosted, multi-user code review page for agents' findings. An agent reads a change from its own
checkout and writes findings through diffity's MCP endpoint; the user opens the session's link,
reads the findings on a GitHub-style diff, discusses them, and posts them to the pull request as one
review. The server runs no model and has no working tree; it keeps a blob-less mirror of each GitHub
repository it has been asked about.

This project started from Kamran Ahmed's [nilbuild/diffity](https://github.com/nilbuild/diffity)
(MIT) and has since been rewritten into a different product. It no longer follows or merges from the
original project. It is a hosted service for AI-assisted review flows, not a local command-line
tool.

[docs/features.md](./docs/features.md) lists every feature as a checklist, each with the test that
covers it.

## Using it

Add the connector to Claude Code (or any MCP client that does OAuth):

```bash
claude mcp add --transport http diffity https://diffity.prod.naturalcycles.net/mcp
```

The first tool call opens the browser to sign in and allow the connection. Then:

- **The `review` prompt** (arguments `repo`, `pr`) holds the review method, so nothing has to be
  installed on the agent's side. In Claude Code it is `/mcp__diffity__review`. The `review_method`
  tool returns the same method, and the server instructions and the `create_session` result point to
  it, because an agent does not read a prompt on its own and would otherwise stop at an empty
  session.
- **Sessions.** `create_session` takes a pull request, two commits, or a base commit and a patch
  (for work that is not pushed). Its result carries the page's URL. A new session on a pull request
  that moved on carries the open findings over. A pull request session follows its head: the
  Sessions page shows the current head, a review page opened on an older session moves there, and
  one left open follows while its tab is hidden and nothing typed would be lost, and otherwise
  offers the update.
- **Findings** are inline comments with a severity prefix (`P1`/`P2`/`P3` unless the repository says
  otherwise); tours give the diff a reading order.
- **Posting.** From the page the user posts the findings to the pull request as one review, and
  pulls GitHub's review threads in. Posting is only for pull request sessions. Once the pull request
  has moved past the session's head the page asks whether to update to the new head or post to the
  reviewed commit anyway; an agent's `post_review` is refused. GitHub is reached as the user:
  through the GitHub App they connect on **Settings**, or a token pasted there when no App is
  configured. An agent posts as the App instead (see Automated reviews).

### The review flow and the diff

The review page has two modes, switched in the toolbar. **Diff** is the whole diff with the comments
on their lines. **Flow** is a short queue: a brief of the change, then each decision, interface
change and open finding with only the lines it is about, then a screen that posts to the pull
request. On each item the reader keeps a finding for the pull request or agrees with a decision
(`k`), marks a finding not a problem (`x`, which dismisses it), asks the agent or questions the
author (`q`), or decides later (`j`). `shift+j` or `p` goes back. The left rail and the item say
what the reader answered, and **Undo** on the item takes the answer back. The brief says how many
items of each part are decided. Its **Continue** link and `j` go to the first item still to decide,
or to the last screen when everything is decided. The answers are kept per user and session on the
server, with a copy in the browser that shows until the server answers. A change the server did not
take is sent again with the next change, the next focus of the window, or the next page load. The
page reads the decisions again when its window gets the focus. On a decision or an interface change,
**Ask the agent** (no key) asks the agent about the step's lines; the step stays shown and
undecided, and lists that conversation under its code. The conversation belongs to that step only,
even where other steps cover the same lines. An answer of the agent that the owner of the session
has not seen marks its item as "answered" in the left rail, the brief links to the first of them,
and a link at the top of the item leads to the answer under the code. The brief opens an answer in a
thread of no item in the diff. An answer counts as seen once it was on the owner's screen, in the
flow or in the diff. The reader can reorder the decisions, interface changes and findings by
dragging a section's heading in the left rail by its handle, or with the arrow keys on the handle;
the queue follows that order in every review.

On a pull request the brief starts with what its author wrote as the description, the latest verdict
of each reviewer on GitHub with the text of their review, and links to the pull request and its
checks there. diffity does not read the checks. A general comment by the agent, such as "No issues
found", shows above the cards as the agent's summary. The threads that are on the pull request
already, by the author, by other reviewers, and by the reader, are on a screen of their own,
**Already on the PR** (`?at=on-pr`), and need no decision. The screen counts as read once the reader
has opened it, until it gets a new thread or a new comment in one of them. diffity does not bring in
a later reply on GitHub to a thread it already has.

The steps show only parts of some files. Once the review is done, the brief says of how many files
the steps show parts, and its link opens the diff with the file list limited to the other files. A
file leaves that list when the reader marks it Viewed in the diff. The marks are kept with the
reader's answers and drop when the file's change differs.

The reader's preferences (the section order, the theme, line wrapping and hiding whitespace) are
kept per user on the server, with a copy in the browser that the page uses until the server answers
and when no server or signed-in user is there.

The last screen posts the review itself. It lists the comments to post, each with a checkbox,
checked by default; an unchecked one is not sent. The reader picks the review type (Comment, Approve
or Request changes), can add a summary with **Write a summary**, and submits with one button that
says what it does, such as "Approve with 2 comments". The posted comments then leave the list, and
the screen stays open. In the diff, the toolbar's GitHub dialog posts the same way. The last screen
also says how many items of each part are decided, and lists what is still open: the undecided items
and the files that no step shows and the reader has not marked Viewed. With Approve chosen, the
screen and the dialog say in one line what the approval leaves open; it never blocks the post.

The page opens in the mode named by `?mode=flow` or `?mode=diff`, else in the reader's last choice
on that session, else in the flow, also when no agent has reviewed the session yet. Before an
agent's review, the brief says so and lists the changed files. The mode and the flow's screen
(`?at=` an item, or `post`) are in the URL, so the browser's Back returns to the screen the reader
left. While the agent's review is queued or under way the flow shows a waiting screen, and the brief
once the review is done. The browser tab shows the pull request's title and `owner/repo#number`
(else the session's description and repository name), after `◌` while the agent works, `●` when its
review is done and no review was posted to the pull request from the session since that review
started, or `✓` once one was. The last screen of the flow shows the last review posted from the
session, with a link to it on GitHub, and below it the next pull request that waits for the reader's
review, with a button that opens the session on it or creates one.

The agent shapes the flow with two tools. `tour_step` takes an optional `kind`: `stop` (the default)
is a stop in the reading order, `decision` is a choice the author made that the reader should agree
with or question, and `interface` is a change that other code or users depend on. `set_groups`
groups the diff's files by purpose for the brief; each file goes in one group, a new call replaces
the groups, and files left out appear under "Other". A group can carry a `note`, one sentence on
what the reader needs to get past it, and an `example`, up to six new-side lines of one of its files
that show a change all its files share; the brief shows both without opening the group. An opened
group lists its files with their findings, and a file of up to 40 changed lines shows its change in
place. Without groups the brief groups files by their top two directories, then tests, then docs. On
a pull request session with GitHub connected, the page brings in the pull request's GitHub threads
once per page load.

Until the user closes it with `×`, the **Sessions** page opens with a getting-started guide: connect
GitHub, connect an agent and ask it in any chat to review a pull request with diffity (all that is
needed), optionally set up the attendant routine on Settings, and read a review in the flow. The
guide shows the text of the next step; the other steps are one line each and open on a click. The
agent step is done while an agent is connected, and stays done after an agent's first MCP call. The
last step is done once the user opens a session whose review an agent has started. Settings has a
button that shows the guide again. After a token is saved, Settings says how many repositories
GitHub lists for it.

**Try an example review** in the guide opens a finished review of an invented pull request, for
which the user needs no GitHub access and no agent. It is a session of the user's own
(`src/server/example.ts`), of the repository `example.diffity/shop`. GitHub allows no dot in the
name of an owner, so this name can never be a real repository. The server refuses everything in it
that would reach GitHub or an agent.

The **Sessions** page also lists the open pull requests that ask for the user's review, asked of
GitHub's search with the user's own access (cached for a minute). Each row shows the title, the pull
request, its author and when it was updated, and on the right the state of the user's session on it,
then **Open**. The state is **New commits** when the pull request moved past the session, or when
everything is decided in a review of an earlier commit and no agent was asked about the newer ones,
**Reviewing** or **Not picked up** until the agent is done, and then how far the user is: **Ready to
read**, **3 of 12 decided**, **Ready to post**, or what was posted (**Approved**, **Changes
requested**, **Comments posted**, or **Sent to GitHub**). A finding or comment added after the post
counts again until it is decided and posted. Next to the state, **1 answer** says that the agent
answered a question and the user has not seen the answer yet. Without a session, one button creates
it (**Review** when an agent can be reached, which also asks for the review, else **Create
session**); the first session on a repository clones it, which can take half a minute. Below it the
page lists the user's own open pull requests. On **Settings** the user filters the review list:
titles containing any of a list of patterns (one per line, ignoring case) are left out, and drafts
are unless they tick **List drafts too**. Both lists leave out the repositories the user skips and
the pull requests they hide: the `⋯` menu at the end of a row has **Hide this pull request** and
**Skip repository owner/name**, and Settings lists every repository seen in the two lists with a
checkbox (unchecked is skipped) and the hidden pull requests with **Show again**. The note under a
list, "N hidden by your filters" for what the user's own filters left out and "N drafts hidden" for
drafts left out by default, links there. The `list_review_requests` tool answers the same filtered
list, so an agent can be asked to review what is waiting.

Below the lists, **Your review sessions** shows each session with the same state, the commit it is
of, "older commit" when there is a newer session of the pull request, and when it was last updated:
the newest time it was created, reviewed, posted, polled by an agent, sent to the routine, or got a
thread, comment, walkthrough or agent request (opening it does not count). The waste basket on a
session row, and **Delete session…** in the `⋯` menu of a pull request row with a session, delete
the session with everything in it after asking first. Once an hour the server deletes the sessions
not updated for the number of days set under **Old sessions** on Settings, 14 unless changed; empty
or 0 turns it off. A session whose review is under way, or whose request an agent holds, is kept.

#### Updated reviews

When a pull request session moves to a newer head after an agent finished its review, the open
findings and the walkthrough carry over and the newer session remembers the reviewed head. If an
agent is listening or a routine can be called at that moment, diffity asks it to update the review;
otherwise the banner offers **Ask your agent to update the review** once an agent can be reached.
Until the update is done the brief says the carried findings are not checked against the new commits
yet. The agent reviews only the new commits (`get_diff` with `since`), gives each carried finding
one verdict with `recheck` (`still_valid`, `changed` with a new wording or place, or `fixed` with a
note, which resolves it), and edits the walkthrough with `tour_step` `after`, `tour_step_amend` and
`tour_step_delete`. Once the update is done the flow opens once on **What changed**: the new
commits, the fixed, changed and new findings, the new and amended steps, how many steps were
removed, and how many findings were kept or not rechecked. It links to the comments on the pull
request when there are some the reader has not read. The rail marks new and changed items. On the
first visit to the newer session, however it is opened, the flow takes the reader's decisions from
their newest earlier session of the pull request. A finding or step the agent reworded or amended is
decided again, once per revision.

### Sharing a session

A session is shared by its link. The owner copies it with **Copy link to share** in the header menu
(⋮); the link keeps the flow position, so it opens the step or finding the owner is on, with its
discussion. Anyone who can sign in and whose GitHub connection can read the session's repository
opens the link. diffity asks GitHub with that user's token, and keeps a yes for five minutes and a
no for 30 seconds. A shortened id opens only the user's own sessions. There is no share switch and
no invite list.

A first-time visitor signs in, and then, without a GitHub connection, sees a page that asks them to
connect GitHub, for any session link, whether the session exists or not. After they connect GitHub,
or save a token on Settings on a server without the GitHub App, diffity returns them to the link
they opened. A user who has a connection but cannot read the repository gets "No such session".

A guest sees the session read-only, in its current state, as the owner sees it: the findings as the
owner left them, the walkthrough, the file groups and the discussions with the agent. Every control
that changes the session is shown greyed out, with the tooltip "Copy the session to do this", and
the server refuses every request from a guest that would change the session. Navigation, the switch
between Flow and Diff, marking items decided, and marking files Viewed keep working; a guest's
decisions and marks are their own, and neither the owner nor another guest sees them. A guest gets
no answer alerts, no marks for answers the owner has not seen, and no agent status, and the page
does not pull comments from GitHub or move to a newer head for them.

A banner, "Shared by <name> · read-only", offers **Copy session**. It makes the guest's own session
of the same change, without asking GitHub again, copies the review into it (threads with their
comments in every status, walkthroughs, file groups and the review's times and note) and opens it. A
thread the owner posted to GitHub arrives as a comment that is already on the pull request. A
question the owner asked the agent arrives as a plain comment. The owner's posted review, queued
requests and live tokens stay with the owner. When the guest already has a session of the change
with any thread or walkthrough in it, nothing is copied and that session opens. The guest then uses
their own agent on the copy.

### Changelog and new versions

**Changelog**, the third link in the header, lists what changed for the user, newest first, from
`src/server/changelog.ts`. A pill after the link counts the entries newer than the last one the user
saw; opening the page highlights those entries as new once and then counts them as seen. A user who
never opened it is shown at most the entries of the last 14 days as new. The Sessions page's minute
refresh updates the pill from its `X-Changelog-Unread` header.

Every answer carries the server's version in `X-Version`, and `GET /version` returns it without a
diffity sign-in. The deploy builds with `DIFFITY_COMMIT` set, so the version is
`<package version>+<commit>` and changes with every deploy. A server-rendered page asks for it every
minute while visible, or reads it from the Sessions refresh, and reloads once the version differs
from the one that rendered it, but not while a form field holds a change or a menu is open. The
review page reads it from its API polls and reloads in place when no comment form, editor or dialog
is open and nothing is typed; otherwise it shows "A new version of diffity is available" with
**Reload**, and reloads on its own once the form is closed. Both reload at most once per version per
tab.

### Live questions and the attendant

A reader can ask the agent that wrote the review about a finding: **Ask the agent** on a comment or
reply sends it as an aside and queues it for that session. The agent waits without blocking its
chat: the `live_token { session }` tool returns a plain `curl` + POSIX shell command, which the
agent runs as a background command (Claude Code: Bash with `run_in_background`; it works the same in
a claude.ai cloud session, where nothing of diffity is installed). The command long-polls
`GET /live/await?session=<id>&wait=25` — held up to 25 s, under the load balancer's 30 s timeout —
and exits only when a question arrives, printing it as JSON. The agent answers with `reply`, which
marks the question answered on the page, and runs the command again. A handed-out question that gets
no answer within 10 minutes is handed out again; a `reply` or `review_start` on the session gives
what the agent holds there another 10 minutes. While the agent holds a question its badge reads
_agent working…_ and the toolbar **Agent working**; otherwise the toolbar shows **Agent listening**
while the session, or the user's queue, was polled in the last minute, and without either, **Ask the
agent** is disabled and the comment box says why.

One agent can also attend the user's whole queue. `live_token {}`, without a session, returns the
same command polling `GET /live/await?wait=25`; it hands out the user's oldest request across every
session: questions from any review page, and sessions handed over for review. While an agent polls
the queue, the **Sessions** page says **Agent listening** and each waiting pull request's button
becomes **Review**: it creates the session, queues it for the agent, and opens the page, whose
banner follows the review from _Queued for your agent_ and _Your agent picked this up…_ through
_Reviewing… n findings so far_ to **Review ready · Open the review**, which takes in the findings
and the reading order and opens the flow on its brief. An existing session that no agent has
reviewed yet goes to the agent from its banner's **Ask your agent to review**, or from the
**Review** button beside it on the Sessions page. A session that already holds a review shows no
such banner; its toolbar's options menu and its row on the Sessions page have **Review again**
instead. An agent hands a session over with `create_session { …, review: true }`. While the agent
works on requests, the Sessions page says **Agent working on n requests**. One review waits per
session; `review_done` settles it, a review an agent has started is not handed to another, and one
nobody holds 15 minutes after it was queued shows as not picked up. The `review` prompt's **Attend**
section is the agent's side of it.

Without an agent listening, diffity can call one: on **Settings** the user sets a Claude routine (an
API trigger) for diffity to fire when they ask for a review or ask a question. The fire's payload is
one data line with the session and a token for that session only. The routine's prompt, shown on
Settings to copy, is a bootstrap: it holds the user's limits (never change code, never
`post_review`, the repository's rules as the only standard), writes a small helper that calls the
MCP endpoint with the token, and calls `get_method { session }`. That tool returns the method the
run follows: listening on `/live/await`, the review steps, which are the same as the `review`
prompt's, and how to answer questions. A change to the method reaches every routine without pasting
the prompt again.

`/live/await` bypasses IAP on the load balancer and takes only the live token as a bearer: no
cookie, no MCP token. A live token is stored hashed, expires after 12 hours, and allows waiting and
nothing else: on its one session, or for a queue token on the user's queue and any of the user's
sessions. Once it is refused (401), the command exits with status 1.

### Automated reviews

Humans post as themselves, from the page; agents only ever post as the bot, `diffity[bot]`, and the
bot's review names the human whose token asked for it.

An agent that cannot sign in, such as a scheduled routine on every new pull request, reaches the MCP
endpoint with an automation token: a signed-in agent mints one with `automation_token { name }`, and
the routine holds it as a secret. It acts as the user who minted it, with every tool, until revoked;
its sessions are that user's and show in their list. It is stored as a sha256 hash.

**Connected agents** on Settings lists both kinds of agent credential: each agent connected through
the sign-in (the name it gave itself, where its redirect goes, when it was approved and last
renewed) and each automation token (when it was created and last used). **Revoke** deletes the
agent's access and refresh tokens, or the automation token, and it stops working at once.

```bash
claude mcp add --transport http diffity https://diffity.prod.naturalcycles.net/mcp \
  --header "Authorization: Bearer ${DIFFITY_AUTOMATION_TOKEN}"
```

or in `.mcp.json`:

```json
{
  "mcpServers": {
    "diffity": {
      "type": "http",
      "url": "https://diffity.prod.naturalcycles.net/mcp",
      "headers": { "Authorization": "Bearer ${DIFFITY_AUTOMATION_TOKEN}" }
    }
  }
}
```

The run is `create_session { repo, pr }`, the server's `review` prompt,
`post_review { session, event: "COMMENT" }`, then `review_done`. `post_review` sends the session's
open findings, with its general comments as the summary, as one review by the App, on an
installation token the server mints from the App's private key; it takes `COMMENT` or
`REQUEST_CHANGES`, never an approval. A second run on the same head finds the existing session, and
what is already on GitHub is skipped.

| Tool                                    |                                                                       |
| --------------------------------------- | --------------------------------------------------------------------- |
| `post_review { session, event, body? }` | Post the open findings as the App; answers `{ posted, skipped, url }` |
| `automation_token { name }`             | Mint a token; it is shown once                                        |
| `automation_tokens {}`                  | The user's tokens: name, created, last used                           |
| `automation_token_revoke { name }`      | Revoke one                                                            |

A repository can name its review standards in a `.diffity.json` at its root, which the
`get_standards` tool reads:

```json
{
  "review": { "severities": ["P1", "P2", "P3"], "standards": ".claude/skills/code-review/SKILL.md" }
}
```

## Running on localhost

The database is PGlite under the data directory; the dev login trusts any typed address in the
allowed domain, and a dev GitHub token stands in for connecting GitHub.

```bash
pnpm install
pnpm build

DIFFITY_DATA_DIR=/tmp/diffity-data \
DIFFITY_DEV_LOGIN=1 \
DIFFITY_DEV_GITHUB_TOKEN=$(gh auth token) \
  node dist/index.js
```

Open <http://localhost:5390> and sign in, and add the connector with
`claude mcp add --transport http diffity http://localhost:5390/mcp`. `pnpm dev` with the same
environment runs the server from source and restarts it when that changes; after a UI change,
`pnpm exec react-router build` and reload the page.

## Environment

| Variable                                                           | Default                                                                  |                                                                                                                                                          |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DIFFITY_DATA_DIR`                                                 | — (required)                                                             | Repository mirrors, and the PGlite database (`pg/`) when there is no `DATABASE_URL`                                                                      |
| `DATABASE_URL`                                                     | —                                                                        | Postgres connection URL; without it the database is PGlite under the data directory                                                                      |
| `DIFFITY_PG_CA`                                                    | —                                                                        | The Postgres server CA's PEM; the server is then verified against it, not by host name (`verify-ca`), and `sslmode`/`sslrootcert` in the URL are ignored |
| `DIFFITY_PUBLIC_URL`                                               | `http://localhost:5390`                                                  | The origin users and agents reach the server on; OAuth issuer and session links use it                                                                   |
| `PORT`                                                             | `5390`                                                                   | Port to listen on                                                                                                                                        |
| `DIFFITY_BIND`                                                     | `127.0.0.1` for a localhost public URL, else (or on Cloud Run) `0.0.0.0` | Interface to listen on                                                                                                                                   |
| `DIFFITY_TRUST_PROXY`                                              | off                                                                      | Express `trust proxy`: the number of proxies in front (`1` on Cloud Run alone, `2` behind a Google load balancer), `true`, or addresses                  |
| `DIFFITY_SECRET_KEY`                                               | generated per run on localhost, required elsewhere                       | 32 bytes, base64 (`openssl rand -base64 32`); encrypts stored GitHub tokens                                                                              |
| `DIFFITY_IAP_AUDIENCE`                                             | —                                                                        | `/projects/<number>/global/backendServices/<id>`: every page request must carry a valid IAP assertion for it; no login form                              |
| `DIFFITY_DEV_LOGIN`                                                | off                                                                      | `1` enables the email-only development login; refused unless the public URL is localhost, and with IAP                                                   |
| `DIFFITY_ALLOWED_DOMAIN`                                           | `naturalcycles.com`                                                      | Who may sign in (checked behind IAP too)                                                                                                                 |
| `DIFFITY_ALLOWED_EMAILS`                                           | —                                                                        | Comma-separated addresses; replaces the domain rule when set                                                                                             |
| `DIFFITY_GITHUB_APP_CLIENT_ID`, `DIFFITY_GITHUB_APP_CLIENT_SECRET` | —                                                                        | The GitHub App users connect on **Settings**; without it, users paste a token there instead                                                              |
| `DIFFITY_GITHUB_APP_SLUG`                                          | —                                                                        | The App's URL name, for the install link on **Settings**                                                                                                 |
| `DIFFITY_GITHUB_APP_ID`                                            | —                                                                        | The App's numeric id; with the private key, agents post reviews as the App (`post_review`)                                                               |
| `DIFFITY_GITHUB_APP_PRIVATE_KEY`                                   | —                                                                        | The App's private key (PEM; one line with literal `\n` works too), for the App's own installation tokens                                                 |
| `DIFFITY_DEV_GITHUB_TOKEN`                                         | —                                                                        | A token used for users who have not connected GitHub; localhost only                                                                                     |
| `GITHUB_API_URL`                                                   | `https://api.github.com`                                                 | GitHub REST and GraphQL API                                                                                                                              |
| `GITHUB_URL`                                                       | `https://github.com`                                                     | Where the App's authorization and token exchange happen                                                                                                  |
| `DIFFITY_ALLOWED_OWNERS`                                           | — (any owner)                                                            | Comma-separated GitHub owners, ignoring case, whose repositories may be reviewed; every other repository is refused before it is copied                  |
| `DIFFITY_MAX_REPO_MB`                                              | `1024`                                                                   | The largest repository, by GitHub's own size, that is copied; a larger one is refused before it is cloned                                                |
| `DIFFITY_KNOWN_REDIRECT_HOSTS`                                     | `claude.ai,claude.com,vscode.dev`                                        | Comma-separated hosts whose https redirects the consent page shows without a warning; loopback redirects never get one                                   |

An `http://` public URL other than localhost is refused by the MCP SDK's OAuth metadata unless
`MCP_DANGEROUSLY_ALLOW_INSECURE_ISSUER_URL=1` is set; use https anywhere else.

The GitHub App's callback URL is `<DIFFITY_PUBLIC_URL>/github/callback`. Its user tokens expire and
are refreshed by the server; the App reads only repositories it is installed on.

## Container

```bash
docker build -t diffity .
docker run --rm -p 127.0.0.1:5390:5390 \
  -e DIFFITY_DEV_LOGIN=1 -e DIFFITY_DEV_GITHUB_TOKEN=$(gh auth token) diffity
```

Publish the port on loopback only while the dev login is on: it trusts whatever email is typed. The
image keeps its data (mirrors, and PGlite without `DATABASE_URL`) in `/data`.

## Deploy

`.github/workflows/deploy.yml` runs after `test` passes on a push to `develop`, or by hand
(`workflow_dispatch`). It builds and smoke-tests the image, pushes it to
`europe-west1-docker.pkg.dev/nc-innovation-496314/diffity/diffity`, and deploys the Cloud Run
service `diffity` in `nc-innovation-496314`. The infrastructure (IAP load balancer at
`diffity.prod.naturalcycles.net`, Cloud SQL Postgres over the VPC connector, runtime service
account, secrets) is in NaturalCycles/NCInfraIaC. On the load balancer, `/mcp`, `/token`,
`/register`, `/revoke`, `/live/await` and the OAuth `/.well-known/*` metadata bypass IAP, since
agents authenticate with diffity's own OAuth, an automation token or a live token; everything else
is behind IAP. The service accepts unauthenticated invocations for those open paths, so the deploy
limits its ingress to the load balancer and disables the `run.app` URL.

The image is built with the build argument `DIFFITY_COMMIT` set to the deployed commit, which the
server's version names. The deploy runs one instance (pending OAuth consents are held in memory),
sets `DIFFITY_PUBLIC_URL`, `DIFFITY_TRUST_PROXY=2` and `DIFFITY_IAP_AUDIENCE`, and mounts the
secrets `diffity-database-url` (`DATABASE_URL`), `diffity-postgres-ca` (`DIFFITY_PG_CA`) and
`diffity-secret-key` (`DIFFITY_SECRET_KEY`). It needs:

- the `GCP_SERVICE_ACCOUNT` secret in the `prod` environment, and `SLACK_API_TOKEN`;
- the repository variable `DIFFITY_IAP_AUDIENCE`:
  `/projects/<project number>/global/backendServices/<id>`, the id from
  `gcloud compute backend-services describe diffity --global --project nc-innovation-496314 --format='value(id)'`;
- the repository variable `DIFFITY_GITHUB_APP_CLIENT_ID` (and optionally `DIFFITY_GITHUB_APP_SLUG`)
  for the GitHub App; with it, the secret `diffity-github-app-client-secret` is mounted as
  `DIFFITY_GITHUB_APP_CLIENT_SECRET`. Without it, users paste a GitHub token on **Settings**.
- optionally the repository variable `DIFFITY_GITHUB_APP_ID`, for agents to post as the App; with
  it, the secret `diffity-github-app-private-key` is mounted as `DIFFITY_GITHUB_APP_PRIVATE_KEY`.

## Operating the server

- The mirrors under `DIFFITY_DATA_DIR` only grow: nothing evicts a repository, its pinned commits or
  the trees of patch sessions. On Cloud Run without a volume the directory is held in the instance's
  memory and is cleared on every restart, which also loses the trees that patch sessions show.
  `DIFFITY_ALLOWED_OWNERS` and `DIFFITY_MAX_REPO_MB` bound what can be copied there.
- Agents keep their access without a browser. Each request to `/mcp` and each token refresh checks
  the user against `DIFFITY_ALLOWED_DOMAIN` / `DIFFITY_ALLOWED_EMAILS`, so removing a person from
  that rule cuts their agents off; removing them from IAP alone does not. A connection can be
  refreshed for 180 days after the user approved it, then the agent has to be approved again.
  Automation tokens do not expire; users revoke them on Settings.

## Access and isolation

- Every session, thread, comment and walkthrough belongs to one user. Another user's session opens
  read-only, by its full id and only for a user whose GitHub token can read the session's repository
  (see "Sharing a session"); to everyone else it answers as if it did not exist, also for a user
  without a GitHub connection. MCP tools, live tokens and the queue reach only the user's own
  sessions.
- Behind IAP the user is whoever IAP's signed `x-goog-iap-jwt-assertion` names, verified on every
  request against Google's keys and `DIFFITY_IAP_AUDIENCE`; a request without it gets 401.
- Before a session is created, GitHub is asked whether the user's token can read the repository.
  Mirror fetches use that token through the environment, never the mirror's config.
- An agent registers itself at `/register` with any name, so the consent page puts where its access
  goes first, labels the name as unverified, and warns, with Cancel as the default, about a redirect
  that is neither loopback nor a host in `DIFFITY_KNOWN_REDIRECT_HOSTS`. Registration takes https
  redirects, http only on loopback, and an app's private-use scheme. A refresh token is used once;
  presenting a used one revokes every token of that connection. Clients registered more than 30 days
  ago that hold no token are deleted.
- A routine's fire URL must be https on a public address: private, loopback, link-local and
  carrier-grade NAT addresses are refused when it is saved and again, after resolving the host, when
  it is called, and a redirect from it counts as a failed call.
- A patch with a binary change is refused before git sees it.
- OAuth client secrets, codes, access and refresh tokens, automation tokens and the web session
  cookie are stored as sha256 hashes; GitHub tokens (pasted, or the App's access and refresh tokens)
  are encrypted with `DIFFITY_SECRET_KEY`.
- Posting is only for pull request sessions. Once the pull request has moved past the session's
  head, a review goes to the reviewed commit only when the user asks for that; otherwise the session
  at the current head, which the open findings carry over to, is where to post from.

## License

[MIT](./LICENSE) — © Kamran Ahmed (the upstream [diffity](https://github.com/nilbuild/diffity)),
with Natural Cycles' changes.
