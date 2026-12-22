import { createHash } from 'node:crypto'
import type { LookupAddress } from 'node:dns'
import { existsSync } from 'node:fs'
import type { LookupFunction } from 'node:net'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { isPublicAddress, publicLookup } from './outbound.js'
import { RepoPolicy } from './repo-policy.js'
import {
  connectAgent,
  fakeUiDir,
  login,
  makeFixture,
  pkcePair,
  removeDir,
  startFakeGitHub,
  startTestServer,
  tempDir,
  requestUrl,
} from './test/helpers.js'
import type { FakeGitHub, FakeRepo, Fixture, TestServer } from './test/helpers.js'

interface ToolResult {
  isError?: boolean
  content: { type: string; text: string }[]
}

interface FireCall {
  url: string
  init: RequestInit | undefined
}

let fixture: Fixture
let github: FakeGitHub
let widgets: FakeRepo
let dataDir: string
let server: TestServer
let aliceCookie: string
let bobCookie: string
let aliceId: string
let alice: Client
const fired: FireCall[] = []
let fireAnswer: () => Response = () => new Response(null, { status: 200 })

beforeAll(async () => {
  fixture = makeFixture()
  widgets = {
    owner: 'acme',
    name: 'widgets',
    private: true,
    sizeKb: 100,
    tokens: ['alice-token', 'bob-token'],
    pulls: {
      1: { title: 'Change line ten', baseSha: fixture.mainTip, headSha: fixture.head1 },
      9: { title: 'An orphaned change', baseSha: fixture.mainTip, headSha: fixture.orphan },
    },
  }
  github = await startFakeGitHub([
    widgets,
    { owner: 'acme', name: 'huge', private: false, sizeKb: 5 * 1024, tokens: [], pulls: {} },
    { owner: 'other', name: 'thing', private: false, tokens: [], pulls: {} },
  ])
  dataDir = tempDir('security')
  const routineFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    fired.push({ url: requestUrl(input), init })
    return fireAnswer()
  }) as typeof fetch
  server = await startTestServer(
    dataDir,
    github.url,
    { remoteUrl: fixture.remoteUrl, uiDir: fakeUiDir(dataDir), routineFetch },
    { allowedOwners: ['acme'], maxRepoMb: 1, trustProxy: 1 },
  )
  aliceCookie = await login(server.base, 'alice@example.com')
  bobCookie = await login(server.base, 'bob@example.com')
  aliceId = (await server.users.findOrCreate('alice@example.com')).id
  await server.users.setGitHubToken(aliceId, 'alice-token')
  await server.users.setGitHubToken(
    (await server.users.findOrCreate('bob@example.com')).id,
    'bob-token',
  )
  alice = await mcpClient((await connectAgent(server.base, aliceCookie, 'Alice Agent')).accessToken)
})

afterAll(async () => {
  await alice?.close()
  await server.close()
  await github.close()
  removeDir(fixture.root)
  removeDir(dataDir)
})

describe('repository copies', () => {
  it('should refuse a repository whose owner is not allowed, before asking GitHub or copying it', async () => {
    const asked = github.requests.length
    const text = await failed(alice, 'create_session', { repo: 'other/thing', pr: 1 })
    expect(text).toContain('only copies repositories owned by acme (DIFFITY_ALLOWED_OWNERS)')
    expect(github.requests.slice(asked)).toEqual([])
    expect(existsSync(join(dataDir, 'mirrors', 'other'))).toBe(false)
  })

  it('should refuse a repository larger than the limit, before copying it', async () => {
    const text = await failed(alice, 'create_session', {
      repo: 'acme/huge',
      base: fixture.base,
      head: fixture.head1,
    })
    expect(text).toContain(
      "acme/huge is 5 MB on GitHub, over this server's limit of 1 MB for a repository (DIFFITY_MAX_REPO_MB)",
    )
    expect(existsSync(join(dataDir, 'mirrors', 'acme', 'huge.git'))).toBe(false)
  })

  it('should refuse the same on the Sessions page form', async () => {
    const res = await form('/sessions', { repo: 'other/thing', pr: '1' })
    expect(res.status).toBe(403)
    expect(await res.text()).toContain('only copies repositories owned by acme')
  })

  it('should refuse to copy a repository again once it has grown past the limit', async () => {
    const created = await ok<{ session: string }>(alice, 'create_session', {
      repo: 'acme/widgets',
      base: fixture.base,
      head: fixture.head2,
    })
    removeDir(join(dataDir, 'mirrors', 'acme', 'widgets.git'))
    widgets.sizeKb = 2 * 1024
    try {
      expect(await failed(alice, 'get_diff', { session: created.session })).toContain(
        "over this server's limit of 1 MB",
      )
      expect(existsSync(join(dataDir, 'mirrors', 'acme', 'widgets.git'))).toBe(false)
    } finally {
      widgets.sizeKb = 100
    }
    expect((await call(alice, 'get_diff', { session: created.session })).isError).toBeFalsy()
  })

  it('should refuse to copy a repository again when GitHub does not describe it', async () => {
    const policy = new RepoPolicy(
      { getRepo: async () => null },
      { allowedOwners: [], maxRepoMb: 1 },
    )
    await expect(policy.beforeClone('acme', 'widgets', null)).rejects.toThrow(
      'its size cannot be checked and it is not copied here',
    )
  })
})

