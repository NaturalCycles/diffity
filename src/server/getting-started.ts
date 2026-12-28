import type { AutomationTokens } from './automation.js'
import { isExample } from './example.js'
import { MAX_COUNTED_REPOS } from './github.js'
import { escapeHtml } from './html.js'
import type { Live } from './live.js'
import type { OAuthProvider } from './oauth.js'
import type { Reviews } from './reviews.js'
import type { Users, UserSettings } from './users.js'

/** The page that creates a fine-grained personal access token on GitHub. */
export const NEW_TOKEN_URL = 'https://github.com/settings/personal-access-tokens/new'
/** The page that lists the user's fine-grained personal access tokens on GitHub, to change what one can access. */
const TOKENS_URL = 'https://github.com/settings/personal-access-tokens'

/** The steps every user needs, in order, each true once it is done. The routine is optional and not among them. */
export interface SetUpSteps {
  gitHub: boolean
  agent: boolean
  /** The user opened one of their own sessions whose review an agent had started or finished. */
  review: boolean
}

/** The step to take now; null once every required step is done. */
export function nextStep(steps: SetUpSteps): keyof SetUpSteps | null {
  if (!steps.gitHub) {
    return 'gitHub'
  }
  if (!steps.agent) {
    return 'agent'
  }
  return steps.review ? null : 'review'
}

/**
 * Whether an agent has ever used diffity for the user, or one is connected now. A poll of the queue and a
 * reviewed session prove that one did; that is stored, because the session can be deleted later.
 */
export async function agentStepDone(
  deps: {
    users: Users
    live: Live
    reviews: Reviews
    oauth: OAuthProvider
    automationTokens: AutomationTokens
  },
  userId: string,
  settings: UserSettings,
): Promise<boolean> {
  if (settings.agentUsed) {
    return true
  }
  const [status, sessions, clients, tokens] = await Promise.all([
    deps.live.userStatus(userId),
    deps.reviews.listSessions(userId),
    deps.oauth.connectedClients(userId),
    deps.automationTokens.list(userId),
  ])
  if (
    status.lastPollAt !== null ||
    sessions.some(
      session =>
        !isExample(session) &&
        (session.review.startedAt !== null || session.review.doneAt !== null),
    )
  ) {
    await deps.users.markGuideStep(userId, 'agentUsed')
    return true
  }
  return clients.length > 0 || tokens.length > 0
}

const NEXT_LINK_TEXT: Partial<Record<keyof SetUpSteps, string>> = {
  agent: 'Next: connect your agent →',
  review: 'Next: read a review →',
}

/** What Settings says after GitHub access was saved. */
export interface GitHubSavedNotice {
  kind: 'saved' | 'warning'
  text: string
  link?: { href: string; text: string; newTab?: boolean }
}

/**
 * `repos` is how many repositories GitHub listed for the token, up to MAX_COUNTED_REPOS, and null when that is
 * not known. `next` is the guide's next step, null when there is none to link to.
 */
export function gitHubSavedNotice(
  repos: number | null,
  next: keyof SetUpSteps | null,
): GitHubSavedNotice {
  if (repos === 0) {
    return {
      kind: 'warning',
      text: 'Saved, but GitHub lists no repository for this token. Give it access to the repositories you review. In an organization, an owner may have to approve the token first.',
      link: { href: TOKENS_URL, text: 'Your tokens on GitHub', newTab: true },
    }
  }
  const linkText = next && NEXT_LINK_TEXT[next]
  return {
    kind: 'saved',
    text: repos === null ? 'Saved.' : `Saved. GitHub lists ${repoCountText(repos)} for this token.`,
    ...(linkText ? { link: { href: '/#getting-started', text: linkText } } : {}),
  }
}

function repoCountText(repos: number): string {
  if (repos >= MAX_COUNTED_REPOS) {
    return `${MAX_COUNTED_REPOS} or more repositories`
  }
  return repos === 1 ? '1 repository' : `${repos} repositories`
}

type StepState = 'done' | 'next' | 'later'

/**
 * The steps a new user takes, one line each, with the text of the next step open; the others open on a click.
 * Once every step but the optional one is done, the guide folds into one line that shows it again.
 */
