import { createPrivateKey, randomBytes } from 'node:crypto'

export interface Config {
  publicUrl: URL
  port: number
  /**
   * Loopback by default for a localhost public URL, since the dev login trusts any typed email; a
   * container sets 0.0.0.0 and publishes the port.
   */
  bindHost: string
  dataDir: string
  secretKey: Buffer
  /** True when no key was configured and one was made up for this run. */
  secretKeyGenerated: boolean
  devLogin: boolean
  allowedDomain: string
  allowedEmails: string[]
  devGitHubToken: string | null
  githubApiUrl: string
  /** Where users authorize the GitHub App and trade codes for tokens. */
  githubUrl: string
  githubApp: GitHubAppConfig | null
  /** Postgres; without it the database is PGlite under the data directory. */
  databaseUrl: string | null
  pgCa: string | null
  /** The IAP backend service's audience; when set, every page request must carry IAP's signed header. */
  iapAudience: string | null
  /** Express's `trust proxy`: how many proxies stand between the client and this process. */
  trustProxy: boolean | number | string
  /** Lowercase GitHub owners whose repositories may be mirrored; empty allows every owner. */
  allowedOwners: string[]
  /** The largest repository, by GitHub's own size, that is mirrored. */
  maxRepoMb: number
  /** Lowercase hosts whose https redirect targets the consent page shows without a warning. */
  knownRedirectHosts: string[]
}

export interface GitHubAppConfig {
  clientId: string
  clientSecret: string
  /** For the install link; the app's name in its github.com URL. */
  slug: string | null
  /** Lets agents post reviews as the App itself; null without the App id and private key. */
  bot: GitHubBotConfig | null
}

export interface GitHubBotConfig {
  appId: number
  privateKey: string
}

export class ConfigError extends Error {}

const DEFAULT_MAX_REPO_MB = 1024
const DEFAULT_KNOWN_REDIRECT_HOSTS = 'claude.ai,claude.com,vscode.dev'

const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]'])

export function isLoopbackUrl(url: URL): boolean {
  return LOOPBACK_HOSTNAMES.has(url.hostname)
}

function flag(value: string | undefined): boolean {
  return value === '1' || value?.toLowerCase() === 'true'
}

function parsePublicUrl(raw: string | undefined): URL {
  const text = raw?.trim() || 'http://localhost:5390'
  let url: URL
  try {
    url = new URL(text)
  } catch {
    throw new ConfigError(`DIFFITY_PUBLIC_URL is not a URL: ${text}`)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ConfigError('DIFFITY_PUBLIC_URL must be http or https')
  }
  if (url.pathname !== '/' || url.search || url.hash) {
    throw new ConfigError('DIFFITY_PUBLIC_URL must be an origin, without a path, query or fragment')
  }
  return url
}

function parsePort(raw: string | undefined): number {
  if (!raw?.trim()) {
    return 5390
  }
  const port = Number(raw)
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new ConfigError(`PORT must be an integer between 0 and 65535, got ${raw}`)
  }
  return port
}

function parseSecretKey(
  raw: string | undefined,
  publicUrl: URL,
): { key: Buffer; generated: boolean } {
  if (!raw?.trim()) {
    // Stored GitHub tokens cannot be read back after a restart with a different key, which is
    // acceptable on a laptop and never anywhere else.
    if (!isLoopbackUrl(publicUrl)) {
      throw new ConfigError(
        'DIFFITY_SECRET_KEY is required when DIFFITY_PUBLIC_URL is not localhost',
      )
    }
    return { key: randomBytes(32), generated: true }
  }
  const key = Buffer.from(raw.trim(), 'base64')
  if (key.length !== 32) {
    throw new ConfigError(
      'DIFFITY_SECRET_KEY must be 32 bytes, base64-encoded (openssl rand -base64 32)',
    )
  }
  return { key, generated: false }
}

function parseEmails(raw: string | undefined): string[] {
  return (raw ?? '')
    .split(',')
    .map(email => email.trim().toLowerCase())
    .filter(Boolean)
}

function parseTrustProxy(raw: string | undefined): boolean | number | string {
  const text = raw?.trim()
  if (!text || text === 'false' || text === '0') {
    return false
  }
  if (text === 'true') {
    return true
  }
  return /^\d+$/.test(text) ? Number(text) : text
}

function parseGitHubApp(env: NodeJS.ProcessEnv): GitHubAppConfig | null {
  const clientId = env['DIFFITY_GITHUB_APP_CLIENT_ID']?.trim()
  const clientSecret = env['DIFFITY_GITHUB_APP_CLIENT_SECRET']?.trim()
  if (!clientId && !clientSecret) {
    if (env['DIFFITY_GITHUB_APP_ID']?.trim() || env['DIFFITY_GITHUB_APP_PRIVATE_KEY']?.trim()) {
      throw new ConfigError(
        'DIFFITY_GITHUB_APP_ID needs the App configured: DIFFITY_GITHUB_APP_CLIENT_ID and DIFFITY_GITHUB_APP_CLIENT_SECRET',
      )
    }
    return null
  }
  if (!clientId || !clientSecret) {
    throw new ConfigError(
      'DIFFITY_GITHUB_APP_CLIENT_ID and DIFFITY_GITHUB_APP_CLIENT_SECRET go together',
    )
  }
  return {
    clientId,
    clientSecret,
    slug: env['DIFFITY_GITHUB_APP_SLUG']?.trim() || null,
    bot: parseGitHubBot(env),
  }
}