describe('patch sessions', () => {
  it('should refuse a patch with a binary change before git applies it', async () => {
    const patch = [
      'diff --git a/blob.bin b/blob.bin',
      'new file mode 100644',
      'index 0000000000000000000000000000000000000000..1111111111111111111111111111111111111111',
      'GIT binary patch',
      'literal 314572800',
      'zcmeIuAr62r00Xc7',
      '',
      'literal 0',
      'HcmV?d00001',
      '',
    ].join('\n')
    const text = await failed(alice, 'create_session', {
      repo: 'acme/widgets',
      base: fixture.base,
      patch,
    })
    expect(text).toContain('Binary changes are not supported in a patch session')
  })
})

describe('agents on Settings', () => {
  it('should list a connected agent and an automation token, and revoke each so that it stops working', async () => {
    const agent = await connectAgent(server.base, aliceCookie, 'Revocable Agent')
    const minted = await ok<{ token: string }>(alice, 'automation_token', {
      name: 'nightly routine',
    })
    expect(await mcpStatus(agent.accessToken)).toBe(200)
    expect(await mcpStatus(minted.token)).toBe(200)

    const settings = await (
      await fetch(`${server.base}/settings`, { headers: { cookie: aliceCookie } })
    ).text()
    expect(settings).toContain('<h2 id="connected-agents">Connected agents</h2>')
    expect(settings).toContain('<strong>Revocable Agent</strong>')
    expect(settings).toContain('sends access to 127.0.0.1:9')
    expect(settings).toContain(`<input type="hidden" name="client" value="${agent.clientId}">`)
    expect(settings).toContain('<strong>nightly routine</strong>')
    expect(settings).toContain('<input type="hidden" name="name" value="nightly routine">')

    const disconnected = await form('/settings/agents/disconnect', { client: agent.clientId })
    expect(disconnected.status).toBe(303)
    expect(disconnected.headers.get('location')).toBe(
      '/settings?saved=connected-agents&notice=revoked#connected-agents',
    )
    const revokedNotice = await (
      await fetch(`${server.base}/settings?saved=connected-agents&notice=revoked`, {
        headers: { cookie: aliceCookie },
      })
    ).text()
    expect(revokedNotice).toContain(
      '<p class="notice" role="status" id="settings-notice">Revoked.</p>',
    )
    expect(await mcpStatus(agent.accessToken)).toBe(401)
    expect(
      (
        await token({
          grant_type: 'refresh_token',
          refresh_token: agent.refreshToken,
          client_id: agent.clientId,
        })
      ).json['error'],
    ).toBe('invalid_grant')

    const revoked = await form('/settings/automation-tokens/revoke', { name: 'nightly routine' })
    expect(revoked.status).toBe(303)
    expect(await mcpStatus(minted.token)).toBe(401)
    const after = await (
      await fetch(`${server.base}/settings`, { headers: { cookie: aliceCookie } })
    ).text()
    expect(after).not.toContain('Revocable Agent')
    expect(after).not.toContain('nightly routine')
  })

  it("should revoke only the signed-in user's own agents, and only from this site", async () => {
    const bobAgent = await connectAgent(server.base, bobCookie, 'Bob Agent')
    const refused = await form('/settings/agents/disconnect', { client: bobAgent.clientId })
    expect(refused.status).toBe(404)
    expect(await refused.text()).toContain('That agent is not connected, so nothing was revoked.')
    expect(await mcpStatus(bobAgent.accessToken)).toBe(200)

    const crossSite = await form(
      '/settings/agents/disconnect',
      { client: bobAgent.clientId },
      bobCookie,
      'cross-site',
    )
    expect(crossSite.status).toBe(403)
    expect(await mcpStatus(bobAgent.accessToken)).toBe(200)
  })
})

