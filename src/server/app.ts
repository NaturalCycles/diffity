import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js'
import type { AuthorizationParams } from '@modelcontextprotocol/sdk/server/auth/provider.js'
import {
  mcpAuthRouter,
  getOAuthProtectedResourceMetadataUrl,
} from '@modelcontextprotocol/sdk/server/auth/router.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import type { OAuthClientInformationFull } from '@modelcontextprotocol/sdk/shared/auth.js'
import express from 'express'
import type { NextFunction, Request, Response } from 'express'
import { GENERAL_THREAD_FILE_PATH } from '../shared/api/index.js'
import type { LiveStatusResponse } from '../shared/api/index.js'
import type { AutomationTokenInfo, AutomationTokens } from './automation.js'
import { firstVisitSeenId, newestId, unreadCount } from './changelog.js'
import type { ChangelogEntry } from './changelog.js'
import { isAllowedEmail } from './config.js'
import type { Config } from './config.js'
import { randomToken } from './crypto.js'
import type { Decisions } from './decisions.js'
import { isExample } from './example.js'
import {
  NEW_TOKEN_URL,
  agentStepDone,
  connectProcedure,
  exampleButton,
  gettingStarted,
  gitHubSavedNotice,
  nextStep,
} from './getting-started.js'
import type { GitHubSavedNotice } from './getting-started.js'
import { GitHubConnectError } from './github-app.js'
import type { GitHubAppAccess } from './github-app.js'
import { MAX_COUNTED_REPOS } from './github.js'
import {
  COPY_SCRIPT,
  SECTIONS_SCRIPT,
  SESSIONS_SCRIPT,
  SETTINGS_SCRIPT,
  TRASH_ICON,
  VERSION_SCRIPT,
  changelogBody,
  escapeHtml,
  page,
  relativeTime,
  sessionsStatus,
} from './html.js'
import { MAX_WAIT_SECONDS } from './live.js'
import type { Live } from './live.js'
import type { DevLoginProvider, IapLogin } from './login.js'
import { createMcpServer } from './mcp.js'
import { hashPresentedClientSecret, redirectTargetKind } from './oauth.js'
import type { ConnectedClient, OAuthProvider, RedirectTargetKind } from './oauth.js'
import { outboundUrlProblem } from './outbound.js'
import { requestReview, requestUpdateIfDue } from './review-request.js'
import { prKey, prSessionSummary } from './reviews.js'
import type { ListedSession } from './reviews.js'
import { routinePrompt } from './routine.js'
import type { Routine } from './routine.js'
import { ServiceError, describeSession, parseRepoSlug } from './service.js'
import type { ReviewRequestRow, ReviewService } from './service.js'
import { sessionBadges } from './session-state.js'
import type { BadgesOf, BadgeText, SessionBadgeKind, SessionBadges } from './session-state.js'
import { uiApiRouter } from './ui-api.js'
import { MAX_CLEANUP_DAYS, WEB_SESSION_MAX_AGE_SECONDS, cleanupDaysFromForm } from './users.js'
import type { Users, User, UserSettings, WebSessions } from './users.js'
import {
  SESSION_COOKIE,
  pageContentSecurityPolicy,
  parseCookies,
  requireSameOrigin,
  safeNext,
  sessionCookie,
  sessionPageNext,
  uiContentSecurityPolicy,
} from './web.js'

export interface AppDeps {
  config: Pick<
    Config,
    'publicUrl' | 'trustProxy' | 'allowedDomain' | 'allowedEmails' | 'knownRedirectHosts'
  >
  users: Users
  webSessions: WebSessions
  oauth: OAuthProvider
  automationTokens: AutomationTokens
  service: ReviewService
  live: Live
  routine: Routine
  decisions: Decisions
  devLogin: DevLoginProvider | null
  /** When set, identity comes from IAP's header on every request, and there is no login form. */
  iap: IapLogin | null
  /** When set, users connect GitHub through the App instead of pasting a token. */
  githubApp: GitHubAppAccess | null
  /** The built review UI; null serves a notice instead of the page. */
  uiDir: string | null
  version: string
  /** What changed for the user, newest first. */
  changelog: ChangelogEntry[]
  /** The SDK's per-IP limits on the OAuth endpoints; tests turn them off. */
  rateLimit?: boolean
  /** How GitHub access is described on the settings page. */
  gitHubTokenFallback: boolean
}

interface PendingConsent {
  client: OAuthClientInformationFull
  params: AuthorizationParams
  userId: string
  expiresAt: number
}

interface SettingsNotice {
  kind: GitHubSavedNotice['kind'] | 'error'
  text: string
  link?: GitHubSavedNotice['link']
  /** The section the notice is about, shown under its heading; without one, the notice is at the top. */
  section?: SettingsSection
  /** The notice is about this field, and is shown next to it instead of under the section's heading. */
  field?: 'token'
}

const NOTICE_CLASSES: Record<SettingsNotice['kind'], string> = {
  saved: 'notice',
  warning: 'note',
  error: 'error',
}

/** What the user typed in a form whose save was refused, shown again in its fields. Never a secret. */
interface TypedValues {
  routineUrl?: string
  cleanupDays?: string
}

/** What a save on Settings did, as `notice` in the address it returns to; a plain save says "Saved.". */
const SAVED_NOTICES = {
  revoked: 'Revoked.',
  'token-removed': 'Token removed.',
  removed: 'Removed.',
} as const
type SavedNotice = keyof typeof SAVED_NOTICES

const SETTINGS_SECTIONS = [
  'github-access',
  'connect-agent',
  'connected-agents',
  'call-agent',
  'review-requests',
  'cleanup',
] as const
type SettingsSection = (typeof SETTINGS_SECTIONS)[number]

/** A pull request list as the Sessions page shows it; `drafts` is counted apart from `hidden` where the list leaves drafts out. */
interface PullsFound {
  rows: ReviewRequestRow[]
  hidden: number
  drafts?: number
  fetchedAt: number
}

/** What a row of the Sessions page says beyond its pull request. */
interface RowContext {
  agent: { reachable: boolean; connected: boolean }
  badgesOf: BadgesOf
  now: number
}

const ROW_META_SEPARATOR = ' <span class="sep" aria-hidden="true">·</span> '
const CONSENT_TTL_MS = 10 * 60 * 1000
const HSTS = 'max-age=31536000; includeSubDomains'
const IAP_SIGN_OUT = '/_gcp_iap/clear_login_cookie'

function authorizeUrl(client: OAuthClientInformationFull, params: AuthorizationParams): string {
  const query = new URLSearchParams({
    client_id: client.client_id,
    redirect_uri: params.redirectUri,
    response_type: 'code',
    code_challenge: params.codeChallenge,
    code_challenge_method: 'S256',
  })
  if (params.state !== undefined) {
    query.set('state', params.state)
  }
  if (params.scopes && params.scopes.length > 0) {
    query.set('scope', params.scopes.join(' '))
  }
  if (params.resource) {
    query.set('resource', params.resource.href)
  }
  return `/authorize?${query.toString()}`
}

/**
 * Where the consent form's redirect may go. A browser applies `form-action` to the redirect that
 * follows a form post as well, so the client's redirect target has to be allowed by name.
 */
function formTargetFor(redirectUri: string): string {
  const url = new URL(redirectUri)
  return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin : url.protocol
}

