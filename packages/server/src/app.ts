import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import { mcpAuthRouter, getOAuthProtectedResourceMetadataUrl } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { AuthorizationParams } from '@modelcontextprotocol/sdk/server/auth/provider.js';
import type { OAuthClientInformationFull } from '@modelcontextprotocol/sdk/shared/auth.js';
import { GENERAL_THREAD_FILE_PATH, type LiveStatusResponse } from '@diffity/api';
import type { Config } from './config.js';
import { WEB_SESSION_MAX_AGE_SECONDS, type Users, type User, type WebSessions } from './users.js';
import { hashPresentedClientSecret, type OAuthProvider } from './oauth.js';
import type { AutomationTokens } from './automation.js';
import { ServiceError, describeSession, parseRepoSlug, type ReviewRequestRow, type ReviewService } from './service.js';
import type { DevLoginProvider, IapLogin } from './login.js';
import { GitHubConnectError, type GitHubAppAccess } from './github-app.js';
import { createMcpServer } from './mcp.js';
import { prKey } from './reviews.js';
import { MAX_WAIT_SECONDS, type Live } from './live.js';
import { routinePrompt, type Routine } from './routine.js';
import { requestReview, requestUpdateIfDue } from './review-request.js';
import { uiApiRouter } from './ui-api.js';
import { SECTIONS_SCRIPT, SESSIONS_SCRIPT, SETTINGS_SCRIPT, escapeHtml, page, sessionsStatus } from './html.js';
import { randomToken } from './crypto.js';
import {
  SESSION_COOKIE,
  UI_CONTENT_SECURITY_POLICY,
  pageContentSecurityPolicy,
  parseCookies,
  requireSameOrigin,
  safeNext,
  sessionCookie,
  sessionPageNext,
} from './web.js';

export interface AppDeps {
  config: Pick<Config, 'publicUrl' | 'trustProxy'>;
  users: Users;
  webSessions: WebSessions;
  oauth: OAuthProvider;
  automationTokens: AutomationTokens;
  service: ReviewService;
  live: Live;
  routine: Routine;
  devLogin: DevLoginProvider | null;
  /** When set, identity comes from IAP's header on every request, and there is no login form. */
  iap: IapLogin | null;
  /** When set, users connect GitHub through the App instead of pasting a token. */
  githubApp: GitHubAppAccess | null;
  /** The built review UI; null serves a notice instead of the page. */
  uiDir: string | null;
  version: string;
  /** The SDK's per-IP limits on the OAuth endpoints; tests turn them off. */
  rateLimit?: boolean;
  /** How GitHub access is described on the settings page. */
  gitHubTokenFallback: boolean;
}

interface PendingConsent {
  client: OAuthClientInformationFull;
  params: AuthorizationParams;
  userId: string;
  expiresAt: number;
}

const CONSENT_TTL_MS = 10 * 60 * 1000;
const IAP_SIGN_OUT = '/_gcp_iap/clear_login_cookie';

function authorizeUrl(client: OAuthClientInformationFull, params: AuthorizationParams): string {
  const query = new URLSearchParams({
    client_id: client.client_id,
    redirect_uri: params.redirectUri,
    response_type: 'code',
    code_challenge: params.codeChallenge,
    code_challenge_method: 'S256',
  });
  if (params.state !== undefined) {
    query.set('state', params.state);
  }
  if (params.scopes && params.scopes.length > 0) {
    query.set('scope', params.scopes.join(' '));
  }
  if (params.resource) {
    query.set('resource', params.resource.href);
  }
  return `/authorize?${query.toString()}`;
}

/**
 * Where the consent form's redirect may go. A browser applies `form-action` to the redirect that
 * follows a form post as well, so the client's redirect target has to be allowed by name.
 */
function formTargetFor(redirectUri: string): string {
  const url = new URL(redirectUri);
  return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin : url.protocol;
}

