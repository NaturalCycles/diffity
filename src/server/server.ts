import { createServer } from 'node:http'
import type { Server } from 'node:http'
import type { JWTVerifyGetKey } from 'jose'
import { createApp } from './app.js'
import { AutomationTokens } from './automation.js'
import { CHANGELOG } from './changelog.js'
import type { ChangelogEntry } from './changelog.js'
import { SessionCleanup } from './cleanup.js'
import { isAllowedEmail } from './config.js'
import type { Config } from './config.js'
import { openDb } from './db.js'
import type { Db } from './db.js'
import { Decisions } from './decisions.js'
import { Mirrors, githubRemoteUrl } from './git.js'
import type { RemoteUrlBuilder } from './git.js'
import { GitHubAppAccess, GitHubAppBot } from './github-app.js'
import { GitHubApi, StoredTokenAccess } from './github.js'
import type { GitHubAccess } from './github.js'
import { Live } from './live.js'
import { DevLoginProvider, IapLogin } from './login.js'
import { OAuthProvider } from './oauth.js'
import { RepoPolicy } from './repo-policy.js'
import { Reviews } from './reviews.js'
import { Routine } from './routine.js'
import { ReviewService } from './service.js'
import { Users, WebSessions } from './users.js'

export interface ServerOverrides {
  db?: Db
  remoteUrl?: RemoteUrlBuilder
  gitHubAccess?: GitHubAccess
  /** IAP's signing keys, instead of fetching Google's. */
  iapKeys?: JWTVerifyGetKey
  uiDir?: string | null
  rateLimit?: boolean
  version?: string
  changelog?: ChangelogEntry[]
  /** What fires the users' routines, instead of the network. */
  routineFetch?: typeof fetch
  /** Lets a routine's fire URL be any host, such as a test's fake one. */
  routineAnyHost?: boolean
}

export interface RunningServer {
  server: Server
  port: number
  db: Db
  oauth: OAuthProvider
  users: Users
  service: ReviewService
  live: Live
  githubApp: GitHubAppAccess | null
  close: () => Promise<void>
}

export async function startServer(
  config: Config,
  overrides: ServerOverrides = {},
  listen: { port?: number; host?: string } = {},
): Promise<RunningServer> {
  const db = overrides.db ?? (await openDb(config))
  const users = new Users(db, config.secretKey)
  const webSessions = new WebSessions(db)
  const oauth = new OAuthProvider(db, {
    resourceUrl: new URL('/mcp', config.publicUrl),
    userAllowed: async userId => {
      const user = await users.get(userId)
      return user !== null && isAllowedEmail(config, user.email)
    },
  })
  const reviews = new Reviews(db)
  const api = new GitHubApi(config.githubApiUrl)
  const repoPolicy = new RepoPolicy(api, config)
  const mirrors = new Mirrors(config.dataDir, overrides.remoteUrl ?? githubRemoteUrl, repoPolicy)
  const githubApp = config.githubApp
    ? new GitHubAppAccess(db, config.secretKey, config.githubApp, {
        githubUrl: config.githubUrl,
        api,
        callbackUrl: new URL('/github/callback', config.publicUrl).href,
        fallbackToken: config.devGitHubToken,
      })
    : null
  const bot = config.githubApp?.bot
    ? new GitHubAppBot(config.githubApp.bot, {
        api,
        slug: config.githubApp.slug,
        installUrl: githubApp?.installUrl,
      })
    : null
  const access =
    overrides.gitHubAccess ?? githubApp ?? new StoredTokenAccess(users, config.devGitHubToken)
  const service = new ReviewService(
    reviews,
    mirrors,
    api,
    access,
    config.publicUrl,
    users,
    bot,
    repoPolicy,
  )
  const live = new Live(db)
  const routine = new Routine(db, users, live, config.publicUrl, {
    fetch: overrides.routineFetch,
    anyHost: overrides.routineAnyHost,
  })

  const app = createApp({
    config,
    users,
    webSessions,
    oauth,
    automationTokens: new AutomationTokens(db),
    service,
    live,
    routine,
    decisions: new Decisions(db),
    devLogin: config.devLogin ? new DevLoginProvider(config) : null,
    iap: config.iapAudience
      ? new IapLogin({ ...config, iapAudience: config.iapAudience }, overrides.iapKeys)
      : null,
    githubApp,
    uiDir: overrides.uiDir ?? null,
    version: overrides.version ?? '0.0.0',
    changelog: overrides.changelog ?? CHANGELOG,
    rateLimit: overrides.rateLimit,
    gitHubTokenFallback: config.devGitHubToken !== null,
  })

  const server = createServer(app)
  const cleanup = new SessionCleanup(users, reviews)
  const purge = setInterval(
    () => {
      const now = Date.now()
      void Promise.all([
        oauth.purgeExpired(),
        live.purgeExpired(now),
        db.query('DELETE FROM web_sessions WHERE expires_at < $1', [now]),
        db.query('DELETE FROM github_oauth_states WHERE expires_at < $1', [now]),
      ]).catch(err => console.error('Purging expired rows failed:', err))
      void cleanup
        .run(now)
        .catch(err => console.error('Deleting sessions not updated for a while failed:', err))
    },
    60 * 60 * 1000,
  )
  purge.unref()

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(listen.port ?? config.port, listen.host ?? config.bindHost, () => {
      server.off('error', reject)
      resolve()
    })
  })
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : config.port

  return {
    server,
    port,
    db,
    oauth,
    users,
    service,
    live,
    githubApp,
    close: () =>
      new Promise(resolve => {
        clearInterval(purge)
        server.closeAllConnections()
        server.close(() => {
          void db.close().then(resolve, resolve)
        })
      }),
  }
}