export function createApp(deps: AppDeps): express.Express {
  const { config, users, webSessions, oauth, service, live, routine } = deps
  const publicUrl = config.publicUrl
  const mcpUrl = new URL('/mcp', publicUrl)
  const secureCookies = publicUrl.protocol === 'https:'
  const reviews = service.reviews
  const agentStepDeps = { users, live, reviews, oauth, automationTokens: deps.automationTokens }
  const pending = new Map<string, PendingConsent>()
  const app = express()
  app.disable('x-powered-by')
  app.set('trust proxy', config.trustProxy)

  // Read per request, so a UI rebuild shows without restarting the server.
  function indexHtml(): string | null {
    const file = deps.uiDir ? join(deps.uiDir, 'index.html') : null
    return file && existsSync(file) ? readFileSync(file, 'utf8') : null
  }

  function cookieToken(req: Request): string | undefined {
    return parseCookies(req.headers.cookie)[SESSION_COOKIE]
  }

  async function userFor(req: Request): Promise<User | null> {
    if (deps.iap) {
      const identity = await deps.iap.identify(req)
      return identity ? users.findOrCreate(identity.email, identity.name) : null
    }
    const userId = await webSessions.userFor(cookieToken(req))
    return userId ? users.get(userId) : null
  }

  /** The changelog entry the user has seen, from `settings` when the caller already read them. */
  async function changelogSeen(user: User, settings?: UserSettings): Promise<number> {
    const stored = (settings ?? (await users.settings(user.id))).changelogSeenId
    return (
      stored ??
      users.changelogSeen(user.id, firstVisitSeenId(deps.changelog, Date.now(), user.createdAt))
    )
  }

  // oxlint-disable-next-line max-params -- positional parameters predate the rule; an options object is a separate change
  async function sendPage(
    res: Response,
    status: number,
    title: string,
    body: string,
    user: User | null,
    options: {
      formTargets?: string[]
      selfScripts?: boolean
      settings?: UserSettings
      changelogUnread?: number
    } = {},
  ): Promise<void> {
    const changelogUnread =
      options.changelogUnread ??
      (user ? unreadCount(deps.changelog, await changelogSeen(user, options.settings)) : 0)
    res
      .status(status)
      .set(
        'Content-Security-Policy',
        pageContentSecurityPolicy(options.formTargets, options.selfScripts),
      )
      .set('Cache-Control', 'no-store')
      .type('html')
      .send(page({ title, body, user, version: deps.version, changelogUnread }))
  }

  /** Behind IAP a request without a valid assertion did not come through IAP, so there is nowhere to send it. */
  async function notSignedIn(res: Response, next: string): Promise<void> {
    if (deps.iap) {
      await sendPage(
        res,
        401,
        'Not signed in',
        '<h1>Not signed in</h1><p>This request carried no valid Google sign-in.</p>',
        null,
      )
      return
    }
    res.redirect(302, `/login?next=${encodeURIComponent(next)}`)
  }

  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff')
    res.set('Referrer-Policy', 'same-origin')
    res.set('X-Version', deps.version)
    // Secure only on https, or behind a trusted proxy that says the client used https; never on plain localhost.
    if (req.secure) {
      res.set('Strict-Transport-Security', HSTS)
    }
    next()
  })

  app.get('/healthz', (_req, res) => {
    res.json({ ok: true, version: deps.version })
  })

  // Outside sign-in, so a page whose sign-in expired still learns that it is outdated.
  app.get('/version', (_req, res) => {
    res.set('Cache-Control', 'no-store').json({ version: deps.version })
  })

  app.get('/version.js', (_req, res) => {
    res.type('text/javascript').set('Cache-Control', 'no-cache').send(VERSION_SCRIPT)
  })

  app.get('/sections.js', (_req, res) => {
    res.type('text/javascript').set('Cache-Control', 'no-cache').send(SECTIONS_SCRIPT)
  })

  app.get('/copy.js', (_req, res) => {
    res.type('text/javascript').set('Cache-Control', 'no-cache').send(COPY_SCRIPT)
  })

  app.get('/settings.js', (_req, res) => {
    res.type('text/javascript').set('Cache-Control', 'no-cache').send(SETTINGS_SCRIPT)
  })

  app.get('/sessions.js', (_req, res) => {
    res.type('text/javascript').set('Cache-Control', 'no-cache').send(SESSIONS_SCRIPT)
  })

  if (deps.uiDir) {
    // Build artifacts, the same for everyone; nothing about a review is in them.
    app.use(
      '/assets',
      express.static(join(deps.uiDir, 'assets'), { index: false, immutable: true, maxAge: '365d' }),
    )
    for (const file of ['favicon.svg', 'brand.svg']) {
      app.get(`/${file}`, (_req, res) => res.sendFile(join(deps.uiDir!, file)))
    }
  }

  oauth.onAuthorize = async (client, params, res) => {
    const user = await userFor(res.req)
    if (!user) {
      await notSignedIn(res, authorizeUrl(client, params))
      return
    }
    const now = Date.now()
    for (const [id, entry] of pending) {
      if (entry.expiresAt < now) {
        pending.delete(id)
      }
    }
    const id = randomToken()
    pending.set(id, { client, params, userId: user.id, expiresAt: now + CONSENT_TTL_MS })
    await sendPage(
      res,
      200,
      'Connect an agent',
      consentBody({
        clientName: client.client_name?.trim() || null,
        redirectUri: params.redirectUri,
        kind: redirectTargetKind(params.redirectUri, config.knownRedirectHosts),
        email: user.email,
        requestId: id,
      }),
      user,
      { formTargets: [formTargetFor(params.redirectUri)] },
    )
  }

  // The SDK compares client secrets as plain strings; see DbClientsStore for why this hashes them.
  app.use(['/token', '/revoke'], express.urlencoded({ extended: false }), (req, _res, next) => {
    hashPresentedClientSecret(req.body)
    next()
  })

  const limits = deps.rateLimit === false ? { rateLimit: false as const } : {}
  app.use(
    mcpAuthRouter({
      provider: oauth,
      issuerUrl: publicUrl,
      resourceServerUrl: mcpUrl,
      resourceName: 'diffity',
      authorizationOptions: limits,
      tokenOptions: limits,
      revocationOptions: limits,
      clientRegistrationOptions: limits,
    }),
  )

  // Some clients look for the resource's metadata at the root rather than under its path.
  app.get('/.well-known/oauth-protected-resource', (_req, res) => {
    res.json({
      resource: mcpUrl.href,
      authorization_servers: [publicUrl.href],
      resource_name: 'diffity',
    })
  })

  const bearer = requireBearerAuth({
    verifier: {
      verifyAccessToken: async token => {
        const automation = await deps.automationTokens.verify(token)
        if (automation) {
          return {
            token,
            clientId: `automation:${automation.name}`,
            scopes: [],
            // The SDK requires an expiry; an automation token lasts until it is revoked.
            expiresAt: Number.MAX_SAFE_INTEGER,
            extra: { userId: automation.userId, automation: true, automationName: automation.name },
          }
        }
        const scoped = await live.verifySessionToken(token)
        if (scoped) {
          return {
            token,
            clientId: 'session',
            scopes: [],
            expiresAt: scoped.expiresAt,
            extra: { userId: scoped.userId, sessionScope: scoped.sessionId },
          }
        }
        return oauth.verifyAccessToken(token)
      },
    },
    resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(mcpUrl),
  })

  app.post('/mcp', bearer, express.json({ limit: '12mb' }), async (req, res) => {
    const userId = req.auth?.extra?.['userId']
    const owner = typeof userId === 'string' ? await users.get(userId) : null
    if (typeof userId !== 'string' || !owner) {
      res.status(401).json({ error: 'The token belongs to no user' })
      return
    }
    // `/mcp` is reached without the sign-in in front of the pages, so the sign-in's rule is applied here too.
    if (!isAllowedEmail(config, owner.email)) {
      res
        .status(401)
        .json({ error: 'The token belongs to a user who may no longer sign in to this server' })
      return
    }
    await users.markGuideStep(owner.id, 'agentUsed')
    const automationName =
      req.auth!.extra!['automation'] === true ? String(req.auth!.extra!['automationName']) : null
    const sessionScope =
      typeof req.auth!.extra!['sessionScope'] === 'string'
        ? req.auth!.extra!['sessionScope']
        : undefined
    const server = createMcpServer({
      service,
      live,
      automationTokens: deps.automationTokens,
      userId,
      automation: automationName !== null,
      agentName: sessionScope
        ? 'Attendant'
        : (automationName ?? (await oauth.clientsStore.clientName(req.auth!.clientId)) ?? 'Claude'),
      version: deps.version,
      sessionScope,
    })
    // Stateless: every request is complete in itself, so nothing is held between them.
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    })
    res.on('close', () => {
      void transport.close()
      void server.close()
    })
    try {
      await server.connect(transport)
      await transport.handleRequest(req, res, req.body)
    } catch (err) {
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: { code: -32603, message: err instanceof Error ? err.message : String(err) },
          id: null,
        })
      }
    }
  })

  app.all('/mcp', bearer, (_req, res) => {
    res
      .status(405)
      .set('Allow', 'POST')
      .json({
        jsonrpc: '2.0',
        error: { code: -32000, message: 'This server is stateless: POST only' },
        id: null,
      })
  })

  // Outside IAP on the load balancer: the live token is the only credential it takes.
  app.get('/live/await', async (req, res) => {
    res.set('Cache-Control', 'no-store')
    const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1]
    const sessionId =
      typeof req.query['session'] === 'string' && req.query['session'] ? req.query['session'] : null
    const userId = token ? await live.verifyToken(token, sessionId) : null
    if (!userId) {
      res.status(401).json({
        error: sessionId
          ? 'The live token is missing, expired or for another session; get a new one with live_token'
          : 'The live token is missing, expired or for one session only; get one for your queue with live_token {}',
      })
      return
    }
    const asked = Number(req.query['wait'] ?? MAX_WAIT_SECONDS)
    const wait = Number.isFinite(asked)
      ? Math.min(Math.max(asked, 0), MAX_WAIT_SECONDS)
      : MAX_WAIT_SECONDS
    const listener = { userId, sessionId }
    await live.recordPoll(listener)
    const gone = new AbortController()
    res.on('close', () => gone.abort())
    const request = await live.next(listener, wait * 1000, gone.signal)
    if (gone.signal.aborted) {
      if (request) {
        await live.release(request.id)
      }
      return
    }
    if (request?.kind === 'review') {
      const session = await reviews.getSession(userId, request.sessionId)
      if (session) {
        const update = await service.agentUpdate(session)
        res.json({
          request: request.id,
          session: session.id,
          kind: 'review',
          repo: `${session.owner}/${session.repo}`,
          pr: session.prNumber,
          url: service.sessionUrl(session.id),
          ...(update ? { update } : {}),
          hint: update
            ? "Update this review with the method in 'Updating a review' (review_start returns the steps), then run the command again."
            : 'Review this session with the method in the review prompt (review_start … review_done), then run the command again.',
        })
        return
      }
    }
    const thread = request?.threadId ? await reviews.getThread(userId, request.threadId) : null
    const question = thread?.comments.find(comment => comment.id === request!.commentId)
    if (!request || !thread || !question) {
      res.status(204).end()
      return
    }
    res.json({
      request: request.id,
      session: request.sessionId,
      kind: 'ask',
      thread: thread.id,
      file: thread.filePath === GENERAL_THREAD_FILE_PATH ? null : thread.filePath,
      side: thread.side,
      line: thread.startLine,
      endLine: thread.endLine,
      step: thread.stepId,
      from: question.author.name,
      question: question.body,
      hint: `Answer with reply { id: "${thread.id}", body, aside: true }, then run the command again.`,
    })
  })

  const sameOrigin = requireSameOrigin(publicUrl)
  const forms = express.urlencoded({ extended: false, limit: '64kb' })

  app.get('/login', async (req, res) => {
    const next = safeNext(req.query['next'])
    if (await userFor(req)) {
      res.redirect(302, next)
      return
    }
    if (deps.iap) {
      await notSignedIn(res, next)
      return
    }
    const form = deps.devLogin
      ? deps.devLogin.renderForm({ action: '/login', next })
      : '<p class="error">No sign-in method is configured on this server.</p>'
    await sendPage(res, 200, 'Sign in', `<h1>Sign in</h1>${form}`, null)
  })

  app.post('/login', sameOrigin, forms, async (req, res) => {
    const next = safeNext(req.body?.next)
    if (!deps.devLogin) {
      await sendPage(
        res,
        404,
        'Sign in',
        '<p class="error">No sign-in form on this server.</p>',
        null,
      )
      return
    }
    const result = await deps.devLogin.handleLogin(req)
    if ('error' in result) {
      await sendPage(
        res,
        403,
        'Sign in',
        `<h1>Sign in</h1><p class="error">${escapeHtml(result.error)}</p>${deps.devLogin.renderForm({ action: '/login', next })}`,
        null,
      )
      return
    }
    const user = await users.findOrCreate(result.email, result.name)
    const token = await webSessions.create(user.id)
    res.set(
      'Set-Cookie',
      sessionCookie(token, { secure: secureCookies, maxAgeSeconds: WEB_SESSION_MAX_AGE_SECONDS }),
    )
    res.redirect(303, next)
  })

  app.post('/logout', sameOrigin, async (req, res) => {
    if (deps.iap) {
      res.redirect(303, IAP_SIGN_OUT)
      return
    }
    await webSessions.destroy(cookieToken(req))
    res.set('Set-Cookie', sessionCookie('', { secure: secureCookies, maxAgeSeconds: 0 }))
    res.redirect(303, '/login')
  })

  app.post('/oauth/consent', sameOrigin, forms, async (req, res) => {
    const user = await userFor(req)
    const id = typeof req.body?.request === 'string' ? req.body.request : ''
    const entry = pending.get(id)
    if (!user || !entry || entry.userId !== user.id || entry.expiresAt < Date.now()) {
      await sendPage(
        res,
        400,
        'Connect an agent',
        '<p class="error">This request has expired. Start connecting again from your agent.</p>',
        user,
      )
      return
    }
    pending.delete(id)
    const target = new URL(entry.params.redirectUri)
    if (req.body.decision === 'allow') {
      target.searchParams.set(
        'code',
        await oauth.issueCode(entry.client.client_id, user.id, entry.params),
      )
    } else {
      target.searchParams.set('error', 'access_denied')
      target.searchParams.set('error_description', 'The user did not allow access')
    }
    if (entry.params.state !== undefined) {
      target.searchParams.set('state', entry.params.state)
    }
    res.set(
      'Content-Security-Policy',
      pageContentSecurityPolicy([formTargetFor(entry.params.redirectUri)]),
    )
    res.redirect(302, target.href)
  })

  /** `next` is the session page to return to once a token is saved; `tokenError` is what is wrong with the token field. */
  async function gitHubSection(
    user: User,
    next: string | null,
    tokenError: string | null,
  ): Promise<string> {
    if (deps.githubApp) {
      const login = await deps.githubApp.connectedLogin(user.id)
      const install = deps.githubApp.installUrl
        ? `<p class="muted">The app can only read repositories it is installed on. <a href="${escapeHtml(deps.githubApp.installUrl)}">Install it</a> on more.</p>`
        : ''
      return login === null
        ? `<p>Not connected: only public repositories can be reviewed.</p>
           <p><a href="/github/connect">Connect GitHub</a></p>${install}`
        : `<p>Connected as <strong>${escapeHtml(login || 'a GitHub user')}</strong>.</p>
           <form method="post" action="/github/disconnect"><button type="submit">Disconnect</button></form>${install}`
    }
    const own = (await users.gitHubToken(user.id)) !== null
    let status = 'No token set: only public repositories can be reviewed.'
    if (own) {
      status = `Your own token is set${user.githubLogin ? ` (${user.githubLogin})` : ''}.`
    } else if (deps.gitHubTokenFallback) {
      status = 'No token of your own; this server’s development token is used.'
    }
    return `
      <p>${escapeHtml(status)} Every session is checked against GitHub with this token before anything is fetched.</p>
      ${tokenHelp()}
      <form method="post" action="/settings/github-token">
        ${next ? `<input type="hidden" name="next" value="${escapeHtml(next)}">` : ''}
        <label>Personal access token <input type="password" name="token" autocomplete="off"${tokenError ? ' aria-invalid="true" aria-describedby="settings-notice" autofocus' : ''}></label>
        <button type="submit">Save</button>
        ${tokenError ? `<span class="error" id="settings-notice">${escapeHtml(tokenError)}</span>` : ''}
      </form>
      ${own ? '<form method="post" action="/settings/github-token"><input type="hidden" name="clear" value="1"><button type="submit">Remove my token</button></form>' : ''}`
  }

  app.get('/settings', async (req, res) => {
    const user = await userFor(req)
    if (!user) {
      await notSignedIn(res, req.originalUrl)
      return
    }
    await sendSettings(res, user, {
      next: sessionPageNext(req.query['next']),
      notice: typeof req.query['saved'] === 'string' ? await savedNotice(user, req.query) : null,
    })
  })

  /** The notice after a save, from the flags in the address it returned to. */
  async function savedNotice(user: User, query: Request['query']): Promise<SettingsNotice> {
    const section = savedSection(query['saved'])
    if (section !== 'github-access' || query['notice'] !== undefined) {
      return { kind: 'saved', text: savedNoticeText(query['notice']), section }
    }
    const settings = await users.settings(user.id)
    // A dismissed guide is not on the Sessions page, so there is nothing to link to.
    const next = settings.gettingStartedDismissed
      ? null
      : nextStep({
          gitHub: true,
          agent: await agentStepDone(agentStepDeps, user.id, settings),
          review: settings.reviewPageOpened,
        })
    return { ...gitHubSavedNotice(savedRepoCount(query['repos']), next), section }
  }

  /**
   * The Settings page, with a notice above it: that a save went through, or why one did not. `status` is
   * the answer's HTTP status, for a save that was refused; `typed` is what the refused form held.
   */
  async function sendSettings(
    res: Response,
    user: User,
    {
      next = null,
      notice = null,
      status = 200,
      typed = {},
    }: {
      next?: string | null
      notice?: SettingsNotice | null
      status?: number
      typed?: TypedValues
    },
  ): Promise<void> {
    const [settings, routineSettings, pullRepos, connectedClients, automationTokens] =
      await Promise.all([
        users.settings(user.id),
        users.routineSettings(user.id),
        service.pullRepos(user.id),
        oauth.connectedClients(user.id),
        deps.automationTokens.list(user.id),
      ])

    function noticeIn(section: SettingsSection | undefined): string {
      return notice && !notice.field && notice.section === section
        ? `<p class="${NOTICE_CLASSES[notice.kind]}" role="status" id="settings-notice">${escapeHtml(notice.text)}${noticeLink(notice.link)}</p>`
        : ''
    }

    const routineUrl = typed.routineUrl ?? routineSettings.url ?? ''
    const cleanupDays = typed.cleanupDays ?? String(settings.cleanupDays ?? '')
    await sendPage(
      res,
      status,
      'Settings',
      `
      <h1>Settings</h1>
      ${noticeIn(undefined)}
      ${
        settings.gettingStartedDismissed
          ? '<form method="post" action="/getting-started/show"><button type="submit">Show the getting-started guide on the Sessions page</button></form>'
          : ''
      }
      <h2 id="github-access">GitHub access</h2>
      ${noticeIn('github-access')}
      ${await gitHubSection(user, next, notice?.field === 'token' ? notice.text : null)}
      <h2 id="connect-agent">Connect an agent</h2>
      ${noticeIn('connect-agent')}
      ${connectProcedure(mcpUrl.href, '<pull request URL>', 'connect-command')}
      <h2 id="connected-agents">Connected agents</h2>
      ${noticeIn('connected-agents')}
      ${connectedAgentsSection(connectedClients, automationTokens, Date.now())}
      <h2 id="call-agent">Call an agent <span class="badge">Optional</span></h2>
      ${noticeIn('call-agent')}
      <p>You do not need this: an agent chat with diffity added is enough. With a Claude routine, diffity starts Claude
        for you. It does this when you click Review on the Sessions page, and when you ask the agent a question while
        no agent chat is open. Diffity sends the routine the session and a token that works on that session only.</p>
      ${
        isLocalAddress(publicUrl)
          ? `<p class="note">The routine needs a public https address for this server. It cannot work against
        <code>${escapeHtml(publicUrl.host)}</code>, because a claude.ai cloud environment cannot reach your computer.</p>`
          : ''
      }
      <details>
        <summary>Set up the routine</summary>
        <ol>
          <li>On claude.ai, open Routines and create a new routine, for example “Diffity attendant”. Trigger: <strong>API</strong>.
            Repositories: the ones you review, so the run can fetch the head. Cloud environment: one whose network allows
            <code>${escapeHtml(publicUrl.host)}</code>; no diffity secret is needed, the token arrives in the payload.
            Prompt: the one below. Save, then copy the routine URL and the API key that the trigger shows.</li>
          <li>Paste them in the form below and save. The API key is never shown again; an empty API key on a later save keeps it.</li>
          <li>Try it: click <strong>Review</strong> on a pull request on the Sessions page. The session page says
            “Agent called, starting…” and then “Agent listening”.</li>
        </ol>
        <p>The routine’s prompt must be the one below. It rarely changes: each run fetches its review method from diffity,
          so how a review is written changes without pasting the prompt again.</p>
      </details>
      <details>
        <summary>Routine prompt</summary>
        <p><button type="button" data-copy="routine-prompt">Copy</button></p>
        <pre class="wrap" id="routine-prompt">${escapeHtml(routinePrompt(publicUrl))}</pre>
      </details>
      <form method="post" action="/settings/routine">
        <p><label>Routine URL (from the routine’s API trigger)<br><input type="text" name="url" class="wide" value="${escapeHtml(routineUrl)}"></label></p>
        <p><label>Routine API key<br><input type="password" name="key" autocomplete="off"></label>
          <span class="muted field-note">${routineSettings.keySet ? 'API key is set' : 'Not set'}</span></p>
        <button type="submit">Save</button>
      </form>
      ${
        routineSettings.url || routineSettings.keySet
          ? '<form method="post" action="/settings/routine"><input type="hidden" name="clear" value="1"><button type="submit">Remove</button></form>'
          : ''
      }
      <h2 id="preferences">Preferences</h2>
      <h3 id="review-requests">Pull request lists</h3>
      ${noticeIn('review-requests')}
      <p>The Sessions page lists the open pull requests that ask for your review and your own open pull requests.
        Pull requests in a repository you skip, and the ones you hide, are left out of both lists. Drafts and titles
        containing any of the lines below, ignoring case, are left out of the pull requests awaiting your review only.</p>
      <form method="post" action="/settings/review-requests">
        ${repositoryChoices(pullRepos, settings.skipRepos)}
        <p><label>Skip titles containing, one per line<br>
          <textarea name="skipTitles" rows="4" cols="50">${escapeHtml(settings.skipTitles.join('\n'))}</textarea></label></p>
        <p><label><input type="checkbox" name="includeDrafts" value="1"${settings.includeDrafts ? ' checked' : ''}> List drafts too</label></p>
        <button type="submit">Save</button>
      </form>
      ${hiddenPullsList(settings.hiddenPulls)}
      <h3 id="cleanup">Old sessions</h3>
      ${noticeIn('cleanup')}
      <p>A session is updated when an agent reviews it or reads it, and when it gets a comment or a walkthrough. Opening it
        does not count. A session whose review is under way is kept.</p>
      <form method="post" action="/settings/cleanup">
        <p><label>Delete sessions not updated for
          <input type="number" name="cleanupDays" class="days" min="0" max="${MAX_CLEANUP_DAYS}" step="1" inputmode="numeric" value="${escapeHtml(cleanupDays)}">
          days</label></p>
        <p class="muted">Leave empty or 0 to keep sessions until you delete them.</p>
        <button type="submit">Save</button>
      </form>
      <script src="/settings.js"></script><script src="/copy.js"></script><script src="/version.js"></script>`,
      user,
      { selfScripts: true, settings },
    )
  }

  app.get('/changelog', async (req, res) => {
    const user = await userFor(req)
    if (!user) {
      await notSignedIn(res, req.originalUrl)
      return
    }
    // Shows what was new before this visit, then counts all of it as seen.
    const seen = await changelogSeen(user)
    await users.markChangelogSeen(user.id, newestId(deps.changelog))
    await sendPage(
      res,
      200,
      'Changelog',
      `${changelogBody(deps.changelog, seen)}
      <script src="/version.js"></script>`,
      user,
      { selfScripts: true, changelogUnread: 0 },
    )
  })

  app.post('/settings/github-token', sameOrigin, forms, async (req, res) => {
    const user = await userFor(req)
    if (!user) {
      await notSignedIn(res, '/settings')
      return
    }
    if (deps.githubApp) {
      await sendPage(
        res,
        404,
        'Settings',
        '<p class="error">This server connects GitHub through its app; see <a href="/settings">Settings</a>.</p>',
        user,
      )
      return
    }
    if (req.body?.clear === '1') {
      await users.setGitHubToken(user.id, null)
      res.redirect(303, settingsSaved('github-access', { notice: 'token-removed' }))
      return
    }
    const next = sessionPageNext(req.body?.next)
    const token = typeof req.body?.token === 'string' ? req.body.token.trim() : ''
    if (!token) {
      await sendSettings(res, user, {
        next,
        status: 400,
        notice: {
          kind: 'error',
          text: 'Paste a token first.',
          section: 'github-access',
          field: 'token',
        },
      })
      return
    }
    const checked = await service.github.checkToken(token)
    if (checked === 'rejected') {
      await sendSettings(res, user, {
        next,
        status: 400,
        notice: {
          kind: 'error',
          text: 'GitHub refused this token, so it was not saved. Check that you copied all of it and that it has not expired. If GitHub accepts a token but a repository does not open, the token is missing access to that repository or one of the permissions listed below.',
          section: 'github-access',
        },
      })
      return
    }
    await users.setGitHubToken(user.id, token, checked === 'unreachable' ? null : checked.login)
    if (checked === 'unreachable') {
      // The stored login was cleared with the unchecked token, so the page must not name the previous account.
      await sendSettings(
        res,
        { ...user, githubLogin: null },
        {
          next,
          notice: {
            kind: 'error',
            text: 'The token was saved, but GitHub could not be reached to check it.',
            section: 'github-access',
          },
        },
      )
      return
    }
    if (next) {
      res.redirect(303, next)
      return
    }
    const repos = await service.github.listedRepoCount(token)
    res.redirect(303, settingsSaved('github-access', { repos }))
  })

  app.post('/settings/review-requests', sameOrigin, forms, async (req, res) => {
    const user = await userFor(req)
    if (!user) {
      await notSignedIn(res, '/settings')
      return
    }
    const raw: string = typeof req.body?.skipTitles === 'string' ? req.body.skipTitles : ''
    const listed = new Set(formValues(req.body?.repos).map(slug => slug.toLowerCase()))
    const known = new Set(
      formValues(req.body?.knownRepos)
        .map(slug => slug.toLowerCase())
        .filter(isRepoSlug),
    )
    // Only the repositories this page showed change; one skipped elsewhere since the page loaded stays skipped.
    await users.updateSettings(user.id, current => ({
      skipTitles: [
        ...new Set(
          raw
            .split(/\r?\n/)
            .map(line => line.trim())
            .filter(Boolean),
        ),
      ],
      includeDrafts: req.body?.includeDrafts === '1',
      skipRepos: [
        ...current.skipRepos.filter(slug => !known.has(slug)),
        ...[...known].filter(slug => !listed.has(slug)),
      ],
    }))
    res.redirect(303, settingsSaved('review-requests'))
  })

  app.post('/settings/unhide-pull', sameOrigin, forms, async (req, res) => {
    const user = await userFor(req)
    if (!user) {
      await notSignedIn(res, '/settings')
      return
    }
    const pull = pullFromForm(req.body)
    if (!pull) {
      await sendPage(
        res,
        400,
        'Settings',
        '<p class="error">That is not a pull request.</p><p><a href="/settings">Settings</a></p>',
        user,
      )
      return
    }
    await users.unhidePull(user.id, pull)
    res.redirect(303, settingsSaved('review-requests'))
  })

  app.post('/settings/cleanup', sameOrigin, forms, async (req, res) => {
    const user = await userFor(req)
    if (!user) {
      await notSignedIn(res, '/settings')
      return
    }
    const typedDays = typeof req.body?.cleanupDays === 'string' ? req.body.cleanupDays : ''
    const cleanupDays = cleanupDaysFromForm(typedDays)
    if (cleanupDays === undefined) {
      await sendSettings(res, user, {
        status: 400,
        typed: { cleanupDays: typedDays },
        notice: {
          kind: 'error',
          text: `The number of days must be a whole number from 1 to ${MAX_CLEANUP_DAYS}, or empty or 0 to keep sessions, so it was not saved.`,
          section: 'cleanup',
        },
      })
      return
    }
    await users.setSettings(user.id, { cleanupDays })
    res.redirect(303, settingsSaved('cleanup'))
  })

  app.post('/settings/routine', sameOrigin, forms, async (req, res) => {
    const user = await userFor(req)
    if (!user) {
      await notSignedIn(res, '/settings')
      return
    }
    if (req.body?.clear === '1') {
      await users.setRoutine(user.id, null, null)
      res.redirect(303, settingsSaved('call-agent', { notice: 'removed' }))
      return
    }
    const url = typeof req.body?.url === 'string' ? req.body.url.trim() : ''
    const problem = outboundUrlProblem(url)
    if (problem) {
      await sendSettings(res, user, {
        status: 400,
        typed: { routineUrl: url },
        notice: {
          kind: 'error',
          text: `The routine URL ${problem}, so it was not saved.`,
          section: 'call-agent',
        },
      })
      return
    }
    const key = typeof req.body?.key === 'string' ? req.body.key.trim() : ''
    await users.setRoutine(user.id, url, key || undefined)
    res.redirect(303, settingsSaved('call-agent'))
  })

  app.post('/settings/agents/disconnect', sameOrigin, forms, async (req, res) => {
    const user = await userFor(req)
    if (!user) {
      await notSignedIn(res, '/settings')
      return
    }
    const clientId = typeof req.body?.client === 'string' ? req.body.client : ''
    if (!clientId || !(await oauth.disconnectClient(user.id, clientId))) {
      await sendSettings(res, user, {
        status: 404,
        notice: {
          kind: 'error',
          text: 'That agent is not connected, so nothing was revoked.',
          section: 'connected-agents',
        },
      })
      return
    }
    res.redirect(303, settingsSaved('connected-agents', { notice: 'revoked' }))
  })

  app.post('/settings/automation-tokens/revoke', sameOrigin, forms, async (req, res) => {
    const user = await userFor(req)
    if (!user) {
      await notSignedIn(res, '/settings')
      return
    }
    const name = typeof req.body?.name === 'string' ? req.body.name : ''
    if (!name || !(await deps.automationTokens.revoke(user.id, name))) {
      await sendSettings(res, user, {
        status: 404,
        notice: {
          kind: 'error',
          text: 'You have no token for scheduled runs by that name, so nothing was revoked.',
          section: 'connected-agents',
        },
      })
      return
    }
    res.redirect(303, settingsSaved('connected-agents', { notice: 'revoked' }))
  })

  for (const [path, dismissed] of [
    ['/getting-started/dismiss', true],
    ['/getting-started/show', false],
  ] as const) {
    app.post(path, sameOrigin, forms, async (req, res) => {
      const user = await userFor(req)
      if (!user) {
        await notSignedIn(res, '/')
        return
      }
      await users.setSettings(user.id, { gettingStartedDismissed: dismissed })
      res.redirect(303, '/')
    })
  }

  app.get('/github/connect', async (req, res) => {
    const user = await userFor(req)
    if (!user) {
      await notSignedIn(res, req.originalUrl)
      return
    }
    const next = sessionPageNext(req.query['next'])
    if (!deps.githubApp) {
      res.redirect(302, next ? `/settings?next=${encodeURIComponent(next)}` : '/settings')
      return
    }
    res.redirect(302, await deps.githubApp.authorizeUrl(user.id, next))
  })

  app.get('/github/callback', async (req, res) => {
    const user = await userFor(req)
    if (!user) {
      await notSignedIn(res, '/settings')
      return
    }
    const code = typeof req.query['code'] === 'string' ? req.query['code'] : ''
    const state = typeof req.query['state'] === 'string' ? req.query['state'] : ''
    if (!deps.githubApp || !code || !state) {
      await sendPage(
        res,
        400,
        'GitHub',
        '<p class="error">GitHub did not connect. Try again from <a href="/settings">Settings</a>.</p>',
        user,
      )
      return
    }
    let next: string | null
    try {
      ;({ next } = await deps.githubApp.complete(user.id, code, state))
    } catch (err) {
      if (!(err instanceof GitHubConnectError)) {
        throw err
      }
      await sendSettings(res, user, {
        status: 400,
        notice: { kind: 'error', text: err.message, section: 'github-access' },
      })
      return
    }
    res.redirect(302, sessionPageNext(next) ?? settingsSaved('github-access'))
  })

  app.post('/github/disconnect', sameOrigin, async (req, res) => {
    const user = await userFor(req)
    if (user && deps.githubApp) {
      await deps.githubApp.disconnect(user.id)
    }
    res.redirect(303, '/settings')
  })

  function section(heading: string, content: string, count?: number): string {
    return `<details open data-section="${heading}"><summary><h2>${heading}${count === undefined ? '' : ` (${count})`}</h2></summary>${content}</details>`
  }

  const draftBadge = '<span class="badge">Draft</span>'

  function plural(count: number, word: string): string {
    return `${count} ${word}${count === 1 ? '' : 's'}`
  }

  /** Who one of the user's own pull requests is waiting on. */
  function ownStatus(request: ReviewRequestRow): string {
    if (!request.requestedReviewers) {
      return '<span class="muted" title="GitHub did not let diffity read its reviews; is the diffity App installed on this repository?">Status unknown</span>'
    }
    const parts: string[] = []
    const reviewers = request.requestedReviewers
    const openThreads = request.openThreads ?? 0
    if (openThreads === 0 && request.moreThreads) {
      parts.push(
        '<span class="muted" title="Only the first page of review threads was read">Open threads unknown ·</span>',
      )
    }
    if (openThreads > 0) {
      parts.push(
        `Waiting on: you · ${openThreads}${request.moreThreads ? '+' : ''} open thread${openThreads === 1 && !request.moreThreads ? '' : 's'}`,
      )
    } else if (reviewers.length > 0) {
      const count = Math.max(request.requestedReviewerCount ?? 0, reviewers.length)
      const shown = reviewers.slice(0, 2).join(', ') + (count > 2 ? ', …' : '')
      const all = `${plural(count, 'review')} requested: ${reviewers.join(', ')}${count > reviewers.length ? ', …' : ''}`
      parts.push(`<span title="${escapeHtml(all)}">Waiting on: ${escapeHtml(shown)}</span>`)
    } else if (request.reviewDecision === 'APPROVED') {
      parts.push('Approved')
    } else if (request.reviewDecision === 'CHANGES_REQUESTED') {
      parts.push('Changes requested')
    } else {
      parts.push('<span class="muted">No reviewer requested</span>')
    }
    return parts.join(' ')
  }

  /** A pull request list, null without GitHub access, or why GitHub gave none. */
  async function askPulls(
    list: () => Promise<PullsFound | null>,
  ): Promise<PullsFound | null | Error> {
    try {
      return await list()
    } catch (err) {
      return err instanceof Error ? err : new Error(String(err))
    }
  }

  function pullsList(
    connectFor: string,
    empty: string,
    found: PullsFound | null | Error,
    { agent, badgesOf, now }: RowContext,
    own = false,
  ): {
    html: string
    /** How many are listed; undefined when GitHub gave no list. */
    count?: number
    fetchedAt: number | null
    failed?: true
    rows: ReviewRequestRow[] | null
  } {
    if (found instanceof Error) {
      return {
        html: `<p class="error">GitHub could not be asked: ${escapeHtml(found.message)}</p>`,
        fetchedAt: null,
        failed: true,
        rows: [],
      }
    }
    if (!found) {
      return {
        html: `<p class="muted"><a href="/settings#github-access">Set up GitHub access on Settings</a> to see ${connectFor}.</p>`,
        fetchedAt: null,
        rows: null,
      }
    }
    const hidden = hiddenNote(found.hidden, found.drafts ?? 0)
    if (found.rows.length === 0) {
      return {
        html: `<p>${empty}${hidden}</p>`,
        count: 0,
        fetchedAt: found.fetchedAt,
        rows: [],
      }
    }
    const rows = found.rows
      .map(request => {
        const slug = `${request.owner}/${request.repo}`
        const meta = [
          `<a href="${escapeHtml(request.url)}">${escapeHtml(`${slug}#${request.number}`)}</a>`,
          ...(own ? [] : [escapeHtml(request.author)]),
          `<span class="nowrap">updated ${relativeTime(request.updatedAt, now)}</span>`,
        ].join(ROW_META_SEPARATOR)
        return `
      <tr>
        <td><div class="row-title">${escapeHtml(request.title)}${request.draft ? draftBadge : ''}</div><div class="row-meta">${meta}</div></td>
        ${own ? `<td class="row-status">${ownStatus(request)}</td>` : ''}
        <td class="row-actions"><div class="actions">${pullActions(request, slug, agent, badgesOf)}${pullMenu(slug, request.number, request.session?.id ?? null)}</div></td>
      </tr>`
      })
      .join('')
    return {
      html: `
      <table class="rows"><thead class="sr-only"><tr><th>Pull request</th>${own ? '<th>Status</th>' : ''}<th>Actions</th></tr></thead><tbody>${rows}</tbody></table>
      ${hidden ? `<p>${hidden}</p>` : ''}`,
      count: found.rows.length,
      fetchedAt: found.fetchedAt,
      rows: found.rows,
    }
  }

  /**
   * Everything on the sessions page below its status line. `fetchedAt` is when GitHub was last asked for the
   * oldest list shown, or now when no list came from GitHub.
   */
  async function sessionsBody(
    user: User,
    { fresh = false } = {},
  ): Promise<{ html: string; fetchedAt: number; failed: boolean; changelogUnread: number }> {
    const now = Date.now()
    const status = await live.userStatus(user.id)
    const listening = status.listening
    const [routineConfigured, settings] = await Promise.all([
      routine.configured(user.id),
      users.settings(user.id),
    ])
    const agentDone = await agentStepDone(agentStepDeps, user.id, settings)
    const agentState = { reachable: listening || routineConfigured, connected: agentDone }
    const [requestsFound, ownFound, sessions, seen, workingOn] = await Promise.all([
      askPulls(async () => {
        const found = await service.reviewRequests(user.id, { now, fresh })
        return (
          found && {
            rows: found.requests,
            hidden: found.hidden,
            drafts: found.drafts,
            fetchedAt: found.fetchedAt,
          }
        )
      }),
      askPulls(async () => {
        const found = await service.ownPulls(user.id, { now, fresh })
        return found && { rows: found.requests, hidden: found.hidden, fetchedAt: found.fetchedAt }
      }),
      reviews.listSessions(user.id),
      changelogSeen(user, settings),
      status.working > 0 ? live.workingSessions(user.id) : Promise.resolve([]),
    ])
    const badgesOf = await sessionBadges({ reviews, decisions: deps.decisions }, user.id, [
      ...sessions.map(prSessionSummary),
      ...[requestsFound, ownFound].flatMap(found =>
        found && !(found instanceof Error) ? found.rows.flatMap(row => row.session ?? []) : [],
      ),
    ])
    const context = { agent: agentState, badgesOf, now }
    const requests = pullsList(
      'pull requests waiting for your review',
      'Nothing is waiting for your review.',
      requestsFound,
      context,
    )
    const own = pullsList(
      'your open pull requests',
      'You have no open pull requests.',
      ownFound,
      context,
      true,
    )
    const guide = settings.gettingStartedDismissed
      ? ''
      : gettingStarted({
          steps: {
            gitHub: requests.rows !== null,
            agent: agentDone,
            review: settings.reviewPageOpened,
          },
          gitHubApp: deps.githubApp !== null,
          routine: routineConfigured,
          examplePull: requests.rows?.[0]?.url ?? own.rows?.[0]?.url ?? null,
          mcpUrl: mcpUrl.href,
        })
    const newestHeads = newestPullHeads(sessions)
    const rows = sessions
      .map(
        session => `
      <tr>
        <td><a class="row-title" href="/s/${escapeHtml(session.id)}/" target="_blank" rel="noopener">${escapeHtml(describeSession(session))}${isExample(session) ? ' <span class="badge">Example</span>' : ''}</a>
          <div class="row-meta">${sessionMeta(session, newestHeads, now)}</div></td>
        <td class="row-actions"><div class="actions">${badgesHtml(badgesOf(prSessionSummary(session), false))}<a class="btn btn-primary" href="/s/${escapeHtml(session.id)}/" target="_blank" rel="noopener">Open</a>${deleteSessionMenu(session.id)}</div></td>
      </tr>`,
      )
      .join('')
    let agent = ''
    if (status.working > 0) {
      const titled = sessions.filter(session => workingOn.includes(session.id))
      const links = titled
        .map(
          session =>
            `<a href="/s/${escapeHtml(session.id)}/" target="_blank" rel="noopener">${escapeHtml(describeSession(session))}</a>`,
        )
        .join(', ')
      agent = `<p class="working"><strong>Agent working on ${status.working} request${status.working === 1 ? '' : 's'}</strong>${links ? `: ${links}` : ''}</p>`
    } else if (listening) {
      agent =
        '<p><strong>Agent listening</strong> <span class="muted">· Review hands a pull request to it</span></p>'
    }
    const noSessions = settings.gettingStartedDismissed
      ? '<p>Ask your agent to review a pull request with diffity; <a href="/settings#connect-agent">Settings</a> shows how to connect it.</p>'
      : '<p class="muted">Your sessions show here once you follow the getting-started steps above.</p>'
    const example = exampleButton('It needs no GitHub access and no agent.')
    const nothingListed = requests.count === 0 && own.count === 0
    const html =
      guide +
      agent +
      section(
        'Awaiting your review',
        requests.html + (nothingListed ? missingPullNote(deps.githubApp !== null) : ''),
        requests.count,
      ) +
      section('Your open pull requests', own.html, own.count) +
      (sessions.length > 0
        ? section(
            'Your review sessions',
            `<table class="rows"><thead class="sr-only"><tr><th>Session</th><th>Actions</th></tr></thead><tbody>${rows}</tbody></table>`,
            sessions.length,
          )
        : section('No review sessions yet', noSessions + example))
    const fetched = [requests.fetchedAt, own.fetchedAt].filter((at): at is number => at !== null)
    return {
      html,
      fetchedAt: fetched.length > 0 ? Math.min(...fetched) : now,
      failed: !!(requests.failed || own.failed),
      changelogUnread: unreadCount(deps.changelog, seen),
    }
  }

  app.get('/', async (req, res) => {
    const user = await userFor(req)
    if (!user) {
      await notSignedIn(res, req.originalUrl)
      return
    }
    const body = await sessionsBody(user)
    const deleted =
      req.query['deleted'] === '1' ? '<p class="notice" role="status">Session deleted.</p>' : ''
    await sendPage(
      res,
      200,
      'Sessions',
      '<h1>Sessions</h1>' +
        deleted +
        sessionsStatus(body.fetchedAt, Date.now()) +
        `<div id="sessions" data-fetched-at="${new Date(body.fetchedAt).toISOString()}">${body.html}</div>` +
        '<script src="/version.js" data-poll="off"></script><script src="/sections.js"></script><script src="/sessions.js"></script><script src="/copy.js"></script>',
      user,
      { selfScripts: true, changelogUnread: body.changelogUnread },
    )
  })

  app.get('/sessions/body', async (req, res) => {
    res.set('Cache-Control', 'no-store')
    const user = await userFor(req)
    if (!user) {
      res.status(401).json({ error: 'Sign in first' })
      return
    }
    const body = await sessionsBody(user, { fresh: req.query['fresh'] === '1' })
    // A failed GitHub search is not swapped in over the lists the page already shows.
    res
      .status(body.failed ? 502 : 200)
      .set('Content-Security-Policy', pageContentSecurityPolicy())
      .set('X-Fetched-At', new Date(body.fetchedAt).toISOString())
      .set('X-Changelog-Unread', String(body.changelogUnread))
      .type('html')
      .send(body.html)
  })

  app.post('/sessions', sameOrigin, forms, async (req, res) => {
    const user = await userFor(req)
    if (!user) {
      await notSignedIn(res, '/')
      return
    }
    const repo = typeof req.body?.repo === 'string' ? req.body.repo : ''
    try {
      const { session } = await service.createSession(user.id, { repo, pr: Number(req.body?.pr) })
      if (req.body?.review === '1') {
        await requestReview(live, routine, user.id, session)
      } else {
        await requestUpdateIfDue({ live, routine, reviews }, user.id, session.id)
      }
      res.redirect(303, `/s/${session.id}/`)
    } catch (err) {
      await sendPage(
        res,
        err instanceof ServiceError ? err.status : 500,
        'No session',
        `
        <h1>No session was created</h1>
        <p class="error">${escapeHtml(err instanceof Error ? err.message : String(err))}</p>
        <p><a href="/">Back to your sessions</a></p>`,
        user,
      )
    }
  })

  /** Opens the user's session of the invented example, made when they have none. */
  app.post('/example', sameOrigin, async (req, res) => {
    const user = await userFor(req)
    if (!user) {
      await notSignedIn(res, '/')
      return
    }
    res.redirect(303, `/s/${await service.exampleSession(user)}/`)
  })

  app.post('/sessions/:id/review-request', sameOrigin, async (req, res) => {
    const user = await userFor(req)
    if (!user) {
      await notSignedIn(res, '/')
      return
    }
    const id = String(req.params['id'])
    const session = await reviews.getSession(user.id, id)
    if (!session || session.id !== id) {
      await sendPage(
        res,
        404,
        'Not found',
        '<h1>No such session</h1><p><a href="/">Your sessions</a></p>',
        user,
      )
      return
    }
    const current = await service.sessionToReview(session)
    await requestReview(live, routine, user.id, current)
    res.redirect(303, '/')
  })

  /** Deletes only with `confirm=1`, which the row's menu sends; without it, a page asks first. */
  app.post('/sessions/:id/delete', sameOrigin, forms, async (req, res) => {
    const user = await userFor(req)
    if (!user) {
      await notSignedIn(res, '/')
      return
    }
    const id = String(req.params['id'])
    const session = await reviews.getSession(user.id, id)
    if (!session || session.id !== id) {
      await sendPage(
        res,
        404,
        'Not found',
        '<h1>No such session</h1><p><a href="/">Your sessions</a></p>',
        user,
      )
      return
    }
    if (req.body?.confirm !== '1') {
      await sendPage(
        res,
        200,
        'Delete session',
        `
        <h1>Delete session</h1>
        <p><strong>${escapeHtml(describeSession(session))}</strong> <span class="muted">· ${escapeHtml(`${session.owner}/${session.repo}`)}</span></p>
        <p>Delete this session? Its review, comments and walkthrough are deleted. This cannot be undone.</p>
        <form method="post" action="/sessions/${escapeHtml(session.id)}/delete" class="actions confirm-actions">
          <input type="hidden" name="confirm" value="1">
          <button type="submit" class="btn btn-danger">Delete</button>
          <a class="btn btn-secondary" href="/">Cancel</a>
        </form>`,
        user,
      )
      return
    }
    await reviews.deleteSession(user.id, session.id)
    res.redirect(303, '/?deleted=1')
  })

  app.post('/sessions/skip-repo', sameOrigin, forms, async (req, res) => {
    const user = await userFor(req)
    if (!user) {
      await notSignedIn(res, '/')
      return
    }
    const repo = typeof req.body?.repo === 'string' ? req.body.repo : ''
    if (!isRepoSlug(repo)) {
      await sendPage(
        res,
        400,
        'Sessions',
        '<p class="error">That is not a repository.</p><p><a href="/">Back to your sessions</a></p>',
        user,
      )
      return
    }
    const slug = parseRepoSlug(repo)
    await users.skipRepo(user.id, `${slug.owner}/${slug.repo}`)
    res.redirect(303, '/')
  })

  app.post('/sessions/hide-pull', sameOrigin, forms, async (req, res) => {
    const user = await userFor(req)
    if (!user) {
      await notSignedIn(res, '/')
      return
    }
    const pull = pullFromForm(req.body)
    if (!pull) {
      await sendPage(
        res,
        400,
        'Sessions',
        '<p class="error">That is not a pull request.</p><p><a href="/">Back to your sessions</a></p>',
        user,
      )
      return
    }
    await users.hidePull(user.id, pull)
    res.redirect(303, '/')
  })

  app.get('/api/live/status', async (req, res) => {
    res.set('Cache-Control', 'no-store')
    const user = await userFor(req)
    if (!user) {
      res.status(401).json({ error: 'Sign in first' })
      return
    }
    res.json({
      ...(await live.userStatus(user.id)),
      routine: await routine.configured(user.id),
    } satisfies LiveStatusResponse)
  })

  app.use(
    '/s/:sid/api',
    requireSameOrigin(publicUrl),
    (_req, res, next) => {
      res.set('Content-Security-Policy', uiContentSecurityPolicy())
      res.set('Cache-Control', 'no-store')
      next()
    },
    uiApiRouter({ service, live, routine, users, decisions: deps.decisions, userFor }),
  )

  /** Whether the user has a GitHub token of their own, or the server's development token stands in for one. */
  async function hasGitHubAccess(user: User): Promise<boolean> {
    if (deps.githubApp) {
      return (await deps.githubApp.connectedLogin(user.id)) !== null
    }
    return deps.gitHubTokenFallback || (await users.gitHubToken(user.id)) !== null
  }

  app.get('/s/:sid{/*rest}', async (req, res) => {
    const user = await userFor(req)
    if (!user) {
      await notSignedIn(res, req.originalUrl)
      return
    }
    const view = await service.viewSession(user.id, req.params.sid)
    if ((!view || view.session.id !== req.params.sid) && !(await hasGitHubAccess(user))) {
      // The same page for every sid, so it does not tell whether the session exists.
      const connect = `/github/connect?next=${encodeURIComponent(req.originalUrl)}`
      await sendPage(
        res,
        404,
        'Connect GitHub',
        `<h1>Connect GitHub to open this session</h1>
        <p>A session opens for you only when your GitHub account can read its repository, and you have not connected GitHub yet.
          After you connect it, you return to this page.</p>
        <p><a href="${escapeHtml(connect)}">Connect GitHub</a></p>
        <p><a href="/">Your sessions</a></p>`,
        user,
      )
      return
    }
    if (!view || view.session.id !== req.params.sid) {
      await sendPage(
        res,
        404,
        'Not found',
        `<h1>No such session</h1>
        <p>No such session, or you cannot read its repository. Connect GitHub on <a href="/settings">Settings</a> if you have not.</p>
        <p><a href="/">Your sessions</a></p>`,
        user,
      )
      return
    }
    const { session } = view
    const html = indexHtml()
    if (!html) {
      await sendPage(
        res,
        503,
        'Not built',
        '<h1>The review UI is not built</h1><p>Run <code>pnpm build</code> at the repository root.</p>',
        user,
      )
      return
    }
    // The UI reads its API and router base from this, so one build serves every session.
    const base = JSON.stringify(`/s/${session.id}`).replaceAll('<', String.raw`\u003c`)
    const version = JSON.stringify(deps.version).replaceAll('<', String.raw`\u003c`)
    const sent = html.replace(
      '<head>',
      `<head><script>window.__DIFFITY_BASE__=${base};window.__DIFFITY_VERSION__=${version}</script>`,
    )
    res
      .status(200)
      .set('Content-Security-Policy', uiContentSecurityPolicy(sent))
      .set('Cache-Control', 'no-store')
      .type('html')
      .send(sent)
  })

  app.use(async (req, res) => {
    if (
      req.method === 'GET' &&
      !isProgramPath(req.path) &&
      req.accepts(['json', 'html']) === 'html'
    ) {
      await sendPage(
        res,
        404,
        'Not found',
        `<h1>Page not found</h1>
        <p>There is no page at this address.</p>
        <p><a href="/">Your sessions</a></p>`,
        await userFor(req),
      )
      return
    }
    res.status(404).json({ error: 'Not found' })
  })

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const status =
      typeof (err as { status?: unknown })?.status === 'number'
        ? (err as { status: number }).status
        : 500
    if (!res.headersSent) {
      const message = err instanceof Error ? err.message : String(err)
      res
        .status(status)
        .json({ error: status === 400 ? 'Request body must be valid JSON' : message })
    }
  })

  return app
}

