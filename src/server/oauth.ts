import type { OAuthRegisteredClientsStore } from '@modelcontextprotocol/sdk/server/auth/clients.js'
import {
  InvalidClientMetadataError,
  InvalidGrantError,
  InvalidTargetError,
  InvalidTokenError,
} from '@modelcontextprotocol/sdk/server/auth/errors.js'
import type {
  AuthorizationParams,
  OAuthServerProvider,
} from '@modelcontextprotocol/sdk/server/auth/provider.js'
import type { AuthInfo } from '@modelcontextprotocol/sdk/server/auth/types.js'
import type {
  OAuthClientInformationFull,
  OAuthTokenRevocationRequest,
  OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js'
import type { Response } from 'express'
import { isLoopbackUrl } from './config.js'
import { randomToken, sha256 } from './crypto.js'
import type { Db, Queryable } from './db.js'

export type AuthorizeHandler = (
  client: OAuthClientInformationFull,
  params: AuthorizationParams,
  res: Response,
) => Promise<void>

export interface OAuthOptions {
  /** The MCP endpoint. A token is for this resource and nothing else. */
  resourceUrl: URL
  accessTtlSeconds?: number
  refreshTtlSeconds?: number
  codeTtlSeconds?: number
  /** How long after the user approved a client its tokens can still be refreshed. */
  maxGrantAgeSeconds?: number
  /** Whether the user may still sign in; a code or refresh token of a user who may not is refused. */
  userAllowed?: (userId: string) => Promise<boolean>
  now?: () => number
}

/** A client the user approved, as Settings lists it. */
export interface ConnectedClient {
  clientId: string
  name: string | null
  /** The hosts or schemes the client's redirects go to. */
  redirectTargets: string[]
  /** Epoch seconds. */
  approvedAt: number
  /** Epoch seconds: when it last got tokens, by approval or refresh. */
  lastRefreshAt: number
}

export type RedirectTargetKind = 'loopback' | 'known' | 'other'

/** Schemes that reach a network host or run in the browser, which no private-use redirect needs. */
const REFUSED_REDIRECT_SCHEMES = new Set([
  'javascript:',
  'data:',
  'vbscript:',
  'file:',
  'blob:',
  'about:',
  'filesystem:',
  'view-source:',
  'ftp:',
  'ws:',
  'wss:',
  'mailto:',
  'tel:',
  'sms:',
  'intent:',
])

interface ClientRow {
  client_id: string
  client_secret_hash: string | null
  metadata: string
}

interface CodeRow {
  client_id: string
  user_id: string
  code_challenge: string
  redirect_uri: string
  scopes: string
  resource: string | null
  expires_at: number
  approved_at: number
}

interface TokenRow {
  kind: 'access' | 'refresh'
  client_id: string
  user_id: string
  scopes: string
  resource: string | null
  expires_at: number
  grant_id: string
  approved_at: number
  used_at: number | null
}

/** One consent: the tokens it led to share it, through every refresh. */
interface Grant {
  id: string
  approvedAt: number
}

const DAY_SECONDS = 24 * 60 * 60
/**
 * Processes of one client share its refresh token and can send it at the same moment. A second use this soon
 * is refused without revoking the connection; a later one means the token leaked.
 */
const REPLAY_LEEWAY_SECONDS = 10
/** A client nobody connected with is dropped after this long. */
const UNUSED_CLIENT_TTL_SECONDS = 30 * DAY_SECONDS

function sameResource(a: string, b: string): boolean {
  function strip(value: string): string {
    return new URL(value).href.replace(/#.*$/, '').replace(/\/$/, '')
  }

  try {
    return strip(a) === strip(b)
  } catch {
    return false
  }
}

/**
 * The SDK compares a presented client secret with the stored one as plain strings. The table holds
 * only a hash, so the secret is hashed on the way in (see `hashPresentedClientSecret`) and the
 * store hands out the hash as the client's secret: a hash compares equal only to a hash of the
 * same secret, and a presented hash is hashed again and matches nothing.
 */
export class DbClientsStore implements OAuthRegisteredClientsStore {
  constructor(private readonly db: Db) {}

  async getClient(clientId: string): Promise<OAuthClientInformationFull | undefined> {
    const row = await this.db.one<ClientRow>('SELECT * FROM oauth_clients WHERE client_id = $1', [
      clientId,
    ])
    if (!row) {
      return undefined
    }
    const metadata = JSON.parse(row.metadata) as OAuthClientInformationFull
    return row.client_secret_hash
      ? { ...metadata, client_secret: row.client_secret_hash }
      : metadata
  }

  async registerClient(
    client: Omit<OAuthClientInformationFull, 'client_id' | 'client_id_issued_at'>,
  ): Promise<OAuthClientInformationFull> {
    const problem = client.redirect_uris.map(redirectUriProblem).find(found => found !== null)
    if (problem) {
      throw new InvalidClientMetadataError(problem)
    }
    const full = client as OAuthClientInformationFull
    const { client_secret: secret, ...metadata } = full
    await this.db.query(
      'INSERT INTO oauth_clients (client_id, client_secret_hash, metadata, created_at) VALUES ($1, $2, $3, $4)',
      [
        full.client_id,
        secret ? sha256(secret) : null,
        JSON.stringify(metadata),
        new Date().toISOString(),
      ],
    )
    return full
  }

  async clientName(clientId: string): Promise<string | null> {
    const row = await this.db.one<ClientRow>(
      'SELECT metadata FROM oauth_clients WHERE client_id = $1',
      [clientId],
    )
    if (!row) {
      return null
    }
    const name = (JSON.parse(row.metadata) as { client_name?: unknown }).client_name
    return typeof name === 'string' && name.trim() ? name.trim() : null
  }
}

/** Installed on `/token` and `/revoke` ahead of the SDK's handlers; see `DbClientsStore`. */
export function hashPresentedClientSecret(body: unknown): void {
  if (
    body &&
    typeof body === 'object' &&
    typeof (body as { client_secret?: unknown }).client_secret === 'string'
  ) {
    const record = body as { client_secret: string }
    record.client_secret = sha256(record.client_secret)
  }
}

/**
 * An OAuth 2.1 authorization server for the MCP endpoint, backed by the database. Codes and tokens
 * are opaque random strings; only their sha256 is stored, so a copy of the database grants nothing.
 * Signing in and consenting are the web layer's, handed in as `onAuthorize`.
 */
export class OAuthProvider implements OAuthServerProvider {
  readonly clientsStore: DbClientsStore
  private readonly accessTtl: number
  private readonly refreshTtl: number
  private readonly codeTtl: number
  private readonly maxGrantAge: number
  private readonly now: () => number
  onAuthorize: AuthorizeHandler = async () => {
    throw new Error('No authorization handler is installed')
  }

  constructor(
    private readonly db: Db,
    private readonly options: OAuthOptions,
  ) {
    this.clientsStore = new DbClientsStore(db)
    this.accessTtl = options.accessTtlSeconds ?? 60 * 60
    this.refreshTtl = options.refreshTtlSeconds ?? 30 * 24 * 60 * 60
    this.codeTtl = options.codeTtlSeconds ?? 10 * 60
    this.maxGrantAge = options.maxGrantAgeSeconds ?? 180 * DAY_SECONDS
    this.now = options.now ?? (() => Math.floor(Date.now() / 1000))
  }

  async authorize(
    client: OAuthClientInformationFull,
    params: AuthorizationParams,
    res: Response,
  ): Promise<void> {
    if (params.resource && !sameResource(params.resource.href, this.options.resourceUrl.href)) {
      throw new InvalidTargetError(
        `This server only issues tokens for ${this.options.resourceUrl.href}`,
      )
    }
    await this.onAuthorize(client, params, res)
  }

  /** Called once the signed-in user has agreed; the plaintext code goes to the client's redirect. */
  async issueCode(clientId: string, userId: string, params: AuthorizationParams): Promise<string> {
    const code = randomToken()
    const now = this.now()
    await this.db.query(
      `INSERT INTO oauth_codes (code_hash, client_id, user_id, code_challenge, redirect_uri, scopes, resource, expires_at, approved_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        sha256(code),
        clientId,
        userId,
        params.codeChallenge,
        params.redirectUri,
        (params.scopes ?? []).join(' '),
        params.resource?.href ?? null,
        now + this.codeTtl,
        now,
      ],
    )
    return code
  }

  private async liveCode(client: OAuthClientInformationFull, code: string): Promise<CodeRow> {
    const row = await this.db.one<CodeRow>('SELECT * FROM oauth_codes WHERE code_hash = $1', [
      sha256(code),
    ])
    if (!row || row.client_id !== client.client_id || row.expires_at < this.now()) {
      throw new InvalidGrantError('Invalid or expired authorization code')
    }
    return row
  }

  async challengeForAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string,
  ): Promise<string> {
    return (await this.liveCode(client, authorizationCode)).code_challenge
  }

  async exchangeAuthorizationCode(
    client: OAuthClientInformationFull,
    authorizationCode: string,
    _codeVerifier?: string,
    redirectUri?: string,
    resource?: URL,
  ): Promise<OAuthTokens> {
    const row = await this.liveCode(client, authorizationCode)
    if (redirectUri !== undefined && redirectUri !== row.redirect_uri) {
      throw new InvalidGrantError('redirect_uri does not match the authorization request')
    }
    if (resource && row.resource && !sameResource(resource.href, row.resource)) {
      throw new InvalidGrantError('resource does not match the authorization request')
    }
    await this.assertUserAllowed(row.user_id)
    const tokens = await this.withClientLock(row.client_id, async tx => {
      // Single use: whoever consumes the row first gets the tokens, and a replay or a revoked code finds nothing.
      const consumed = await tx.one(
        'DELETE FROM oauth_codes WHERE code_hash = $1 RETURNING code_hash',
        [sha256(authorizationCode)],
      )
      return consumed
        ? this.issueTokens(tx, row.client_id, row.user_id, row.scopes, row.resource, {
            id: randomToken(),
            approvedAt: row.approved_at,
          })
        : null
    })
    if (!tokens) {
      throw new InvalidGrantError('Invalid or expired authorization code')
    }
    return tokens
  }

  async exchangeRefreshToken(
    client: OAuthClientInformationFull,
    refreshToken: string,
    scopes?: string[],
    resource?: URL,
  ): Promise<OAuthTokens> {
    const hash = sha256(refreshToken)
    const now = this.now()
    const row = await this.db.one<TokenRow>(
      "SELECT * FROM oauth_tokens WHERE token_hash = $1 AND kind = 'refresh'",
      [hash],
    )
    if (!row || row.client_id !== client.client_id || row.expires_at < now) {
      throw new InvalidGrantError('Invalid or expired refresh token')
    }
    if (row.used_at !== null) {
      await this.refuseUsedToken(row, row.used_at)
    }
    if (row.approved_at + this.maxGrantAge < now) {
      throw new InvalidGrantError(
        'This connection was approved too long ago to be refreshed; connect again to approve it',
      )
    }
    await this.assertUserAllowed(row.user_id)
    const granted = row.scopes ? row.scopes.split(' ') : []
    if (scopes?.some(scope => !granted.includes(scope))) {
      throw new InvalidGrantError('A refresh cannot widen the scopes that were granted')
    }
    if (resource && row.resource && !sameResource(resource.href, row.resource)) {
      throw new InvalidGrantError('resource does not match the original grant')
    }
    // Rotated: a public client's refresh token is a bearer secret, and one that is replayed after
    // being used is one that leaked. The used row stays until it expires, so that a replay is recognised.
    const tokens = await this.withClientLock(row.client_id, async tx => {
      const consumed = await tx.one(
        'UPDATE oauth_tokens SET used_at = $2 WHERE token_hash = $1 AND used_at IS NULL RETURNING token_hash',
        [hash, now],
      )
      return consumed
        ? this.issueTokens(
            tx,
            row.client_id,
            row.user_id,
            scopes ? scopes.join(' ') : row.scopes,
            row.resource,
            {
              id: row.grant_id,
              approvedAt: row.approved_at,
            },
          )
        : null
    })
    // Used by a request beside this one, or revoked since it was read.
    return tokens ?? this.refuseUsedToken(row, now)
  }

  /** After the leeway, both the client and whoever replayed its token may hold the newest tokens, so none of them is kept. */
  private async refuseUsedToken(row: TokenRow, usedAt: number): Promise<never> {
    if (this.now() - usedAt <= REPLAY_LEEWAY_SECONDS) {
      throw new InvalidGrantError(
        'This refresh token was just used; use the tokens that request returned',
      )
    }
    await this.withClientLock(row.client_id, tx =>
      tx.query('DELETE FROM oauth_tokens WHERE grant_id = $1', [row.grant_id]),
    )
    throw new InvalidGrantError(
      'This refresh token was already used; every token of this connection is revoked, connect again',
    )
  }

  /**
   * Issuing tokens to a client and revoking them take turns, so a revocation cannot miss tokens that a request
   * beside it is about to issue.
   */
  private async withClientLock<T>(
    clientId: string,
    work: (tx: Queryable) => Promise<T>,
  ): Promise<T> {
    return this.db.transaction(async tx => {
      await tx.query('SELECT 1 FROM oauth_clients WHERE client_id = $1 FOR UPDATE', [clientId])
      return work(tx)
    })
  }

  private async assertUserAllowed(userId: string): Promise<void> {
    if (this.options.userAllowed && !(await this.options.userAllowed(userId))) {
      throw new InvalidGrantError('This user may no longer sign in to this server')
    }
  }

  // oxlint-disable-next-line max-params -- positional parameters predate the rule; an options object is a separate change
  private async issueTokens(
    tx: Queryable,
    clientId: string,
    userId: string,
    scopes: string,
    resource: string | null,
    grant: Grant,
  ): Promise<OAuthTokens> {
    const accessToken = randomToken()
    const refreshToken = randomToken()
    const now = this.now()
    const createdAt = new Date(now * 1000).toISOString()
    await tx.query(
      `INSERT INTO oauth_tokens (token_hash, kind, client_id, user_id, scopes, resource, expires_at, created_at, grant_id, approved_at)
       VALUES ($1, 'access', $3, $4, $5, $6, $7, $9, $10, $11), ($2, 'refresh', $3, $4, $5, $6, $8, $9, $10, $11)`,
      [
        sha256(accessToken),
        sha256(refreshToken),
        clientId,
        userId,
        scopes,
        resource,
        now + this.accessTtl,
        now + this.refreshTtl,
        createdAt,
        grant.id,
        grant.approvedAt,
      ],
    )
    return {
      access_token: accessToken,
      token_type: 'bearer',
      expires_in: this.accessTtl,
      refresh_token: refreshToken,
      ...(scopes ? { scope: scopes } : {}),
    }
  }

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const row = await this.db.one<TokenRow>(
      "SELECT * FROM oauth_tokens WHERE token_hash = $1 AND kind = 'access'",
      [sha256(token)],
    )
    if (!row || row.expires_at < this.now()) {
      throw new InvalidTokenError('Invalid or expired access token')
    }
    return {
      token,
      clientId: row.client_id,
      scopes: row.scopes ? row.scopes.split(' ') : [],
      expiresAt: row.expires_at,
      ...(row.resource ? { resource: new URL(row.resource) } : {}),
      extra: { userId: row.user_id },
    }
  }

  async revokeToken(
    client: OAuthClientInformationFull,
    request: OAuthTokenRevocationRequest,
  ): Promise<void> {
    await this.db.query('DELETE FROM oauth_tokens WHERE token_hash = $1 AND client_id = $2', [
      sha256(request.token),
      client.client_id,
    ])
  }

  /** The clients holding a live token of the user, the most recently approved first. */
  async connectedClients(userId: string): Promise<ConnectedClient[]> {
    const rows = await this.db.query<{
      client_id: string
      metadata: string
      approved_at: number
      refreshed_at: string
    }>(
      `SELECT t.client_id, c.metadata, MAX(t.approved_at) AS approved_at, MAX(t.created_at) AS refreshed_at
         FROM oauth_tokens t JOIN oauth_clients c ON c.client_id = t.client_id
        WHERE t.user_id = $1 AND t.used_at IS NULL AND t.expires_at >= $2
        GROUP BY t.client_id, c.metadata
        ORDER BY approved_at DESC, t.client_id`,
      [userId, this.now()],
    )
    return rows.map(row => {
      const metadata = JSON.parse(row.metadata) as {
        client_name?: unknown
        redirect_uris?: unknown
      }
      const name =
        typeof metadata.client_name === 'string' && metadata.client_name.trim()
          ? metadata.client_name.trim()
          : null
      const uris = Array.isArray(metadata.redirect_uris)
        ? metadata.redirect_uris.filter((uri): uri is string => typeof uri === 'string')
        : []
      return {
        clientId: row.client_id,
        name,
        redirectTargets: [...new Set(uris.map(redirectTarget))],
        approvedAt: row.approved_at,
        lastRefreshAt: Math.floor(Date.parse(row.refreshed_at) / 1000),
      }
    })
  }

  /** Deletes every token and pending code the client holds for the user; false when it held none. */
  async disconnectClient(userId: string, clientId: string): Promise<boolean> {
    return this.withClientLock(clientId, async tx => {
      await tx.query('DELETE FROM oauth_codes WHERE user_id = $1 AND client_id = $2', [
        userId,
        clientId,
      ])
      const rows = await tx.query(
        'DELETE FROM oauth_tokens WHERE user_id = $1 AND client_id = $2 RETURNING token_hash',
        [userId, clientId],
      )
      return rows.length > 0
    })
  }

  /** Expired rows are dead weight; nothing reads them. So is a client registered long ago that holds nothing. */
  async purgeExpired(): Promise<void> {
    const now = this.now()
    await this.db.query('DELETE FROM oauth_codes WHERE expires_at < $1', [now])
    await this.db.query('DELETE FROM oauth_tokens WHERE expires_at < $1', [now])
    await this.db.query(
      `DELETE FROM oauth_clients c WHERE c.created_at < $1
         AND NOT EXISTS (SELECT 1 FROM oauth_tokens t WHERE t.client_id = c.client_id)
         AND NOT EXISTS (SELECT 1 FROM oauth_codes o WHERE o.client_id = c.client_id)`,
      [new Date((now - UNUSED_CLIENT_TTL_SECONDS) * 1000).toISOString()],
    )
  }
}

/** What a user recognises a redirect URI by: the host of a web address, or the scheme of an app's. */
function redirectTarget(uri: string): string {
  try {
    const url = new URL(uri)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.host : url.protocol
  } catch {
    return uri
  }
}

/**
 * Where a redirect URI sends the user's access: a loopback address on their own machine, an https host the
 * operator knows (`knownHosts`), or anywhere else.
 */
export function redirectTargetKind(redirectUri: string, knownHosts: string[]): RedirectTargetKind {
  const url = new URL(redirectUri)
  if ((url.protocol === 'http:' || url.protocol === 'https:') && isLoopbackUrl(url)) {
    return 'loopback'
  }
  return url.protocol === 'https:' && knownHosts.includes(url.hostname.toLowerCase())
    ? 'known'
    : 'other'
}

/**
 * Why a client may not register this redirect URI, or null when it may: https, http on loopback only, or a
 * private-use scheme of an app on the user's machine.
 */
export function redirectUriProblem(redirectUri: string): string | null {
  let url: URL
  try {
    url = new URL(redirectUri)
  } catch {
    return `${redirectUri} is not a URL`
  }
  if (url.protocol === 'http:' && !isLoopbackUrl(url)) {
    return `${redirectUri} is http on a host other than localhost, 127.0.0.1 or [::1]; use https`
  }
  if (REFUSED_REDIRECT_SCHEMES.has(url.protocol)) {
    return `${redirectUri} uses ${url.protocol}, which is not a redirect target`
  }
  return null
}