describe('agent credentials after the sign-in rule changes', () => {
  it('should refuse /mcp and a refresh for a user who may no longer sign in', async () => {
    const agent = await connectAgent(server.base, bobCookie, 'Offboarded Agent')
    const bob = await mcpClient(agent.accessToken)
    const automation = await ok<{ token: string }>(bob, 'automation_token', { name: 'offboarded' })
    await bob.close()
    server.config.allowedEmails.push('alice@example.com')
    try {
      expect(await mcpStatus(agent.accessToken)).toBe(401)
      expect(await mcpStatus(automation.token)).toBe(401)
      const refreshed = await token({
        grant_type: 'refresh_token',
        refresh_token: agent.refreshToken,
        client_id: agent.clientId,
      })
      expect(refreshed.json['error']).toBe('invalid_grant')
      expect(refreshed.json['error_description']).toContain('may no longer sign in')
      expect(
        await mcpStatus(
          (await connectAgent(server.base, aliceCookie, 'Second Alice Agent')).accessToken,
        ),
      ).toBe(200)
    } finally {
      server.config.allowedEmails.length = 0
    }
  })

  it('should refuse to refresh a connection approved more than 180 days ago', async () => {
    const agent = await connectAgent(server.base, aliceCookie, 'Old Agent')
    const fresh = await token({
      grant_type: 'refresh_token',
      refresh_token: agent.refreshToken,
      client_id: agent.clientId,
    })
    expect(fresh.status).toBe(200)
    await server.db.query(
      'UPDATE oauth_tokens SET approved_at = approved_at - $2 WHERE client_id = $1',
      [agent.clientId, 181 * 24 * 3600],
    )
    const old = await token({
      grant_type: 'refresh_token',
      refresh_token: fresh.json['refresh_token'] as string,
      client_id: agent.clientId,
    })
    expect(old.json['error']).toBe('invalid_grant')
    expect(old.json['error_description']).toContain('connect again to approve it')
  })

  it('should revoke every token of a connection whose used refresh token is presented again', async () => {
    const agent = await connectAgent(server.base, aliceCookie, 'Leaky Agent')
    const first = await token({
      grant_type: 'refresh_token',
      refresh_token: agent.refreshToken,
      client_id: agent.clientId,
    })
    expect(first.status).toBe(200)
    await server.db.query(
      'UPDATE oauth_tokens SET used_at = used_at - 60 WHERE used_at IS NOT NULL',
    )
    const replay = await token({
      grant_type: 'refresh_token',
      refresh_token: agent.refreshToken,
      client_id: agent.clientId,
    })
    expect(replay.json['error']).toBe('invalid_grant')
    expect(await mcpStatus(first.json['access_token'] as string)).toBe(401)
    const next = await token({
      grant_type: 'refresh_token',
      refresh_token: first.json['refresh_token'] as string,
      client_id: agent.clientId,
    })
    expect(next.json['error']).toBe('invalid_grant')
  })

  it('should refuse a refresh token used again at once and keep the connection', async () => {
    const agent = await connectAgent(server.base, aliceCookie, 'Two Processes')
    const first = await token({
      grant_type: 'refresh_token',
      refresh_token: agent.refreshToken,
      client_id: agent.clientId,
    })
    const again = await token({
      grant_type: 'refresh_token',
      refresh_token: agent.refreshToken,
      client_id: agent.clientId,
    })
    expect(again.json['error']).toBe('invalid_grant')
    expect(await mcpStatus(first.json['access_token'] as string)).not.toBe(401)
  })
})