/** The API, MCP and discovery paths, whose clients take a 404 as JSON whatever they accept. */
function isProgramPath(path: string): boolean {
  return /^\/(api|mcp|\.well-known)(\/|$)/.test(path) || /^\/s\/[^/]+\/api(\/|$)/.test(path)
}

/**
 * The question before an agent gets access. The client names itself, so the page says so and puts where the
 * access goes first; a target that is neither on the user's machine nor a known site gets a warning, and Cancel
 * becomes the default button.
 */
function consentBody(input: {
  clientName: string | null
  redirectUri: string
  kind: RedirectTargetKind
  email: string
  requestId: string
}): string {
  const target = new URL(input.redirectUri)
  const shown = target.origin === 'null' ? target.protocol : target.origin
  const where = {
    loopback: 'a program on this computer',
    known: 'a site this server knows',
    other: 'an address this server does not know',
  }[input.kind]
  const name = input.clientName
    ? `<p>The agent calls itself: <strong>${escapeHtml(input.clientName)}</strong> <span class="muted">(diffity cannot check this name)</span></p>`
    : '<p class="muted">The agent gave no name.</p>'
  const warning =
    input.kind === 'other'
      ? `<div class="warning" role="alert"><p><strong>Check this address before you approve.</strong> Approving sends access to your
        diffity account to <code>${escapeHtml(shown)}</code>. It is not on this computer and not a site this server knows.
        Anyone can register an agent under any name, so cancel unless you started connecting this agent yourself and
        expected this address.</p></div>`
      : ''

  function allow(primary: boolean, label: string): string {
    return `<button type="submit" name="decision" value="allow" class="btn ${primary ? 'btn-primary' : 'btn-secondary'}"${primary ? ' autofocus' : ''}>${label}</button>`
  }

  function cancel(primary: boolean): string {
    return `<button type="submit" name="decision" value="deny" class="btn ${primary ? 'btn-primary' : 'btn-secondary'}"${primary ? ' autofocus' : ''}>Cancel</button>`
  }

  return `
      <h1>Connect an agent?</h1>
      <p class="muted">You see this page because an agent asked to connect to your diffity account. This happens the
        first time Claude Code uses diffity after you added it, and again after you revoked the agent.</p>
      <p class="consent-target">Approving sends access to <code>${escapeHtml(shown)}</code> <span class="muted">(${where})</span></p>
      ${name}
      ${warning}
      <p>The agent will be able to create review sessions and comment on them as
        <strong>${escapeHtml(input.email)}</strong>, with the GitHub access you have given this server.
        It can also create tokens for scheduled runs, which act as you until you revoke them. Settings lists the agent and
        those tokens, and revokes them.</p>
      <form method="post" action="/oauth/consent" class="actions confirm-actions">
        <input type="hidden" name="request" value="${escapeHtml(input.requestId)}">
        ${input.kind === 'other' ? cancel(true) + allow(false, 'Allow anyway') : allow(true, 'Allow') + cancel(false)}
      </form>`
}