export function createApp(deps: AppDeps): express.Express {
  const { config, users, webSessions, oauth, service, live, routine } = deps;
  const publicUrl = config.publicUrl;
  const mcpUrl = new URL('/mcp', publicUrl);
  const secureCookies = publicUrl.protocol === 'https:';
  const reviews = service.reviews;
  const pending = new Map<string, PendingConsent>();
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);

  // Read per request, so a UI rebuild shows without restarting the server.
  const indexHtml = (): string | null => {
    const file = deps.uiDir ? join(deps.uiDir, 'index.html') : null;
    return file && existsSync(file) ? readFileSync(file, 'utf-8') : null;
  };

  const cookieToken = (req: Request): string | undefined => parseCookies(req.headers.cookie)[SESSION_COOKIE];

  const userFor = async (req: Request): Promise<User | null> => {
    if (deps.iap) {
      const identity = await deps.iap.identify(req);
      return identity ? users.findOrCreate(identity.email, identity.name) : null;
    }
    const userId = await webSessions.userFor(cookieToken(req));
    return userId ? users.get(userId) : null;
  };

  const sendPage = (res: Response, status: number, title: string, body: string, user: User | null, formTargets: string[] = [], selfScripts = false) => {
    res.status(status)
      .set('Content-Security-Policy', pageContentSecurityPolicy(formTargets, selfScripts))
      .set('Cache-Control', 'no-store')
      .type('html')
      .send(page({ title, body, user }));
  };

  /** Behind IAP a request without a valid assertion did not come through IAP, so there is nowhere to send it. */
  const notSignedIn = (res: Response, next: string) => {
    if (deps.iap) {
      sendPage(res, 401, 'Not signed in', '<h1>Not signed in</h1><p>This request carried no valid Google sign-in.</p>', null);
      return;
    }
    res.redirect(302, `/login?next=${encodeURIComponent(next)}`);
  };

  app.use((_req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Referrer-Policy', 'same-origin');
    next();
  });

  app.get('/healthz', (_req, res) => {
    res.json({ ok: true, version: deps.version });
  });

  app.get('/sections.js', (_req, res) => {
    res.type('text/javascript').set('Cache-Control', 'no-cache').send(SECTIONS_SCRIPT);
  });

  app.get('/settings.js', (_req, res) => {
    res.type('text/javascript').set('Cache-Control', 'no-cache').send(SETTINGS_SCRIPT);
  });

  app.get('/sessions.js', (_req, res) => {
    res.type('text/javascript').set('Cache-Control', 'no-cache').send(SESSIONS_SCRIPT);
  });

  if (deps.uiDir) {
    // Build artifacts, the same for everyone; nothing about a review is in them.
    app.use('/assets', express.static(join(deps.uiDir, 'assets'), { index: false, immutable: true, maxAge: '365d' }));
    for (const file of ['favicon.svg', 'brand.svg']) {
      app.get(`/${file}`, (_req, res) => res.sendFile(join(deps.uiDir!, file)));
    }
  }

  oauth.onAuthorize = async (client, params, res) => {
    const user = await userFor(res.req);
    if (!user) {
      notSignedIn(res, authorizeUrl(client, params));
      return;
    }
    const now = Date.now();
    for (const [id, entry] of pending) {
      if (entry.expiresAt < now) {
        pending.delete(id);
      }
    }
    const id = randomToken();
    pending.set(id, { client, params, userId: user.id, expiresAt: now + CONSENT_TTL_MS });
    const clientName = client.client_name?.trim() || 'An MCP client';
    const target = new URL(params.redirectUri);
    sendPage(res, 200, 'Connect an agent', `
      <h1>Connect ${escapeHtml(clientName)}?</h1>
      <p>${escapeHtml(clientName)} will be able to create review sessions and comment on them as
        <strong>${escapeHtml(user.email)}</strong>, with the GitHub access you have given this server.
        It can also mint automation tokens that act as you until you revoke them.</p>
      <p class="muted">After you allow it, you are sent back to <code>${escapeHtml(target.origin === 'null' ? target.protocol : target.origin)}</code>.</p>
      <form method="post" action="/oauth/consent">
        <input type="hidden" name="request" value="${escapeHtml(id)}">
        <button type="submit" name="decision" value="allow">Allow</button>
        <button type="submit" name="decision" value="deny">Deny</button>
      </form>`, user, [formTargetFor(params.redirectUri)]);
  };

  // The SDK compares client secrets as plain strings; see DbClientsStore for why this hashes them.
  app.use(['/token', '/revoke'], express.urlencoded({ extended: false }), (req, _res, next) => {
    hashPresentedClientSecret(req.body);
    next();
  });

  const limits = deps.rateLimit === false ? { rateLimit: false as const } : {};
  app.use(mcpAuthRouter({
    provider: oauth,
    issuerUrl: publicUrl,
    resourceServerUrl: mcpUrl,
    resourceName: 'diffity',
    authorizationOptions: limits,
    tokenOptions: limits,
    revocationOptions: limits,
    clientRegistrationOptions: limits,
  }));

  // Some clients look for the resource's metadata at the root rather than under its path.
  app.get('/.well-known/oauth-protected-resource', (_req, res) => {
    res.json({ resource: mcpUrl.href, authorization_servers: [publicUrl.href], resource_name: 'diffity' });
  });

  const bearer = requireBearerAuth({
    verifier: {
      verifyAccessToken: async token => {
        const automation = await deps.automationTokens.verify(token);
        if (automation) {
          return {
            token,
            clientId: `automation:${automation.name}`,
            scopes: [],
            // The SDK requires an expiry; an automation token lasts until it is revoked.
            expiresAt: Number.MAX_SAFE_INTEGER,
            extra: { userId: automation.userId, automation: true, automationName: automation.name },
          };
        }
        const scoped = await live.verifySessionToken(token);
        if (scoped) {
          return {
            token,
            clientId: 'session',
            scopes: [],
            expiresAt: scoped.expiresAt,
            extra: { userId: scoped.userId, sessionScope: scoped.sessionId },
          };
        }
        return oauth.verifyAccessToken(token);
      },
    },
    resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(mcpUrl),
  });

  app.post('/mcp', bearer, express.json({ limit: '12mb' }), async (req, res) => {
    const userId = req.auth?.extra?.userId;
    if (typeof userId !== 'string' || !(await users.get(userId))) {
      res.status(401).json({ error: 'The token belongs to no user' });
      return;
    }
    const automationName = req.auth!.extra!.automation === true ? String(req.auth!.extra!.automationName) : null;
    const sessionScope = typeof req.auth!.extra!.sessionScope === 'string' ? req.auth!.extra!.sessionScope : undefined;
    const server = createMcpServer({
      service,
      live,
      automationTokens: deps.automationTokens,
      userId,
      automation: automationName !== null,
      agentName: sessionScope ? 'Attendant' : automationName ?? (await oauth.clientsStore.clientName(req.auth!.clientId)) ?? 'Claude',
      version: deps.version,
      sessionScope,
    });
    // Stateless: every request is complete in itself, so nothing is held between them.
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => {
      void transport.close();
      void server.close();
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: { code: -32603, message: err instanceof Error ? err.message : String(err) },
          id: null,
        });
      }
    }
  });

  app.all('/mcp', bearer, (_req, res) => {
    res.status(405).set('Allow', 'POST').json({
      jsonrpc: '2.0',
      error: { code: -32000, message: 'This server is stateless: POST only' },
      id: null,
    });
  });

  // Outside IAP on the load balancer: the live token is the only credential it takes.
  app.get('/live/await', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const token = /^Bearer (\S+)$/.exec(req.headers.authorization ?? '')?.[1];
    const sessionId = typeof req.query.session === 'string' && req.query.session ? req.query.session : null;
    const userId = token ? await live.verifyToken(token, sessionId) : null;
    if (!userId) {
      res.status(401).json({
        error: sessionId
          ? 'The live token is missing, expired or for another session; get a new one with live_token'
          : 'The live token is missing, expired or for one session only; get one for your queue with live_token {}',
      });
      return;
    }
    const asked = Number(req.query.wait ?? MAX_WAIT_SECONDS);
    const wait = Number.isFinite(asked) ? Math.min(Math.max(asked, 0), MAX_WAIT_SECONDS) : MAX_WAIT_SECONDS;
    const listener = { userId, sessionId };
    await live.recordPoll(listener);
    const gone = new AbortController();
    res.on('close', () => gone.abort());
    const request = await live.next(listener, wait * 1000, gone.signal);
    if (gone.signal.aborted) {
      if (request) {
        await live.release(request.id);
      }
      return;
    }
    if (request?.kind === 'review') {
      const session = await reviews.getSession(userId, request.sessionId);
      if (session) {
        const update = await service.agentUpdate(session);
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
        });
        return;
      }
    }
    const thread = request?.threadId ? await reviews.getThread(userId, request.threadId) : null;
    const question = thread?.comments.find(comment => comment.id === request!.commentId);
    if (!request || !thread || !question) {
      res.status(204).end();
      return;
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
    });
  });

  const sameOrigin = requireSameOrigin(publicUrl);
  const forms = express.urlencoded({ extended: false, limit: '64kb' });

  app.get('/login', async (req, res) => {
    const next = safeNext(req.query.next);
    if (await userFor(req)) {
      res.redirect(302, next);
      return;
    }
    if (deps.iap) {
      notSignedIn(res, next);
      return;
    }
    const form = deps.devLogin
      ? deps.devLogin.renderForm({ action: '/login', next })
      : '<p class="error">No sign-in method is configured on this server.</p>';
    sendPage(res, 200, 'Sign in', `<h1>Sign in</h1>${form}`, null);
  });

  app.post('/login', sameOrigin, forms, async (req, res) => {
    const next = safeNext(req.body?.next);
    if (!deps.devLogin) {
      sendPage(res, 404, 'Sign in', '<p class="error">No sign-in form on this server.</p>', null);
      return;
    }
    const result = await deps.devLogin.handleLogin(req);
    if ('error' in result) {
      sendPage(res, 403, 'Sign in', `<h1>Sign in</h1><p class="error">${escapeHtml(result.error)}</p>${deps.devLogin.renderForm({ action: '/login', next })}`, null);
      return;
    }
    const user = await users.findOrCreate(result.email, result.name);
    const token = await webSessions.create(user.id);
    res.set('Set-Cookie', sessionCookie(token, { secure: secureCookies, maxAgeSeconds: WEB_SESSION_MAX_AGE_SECONDS }));
    res.redirect(303, next);
  });

  app.post('/logout', sameOrigin, async (req, res) => {
    if (deps.iap) {
      res.redirect(303, IAP_SIGN_OUT);
      return;
    }
    await webSessions.destroy(cookieToken(req));
    res.set('Set-Cookie', sessionCookie('', { secure: secureCookies, maxAgeSeconds: 0 }));
    res.redirect(303, '/login');
  });

  app.post('/oauth/consent', sameOrigin, forms, async (req, res) => {
    const user = await userFor(req);
    const id = typeof req.body?.request === 'string' ? req.body.request : '';
    const entry = pending.get(id);
    if (!user || !entry || entry.userId !== user.id || entry.expiresAt < Date.now()) {
      sendPage(res, 400, 'Connect an agent', '<p class="error">This request has expired. Start connecting again from your agent.</p>', user);
      return;
    }
    pending.delete(id);
    const target = new URL(entry.params.redirectUri);
    if (req.body.decision === 'allow') {
      target.searchParams.set('code', await oauth.issueCode(entry.client.client_id, user.id, entry.params));
    } else {
      target.searchParams.set('error', 'access_denied');
      target.searchParams.set('error_description', 'The user did not allow access');
    }
    if (entry.params.state !== undefined) {
      target.searchParams.set('state', entry.params.state);
    }
    res.set('Content-Security-Policy', pageContentSecurityPolicy([formTargetFor(entry.params.redirectUri)]));
    res.redirect(302, target.href);
  });

  /** `next` is the session page to return to once a token is saved. */
  const gitHubSection = async (user: User, next: string | null): Promise<string> => {
    if (deps.githubApp) {
      const login = await deps.githubApp.connectedLogin(user.id);
      const install = deps.githubApp.installUrl
        ? `<p class="muted">The app can only read repositories it is installed on. <a href="${escapeHtml(deps.githubApp.installUrl)}">Install it</a> on more.</p>`
        : '';
      return login !== null
        ? `<p>Connected as <strong>${escapeHtml(login || 'a GitHub user')}</strong>.</p>
           <form method="post" action="/github/disconnect"><button type="submit">Disconnect</button></form>${install}`
        : `<p>Not connected: only public repositories can be reviewed.</p>
           <p><a href="/github/connect">Connect GitHub</a></p>${install}`;
    }
    const own = (await users.gitHubToken(user.id)) !== null;
    const status = own
      ? `Your own token is set${user.githubLogin ? ` (${user.githubLogin})` : ''}.`
      : deps.gitHubTokenFallback
        ? 'No token of your own; this server’s development token is used.'
        : 'No token set: only public repositories can be reviewed.';
    return `
      <p>${escapeHtml(status)} Every session is checked against GitHub with this token before anything is fetched.</p>
      <form method="post" action="/settings/github-token">
        ${next ? `<input type="hidden" name="next" value="${escapeHtml(next)}">` : ''}
        <label>Personal access token <input type="password" name="token" autocomplete="off" required></label>
        <button type="submit">Save</button>
      </form>
      ${own ? '<form method="post" action="/settings/github-token"><input type="hidden" name="clear" value="1"><button type="submit">Remove my token</button></form>' : ''}`;
  };

  app.get('/settings', async (req, res) => {
    const user = await userFor(req);
    if (!user) {
      notSignedIn(res, req.originalUrl);
      return;
    }
    const [settings, routineSettings, pullRepos] = await Promise.all([
      users.settings(user.id),
      users.routineSettings(user.id),
      service.pullRepos(user.id),
    ]);
    sendPage(res, 200, 'Settings', `
      <h1>Settings</h1>
      <h2>GitHub access</h2>
      ${await gitHubSection(user, sessionPageNext(req.query.next))}
      <h2 id="review-requests">Pull request lists</h2>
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
      <h2>Call an agent</h2>
      <p>When you ask for a review from this page, or ask a question while no agent is listening, diffity fires this Claude
        routine with the session and a token that works on that session only.</p>
      <details>
        <summary>Set up the routine</summary>
        <ol>
          <li>On claude.ai, open Routines and create a new routine, for example “Diffity attendant”. Trigger: <strong>API</strong>.
            Repositories: the ones you review, so the run can fetch the head. Cloud environment: one whose network allows
            <code>${escapeHtml(publicUrl.host)}</code>; no diffity secret is needed, the token arrives in the payload.
            Prompt: the one below. Save, then copy the fire URL and the API key the trigger shows.</li>
          <li>Paste them in the form below and save. The key is never shown again; an empty key on a later save keeps it.</li>
          <li>Try it: <strong>Create and review</strong> a pull request on the Sessions page. The session page says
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
        <p><label>Fire URL <input type="text" name="url" size="60" value="${escapeHtml(routineSettings.url ?? '')}"></label></p>
        <p><label>Key <input type="password" name="key" autocomplete="off"></label>
          <span class="muted">${routineSettings.keySet ? 'Key is set' : 'No key yet'}</span></p>
        <button type="submit">Save</button>
      </form>
      ${routineSettings.url || routineSettings.keySet
        ? '<form method="post" action="/settings/routine"><input type="hidden" name="clear" value="1"><button type="submit">Remove</button></form>'
        : ''}
      <h2>Connect an agent</h2>
      <p>Add this server to Claude Code as an MCP connector; it signs you in through this page the first time.
        Its <code>review</code> prompt holds the review method.</p>
      <pre>claude mcp add --transport http diffity ${escapeHtml(mcpUrl.href)}</pre>
      <script src="/settings.js"></script>`, user, [], true);
  });

  app.post('/settings/github-token', sameOrigin, forms, async (req, res) => {
    const user = await userFor(req);
    if (!user) {
      notSignedIn(res, '/settings');
      return;
    }
    if (deps.githubApp) {
      sendPage(res, 404, 'Settings', '<p class="error">This server connects GitHub through its app; see <a href="/settings">Settings</a>.</p>', user);
      return;
    }
    const token = req.body?.clear === '1' ? null : (typeof req.body?.token === 'string' ? req.body.token.trim() : '') || null;
    await users.setGitHubToken(user.id, token, token ? await service.github.viewerLogin(token) : null);
    res.redirect(303, (token ? sessionPageNext(req.body?.next) : null) ?? '/settings');
  });

  app.post('/settings/review-requests', sameOrigin, forms, async (req, res) => {
    const user = await userFor(req);
    if (!user) {
      notSignedIn(res, '/settings');
      return;
    }
    const raw: string = typeof req.body?.skipTitles === 'string' ? req.body.skipTitles : '';
    const listed = new Set(formValues(req.body?.repos).map(slug => slug.toLowerCase()));
    const known = new Set(formValues(req.body?.knownRepos).map(slug => slug.toLowerCase()).filter(isRepoSlug));
    // Only the repositories this page showed change; one skipped elsewhere since the page loaded stays skipped.
    await users.updateSettings(user.id, current => ({
      skipTitles: [...new Set(raw.split(/\r?\n/).map(line => line.trim()).filter(Boolean))],
      includeDrafts: req.body?.includeDrafts === '1',
      skipRepos: [...current.skipRepos.filter(slug => !known.has(slug)), ...[...known].filter(slug => !listed.has(slug))],
    }));
    res.redirect(303, '/settings');
  });

  app.post('/settings/unhide-pull', sameOrigin, forms, async (req, res) => {
    const user = await userFor(req);
    if (!user) {
      notSignedIn(res, '/settings');
      return;
    }
    const pull = pullFromForm(req.body);
    if (!pull) {
      sendPage(res, 400, 'Settings', '<p class="error">That is not a pull request.</p><p><a href="/settings">Settings</a></p>', user);
      return;
    }
    await users.unhidePull(user.id, pull);
    res.redirect(303, '/settings#review-requests');
  });

  app.post('/settings/routine', sameOrigin, forms, async (req, res) => {
    const user = await userFor(req);
    if (!user) {
      notSignedIn(res, '/settings');
      return;
    }
    if (req.body?.clear === '1') {
      await users.setRoutine(user.id, null, null);
      res.redirect(303, '/settings');
      return;
    }
    const url = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    if (!url.startsWith('https://')) {
      sendPage(res, 400, 'Settings', '<p class="error">The fire URL must start with https://.</p><p><a href="/settings">Settings</a></p>', user);
      return;
    }
    const key = typeof req.body?.key === 'string' ? req.body.key.trim() : '';
    await users.setRoutine(user.id, url, key || undefined);
    res.redirect(303, '/settings');
  });

  app.get('/github/connect', async (req, res) => {
    const user = await userFor(req);
    if (!user) {
      notSignedIn(res, req.originalUrl);
      return;
    }
    const next = sessionPageNext(req.query.next);
    if (!deps.githubApp) {
      res.redirect(302, next ? `/settings?next=${encodeURIComponent(next)}` : '/settings');
      return;
    }
    res.redirect(302, await deps.githubApp.authorizeUrl(user.id, next));
  });

  app.get('/github/callback', async (req, res) => {
    const user = await userFor(req);
    if (!user) {
      notSignedIn(res, '/settings');
      return;
    }
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    if (!deps.githubApp || !code || !state) {
      sendPage(res, 400, 'GitHub', '<p class="error">GitHub did not connect. Try again from <a href="/settings">Settings</a>.</p>', user);
      return;
    }
    let next: string | null;
    try {
      ({ next } = await deps.githubApp.complete(user.id, code, state));
    } catch (err) {
      if (!(err instanceof GitHubConnectError)) {
        throw err;
      }
      sendPage(res, 400, 'GitHub', `<p class="error">${escapeHtml(err.message)}</p><p><a href="/settings">Settings</a></p>`, user);
      return;
    }
    res.redirect(302, sessionPageNext(next) ?? '/settings');
  });

  app.post('/github/disconnect', sameOrigin, async (req, res) => {
    const user = await userFor(req);
    if (user && deps.githubApp) {
      await deps.githubApp.disconnect(user.id);
    }
    res.redirect(303, '/settings');
  });

  const section = (heading: string, content: string, count?: number): string =>
    `<details open data-section="${heading}"><summary><h2>${heading}${count === undefined ? '' : ` (${count})`}</h2></summary>${content}</details>`;

  const draftBadge = '<span class="badge">Draft</span>';

  const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`;

  /** Who one of the user's own pull requests is waiting on. */
  const ownStatus = (request: ReviewRequestRow): string => {
    const parts = request.draft ? [draftBadge] : [];
    if (!request.requestedReviewers) {
      parts.push('<span class="muted" title="GitHub did not let diffity read its reviews; is the diffity App installed on this repository?">Status unknown</span>');
      return parts.join(' ');
    }
    const reviewers = request.requestedReviewers;
    const openThreads = request.openThreads ?? 0;
    if (openThreads === 0 && request.moreThreads) {
      parts.push('<span class="muted" title="Only the first page of review threads was read">Open threads unknown ·</span>');
    }
    if (openThreads > 0) {
      parts.push(`Waiting on: you · ${openThreads}${request.moreThreads ? '+' : ''} open thread${openThreads === 1 && !request.moreThreads ? '' : 's'}`);
    } else if (reviewers.length > 0) {
      const count = Math.max(request.requestedReviewerCount ?? 0, reviewers.length);
      const shown = reviewers.slice(0, 2).join(', ') + (count > 2 ? ', …' : '');
      const all = `${plural(count, 'review')} requested: ${reviewers.join(', ')}${count > reviewers.length ? ', …' : ''}`;
      parts.push(`<span title="${escapeHtml(all)}">Waiting on: ${escapeHtml(shown)}</span>`);
    } else if (request.reviewDecision === 'APPROVED') {
      parts.push('Approved');
    } else if (request.reviewDecision === 'CHANGES_REQUESTED') {
      parts.push('Changes requested');
    } else {
      parts.push('<span class="muted">No reviewer requested</span>');
    }
    return parts.join(' ');
  };

  const pullsSection = async (
    heading: string,
    connectFor: string,
    empty: string,
    list: () => Promise<{ rows: ReviewRequestRow[]; hidden: number; fetchedAt: number } | null>,
    reachable: boolean,
    own = false,
  ): Promise<{ html: string; fetchedAt: number | null; failed?: true }> => {
    let found: { rows: ReviewRequestRow[]; hidden: number; fetchedAt: number } | null;
    try {
      found = await list();
    } catch (err) {
      return {
        html: section(heading, `<p class="error">GitHub could not be asked: ${escapeHtml(err instanceof Error ? err.message : String(err))}</p>`),
        fetchedAt: null,
        failed: true,
      };
    }
    if (!found) {
      return { html: section(heading, `<p class="muted"><a href="/settings">Connect GitHub on Settings</a> to see ${connectFor}.</p>`), fetchedAt: null };
    }
    const hidden = found.hidden > 0 ? ` <span class="muted">(${found.hidden} hidden by your <a href="/settings#review-requests">filters</a>)</span>` : '';
    if (found.rows.length === 0) {
      return { html: section(heading, `<p>${empty}${hidden}</p>`, 0), fetchedAt: found.fetchedAt };
    }
    const rows = found.rows.map(request => {
      const slug = `${request.owner}/${request.repo}`;
      const action = request.session
        ? `<a href="/s/${escapeHtml(request.session.id)}/" target="_blank" rel="noopener"${request.movedTo
          ? ` title="${escapeHtml(`Reviewed at ${request.session.headSha.slice(0, 7)}; opens on the current head, ${request.movedTo.slice(0, 7)}`)}"`
          : ''}>open · ${escapeHtml((request.movedTo ?? request.session.headSha).slice(0, 7))}</a>${reachable
          ? ` <form class="inline" method="post" action="/sessions/${escapeHtml(request.session.id)}/review-request"><button type="submit">review</button></form>`
          : ''}`
        : `<form class="inline" method="post" action="/sessions" target="_blank">
             <input type="hidden" name="repo" value="${escapeHtml(slug)}">
             <input type="hidden" name="pr" value="${request.number}">
             ${reachable
               ? '<input type="hidden" name="review" value="1"><button type="submit">Create and review</button>'
               : '<button type="submit">Create session</button>'}
           </form>`;
      return `
      <tr>
        <td><a href="${escapeHtml(request.url)}">${escapeHtml(`${slug}#${request.number}`)}</a></td>
        <td>${escapeHtml(request.title)}${!own && request.draft ? ` ${draftBadge}` : ''}</td>
        <td>${own ? ownStatus(request) : escapeHtml(request.author)}</td>
        <td class="muted">${escapeHtml(request.updatedAt.slice(0, 16).replace('T', ' '))}</td>
        <td>${action}</td>
        <td>${pullMenu(slug, request.number)}</td>
      </tr>`;
    }).join('');
    return {
      html: section(heading, `
      <table><tr><th>Pull request</th><th>Title</th><th>${own ? 'Status' : 'Author'}</th><th>Updated</th><th></th><th></th></tr>${rows}</table>
      ${hidden ? `<p>${hidden}</p>` : ''}`, found.rows.length),
      fetchedAt: found.fetchedAt,
    };
  };

  /**
   * Everything on the sessions page below its status line. `fetchedAt` is when GitHub was last asked for the
   * oldest list shown, or now when no list came from GitHub.
   */
  const sessionsBody = async (user: User, { fresh = false } = {}): Promise<{ html: string; fetchedAt: number; failed: boolean }> => {
    const now = Date.now();
    const status = await live.userStatus(user.id);
    const listening = status.listening;
    const reachable = listening || (await routine.configured(user.id));
    const [requests, own, sessions] = await Promise.all([
      pullsSection('Awaiting your review', 'pull requests waiting for your review', 'Nothing is waiting for your review.', async () => {
        const found = await service.reviewRequests(user.id, { now, fresh });
        return found && { rows: found.requests, hidden: found.hidden, fetchedAt: found.fetchedAt };
      }, reachable),
      pullsSection('Your open pull requests', 'your open pull requests', 'You have no open pull requests.', async () => {
        const found = await service.ownPulls(user.id, { now, fresh });
        return found && { rows: found.requests, hidden: found.hidden, fetchedAt: found.fetchedAt };
      }, reachable, true),
      reviews.listSessions(user.id),
    ]);
    const rows = sessions.map(session => `
      <tr>
        <td><a href="/s/${session.id}/" target="_blank" rel="noopener">${escapeHtml(`${session.owner}/${session.repo}`)}</a></td>
        <td>${escapeHtml(describeSession(session))}</td>
        <td class="muted">${escapeHtml(session.createdAt.slice(0, 16).replace('T', ' '))}</td>
      </tr>`).join('');
    const agent = status.working > 0
      ? `<p><strong>Agent working on ${status.working} request${status.working === 1 ? '' : 's'}</strong></p>`
      : listening
        ? '<p><strong>Agent listening</strong> <span class="muted">· Create and review hands a pull request to it</span></p>'
        : '';
    const html = agent + requests.html + own.html + (sessions.length > 0
      ? section('Your review sessions', `<table><tr><th>Repository</th><th>Change</th><th>Created</th></tr>${rows}</table>`, sessions.length)
      : section('No review sessions yet', `<p>Ask your agent to <code>create_session</code> through the diffity MCP connector.
         See <a href="/settings">settings</a> for how to add it.</p>`));
    const fetched = [requests.fetchedAt, own.fetchedAt].filter((at): at is number => at !== null);
    return { html, fetchedAt: fetched.length > 0 ? Math.min(...fetched) : now, failed: !!(requests.failed || own.failed) };
  };

  app.get('/', async (req, res) => {
    const user = await userFor(req);
    if (!user) {
      notSignedIn(res, req.originalUrl);
      return;
    }
    const body = await sessionsBody(user);
    sendPage(res, 200, 'Sessions', sessionsStatus(body.fetchedAt, Date.now())
      + `<div id="sessions" data-fetched-at="${new Date(body.fetchedAt).toISOString()}">${body.html}</div>`
      + '<script src="/sections.js"></script><script src="/sessions.js"></script>', user, [], true);
  });

  app.get('/sessions/body', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const user = await userFor(req);
    if (!user) {
      res.status(401).json({ error: 'Sign in first' });
      return;
    }
    const body = await sessionsBody(user, { fresh: req.query.fresh === '1' });
    // A failed GitHub search is not swapped in over the lists the page already shows.
    res.status(body.failed ? 502 : 200)
      .set('Content-Security-Policy', pageContentSecurityPolicy())
      .set('X-Fetched-At', new Date(body.fetchedAt).toISOString()).type('html').send(body.html);
  });

  app.post('/sessions', sameOrigin, forms, async (req, res) => {
    const user = await userFor(req);
    if (!user) {
      notSignedIn(res, '/');
      return;
    }
    const repo = typeof req.body?.repo === 'string' ? req.body.repo : '';
    try {
      const { session } = await service.createSession(user.id, { repo, pr: Number(req.body?.pr) });
      if (req.body?.review === '1') {
        await requestReview(live, routine, user.id, session);
      } else {
        await requestUpdateIfDue({ live, routine, reviews }, user.id, session.id);
      }
      res.redirect(303, `/s/${session.id}/`);
    } catch (err) {
      sendPage(res, err instanceof ServiceError ? err.status : 500, 'No session', `
        <h1>No session was created</h1>
        <p class="error">${escapeHtml(err instanceof Error ? err.message : String(err))}</p>
        <p><a href="/">Back to your sessions</a></p>`, user);
    }
  });

  app.post('/sessions/:id/review-request', sameOrigin, async (req, res) => {
    const user = await userFor(req);
    if (!user) {
      notSignedIn(res, '/');
      return;
    }
    const id = String(req.params.id);
    const session = await reviews.getSession(user.id, id);
    if (!session || session.id !== id) {
      sendPage(res, 404, 'Not found', '<h1>No such session</h1><p><a href="/">Your sessions</a></p>', user);
      return;
    }
    const current = await service.sessionToReview(session);
    await requestReview(live, routine, user.id, current);
    res.redirect(303, '/');
  });

  app.post('/sessions/skip-repo', sameOrigin, forms, async (req, res) => {
    const user = await userFor(req);
    if (!user) {
      notSignedIn(res, '/');
      return;
    }
    const repo = typeof req.body?.repo === 'string' ? req.body.repo : '';
    if (!isRepoSlug(repo)) {
      sendPage(res, 400, 'Sessions', '<p class="error">That is not a repository.</p><p><a href="/">Back to your sessions</a></p>', user);
      return;
    }
    const slug = parseRepoSlug(repo);
    await users.skipRepo(user.id, `${slug.owner}/${slug.repo}`);
    res.redirect(303, '/');
  });

  app.post('/sessions/hide-pull', sameOrigin, forms, async (req, res) => {
    const user = await userFor(req);
    if (!user) {
      notSignedIn(res, '/');
      return;
    }
    const pull = pullFromForm(req.body);
    if (!pull) {
      sendPage(res, 400, 'Sessions', '<p class="error">That is not a pull request.</p><p><a href="/">Back to your sessions</a></p>', user);
      return;
    }
    await users.hidePull(user.id, pull);
    res.redirect(303, '/');
  });

  app.get('/api/live/status', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const user = await userFor(req);
    if (!user) {
      res.status(401).json({ error: 'Sign in first' });
      return;
    }
    res.json({ ...(await live.userStatus(user.id)), routine: await routine.configured(user.id) } satisfies LiveStatusResponse);
  });

  app.use('/s/:sid/api', requireSameOrigin(publicUrl), (_req, res, next) => {
    res.set('Content-Security-Policy', UI_CONTENT_SECURITY_POLICY);
    res.set('Cache-Control', 'no-store');
    next();
  }, uiApiRouter({ service, live, routine, users, userFor }));

  /** Whether the user has a GitHub token of their own, or the server's development token stands in for one. */
  const hasGitHubAccess = async (user: User): Promise<boolean> => {
    if (deps.githubApp) {
      return (await deps.githubApp.connectedLogin(user.id)) !== null;
    }
    return deps.gitHubTokenFallback || (await users.gitHubToken(user.id)) !== null;
  };

  app.get('/s/:sid{/*rest}', async (req, res) => {
    const user = await userFor(req);
    if (!user) {
      notSignedIn(res, req.originalUrl);
      return;
    }
    const view = await service.viewSession(user.id, req.params.sid);
    if ((!view || view.session.id !== req.params.sid) && !(await hasGitHubAccess(user))) {
      // The same page for every sid, so it does not tell whether the session exists.
      const connect = `/github/connect?next=${encodeURIComponent(req.originalUrl)}`;
      sendPage(res, 404, 'Connect GitHub', `<h1>Connect GitHub to open this session</h1>
        <p>A session opens for you only when your GitHub account can read its repository, and you have not connected GitHub yet.
          After you connect it, you return to this page.</p>
        <p><a href="${escapeHtml(connect)}">Connect GitHub</a></p>
        <p><a href="/">Your sessions</a></p>`, user);
      return;
    }
    if (!view || view.session.id !== req.params.sid) {
      sendPage(res, 404, 'Not found', `<h1>No such session</h1>
        <p>No such session, or you cannot read its repository. Connect GitHub on <a href="/settings">Settings</a> if you have not.</p>
        <p><a href="/">Your sessions</a></p>`, user);
      return;
    }
    const { session } = view;
    const html = indexHtml();
    if (!html) {
      sendPage(res, 503, 'Not built', '<h1>The review UI is not built</h1><p>Run <code>pnpm build</code> at the repository root.</p>', user);
      return;
    }
    // The UI reads its API and router base from this, so one build serves every session.
    const base = JSON.stringify(`/s/${session.id}`).replaceAll('<', '\\u003c');
    res.status(200)
      .set('Content-Security-Policy', UI_CONTENT_SECURITY_POLICY)
      .set('Cache-Control', 'no-store')
      .type('html')
      .send(html.replace('<head>', `<head><script>window.__DIFFITY_BASE__=${base}</script>`));
  });

  app.use((_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const status = typeof (err as { status?: unknown })?.status === 'number' ? (err as { status: number }).status : 500;
    if (!res.headersSent) {
      res.status(status).json({
        error: status === 400 ? 'Request body must be valid JSON' : err instanceof Error ? err.message : String(err),
      });
    }
  });

  return app;
}

/** The `⋯` menu at the end of a pull request row on the Sessions page; works without script. */
function pullMenu(slug: string, number: number): string {
  const repo = `<input type="hidden" name="repo" value="${escapeHtml(slug)}">`;
  return `<details class="menu"><summary aria-label="More actions" title="More actions">⋯</summary><div class="menu-items">
    <form method="post" action="/sessions/hide-pull">${repo}<input type="hidden" name="pr" value="${number}"><button type="submit">Hide this pull request</button></form>
    <form method="post" action="/sessions/skip-repo">${repo}<button type="submit">Skip repository ${escapeHtml(slug)}</button></form>
  </div></details>`;
}

/**
 * A checkbox per repository in the user's pull request lists or skipped, checked where it is listed. An unchecked
 * box is not submitted, so each one also names its repository in `knownRepos`.
 */
function repositoryChoices(pullRepos: string[], skipRepos: string[]): string {
  const repos = new Map(pullRepos.map(slug => [slug.toLowerCase(), slug]));
  for (const slug of skipRepos) {
    if (!repos.has(slug)) {
      repos.set(slug, slug);
    }
  }
  if (repos.size === 0) {
    return '<p class="muted">No repositories yet. Use ⋯ on a row of the Sessions page to skip one.</p>';
  }
  const skipped = new Set(skipRepos);
  const items = [...repos].sort(([a], [b]) => a.localeCompare(b)).map(([key, slug]) => `
          <li><label><input type="checkbox" name="repos" value="${escapeHtml(key)}"${skipped.has(key) ? '' : ' checked'}> ${escapeHtml(slug)}</label><input type="hidden" name="knownRepos" value="${escapeHtml(key)}"></li>`).join('');
  return `<p>Repositories, unchecked ones are skipped</p>
        <ul class="plain">${items}
        </ul>`;
}

/** Outside the settings form, since its buttons are forms of their own. */
function hiddenPullsList(hiddenPulls: string[]): string {
  if (hiddenPulls.length === 0) {
    return '';
  }
  const items = [...hiddenPulls].reverse().map(key => {
    const at = key.lastIndexOf('#');
    const repo = key.slice(0, at);
    const number = key.slice(at + 1);
    return `
        <li><a href="${escapeHtml(`https://github.com/${repo}/pull/${number}`)}">${escapeHtml(key)}</a>
          <form class="inline" method="post" action="/settings/unhide-pull"><input type="hidden" name="repo" value="${escapeHtml(repo)}"><input type="hidden" name="pr" value="${escapeHtml(number)}"><button type="submit" class="small">Show again</button></form></li>`;
  }).join('');
  return `<h3>Hidden pull requests</h3>
      <ul class="plain">${items}
      </ul>`;
}

/** The pull request a form names by `repo` and `pr`, as `owner/name#number`; null when either is not one. */
function pullFromForm(body: Record<string, unknown> | undefined): string | null {
  const repo = typeof body?.repo === 'string' ? body.repo : '';
  const pr = typeof body?.pr === 'string' ? body.pr : '';
  if (!isRepoSlug(repo) || !/^[1-9]\d{0,9}$/.test(pr)) {
    return null;
  }
  const slug = parseRepoSlug(repo);
  return prKey(slug.owner, slug.repo, Number(pr));
}

function isRepoSlug(value: string): boolean {
  try {
    parseRepoSlug(value);
    return true;
  } catch {
    return false;
  }
}

/** A urlencoded field given once arrives as a string, given more than once as an array. */
function formValues(value: unknown): string[] {
  if (typeof value === 'string') {
    return [value];
  }
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];
}