describe('revoking beside a refresh', () => {
  it('should leave the agent without a working token when Revoke and a refresh run at the same time', async () => {
    const agent = await connectAgent(server.base, aliceCookie, 'Racing Agent')
    const [refresh] = await Promise.all([
      token({
        grant_type: 'refresh_token',
        refresh_token: agent.refreshToken,
        client_id: agent.clientId,
      }),
      form('/settings/agents/disconnect', { client: agent.clientId }),
    ])
    expect(await mcpStatus(agent.accessToken)).toBe(401)
    if (refresh.status === 200) {
      expect(await mcpStatus(refresh.json['access_token'] as string)).toBe(401)
    }
  })
})

describe('consent page', () => {
  it('should warn about an unknown redirect target and make Cancel the default button', async () => {
    const html = await consentPage('https://attacker.example/cb', 'Claude Code')
    expect(html).toContain('<h1>Connect an agent?</h1>')
    expect(html).toContain('Approving sends access to <code>https://attacker.example</code>')
    expect(html).toContain('The agent calls itself: <strong>Claude Code</strong>')
    expect(html).toContain('<div class="warning" role="alert">')
    const buttons = [
      ...html.matchAll(
        /<button type="submit" name="decision" value="(\w+)" class="btn (btn-\w+)"/g,
      ),
    ].map(match => `${match[1]} ${match[2]}`)
    expect(buttons).toEqual(['deny btn-primary', 'allow btn-secondary'])
  })

  it('should show no warning for a loopback or known redirect target', async () => {
    for (const uri of [
      'http://127.0.0.1:9/callback',
      'https://localhost:9/callback',
      'https://claude.ai/api/mcp/auth_callback',
    ]) {
      const html = await consentPage(uri, 'Claude')
      expect(html).not.toContain('class="warning"')
      const buttons = [...html.matchAll(/name="decision" value="(\w+)"/g)].map(match => match[1])
      expect(buttons).toEqual(['allow', 'deny'])
    }
  })

  it('should focus Allow when there is no warning, and say why the page appears', async () => {
    const html = await consentPage('http://127.0.0.1:9/callback', 'Claude')
    expect(html).toContain(
      '<button type="submit" name="decision" value="allow" class="btn btn-primary" autofocus>Allow</button>',
    )
    expect(html).toContain(
      'You see this page because an agent asked to connect to your diffity account.',
    )
  })

  it('should refuse to register a redirect URI that is plain http off loopback, or a file or network scheme', async () => {
    for (const uri of [
      'http://evil.example/cb',
      'file:///etc/passwd',
      'ftp://evil.example/cb',
      'ws://evil.example/cb',
    ]) {
      const res = await registerClient(uri)
      expect(res.status, uri).toBe(400)
      expect(((await res.json()) as { error: string }).error).toBe('invalid_client_metadata')
    }
    for (const uri of [
      'https://claude.ai/api/mcp/auth_callback',
      'http://localhost:33418/cb',
      'http://[::1]:8/cb',
      'cursor://anysphere.cursor-mcp/oauth/callback',
    ]) {
      expect((await registerClient(uri)).status, uri).toBe(201)
    }
  })
})

describe('unused OAuth clients', () => {
  it('should drop a client registered more than 30 days ago that holds no token', async () => {
    const unused = (await (await registerClient('http://127.0.0.1:9/callback')).json()) as {
      client_id: string
    }
    const connected = await connectAgent(server.base, aliceCookie, 'Kept Agent')
    const longAgo = new Date(Date.now() - 31 * 24 * 3600 * 1000).toISOString()
    await server.db.query('UPDATE oauth_clients SET created_at = $1 WHERE client_id = ANY($2)', [
      longAgo,
      [unused.client_id, connected.clientId],
    ])
    await server.oauth.purgeExpired()
    const left = await server.db.query<{ client_id: string }>(
      'SELECT client_id FROM oauth_clients WHERE client_id = ANY($1)',
      [[unused.client_id, connected.clientId]],
    )
    expect(left.map(row => row.client_id)).toEqual([connected.clientId])
    const { challenge } = pkcePair()
    const authorize = await fetch(
      `${server.base}/authorize?${new URLSearchParams({
        client_id: unused.client_id,
        redirect_uri: 'http://127.0.0.1:9/callback',
        response_type: 'code',
        code_challenge: challenge,
        code_challenge_method: 'S256',
      })}`,
      { headers: { cookie: aliceCookie }, redirect: 'manual' },
    )
    expect(authorize.status).toBe(400)
  })
})