/** What acts as the user on the MCP endpoint without a browser: agents connected through sign-in, and automation tokens. */
function connectedAgentsSection(
  clients: ConnectedClient[],
  tokens: AutomationTokenInfo[],
  now: number,
): string {
  function at(seconds: number): string {
    return relativeTime(new Date(seconds * 1000).toISOString(), now)
  }

  const clientItems = clients
    .map(
      client => `
        <li><strong>${escapeHtml(client.name ?? 'Unnamed agent')}</strong>
          <span class="muted">· sends access to ${escapeHtml(client.redirectTargets.join(', ') || 'no address')}
            · approved ${at(client.approvedAt)} · last renewed ${at(client.lastRefreshAt)}</span>
          <form class="inline" method="post" action="/settings/agents/disconnect"><input type="hidden" name="client" value="${escapeHtml(client.clientId)}"><button type="submit" class="small">Revoke</button></form></li>`,
    )
    .join('')
  const tokenItems = tokens
    .map(
      token => `
        <li><strong>${escapeHtml(token.name)}</strong>
          <span class="muted">· created ${relativeTime(token.createdAt, now)} · ${token.lastUsedAt ? `last used ${relativeTime(token.lastUsedAt, now)}` : 'never used'}</span>
          <form class="inline" method="post" action="/settings/automation-tokens/revoke"><input type="hidden" name="name" value="${escapeHtml(token.name)}"><button type="submit" class="small">Revoke</button></form></li>`,
    )
    .join('')
  return `
      <p>These act as you on diffity. Revoke one you do not use or do not recognise; it stops working at once.
        A revoked agent can connect again: the next time it uses diffity, your browser asks you again.</p>
      <h3>Agents</h3>
      ${
        clients.length > 0
          ? `<ul class="plain">${clientItems}
      </ul>`
          : '<p class="muted">No agent is connected.</p>'
      }
      <h3>Tokens for scheduled runs</h3>
      ${
        tokens.length > 0
          ? `<ul class="plain">${tokenItems}
      </ul>`
          : '<p class="muted">No tokens for scheduled runs. An agent can create one for a scheduled run that cannot sign in.</p>'
      }`
}