export function gettingStarted(input: {
  steps: SetUpSteps
  /** GitHub is connected through the App, not with a pasted token. */
  gitHubApp: boolean
  routine: boolean
  examplePull: string | null
  mcpUrl: string
}): string {
  const next = nextStep(input.steps)

  function stateOf(id: keyof SetUpSteps): StepState {
    if (input.steps[id]) {
      return 'done'
    }
    return id === next ? 'next' : 'later'
  }

  const gitHubStep = input.gitHubApp
    ? {
        title: 'Connect GitHub',
        body: '<p>diffity reads pull requests and posts reviews with your GitHub access. Connect it on <a href="/settings#github-access">Settings</a>.</p>',
      }
    : {
        title: 'Add a GitHub token',
        body: `<p>diffity reads pull requests and posts reviews with a GitHub token of yours. Create a fine-grained personal access
        token at <a href="${NEW_TOKEN_URL}" target="_blank" rel="noopener">github.com/settings/personal-access-tokens/new</a>
        with access to the repositories you review, <strong>Contents: Read-only</strong> and
        <strong>Pull requests: Read and write</strong>. Paste it under <a href="/settings#github-access">GitHub access</a> on Settings.</p>`,
      }
  const guide = `<section class="getting-started" aria-labelledby="getting-started">
    <form method="post" action="/getting-started/dismiss"><button type="submit" class="dismiss" aria-label="Dismiss" title="Hide this guide; Settings can show it again">×</button></form>
    <h2 id="getting-started">Getting started</h2>
    <p>An agent reviews a pull request, and you read its review here as a guided flow: a brief of the change, the
      author’s decisions, interface changes and findings, and at the end you post what you keep to GitHub.</p>
    ${exampleButton('It needs no setup. The code and the review are invented.')}
    <ol class="steps">${[
      guideStep({ id: 'gitHub', number: 1, state: stateOf('gitHub'), ...gitHubStep }),
      guideStep({
        id: 'agent',
        number: 2,
        state: stateOf('agent'),
        title: 'Connect your agent',
        body: `${connectProcedure(input.mcpUrl, input.examplePull ?? '<pull request URL>', 'guide-command')}
        <p><strong>That is all you need to use diffity.</strong> <a href="/settings#connect-agent">Connect an agent</a> on Settings shows these steps too.</p>`,
      }),
      guideStep({
        id: 'routine',
        number: 3,
        state: input.routine ? 'done' : 'later',
        title: 'Let diffity start Claude for you',
        optional: true,
        body: `<p>For convenience only: with a Claude routine, <strong>Review</strong> on this page starts a review without an
        agent chat open, and questions to the agent get an answer while no chat is open. See
        <a href="/settings#call-agent">Call an agent</a> on Settings.</p>`,
      }),
      guideStep({
        id: 'review',
        number: 4,
        state: stateOf('review'),
        title: 'Read a review',
        body:
          '<p>Open a session your agent has reviewed. The flow takes you through it: <kbd>k</kbd> keeps a finding or agrees with a decision, <kbd>x</kbd> marks a finding as not a problem, ' +
          '<kbd>q</kbd> asks the agent about a finding or writes a question to the author on a decision, <kbd>j</kbd> decides later. The last screen posts what you kept to the pull request.</p>',
      }),
    ].join('')}
    </ol>
  </section>`
  return next === null
    ? `<details class="set-up" data-section="getting-started"><summary>You are set up. Show the guide</summary>${guide}</details>`
    : guide
}

/** Opens the user's example review in a new tab, like the links to their sessions. `text` stands beside the button. */
export function exampleButton(text: string): string {
  return `<form method="post" action="/example" target="_blank" class="try-example"><button type="submit" class="btn btn-secondary">Try an example review</button> <span class="muted">${text}</span></form>`
}

/** SESSIONS_SCRIPT reads `data-step` and `data-state` to keep a step as the user left it across a refresh. */
function guideStep(step: {
  id: keyof SetUpSteps | 'routine'
  number: number
  state: StepState
  title: string
  optional?: boolean
  body: string
}): string {
  const done = step.state === 'done'
  const isNext = step.state === 'next'
  return `
      <li${isNext ? ' aria-current="step"' : ''}><details data-step="${step.id}" data-state="${step.state}"${isNext ? ' open' : ''}>
        <summary><span class="step-mark" aria-hidden="true">${done ? '✓' : step.number}</span><span class="step-title">${step.title}${done ? '<span class="sr-only"> (done)</span>' : ''}</span>${step.optional ? ' <span class="badge">Optional</span>' : ''}</summary>
        <div class="step-body">${step.body}</div></details></li>`
}

/**
 * How to connect Claude Code to diffity, as numbered steps. `copyId` is the id of the command's element, which
 * its Copy button names; `example` is the pull request the example request names.
 */
export function connectProcedure(mcpUrl: string, example: string, copyId: string): string {
  return `<ol class="procedure">
        <li>In a terminal, run this command. It adds diffity to Claude Code, which then knows how to review with diffity.
          <div class="command"><pre class="wrap" id="${copyId}">claude mcp add --transport http diffity ${escapeHtml(mcpUrl)}</pre><button type="button" data-copy="${copyId}">Copy</button></div></li>
        <li>In Claude Code, ask: <q>${escapeHtml(`Review ${example} with diffity`)}</q>.</li>
        <li>The first time, your browser opens the page “Connect an agent?” on this site. Check it and click Allow.</li>
        <li>The agent reviews the pull request and posts the link to the review in the chat. The session also appears in the
          list on the Sessions page.</li>
      </ol>`
}