describe('routine fire URL', () => {
  it('should refuse to save a fire URL on a private, local or metadata address', async () => {
    for (const url of [
      'https://10.0.0.5/fire',
      'https://[::ffff:127.0.0.1]/fire',
      'https://localhost/fire',
      'https://169.254.169.254/latest',
      'https://[fd00::1]/x',
      'https://100.64.0.1/x',
    ]) {
      const res = await form('/settings/routine', { url, key: 'sk' })
      expect(res.status, url).toBe(400)
      expect(await res.text(), url).toContain('so it was not saved.')
    }
    expect(
      (await form('/settings/routine', { url: 'https://api.example/fire', key: 'sk' })).status,
    ).toBe(303)
  })

  it('should not call a fire URL whose host resolves to this machine', async () => {
    await server.users.setRoutine(aliceId, 'https://localhost.:1/fire', 'sk-routine')
    fired.length = 0
    expect((await form('/sessions', { repo: 'acme/widgets', pr: '1', review: '1' })).status).toBe(
      303,
    )
    expect(fired).toEqual([])
    const row = await server.db.one<{ routine_failed_at: number | null }>(
      'SELECT routine_failed_at FROM sessions WHERE user_id = $1 AND pr_number = 1',
      [aliceId],
    )
    expect(row?.routine_failed_at).not.toBeNull()
  })

  it('should not follow a redirect from the fire URL', async () => {
    await server.users.setRoutine(aliceId, 'https://1.1.1.1/fire', 'sk-routine')
    fired.length = 0
    fireAnswer = () =>
      new Response(null, { status: 302, headers: { location: 'http://10.0.0.1/' } })
    try {
      expect((await form('/sessions', { repo: 'acme/widgets', pr: '9', review: '1' })).status).toBe(
        303,
      )
    } finally {
      fireAnswer = () => new Response(null, { status: 200 })
    }
    expect(fired).toHaveLength(1)
    expect(fired[0].init?.redirect).toBe('manual')
    const row = await server.db.one<{ routine_failed_at: number | null }>(
      'SELECT routine_failed_at FROM sessions WHERE user_id = $1 AND pr_number = 9',
      [aliceId],
    )
    expect(row?.routine_failed_at).not.toBeNull()
  })
})

describe('public addresses', () => {
  it.each([
    ['8.8.8.8', true],
    ['2606:4700:4700::1111', true],
    ['::ffff:8.8.8.8', true],
    ['127.0.0.1', false],
    ['10.1.2.3', false],
    ['172.31.255.255', false],
    ['192.168.0.1', false],
    ['100.64.0.1', false],
    ['169.254.169.254', false],
    ['0.0.0.0', false],
    ['::1', false],
    ['::', false],
    ['::ffff:127.0.0.1', false],
    ['::ffff:a9fe:a9fe', false],
    ['fd00:ec2::254', false],
    ['fe80::1', false],
    ['64:ff9b::a00:1', false],
    ['not an address', false],
  ])('should judge %s as public: %s', (address, expected) => {
    expect(isPublicAddress(address)).toBe(expected)
  })
})

describe('the lookup of an outbound connection', () => {
  function resolveTo(address: string): LookupFunction {
    return (_hostname, _options, callback) => callback(null, address, 4)
  }

  async function lookedUp(lookup: LookupFunction): Promise<string> {
    return new Promise<string>(resolve =>
      lookup('routine.example', {}, (err, address) =>
        resolve(err ? err.message : addressText(address)),
      ),
    )
  }

  it('should fail when the host resolves to a private address', async () => {
    expect(await lookedUp(publicLookup(resolveTo('10.0.0.5')))).toBe(
      'routine.example resolves to 10.0.0.5, which is not a public address',
    )
  })

  it('should pass a public address on', async () => {
    expect(await lookedUp(publicLookup(resolveTo('1.1.1.1')))).toBe('1.1.1.1')
  })
})

describe('file paths from GitHub', () => {
  it('should not read a path with a line break as the files its lines name', async () => {
    const created = await ok<{ session: string }>(alice, 'create_session', {
      repo: 'acme/widgets',
      pr: 1,
    })
    github.comments.push({
      id: 77,
      path: 'src.ts\nadded.ts',
      line: 20,
      start_line: null,
      side: 'RIGHT',
      body: 'Split path',
      in_reply_to_id: null,
      user: { login: 'mallory', type: 'User' },
      created_at: '2026-09-03T10:00:00Z',
      pull: 1,
      review_id: null,
    })
    const res = await fetch(`${server.base}/s/${created.session}/api/github/pull-comments`, {
      method: 'POST',
      headers: {
        cookie: aliceCookie,
        'Content-Type': 'application/json',
        'Sec-Fetch-Site': 'same-origin',
      },
      body: JSON.stringify({ sessionId: created.session }),
    })
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ pulled: 0, unmapped: 1 })
  })
})