/**
 * A pull request row's buttons, the same shape on every row: the state of the user's session as a badge, then a
 * quiet button to ask for another review, then one primary button that opens the session or creates it.
 */
function pullActions(
  request: ReviewRequestRow,
  slug: string,
  agent: RowContext['agent'],
  badgesOf: BadgesOf,
): string {
  const { reachable } = agent
  if (!request.session) {
    return `<form method="post" action="/sessions" target="_blank">
             <input type="hidden" name="repo" value="${escapeHtml(slug)}">
             <input type="hidden" name="pr" value="${request.number}">
             ${
               reachable
                 ? '<input type="hidden" name="review" value="1"><button type="submit" class="btn btn-primary" title="Creates a review session and asks your agent to review it">Review</button>'
                 : createSessionButton(agent.connected)
             }
           </form>`
  }
  const session = request.session
  const reviewing =
    session.review === 'queued' || session.review === 'claimed' || session.review === 'reviewing'
  const again =
    reachable && !reviewing
      ? `<form method="post" action="/sessions/${escapeHtml(session.id)}/review-request"><button type="submit" class="btn btn-quiet" title="${
          request.movedTo
            ? 'Asks your agent to update the review for the new commits'
            : 'Asks your agent to review this session again'
        }">${session.review === 'none' && !request.movedTo ? 'Review' : 'Review again'}</button></form>`
      : ''
  const title = request.movedTo
    ? `Reviewed at ${session.headSha.slice(0, 7)}; opens on the current head, ${request.movedTo.slice(0, 7)}`
    : `Opens the session at ${session.headSha.slice(0, 7)}`
  return `${badgesHtml(badgesOf(session, request.movedTo !== null))}${again}<a class="btn btn-primary" href="/s/${escapeHtml(session.id)}/" target="_blank" rel="noopener" title="${escapeHtml(title)}">Open</a>`
}