function parseGitHubBot(env: NodeJS.ProcessEnv): GitHubBotConfig | null {
  const appId = env['DIFFITY_GITHUB_APP_ID']?.trim()
  // A secret pasted as one line keeps its line breaks as literal \n.
  const privateKey = env['DIFFITY_GITHUB_APP_PRIVATE_KEY']?.trim().replaceAll(String.raw`\n`, '\n')
  if (!appId && !privateKey) {
    return null
  }
  if (!appId || !privateKey) {
    throw new ConfigError('DIFFITY_GITHUB_APP_ID and DIFFITY_GITHUB_APP_PRIVATE_KEY go together')
  }
  if (!/^\d+$/.test(appId)) {
    throw new ConfigError(`DIFFITY_GITHUB_APP_ID must be the App's numeric id, got ${appId}`)
  }
  try {
    createPrivateKey(privateKey)
  } catch {
    throw new ConfigError('DIFFITY_GITHUB_APP_PRIVATE_KEY is not a PEM private key')
  }
  return { appId: Number(appId), privateKey }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const publicUrl = parsePublicUrl(env['DIFFITY_PUBLIC_URL'])
  const dataDir = env['DIFFITY_DATA_DIR']?.trim()
  if (!dataDir) {
    throw new ConfigError('DIFFITY_DATA_DIR is required')
  }
  const devLogin = flag(env['DIFFITY_DEV_LOGIN'])
  // The dev login trusts whatever email is typed, so it must never face the internet.
  if (devLogin && !isLoopbackUrl(publicUrl)) {
    throw new ConfigError('DIFFITY_DEV_LOGIN is only allowed when DIFFITY_PUBLIC_URL is localhost')
  }
  const devGitHubToken = env['DIFFITY_DEV_GITHUB_TOKEN']?.trim() || null
  // Shared by every user, so it would hand one person's repository access to all of them.
  if (devGitHubToken && !isLoopbackUrl(publicUrl)) {
    throw new ConfigError(
      'DIFFITY_DEV_GITHUB_TOKEN is only allowed when DIFFITY_PUBLIC_URL is localhost',
    )
  }
  const { key, generated } = parseSecretKey(env['DIFFITY_SECRET_KEY'], publicUrl)
  const iapAudience = env['DIFFITY_IAP_AUDIENCE']?.trim() || null
  if (iapAudience && devLogin) {
    throw new ConfigError(
      'DIFFITY_IAP_AUDIENCE and DIFFITY_DEV_LOGIN are two sign-in methods; set one',
    )
  }
  // Cloud Run sends traffic to the container's own interface, never to loopback.
  const defaultBind = env['K_SERVICE'] || !isLoopbackUrl(publicUrl) ? '0.0.0.0' : '127.0.0.1'

  return {
    publicUrl,
    port: parsePort(env['PORT']),
    bindHost: env['DIFFITY_BIND']?.trim() || defaultBind,
    dataDir,
    secretKey: key,
    secretKeyGenerated: generated,
    devLogin,
    allowedDomain: (env['DIFFITY_ALLOWED_DOMAIN']?.trim() || 'naturalcycles.com').toLowerCase(),
    allowedEmails: parseEmails(env['DIFFITY_ALLOWED_EMAILS']),
    devGitHubToken,
    githubApiUrl: (env['GITHUB_API_URL']?.trim() || 'https://api.github.com').replace(/\/+$/, ''),
    githubUrl: (env['GITHUB_URL']?.trim() || 'https://github.com').replace(/\/+$/, ''),
    githubApp: parseGitHubApp(env),
    databaseUrl: env['DATABASE_URL']?.trim() || null,
    pgCa: env['DIFFITY_PG_CA']?.trim() || null,
    iapAudience,
    trustProxy: parseTrustProxy(env['DIFFITY_TRUST_PROXY']),
    allowedOwners: parseList(env['DIFFITY_ALLOWED_OWNERS']),
    maxRepoMb: parseMaxRepoMb(env['DIFFITY_MAX_REPO_MB']),
    knownRedirectHosts: parseList(
      env['DIFFITY_KNOWN_REDIRECT_HOSTS'] ?? DEFAULT_KNOWN_REDIRECT_HOSTS,
    ),
  }
}

/** An explicit allow-list replaces the domain rule rather than adding to it. */
export function isAllowedEmail(
  config: Pick<Config, 'allowedDomain' | 'allowedEmails'>,
  email: string,
): boolean {
  const normalised = email.trim().toLowerCase()
  if (!/^[^@\s]+@[^@\s]+$/.test(normalised)) {
    return false
  }
  if (config.allowedEmails.length > 0) {
    return config.allowedEmails.includes(normalised)
  }
  return normalised.endsWith(`@${config.allowedDomain}`)
}

function parseList(raw: string | undefined): string[] {
  return (raw ?? '')
    .split(',')
    .map(item => item.trim().toLowerCase())
    .filter(Boolean)
}

function parseMaxRepoMb(raw: string | undefined): number {
  if (!raw?.trim()) {
    return DEFAULT_MAX_REPO_MB
  }
  const mb = Number(raw)
  if (!Number.isInteger(mb) || mb < 1) {
    throw new ConfigError(
      `DIFFITY_MAX_REPO_MB must be a whole number of megabytes, at least 1, got ${raw}`,
    )
  }
  return mb
}