describe('response headers', () => {
  it('should send Strict-Transport-Security on https behind the trusted proxy only', async () => {
    const secure = await fetch(`${server.base}/healthz`, {
      headers: { 'X-Forwarded-Proto': 'https' },
    })
    expect(secure.headers.get('strict-transport-security')).toBe(
      'max-age=31536000; includeSubDomains',
    )
    const plain = await fetch(`${server.base}/healthz`)
    expect(plain.headers.get('strict-transport-security')).toBeNull()
  })

  it("should allow the review page's own inline scripts by hash, and no other inline script", async () => {
    const created = await ok<{ session: string }>(alice, 'create_session', {
      repo: 'acme/widgets',
      pr: 1,
    })
    const res = await fetch(`${server.base}/s/${created.session}/`, {
      headers: { cookie: aliceCookie },
    })
    const html = await res.text()
    const injected = /<script>([^<]*)<\/script>/.exec(html)?.[1] ?? ''
    expect(injected).toContain('window.__DIFFITY_BASE__')
    const scriptSrc =
      (res.headers.get('content-security-policy') ?? '')
        .split('; ')
        .find(part => part.startsWith('script-src')) ?? ''
    expect(scriptSrc).toBe(
      `script-src 'self' 'sha256-${createHash('sha256').update(injected).digest('base64')}' 'wasm-unsafe-eval'`,
    )
  })
})

async function mcpClient(accessToken: string): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(new URL(`${server.base}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${accessToken}` } },
  })
  const client = new Client({ name: 'test', version: '1.0.0' })
  await client.connect(transport)
  return client
}

async function call(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  return (await client.callTool({ name, arguments: args })) as ToolResult
}

async function ok<T>(client: Client, name: string, args: Record<string, unknown>): Promise<T> {
  const result = await call(client, name, args)
  if (result.isError) {
    throw new TypeError(`${name} failed: ${result.content[0]?.text}`)
  }
  return JSON.parse(result.content[0]?.text ?? '') as T
}

async function failed(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<string> {
  const result = await call(client, name, args)
  expect(result.isError).toBe(true)
  return result.content[0].text
}

async function mcpStatus(bearer: string): Promise<number> {
  const res = await fetch(`${server.base}/mcp`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${bearer}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  })
  return res.status
}

async function form(
  path: string,
  fields: Record<string, string>,
  cookie = aliceCookie,
  site = 'same-origin',
): Promise<Response> {
  return fetch(`${server.base}${path}`, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      cookie,
      'Content-Type': 'application/x-www-form-urlencoded',
      'Sec-Fetch-Site': site,
    },
    body: new URLSearchParams(fields).toString(),
  })
}

async function token(
  body: Record<string, string>,
): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(`${server.base}/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body).toString(),
  })
  return { status: res.status, json: (await res.json()) as Record<string, unknown> }
}

async function registerClient(redirectUri: string): Promise<Response> {
  return fetch(`${server.base}/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: 'Test',
      redirect_uris: [redirectUri],
      token_endpoint_auth_method: 'none',
    }),
  })
}

async function consentPage(redirectUri: string, clientName: string): Promise<string> {
  const res = await fetch(`${server.base}/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: clientName,
      redirect_uris: [redirectUri],
      token_endpoint_auth_method: 'none',
    }),
  })
  const client = (await res.json()) as { client_id: string }
  const { challenge } = pkcePair()
  const page = await fetch(
    `${server.base}/authorize?${new URLSearchParams({
      client_id: client.client_id,
      redirect_uri: redirectUri,
      response_type: 'code',
      code_challenge: challenge,
      code_challenge_method: 'S256',
    })}`,
    { headers: { cookie: aliceCookie } },
  )
  expect(page.status).toBe(200)
  return page.text()
}

function addressText(address: string | LookupAddress[]): string {
  return typeof address === 'string' ? address : address.map(entry => entry.address).join(',')
}