function createSessionButton(agentConnected: boolean): string {
  return agentConnected
    ? '<button type="submit" class="btn btn-primary" title="Creates a review session; your agent reviews it when you ask it to">Create session</button>'
    : '<button type="submit" class="btn btn-secondary" title="No agent is connected yet. This creates a review session, which stays empty until you connect an agent and ask it to review">Create session</button>'
}

/** The state of a session, and next to it the answers the user has not seen. */
function badgesHtml({ state, answers }: SessionBadges): string {
  return `${state ? badgeHtml(state, BADGE_CLASSES[state.kind]) : ''}${answers ? badgeHtml(answers, 'badge-progress') : ''}`
}

function badgeHtml({ label, title }: BadgeText, className: string): string {
  return `<span class="badge ${className}" title="${escapeHtml(title)}">${escapeHtml(label)}</span>`
}

const BADGE_CLASSES: Record<SessionBadgeKind, string> = {
  'new-commits': 'badge-attention',
  reviewing: 'badge-progress',
  'not-picked-up': 'badge-danger',
  'ready-to-read': 'badge-progress',
  'in-progress': 'badge-progress',
  'ready-to-post': 'badge-progress',
  posted: 'badge-done',
}

/** The head of the user's newest session of each pull request, from their sessions newest first. */
function newestPullHeads(sessions: ListedSession[]): Map<string, string> {
  const heads = new Map<string, string>()
  for (const { owner, repo, prNumber, headSha } of sessions) {
    const key = prNumber === null ? null : prKey(owner, repo, prNumber)
    if (key !== null && !heads.has(key)) {
      heads.set(key, headSha)
    }
  }
  return heads
}

/** The quiet line of a session row: the repository, the commit the session shows, and when it was last updated. */
function sessionMeta(
  session: ListedSession,
  newestHeads: Map<string, string>,
  now: number,
): string {
  const { owner, repo, prNumber, headSha } = session
  const newest = prNumber === null ? undefined : newestHeads.get(prKey(owner, repo, prNumber))
  return [
    escapeHtml(`${owner}/${repo}`),
    // The head of a patch session is a tree that git made for it, not a commit of the repository.
    ...(session.kind === 'patch' ? [] : [`<code>${escapeHtml(headSha.slice(0, 7))}</code>`]),
    ...(newest && newest !== headSha
      ? [
          '<span class="nowrap" title="You have a newer session of this pull request">older commit</span>',
        ]
      : []),
    `<span class="nowrap">updated ${relativeTime(session.updatedAt, now)}</span>`,
  ].join(ROW_META_SEPARATOR)
}

/**
 * The `⋯` menu at the end of a pull request row on the Sessions page; works without script. Deleting the row's
 * session goes through the page that asks first.
 */
function pullMenu(slug: string, number: number, sessionId: string | null): string {
  const repo = `<input type="hidden" name="repo" value="${escapeHtml(slug)}">`
  return `<details class="menu"><summary aria-label="More actions" title="More actions">⋯</summary><div class="menu-items">
    <form method="post" action="/sessions/hide-pull">${repo}<input type="hidden" name="pr" value="${number}"><button type="submit">Hide this pull request</button></form>
    <form method="post" action="/sessions/skip-repo">${repo}<button type="submit">Skip repository ${escapeHtml(slug)}</button></form>
    ${sessionId ? `<form method="post" action="/sessions/${escapeHtml(sessionId)}/delete"><button type="submit">Delete session…</button></form>` : ''}
  </div></details>`
}

/** The waste basket of a session row on the Sessions page: it opens a question that deletes on confirming; works without script. */
function deleteSessionMenu(sessionId: string): string {
  return `<details class="menu"><summary aria-label="Delete session" title="Delete session">${TRASH_ICON}</summary><div class="menu-items menu-confirm">
    <p>Delete this session? Its review, comments and walkthrough are deleted.</p>
    <form method="post" action="/sessions/${escapeHtml(sessionId)}/delete"><input type="hidden" name="confirm" value="1"><button type="submit" class="btn btn-danger">Delete</button></form>
  </div></details>`
}

/**
 * Where a save on Settings returns to: the saved section, where the page says it was saved. settings.js
 * drops the flag from the address.
 */
function settingsSaved(
  section: SettingsSection,
  flags: { notice?: SavedNotice; repos?: number | null } = {},
): string {
  const query = new URLSearchParams({ saved: section })
  if (flags.notice) {
    query.set('notice', flags.notice)
  }
  if (typeof flags.repos === 'number') {
    query.set('repos', String(flags.repos))
  }
  return `/settings?${query}#${section}`
}

function savedSection(value: unknown): SettingsSection | undefined {
  return SETTINGS_SECTIONS.find(section => section === value)
}

function savedNoticeText(value: unknown): string {
  return typeof value === 'string' && Object.hasOwn(SAVED_NOTICES, value)
    ? SAVED_NOTICES[value as SavedNotice]
    : 'Saved.'
}

/** How many repositories GitHub listed for a saved token; null for a save that does not say, or anything else. */
function savedRepoCount(value: unknown): number | null {
  const count = typeof value === 'string' && /^\d{1,3}$/.test(value) ? Number(value) : null
  return count === null || count > MAX_COUNTED_REPOS ? null : count
}

function noticeLink(link: SettingsNotice['link']): string {
  return link
    ? ` <a href="${escapeHtml(link.href)}"${link.newTab ? ' target="_blank" rel="noopener"' : ''}>${escapeHtml(link.text)}</a>`
    : ''
}

/** A server reached at this address is on the user's own computer, where a cloud environment cannot reach it. */
function isLocalAddress(url: URL): boolean {
  return (
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
    url.hostname.endsWith('.localhost')
  )
}

/** How to make a GitHub token diffity can use: the permissions match the calls in `github.ts` and `git.ts`. */
function tokenHelp(): string {
  return `<div class="field-help">
        <p>Create a fine-grained personal access token at
          <a href="${NEW_TOKEN_URL}" target="_blank" rel="noopener">github.com/settings/personal-access-tokens/new</a>, with:</p>
        <ul>
          <li>Resource owner: the account or organization that owns the repositories you review.</li>
          <li>Repository access: the repositories you review.</li>
          <li>Repository permissions: <strong>Contents: Read-only</strong> and <strong>Pull requests: Read and write</strong>.
            GitHub adds Metadata: Read-only by itself.</li>
        </ul>
        <p class="muted">diffity reads the code with Contents, and reads pull requests, review threads and review requests and
          posts reviews with Pull requests. An organization can require that an owner approves the token first. A classic
          token with the <code>repo</code> scope also works. Paste the token here.</p>
      </div>`
}

/** For a user with nothing listed, who cannot tell an empty list from access that is missing. */
function missingPullNote(gitHubApp: boolean): string {
  const readable = gitHubApp
    ? 'the repositories the GitHub App is installed on'
    : 'the repositories your token can read'
  return `<p class="muted">Missing a pull request? diffity sees only ${readable}. See <a href="/settings#github-access">GitHub access</a> on Settings.</p>`
}

/** What a list left out, named by why: the filters the user set, or drafts not listed by default. Empty when nothing was. */
function hiddenNote(filtered: number, drafts: number): string {
  const parts = [
    ...(filtered > 0
      ? [`${filtered} hidden by your <a href="/settings#review-requests">filters</a>`]
      : []),
    ...(drafts > 0
      ? [
          `${drafts} draft${drafts === 1 ? '' : 's'} hidden; <a href="/settings#review-requests">Settings</a> can list drafts too`,
        ]
      : []),
  ]
  return parts.length > 0 ? ` <span class="muted">(${parts.join(', ')})</span>` : ''
}

/**
 * A checkbox per repository in the user's pull request lists or skipped, checked where it is listed. An unchecked
 * box is not submitted, so each one also names its repository in `knownRepos`.
 */
function repositoryChoices(pullRepos: string[], skipRepos: string[]): string {
  const repos = new Map(pullRepos.map(slug => [slug.toLowerCase(), slug]))
  for (const slug of skipRepos) {
    if (!repos.has(slug)) {
      repos.set(slug, slug)
    }
  }
  if (repos.size === 0) {
    return '<p class="muted">No repositories yet. One appears here once a pull request in it asks for your review or is your own.</p>'
  }
  const skipped = new Set(skipRepos)
  const items = [...repos]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(
      ([key, slug]) => `
          <li><label><input type="checkbox" name="repos" value="${escapeHtml(key)}"${skipped.has(key) ? '' : ' checked'}> ${escapeHtml(slug)}</label><input type="hidden" name="knownRepos" value="${escapeHtml(key)}"></li>`,
    )
    .join('')
  return `<p>Repositories with an open pull request in your lists. Uncheck one to leave its pull requests out.</p>
        <p class="muted">A repository appears here once a pull request in it asks for your review or is your own.
          The ones you unchecked stay listed.</p>
        <ul class="plain">${items}
        </ul>`
}

/** Outside the settings form, since its buttons are forms of their own. */
function hiddenPullsList(hiddenPulls: string[]): string {
  if (hiddenPulls.length === 0) {
    return ''
  }
  const items = [...hiddenPulls]
    .reverse()
    .map(key => {
      const at = key.lastIndexOf('#')
      const repo = key.slice(0, at)
      const number = key.slice(at + 1)
      return `
        <li><a href="${escapeHtml(`https://github.com/${repo}/pull/${number}`)}">${escapeHtml(key)}</a>
          <form class="inline" method="post" action="/settings/unhide-pull"><input type="hidden" name="repo" value="${escapeHtml(repo)}"><input type="hidden" name="pr" value="${escapeHtml(number)}"><button type="submit" class="small">Show again</button></form></li>`
    })
    .join('')
  return `<h3>Hidden pull requests</h3>
      <ul class="plain">${items}
      </ul>`
}

/** The pull request a form names by `repo` and `pr`, as `owner/name#number`; null when either is not one. */
function pullFromForm(body: Record<string, unknown> | undefined): string | null {
  const repo = typeof body?.['repo'] === 'string' ? body['repo'] : ''
  const pr = typeof body?.['pr'] === 'string' ? body['pr'] : ''
  if (!isRepoSlug(repo) || !/^[1-9]\d{0,9}$/.test(pr)) {
    return null
  }
  const slug = parseRepoSlug(repo)
  return prKey(slug.owner, slug.repo, Number(pr))
}

function isRepoSlug(value: string): boolean {
  try {
    parseRepoSlug(value)
    return true
  } catch {
    return false
  }
}

/** A urlencoded field given once arrives as a string, given more than once as an array. */
function formValues(value: unknown): string[] {
  if (typeof value === 'string') {
    return [value]
  }
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : []
}
