import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { CommentThread, RepoInfoResponse, Tour } from '../shared/api/index.js'
import type { ChangelogEntry } from './changelog.js'
import { escapeHtml } from './html.js'
import type { ReviewSessionRecord } from './reviews.js'
import { routinePrompt } from './routine.js'
import {
  connectAgent,
  fakeUiDir,
  git,
  login,
  makeFixture,
  removeDir,
  startFakeGitHub,
  startTestServer,
  tempDir,
} from './test/helpers.js'
import type { FakeGitHub, Fixture, TestServer } from './test/helpers.js'

let fixture: Fixture
let github: FakeGitHub
let dataDir: string
let server: TestServer
let aliceCookie: string
let bobCookie: string
let aliceId: string
let bobId: string
let session: ReviewSessionRecord
let prSession: ReviewSessionRecord
let bobSession: ReviewSessionRecord
let pr2Head: string
let pulls: Record<number, { title: string; baseSha: string; headSha: string }>

const VERSION = '1.2.3+abc1234'

function daysAgo(days: number): string {
  return new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10)
}

const CHANGELOG_FIXTURE: ChangelogEntry[] = [
  { id: 4, date: daysAgo(0), title: 'Faster <b>pages</b> & more', text: 'Pages load "faster".' },
  { id: 3, date: daysAgo(3), title: 'Third', text: 'The third change.' },
  { id: 2, date: daysAgo(20), title: 'Second', text: 'The second change.' },
  { id: 1, date: daysAgo(30), title: 'First', text: 'The first change.' },
]

async function api(
  path: string,
  init: RequestInit & { cookie?: string; json?: unknown } = {},
): Promise<{ status: number; body: any; headers: Headers }> {
  const headers = new Headers(init.headers)
  if (init.cookie) {
    headers.set('cookie', init.cookie)
  }
  if (init.json !== undefined) {
    headers.set('Content-Type', 'application/json')
  }
  if (init.method && init.method !== 'GET' && !headers.has('Sec-Fetch-Site')) {
    headers.set('Sec-Fetch-Site', 'same-origin')
  }
  const res = await fetch(`${server.base}${path}`, {
    ...init,
    headers,
    redirect: 'manual',
    body: init.json === undefined ? init.body : JSON.stringify(init.json),
  })
  const text = await res.text()
  let body: unknown = text
  try {
    body = JSON.parse(text)
  } catch {
    // An HTML page or a plain answer.
  }
  return { status: res.status, body, headers: res.headers }
}

async function saveToken(
  cookie: string,
  token: string,
): Promise<{ status: number; body: any; headers: Headers }> {
  return api('/settings/github-token', {
    method: 'POST',
    cookie,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token }).toString(),
  })
}

beforeAll(async () => {
  fixture = makeFixture()
  git(fixture.work, ['checkout', '-b', 'second', fixture.head1])
  writeFileSync(join(fixture.work, 'second.ts'), 'export const second = 2;\n')
  git(fixture.work, ['add', '.'])
  git(fixture.work, ['commit', '-m', 'second pull request'])
  pr2Head = git(fixture.work, ['rev-parse', 'HEAD'])
  git(fixture.work, ['checkout', 'main'])
  git(fixture.work, [
    'push',
    join(fixture.remotes, 'acme', 'widgets.git'),
    `${pr2Head}:refs/pull/2/head`,
  ])
  github = await startFakeGitHub([
    {
      owner: 'acme',
      name: 'widgets',
      private: false,
      tokens: [],
      pulls: (pulls = {
        1: { title: 'Change line ten', baseSha: fixture.mainTip, headSha: fixture.head1 },
        2: { title: 'Rename a file', baseSha: fixture.mainTip, headSha: pr2Head },
      }),
    },
  ])
  dataDir = tempDir('http')
  server = await startTestServer(dataDir, github.url, {
    remoteUrl: fixture.remoteUrl,
    uiDir: fakeUiDir(dataDir),
    version: VERSION,
    changelog: CHANGELOG_FIXTURE,
  })
  aliceCookie = await login(server.base, 'alice@example.com')
  bobCookie = await login(server.base, 'bob@example.com')
  aliceId = (await server.users.findOrCreate('alice@example.com')).id
  bobId = (await server.users.findOrCreate('bob@example.com')).id
  session = (
    await server.service.createSession(aliceId, {
      repo: 'acme/widgets',
      base: fixture.base,
      head: fixture.head2,
    })
  ).session
  prSession = (await server.service.createSession(aliceId, { repo: 'acme/widgets', pr: 1 })).session
  bobSession = (
    await server.service.createSession(bobId, {
      repo: 'acme/widgets',
      base: fixture.base,
      head: fixture.head1,
    })
  ).session
})

afterAll(async () => {
  await server.close()
  await github.close()
  removeDir(fixture.root)
  removeDir(dataDir)
})

describe('web pages', () => {
  it('answers the health check without signing in', async () => {
    expect(await api('/healthz')).toMatchObject({ status: 200, body: { ok: true } })
  })

  it('should mark every answer nosniff, with a same-origin referrer policy', async () => {
    for (const path of ['/healthz', '/login', '/nope', `/s/${session.id}/api/info`]) {
      const res = await api(path, { cookie: aliceCookie })
      expect(res.headers.get('x-content-type-options'), path).toBe('nosniff')
      expect(res.headers.get('referrer-policy'), path).toBe('same-origin')
    }
  })

  it('sends a visitor to sign in, and back to where they were going', async () => {
    const res = await api('/')
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe('/login?next=%2F')
    const form = await api('/login?next=/settings')
    expect(form.body).toContain('name="next" value="/settings"')
    expect(form.headers.get('content-security-policy')).toContain("form-action 'self'")
  })

  it('refuses an email outside the allowed domain, a cross-site login, and an open redirect', async () => {
    async function post(email: string, next: string, site = 'same-origin'): Promise<Response> {
      return fetch(`${server.base}/login`, {
        method: 'POST',
        redirect: 'manual',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Sec-Fetch-Site': site },
        body: new URLSearchParams({ email, next }).toString(),
      })
    }

    expect((await post('eve@evil.io', '/')).status).toBe(403)
    expect((await post('alice@example.com', '/', 'cross-site')).status).toBe(403)
    const redirected = await post('alice@example.com', '//evil.io/steal')
    expect(redirected.status).toBe(303)
    expect(redirected.headers.get('location')).toBe('/')
    const cookie = redirected.headers.get('set-cookie')!
    expect(cookie).toContain('HttpOnly')
    expect(cookie).toContain('SameSite=Lax')
    expect(cookie).not.toContain('Secure')
  })

  it('lists the signed-in user’s sessions only', async () => {
    const page = await api('/', { cookie: aliceCookie })
    expect(page.body).toContain('<main><h1>Sessions</h1>')
    expect(page.body).toContain(`/s/${session.id}/`)
    expect(page.body).toContain('#1 Change line ten')
    expect(page.body).not.toContain(bobSession.id)
  })

  it('should list each review session with the state of its review and an Open button', async () => {
    const cookie = await login(server.base, 'olga@example.com')
    const olga = (await server.users.findOrCreate('olga@example.com')).id
    const { session: own } = await server.service.createSession(olga, {
      repo: 'acme/widgets',
      base: fixture.base,
      head: fixture.head1,
    })
    await server.db.query(
      'UPDATE sessions SET review_started_at = $1, review_finished_at = $2 WHERE id = $3',
      ['2026-10-03T10:00:00Z', '2026-10-03T10:05:00Z', own.id],
    )
    const page = (await api('/', { cookie })).body as string
    expect(page).toContain(
      `<div class="actions"><span class="badge badge-done">Reviewed</span><a class="btn btn-primary" href="/s/${own.id}/" target="_blank" rel="noopener">Open</a>`,
    )
  })

  it('should name and link the sessions an agent is working on', async () => {
    const cookie = await login(server.base, 'otto@example.com')
    const otto = (await server.users.findOrCreate('otto@example.com')).id
    const { session: busy } = await server.service.createSession(otto, {
      repo: 'acme/widgets',
      base: fixture.base,
      head: fixture.head1,
    })
    await server.db.query('UPDATE sessions SET review_started_at = $1 WHERE id = $2', [
      new Date().toISOString(),
      busy.id,
    ])
    const page = (await api('/', { cookie })).body as string
    expect(page).toMatch(
      new RegExp(
        `<p class="working"><strong>Agent working on 1 request</strong>: <a href="/s/${busy.id}/" target="_blank" rel="noopener">[^<]+</a></p>`,
      ),
    )
  })

  it('keeps a pasted GitHub token encrypted, and removes it on request', async () => {
    expect((await api('/settings', { cookie: aliceCookie })).body).toContain('No token set')
    github.logins['ghp_pasted'] = 'alice'
    const save = await api('/settings/github-token', {
      method: 'POST',
      cookie: aliceCookie,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'token=ghp_pasted',
    })
    expect(save.status).toBe(303)
    expect(save.headers.get('location')).toBe('/settings?saved=github-access&repos=0#github-access')
    const notice = '<p class="notice" role="status" id="settings-notice">Saved.</p>'
    expect((await api('/settings?saved=cleanup', { cookie: aliceCookie })).body).toMatch(
      new RegExp(`<h3 id="cleanup">Old sessions</h3>\\s*${notice}`),
    )
    const routineSaved = (await api('/settings?saved=call-agent', { cookie: aliceCookie }))
      .body as string
    expect(routineSaved).toMatch(
      new RegExp(
        `<h2 id="call-agent">Call an agent <span class="badge">Optional</span></h2>\\s*${notice}`,
      ),
    )
    expect(routineSaved.match(/id="settings-notice"/g)).toHaveLength(1)
    expect((await api('/settings?saved=elsewhere', { cookie: aliceCookie })).body).toMatch(
      new RegExp(`<h1>Settings</h1>\\s*${notice}`),
    )
    expect((await api('/settings', { cookie: aliceCookie })).body).not.toContain('settings-notice')
    expect(await server.users.gitHubToken(aliceId)).toBe('ghp_pasted')
    expect(JSON.stringify(await server.db.query('SELECT github_token FROM users'))).not.toContain(
      'ghp_pasted',
    )
    expect((await api('/settings', { cookie: aliceCookie })).body).toContain(
      'Your own token is set',
    )
    const removed = await api('/settings/github-token', {
      method: 'POST',
      cookie: aliceCookie,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'clear=1',
    })
    expect(await server.users.gitHubToken(aliceId)).toBeNull()
    expect(removed.headers.get('location')).toBe(
      '/settings?saved=github-access&notice=token-removed#github-access',
    )
  })

  it('does not name the previous account for a token saved while GitHub could not be reached', async () => {
    await server.users.setGitHubToken(aliceId, 'ghp_old', 'old-login')
    const check = vi.spyOn(server.service.github, 'checkToken').mockResolvedValue('unreachable')
    try {
      const saved = await api('/settings/github-token', {
        method: 'POST',
        cookie: aliceCookie,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: 'ghp_unchecked' }).toString(),
      })
      expect(saved.body).toContain(
        'The token was saved, but GitHub could not be reached to check it.',
      )
      expect(saved.body).toContain('Your own token is set.')
      expect(saved.body).not.toContain('old-login')
    } finally {
      check.mockRestore()
      await server.users.setGitHubToken(aliceId, null)
    }
  })

  it('does not store a token GitHub refuses, and says so on Settings, keeping where to return to', async () => {
    const refused = await api('/settings/github-token', {
      method: 'POST',
      cookie: aliceCookie,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: 'ghp_wrong', next: '/s/abc/' }).toString(),
    })
    expect(refused.status).toBe(400)
    expect(refused.body).toMatch(
      /<h2 id="github-access">GitHub access<\/h2>\s*<p class="error" role="status" id="settings-notice">GitHub refused this token, so it was not saved\./,
    )
    expect(refused.body).toContain('missing access to that repository or one of the permissions')
    expect(refused.body).toContain('<input type="hidden" name="next" value="/s/abc/">')
    expect(await server.users.gitHubToken(aliceId)).toBeNull()
  })

  it('should refuse an empty token next to its field and keep the stored token', async () => {
    const cookie = await login(server.base, 'rita@example.com')
    const rita = (await server.users.findOrCreate('rita@example.com')).id
    await server.users.setGitHubToken(rita, 'ghp_kept', 'rita-gh')
    for (const token of ['', '  ']) {
      const refused = await saveToken(cookie, token)
      expect(refused.status).toBe(400)
      expect(refused.body).toMatch(
        /name="token" autocomplete="off" aria-invalid="true" aria-describedby="settings-notice" autofocus><\/label>\s*<button type="submit">Save<\/button>\s*<span class="error" id="settings-notice">Paste a token first\.<\/span>/,
      )
      expect(refused.body.match(/id="settings-notice"/g)).toHaveLength(1)
      expect(await server.users.gitHubToken(rita)).toBe('ghp_kept')
    }
  })

  it.each([
    {
      name: 'none',
      listed: 0,
      failWith: null,
      notice:
        '<p class="note" role="status" id="settings-notice">Saved, but GitHub lists no repository for this token. Give it access to the repositories you review. In an organization, an owner may have to approve the token first. <a href="https://github.com/settings/personal-access-tokens" target="_blank" rel="noopener">Your tokens on GitHub</a></p>',
    },
    {
      name: 'one',
      listed: 1,
      failWith: null,
      notice:
        '<p class="notice" role="status" id="settings-notice">Saved. GitHub lists 1 repository for this token. <a href="/#getting-started">Next: connect your agent →</a></p>',
    },
    {
      name: 'some',
      listed: 14,
      failWith: null,
      notice:
        '<p class="notice" role="status" id="settings-notice">Saved. GitHub lists 14 repositories for this token. <a href="/#getting-started">Next: connect your agent →</a></p>',
    },
    {
      name: 'more than a page',
      listed: 140,
      failWith: null,
      notice:
        '<p class="notice" role="status" id="settings-notice">Saved. GitHub lists 100 or more repositories for this token. <a href="/#getting-started">Next: connect your agent →</a></p>',
    },
    {
      name: 'an error',
      listed: 14,
      failWith: 502,
      notice:
        '<p class="notice" role="status" id="settings-notice">Saved. <a href="/#getting-started">Next: connect your agent →</a></p>',
    },
  ])(
    'should save a token and say which repositories GitHub lists for it: $name',
    async ({ listed, failWith, notice }) => {
      const cookie = await login(server.base, 'rosa@example.com')
      const rosa = (await server.users.findOrCreate('rosa@example.com')).id
      github.logins['ghp_rosa'] = 'rosa-gh'
      github.listedRepos['ghp_rosa'] = listed
      github.failRepoListWith = failWith
      try {
        const saved = await saveToken(cookie, 'ghp_rosa')
        expect(saved.status).toBe(303)
        expect(await server.users.gitHubToken(rosa)).toBe('ghp_rosa')
        const settings = (await api(saved.headers.get('location')!, { cookie })).body as string
        expect(settings).toContain(notice)
      } finally {
        github.failRepoListWith = null
        await server.users.setGitHubToken(rosa, null)
      }
    },
  )

  it('should link the saved notice to the next step of the guide, and to nothing without one', async () => {
    const cookie = await login(server.base, 'sven@example.com')
    const sven = (await server.users.findOrCreate('sven@example.com')).id

    async function notice(): Promise<string> {
      const { body } = await api('/settings?saved=github-access&repos=3', { cookie })
      return /id="settings-notice">(.*?)<\/p>/.exec(body)?.[1] ?? ''
    }

    const saved = 'Saved. GitHub lists 3 repositories for this token.'
    expect(await notice()).toBe(
      `${saved} <a href="/#getting-started">Next: connect your agent →</a>`,
    )
    await server.users.setSettings(sven, { gettingStartedDismissed: true })
    expect(await notice()).toBe(saved)
    await server.users.setSettings(sven, { gettingStartedDismissed: false, agentUsed: true })
    expect(await notice()).toBe(`${saved} <a href="/#getting-started">Next: read a review →</a>`)
    await server.users.setSettings(sven, { reviewPageOpened: true })
    expect(await notice()).toBe(saved)
  })

  it('should show no repository count that a save did not produce', async () => {
    for (const repos of ['101', '-1', '1.5', 'many', '']) {
      const { body } = await api(`/settings?saved=github-access&repos=${repos}`, {
        cookie: aliceCookie,
      })
      expect(body, repos).toContain('id="settings-notice">Saved. <a href="/#getting-started">')
    }
  })

  it('returns to a session page after a token is saved, and to Settings for any other next', async () => {
    const connect = await api('/github/connect?next=%2Fs%2Fabc%2Fdiff%3Fmode%3Dflow', {
      cookie: aliceCookie,
    })
    expect(connect.status).toBe(302)
    expect(connect.headers.get('location')).toBe('/settings?next=%2Fs%2Fabc%2Fdiff%3Fmode%3Dflow')
    for (const next of ['https://evil.io/s/abc/', '//evil.io/s/abc/', '/settings', '']) {
      const other = await api(`/github/connect?next=${encodeURIComponent(next)}`, {
        cookie: aliceCookie,
      })
      expect({ next, location: other.headers.get('location') }).toEqual({
        next,
        location: '/settings',
      })
    }
    expect(
      (await api('/settings?next=%2Fs%2Fabc%2Fdiff%3Fmode%3Dflow', { cookie: aliceCookie })).body,
    ).toContain('<input type="hidden" name="next" value="/s/abc/diff?mode=flow">')
    expect((await api('/settings?next=%2F%2Fevil.io', { cookie: aliceCookie })).body).not.toContain(
      'name="next"',
    )

    github.logins['ghp_pasted'] = 'alice'

    async function save(next: string): Promise<{ status: number; body: any; headers: Headers }> {
      return api('/settings/github-token', {
        method: 'POST',
        cookie: aliceCookie,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: 'ghp_pasted', next }).toString(),
      })
    }

    try {
      expect((await save('/s/abc/diff?mode=flow&at=finding%3Ax')).headers.get('location')).toBe(
        '/s/abc/diff?mode=flow&at=finding%3Ax',
      )
      for (const next of [
        'https://evil.io/s/abc/',
        '//evil.io/s/abc/',
        String.raw`/\evil.io/s/`,
        'not-a-path',
      ]) {
        expect({ next, location: (await save(next)).headers.get('location') }).toEqual({
          next,
          location: '/settings?saved=github-access&repos=0#github-access',
        })
      }
    } finally {
      await server.users.setGitHubToken(aliceId, null, null)
    }
  })

  it('keeps the routine’s key encrypted and never shows it, keeps it on a save without one, and removes both on request', async () => {
    async function save(body: string): Promise<{ status: number; body: any; headers: Headers }> {
      return api('/settings/routine', {
        method: 'POST',
        cookie: aliceCookie,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
      })
    }

    expect((await api('/settings', { cookie: aliceCookie })).body).toContain(
      '<span class="muted field-note">Not set</span>',
    )
    const insecure = await save('url=http%3A%2F%2Finsecure.example%2Ffire&key=sk-routine')
    expect(insecure.status).toBe(400)
    expect(insecure.body).toContain('<h1>Settings</h1>')
    expect(insecure.body).toMatch(
      /<h2 id="call-agent">Call an agent <span class="badge">Optional<\/span><\/h2>\s*<p class="error" role="status" id="settings-notice">The routine URL must start with https:\/\/, so it was not saved\.<\/p>/,
    )
    expect(insecure.body).toContain('value="http://insecure.example/fire"')
    expect(insecure.body).not.toContain('sk-routine')
    expect(await server.users.routine(aliceId)).toBeNull()

    const saved = await save('url=+https%3A%2F%2Fapi.example%2Ffire+&key=sk-routine')
    expect(saved.status).toBe(303)
    expect(saved.headers.get('location')).toBe('/settings?saved=call-agent#call-agent')
    expect(await server.users.routine(aliceId)).toEqual({
      url: 'https://api.example/fire',
      key: 'sk-routine',
    })
    expect(JSON.stringify(await server.db.query('SELECT routine_key FROM users'))).not.toContain(
      'sk-routine',
    )
    const settings = (await api('/settings', { cookie: aliceCookie })).body as string
    expect(settings).toContain('API key is set')
    expect(settings).toContain('value="https://api.example/fire"')
    expect(settings).not.toContain('sk-routine')
    expect(await server.users.routine(bobId)).toBeNull()

    await save('url=https%3A%2F%2Fapi.example%2Fother&key=')
    expect(await server.users.routine(aliceId)).toEqual({
      url: 'https://api.example/other',
      key: 'sk-routine',
    })

    expect((await save('clear=1')).headers.get('location')).toBe(
      '/settings?saved=call-agent&notice=removed#call-agent',
    )
    expect(await server.users.routine(aliceId)).toBeNull()
    expect(await server.users.routineSettings(aliceId)).toEqual({ url: null, keySet: false })
  })

  it("shows how to set up the routine, with this server's prompt to copy", async () => {
    const res = await api('/settings', { cookie: aliceCookie })
    const settings = res.body as string
    expect(settings).toContain('<summary>Set up the routine</summary>')
    expect(settings).toContain('<summary>Routine prompt</summary>')
    expect(settings).toContain(`<code>${new URL(server.base).host}</code>`)
    expect(settings).toContain('<button type="button" data-copy="routine-prompt">Copy</button>')
    expect(settings).toContain(
      `<pre class="wrap" id="routine-prompt">${escapeHtml(routinePrompt(server.config.publicUrl))}</pre>`,
    )
    expect(settings).toContain('&lt;token&gt;')
    expect(settings).toContain(
      '<script src="/settings.js"></script><script src="/copy.js"></script>',
    )
    // A fixed size would overflow a phone's width; the page's style caps every text field at its container.
    expect(settings).toContain('<input type="text" name="url" class="wide" value="">')
    expect(settings).not.toMatch(/<input[^>]* size=/)
    expect(settings).toMatch(
      /input\[type=email\], input\[type=password\], input\[type=text\] \{[^}]*max-width: 100%; box-sizing: border-box;/,
    )
    const csp = res.headers.get('content-security-policy')!
    expect(csp).toContain("script-src 'self'")
    expect(csp).not.toMatch(/script-src[^;]*unsafe/)

    const script = await api('/settings.js')
    expect(script.headers.get('content-type')).toContain('javascript')
    expect(script.body).toContain("url.searchParams.delete('saved')")
    expect(script.body).toContain("document.querySelector('#settings-notice.error')")
    expect(script.body).toContain("scrollIntoView({ block: 'center' })")
    const copy = await api('/copy.js')
    expect(copy.headers.get('content-type')).toContain('javascript')
    expect(copy.body).toContain('navigator.clipboard.writeText')
    expect(copy.body).toContain("closest('button[data-copy]')")
  })

  it('should show on Settings the command that connects Claude Code to this server', async () => {
    const settings = (await api('/settings', { cookie: aliceCookie })).body as string
    expect(settings).toContain('<h2 id="connect-agent">Connect an agent</h2>')
    expect(settings).toContain(
      `<pre class="wrap" id="connect-command">claude mcp add --transport http diffity ${server.base}/mcp</pre><button type="button" data-copy="connect-command">Copy</button>`,
    )
    expect(settings).toContain('<li>In a terminal, run this command.')
    expect(settings).toContain('your browser opens the page “Connect an agent?” on this site')
    expect(settings).toContain('posts the link to the review in the chat')
  })

  it('should list the Settings sections in setup order, with the preferences last', async () => {
    const settings = (await api('/settings', { cookie: aliceCookie })).body as string
    const order = [
      '<h2 id="github-access">',
      '<h2 id="connect-agent">',
      '<h2 id="connected-agents">',
      '<h2 id="call-agent">',
      '<h2 id="preferences">Preferences</h2>',
      '<h3 id="review-requests">Pull request lists</h3>',
      '<h3 id="cleanup">Old sessions</h3>',
    ].map(heading => settings.indexOf(heading))
    expect(order.every(at => at >= 0)).toBe(true)
    expect(order.toSorted((a, b) => a - b)).toEqual(order)
  })

  it('should say which GitHub token to create, with its permissions and a link to GitHub', async () => {
    const settings = (await api('/settings', { cookie: aliceCookie })).body as string
    expect(settings).toContain(
      '<a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener">',
    )
    expect(settings).toContain('<strong>Contents: Read-only</strong>')
    expect(settings).toContain('<strong>Pull requests: Read and write</strong>')
  })

  it('should say that the routine cannot reach a server on localhost', async () => {
    const settings = (await api('/settings', { cookie: aliceCookie })).body as string
    expect(new URL(server.base).hostname).toBe('127.0.0.1')
    expect(settings).toContain('The routine needs a public https address for this server.')
  })

  it('signs out', async () => {
    const cookie = await login(server.base, 'carol@example.com')
    expect((await api('/', { cookie })).status).toBe(200)
    const out = await api('/logout', { method: 'POST', cookie })
    expect(out.status).toBe(303)
    expect((await api('/', { cookie })).status).toBe(302)
  })
})

describe('pull requests awaiting review', () => {
  async function form(
    path: string,
    body: Record<string, string> | [string, string][],
    cookie: string,
    headers: Record<string, string> = {},
  ): Promise<{ status: number; body: any; headers: Headers }> {
    return api(path, {
      method: 'POST',
      cookie,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers },
      body: new URLSearchParams(body).toString(),
    })
  }

  it('asks the user to connect GitHub when there is nothing to ask with', async () => {
    const page = await api('/', { cookie: aliceCookie })
    expect(page.body).toContain('<h2>Awaiting your review</h2>')
    expect(page.body).toContain(
      'Set up GitHub access on Settings</a> to see pull requests waiting for your review',
    )
    expect(page.body).toContain('<h2>Your review sessions (2)</h2>')
  })

  it('lists them, linking an existing session and offering to create one, minus what the filters hide', async () => {
    github.reviewRequests['alice-token'] = [
      {
        owner: 'acme',
        repo: 'widgets',
        number: 1,
        title: 'Change line ten',
        author: 'octocat',
        updatedAt: '2026-10-03T09:15:00Z',
      },
      {
        owner: 'acme',
        repo: 'widgets',
        number: 2,
        title: 'Rename a file',
        author: 'carol',
        updatedAt: '2026-10-02T09:00:00Z',
      },
      {
        owner: 'acme',
        repo: 'widgets',
        number: 3,
        title: 'Release 1.2',
        author: 'bot',
        updatedAt: '2026-10-01T09:00:00Z',
      },
    ]
    await server.users.setGitHubToken(aliceId, 'alice-token')
    await server.users.setSettings(aliceId, { skipTitles: ['release'], includeDrafts: false })
    try {
      const page = (await api('/', { cookie: aliceCookie })).body as string
      expect(page).toContain('<a href="https://github.com/acme/widgets/pull/1">acme/widgets#1</a>')
      expect(page).toContain(
        `<a class="btn btn-primary" href="/s/${prSession.id}/" target="_blank" rel="noopener" title="Opens the session at ${fixture.head1.slice(0, 7)}">Open</a>`,
      )
      expect(page).toContain('<div class="row-title">Change line ten</div>')
      expect(page).toMatch(
        /octocat <span class="sep" aria-hidden="true">·<\/span> <span class="nowrap">updated <time datetime="2026-10-03T09:15:00.000Z" title="2026-10-03 09:15 UTC" data-relative>\d+ (d|mo|y) ago<\/time><\/span>/,
      )
      expect(page).not.toContain('class="badge badge-')
      expect(page).toMatch(
        /action="\/sessions" target="_blank">\s*<input type="hidden" name="repo" value="acme\/widgets">\s*<input type="hidden" name="pr" value="2">/,
      )
      expect(page).not.toContain('Release 1.2')
      expect(page).toContain('(1 hidden by your')
      expect(page).toContain('<h2>Awaiting your review (2)</h2>')

      await server.users.setSettings(aliceId, {
        skipTitles: ['release', 'rename', 'change'],
        includeDrafts: false,
      })
      const empty = (await api('/', { cookie: aliceCookie })).body as string
      expect(empty).toContain(
        'Nothing is waiting for your review. <span class="muted">(3 hidden by your',
      )
      expect(empty).toContain('<h2>Awaiting your review (0)</h2>')
    } finally {
      await server.users.setGitHubToken(aliceId, null)
      await server.users.setSettings(aliceId, { skipTitles: [], includeDrafts: false })
    }
  })

  it('names drafts left out by default apart from the filters the user set', async () => {
    github.reviewRequests['alice-token-drafts'] = [
      {
        owner: 'acme',
        repo: 'widgets',
        number: 1,
        title: 'Change line ten',
        author: 'octocat',
        updatedAt: '2026-10-03T09:15:00Z',
      },
      {
        owner: 'acme',
        repo: 'widgets',
        number: 4,
        title: 'Work in progress',
        author: 'carol',
        updatedAt: '2026-10-02T09:00:00Z',
        draft: true,
      },
    ]
    await server.users.setGitHubToken(aliceId, 'alice-token-drafts')
    try {
      const page = (await api('/', { cookie: aliceCookie })).body as string
      expect(page).toContain(
        '<span class="muted">(1 draft hidden; <a href="/settings#review-requests">Settings</a> can list drafts too)</span>',
      )
      expect(page).not.toContain('hidden by your')

      await server.users.setSettings(aliceId, { skipTitles: ['change'] })
      const both = (await api('/', { cookie: aliceCookie })).body as string
      expect(both).toContain(
        '(1 hidden by your <a href="/settings#review-requests">filters</a>, 1 draft hidden;',
      )

      await server.users.setSettings(aliceId, { skipTitles: [], includeDrafts: true })
      expect((await api('/', { cookie: aliceCookie })).body).not.toContain('draft hidden')
    } finally {
      await server.users.setGitHubToken(aliceId, null)
      await server.users.setSettings(aliceId, { skipTitles: [], includeDrafts: false })
    }
  })

  it('shows the head a session is behind on and links that session, making nothing', async () => {
    const dora = (await server.users.findOrCreate('dora@example.com')).id
    const doraCookie = await login(server.base, 'dora@example.com')
    const behind = (await server.service.createSession(dora, { repo: 'acme/widgets', pr: 2 }))
      .session
    github.reviewRequests['dora-token'] = [
      {
        owner: 'acme',
        repo: 'widgets',
        number: 2,
        title: 'Rename a file',
        author: 'carol',
        updatedAt: '2999-01-01T00:00:00Z',
      },
    ]
    await server.users.setGitHubToken(dora, 'dora-token')
    pulls[2].headSha = fixture.head2
    try {
      const page = (await api('/', { cookie: doraCookie })).body as string
      expect(page).toContain(
        `<a class="btn btn-primary" href="/s/${behind.id}/" target="_blank" rel="noopener" title="Reviewed at ${pr2Head.slice(0, 7)}; opens on the current head, ${fixture.head2.slice(0, 7)}">Open</a>`,
      )
      expect(page).toContain('>New commits</span>')
      expect((await server.service.reviews.listSessions(dora)).map(listed => listed.id)).toEqual([
        behind.id,
      ])
    } finally {
      pulls[2].headSha = pr2Head
      await server.users.setGitHubToken(dora, null)
    }
  })

  it('offers to hand a pull request to the agent when a routine is configured, with nobody listening', async () => {
    github.reviewRequests['alice-token-routine'] = [
      {
        owner: 'acme',
        repo: 'widgets',
        number: 1,
        title: 'Change line ten',
        author: 'octocat',
        updatedAt: '2026-10-03T09:15:00Z',
      },
      {
        owner: 'acme',
        repo: 'widgets',
        number: 2,
        title: 'Rename a file',
        author: 'carol',
        updatedAt: '2026-10-02T09:00:00Z',
      },
    ]
    await server.users.setGitHubToken(aliceId, 'alice-token-routine')

    async function userStatus(): Promise<any> {
      return (await api('/api/live/status', { cookie: aliceCookie })).body
    }

    async function sessionStatus(): Promise<any> {
      return (await api(`/s/${session.id}/api/live/status`, { cookie: aliceCookie })).body
    }

    try {
      const without = (await api('/', { cookie: aliceCookie })).body as string
      expect(without).not.toContain('name="review"')
      expect(without).not.toContain('/review-request"')
      expect(without).toContain('>Create session</button>')
      expect(await userStatus()).toMatchObject({ listening: false, routine: false })
      expect(await sessionStatus()).toMatchObject({ listening: false, routine: false })

      await server.users.setRoutine(aliceId, 'https://api.example/fire', 'sk-routine')
      const reachable = (await api('/', { cookie: aliceCookie })).body as string
      expect(reachable).not.toContain('Agent listening')
      expect(reachable).toMatch(
        /name="pr" value="2">\s*<input type="hidden" name="review" value="1"><button type="submit" class="btn btn-primary" title="Creates a review session and asks your agent to review it">Review<\/button>/,
      )
      expect(reachable).toContain(
        `action="/sessions/${prSession.id}/review-request"><button type="submit" class="btn btn-quiet" title="Asks your agent to review this session again">Review</button>`,
      )
      expect(await userStatus()).toMatchObject({ listening: false, routine: true })
      expect(await sessionStatus()).toMatchObject({ listening: false, routine: true })
      expect((await api('/api/live/status', { cookie: bobCookie })).body.routine).toBe(false)
    } finally {
      await server.users.setRoutine(aliceId, null, null)
      await server.users.setGitHubToken(aliceId, null)
    }
  })

  it('should make Create session a secondary button that says so until an agent is connected', async () => {
    const cookie = await login(server.base, 'tilda@example.com')
    const tilda = (await server.users.findOrCreate('tilda@example.com')).id
    github.reviewRequests['tilda-token'] = [
      {
        owner: 'acme',
        repo: 'widgets',
        number: 2,
        title: 'Rename a file',
        author: 'carol',
        updatedAt: '2026-10-02T09:00:00Z',
      },
    ]
    await server.users.setGitHubToken(tilda, 'tilda-token')
    expect((await api('/', { cookie })).body).toContain(
      '<button type="submit" class="btn btn-secondary" title="No agent is connected yet. This creates a review session, which stays empty until you connect an agent and ask it to review">Create session</button>',
    )

    await connectAgent(server.base, cookie)
    expect((await api('/', { cookie })).body).toContain(
      '<button type="submit" class="btn btn-primary" title="Creates a review session; your agent reviews it when you ask it to">Create session</button>',
    )
  })

  it('should say why a pull request can be missing only when GitHub lists none at all', async () => {
    const cookie = await login(server.base, 'ulla@example.com')
    const ulla = (await server.users.findOrCreate('ulla@example.com')).id
    const missing =
      '<p>Nothing is waiting for your review.</p><p class="muted">Missing a pull request? diffity sees only the repositories your token can read. See <a href="/settings#github-access">GitHub access</a> on Settings.</p>'

    async function page(token: string): Promise<string> {
      await server.users.setGitHubToken(ulla, token)
      return (await api('/', { cookie })).body as string
    }

    expect(await page('ulla-token-none')).toContain(missing)

    github.ownPulls['ulla-token-own'] = [
      {
        owner: 'acme',
        repo: 'widgets',
        number: 1,
        title: 'Change line ten',
        author: 'ulla',
        updatedAt: '2026-10-03T09:15:00Z',
      },
    ]
    const own = await page('ulla-token-own')
    expect(own).toContain('Nothing is waiting for your review.')
    expect(own).not.toContain('Missing a pull request?')

    github.failSearchWith = 502
    try {
      const failed = await page('ulla-token-failing')
      expect(failed).toContain('GitHub could not be asked')
      expect(failed).not.toContain('Missing a pull request?')
    } finally {
      github.failSearchWith = null
    }
  })

  it('lists the user’s own open pull requests, drafts marked, apart from the review queue', async () => {
    github.reviewRequests['alice-token-own'] = [
      {
        owner: 'acme',
        repo: 'widgets',
        number: 2,
        title: 'Rename a file',
        author: 'carol',
        updatedAt: '2026-10-02T09:00:00Z',
      },
    ]
    github.ownPulls['alice-token-own'] = [
      {
        owner: 'acme',
        repo: 'widgets',
        number: 1,
        title: 'Change line ten',
        author: 'alice',
        updatedAt: '2026-10-03T09:15:00Z',
      },
      {
        owner: 'acme',
        repo: 'widgets',
        number: 5,
        title: 'Work in progress',
        author: 'alice',
        draft: true,
        updatedAt: '2026-10-04T09:15:00Z',
      },
    ]
    await server.users.setGitHubToken(aliceId, 'alice-token-own')
    try {
      const page = (await api('/', { cookie: aliceCookie })).body as string
      const review = page.slice(
        page.indexOf('Awaiting your review'),
        page.indexOf('Your open pull requests'),
      )
      const own = page.slice(
        page.indexOf('Your open pull requests'),
        page.indexOf('Your review sessions'),
      )
      expect(review).toContain('Awaiting your review (1)</h2>')
      expect(own).toContain('Your open pull requests (2)</h2>')
      expect(review).toContain('acme/widgets#2')
      expect(review).not.toContain('acme/widgets#1')
      expect(review).not.toContain('Work in progress')
      expect(own).toContain('acme/widgets#1')
      expect(own).toContain('<th>Status</th>')
      expect(review).not.toContain('<th>Status</th>')
      expect(own).not.toContain('alice')
      expect(own).toContain(
        '<div class="row-title">Work in progress<span class="badge">Draft</span></div>',
      )
      expect(own).toContain(
        '<td class="row-status"><span class="muted">No reviewer requested</span></td>',
      )
      expect(review).toContain(
        'acme/widgets#2</a> <span class="sep" aria-hidden="true">·</span> carol',
      )
      expect(own).toContain(
        `<a class="btn btn-primary" href="/s/${prSession.id}/" target="_blank" rel="noopener" title="Opens the session at ${fixture.head1.slice(0, 7)}">Open</a>`,
      )
      expect(own).not.toContain('acme/widgets#2')
      expect(github.searches).toContain('is:pr is:open archived:false author:@me sort:updated-desc')

      github.ownPulls['alice-token-own-none'] = []
      await server.users.setGitHubToken(aliceId, 'alice-token-own-none')
      const none = (await api('/', { cookie: aliceCookie })).body as string
      expect(none).toContain('You have no open pull requests.')
      expect(none).toContain('<h2>Your open pull requests (0)</h2>')
    } finally {
      await server.users.setGitHubToken(aliceId, null)
    }
    expect((await api('/', { cookie: aliceCookie })).body).toContain(
      'Set up GitHub access on Settings</a> to see your open pull requests.',
    )
  })

  it('answers a refresh with an error when GitHub fails, so the page keeps what it shows', async () => {
    github.reviewRequests['alice-token-failing'] = []
    github.ownPulls['alice-token-failing'] = []
    await server.users.setGitHubToken(aliceId, 'alice-token-failing')
    github.failSearchWith = 500
    try {
      const body = await api('/sessions/body', { cookie: aliceCookie })
      expect(body.status).toBe(502)
      expect(body.body).toContain('GitHub could not be asked')
      expect((await api('/', { cookie: aliceCookie })).status).toBe(200)
    } finally {
      github.failSearchWith = null
      await server.users.setGitHubToken(aliceId, null)
    }
  })

  it('says who each own pull request is waiting on', async () => {
    github.ownPulls['alice-token-status'] = [
      {
        owner: 'acme',
        repo: 'widgets',
        number: 11,
        title: 'Threads',
        author: 'alice',
        draft: true,
        updatedAt: '2026-10-04T09:00:00Z',
        threads: [false, true, false],
        reviewers: ['kirill'],
      },
      {
        owner: 'acme',
        repo: 'widgets',
        number: 12,
        title: 'One thread',
        author: 'alice',
        updatedAt: '2026-10-04T09:00:00Z',
        threads: [false],
      },
      {
        owner: 'acme',
        repo: 'widgets',
        number: 13,
        title: 'Many threads',
        author: 'alice',
        updatedAt: '2026-10-04T09:00:00Z',
        threads: Array.from({ length: 100 }, () => false),
        threadCount: 150,
      },
      {
        owner: 'acme',
        repo: 'widgets',
        number: 14,
        title: 'Reviewers',
        author: 'alice',
        updatedAt: '2026-10-04T09:00:00Z',
        threads: [true],
        reviewers: ['kirill', '<juraj>', { team: 'platform' }],
        reviewDecision: 'REVIEW_REQUIRED',
      },
      {
        owner: 'acme',
        repo: 'widgets',
        number: 15,
        title: 'Two reviewers',
        author: 'alice',
        updatedAt: '2026-10-04T09:00:00Z',
        reviewers: ['kirill', 'juraj'],
      },
      {
        owner: 'acme',
        repo: 'widgets',
        number: 16,
        title: 'Approved',
        author: 'alice',
        updatedAt: '2026-10-04T09:00:00Z',
        reviewDecision: 'APPROVED',
      },
      {
        owner: 'acme',
        repo: 'widgets',
        number: 17,
        title: 'Changes',
        author: 'alice',
        updatedAt: '2026-10-04T09:00:00Z',
        reviewDecision: 'CHANGES_REQUESTED',
      },
      {
        owner: 'acme',
        repo: 'widgets',
        number: 18,
        title: 'Nobody',
        author: 'alice',
        updatedAt: '2026-10-04T09:00:00Z',
        reviewDecision: null,
      },
      {
        owner: 'acme',
        repo: 'widgets',
        number: 19,
        title: 'Unread threads',
        author: 'alice',
        updatedAt: '2026-10-04T09:00:00Z',
        threads: Array.from({ length: 100 }, () => true),
        threadCount: 150,
        reviewDecision: 'APPROVED',
      },
      {
        owner: 'other',
        repo: 'elsewhere',
        number: 20,
        title: 'Not installed',
        author: 'alice',
        draft: true,
        updatedAt: '2026-10-04T09:00:00Z',
        forbidden: true,
      },
    ]
    await server.users.setGitHubToken(aliceId, 'alice-token-status')
    try {
      const page = (await api('/', { cookie: aliceCookie })).body as string
      const own = page.slice(
        page.indexOf('Your open pull requests'),
        page.indexOf('Your review sessions'),
      )

      function status(number: number): string {
        const row = own.slice(own.indexOf(`acme/widgets#${number}<`))
        const cell = row.slice(0, row.indexOf('</tr>')).split('<td class="row-status">')[1]
        return cell.slice(0, cell.indexOf('</td>'))
      }

      expect(status(11)).toBe('Waiting on: you · 2 open threads')
      expect(status(12)).toBe('Waiting on: you · 1 open thread')
      expect(status(13)).toBe('Waiting on: you · 100+ open threads')
      expect(status(14)).toBe(
        '<span title="3 reviews requested: kirill, &lt;juraj&gt;, platform">Waiting on: kirill, &lt;juraj&gt;, …</span>',
      )
      expect(status(15)).toBe(
        '<span title="2 reviews requested: kirill, juraj">Waiting on: kirill, juraj</span>',
      )
      expect(status(16)).toBe('Approved')
      expect(status(17)).toBe('Changes requested')
      expect(status(18)).toBe('<span class="muted">No reviewer requested</span>')
      expect(status(19)).toBe(
        '<span class="muted" title="Only the first page of review threads was read">Open threads unknown ·</span> Approved',
      )
      const elsewhere = own.slice(own.indexOf('other/elsewhere#20<'))
      expect(elsewhere.slice(0, elsewhere.indexOf('</tr>'))).toContain(
        '<td class="row-status"><span class="muted" title="GitHub did not let diffity read its reviews; is the diffity App installed on this repository?">Status unknown</span></td>',
      )
      expect(page).not.toContain('GitHub could not be asked')
      expect(own).not.toContain('<juraj>')
      expect(own).toContain('<div class="row-title">Threads<span class="badge">Draft</span></div>')
    } finally {
      await server.users.setGitHubToken(aliceId, null)
    }
  })

  it('serves the sections alone for the page to swap in, with when GitHub was asked', async () => {
    expect(await api('/sessions/body')).toMatchObject({ status: 401 })
    github.reviewRequests['alice-token-body'] = [
      {
        owner: 'acme',
        repo: 'widgets',
        number: 2,
        title: 'Rename a file',
        author: 'carol',
        updatedAt: '2026-10-02T09:00:00Z',
      },
    ]
    github.ownPulls['alice-token-body'] = []
    await server.users.setGitHubToken(aliceId, 'alice-token-body')

    function fetchedAt(page: string): string {
      return /<div id="sessions" data-fetched-at="([^"]+)">/.exec(page)![1]
    }

    try {
      const searches = github.searches.length
      const first = (await api('/', { cookie: aliceCookie })).body as string
      expect(first).toMatch(
        /<p class="status"><span class="muted" id="sessions-age">Updated just now<\/span>/,
      )
      expect(first).toContain('id="sessions-reload"')
      const at = fetchedAt(first)
      expect(Date.parse(at)).not.toBeNaN()
      expect(github.searches).toHaveLength(searches + 2)

      await new Promise(resolve => setTimeout(resolve, 5))
      const body = await api('/sessions/body', { cookie: aliceCookie })
      expect(body.status).toBe(200)
      expect(body.headers.get('cache-control')).toBe('no-store')
      expect(body.headers.get('content-type')).toContain('text/html')
      expect(body.headers.get('x-fetched-at')).toBe(at)
      expect(body.body).toContain('<h2>Awaiting your review (1)</h2>')
      expect(body.body).toContain('<h2>Your open pull requests (0)</h2>')
      expect(body.body).not.toContain('<!DOCTYPE')
      expect(body.body).not.toContain('<header>')
      expect(body.body).not.toContain('id="sessions"')
      expect(fetchedAt((await api('/', { cookie: aliceCookie })).body)).toBe(at)
      expect(github.searches).toHaveLength(searches + 2)

      const soon = await api('/sessions/body?fresh=1', { cookie: aliceCookie })
      expect(soon.headers.get('x-fetched-at')).toBe(at)
      expect(github.searches).toHaveLength(searches + 2)

      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(Date.parse(at) + 11_000)
      const fresh = await api('/sessions/body?fresh=1', { cookie: aliceCookie })
      expect(github.searches).toHaveLength(searches + 4)
      const later = fresh.headers.get('x-fetched-at')!
      expect(Date.parse(later)).toBeGreaterThan(Date.parse(at))
      expect(fetchedAt((await api('/', { cookie: aliceCookie })).body)).toBe(later)
      expect(github.searches).toHaveLength(searches + 4)
    } finally {
      vi.useRealTimers()
      await server.users.setGitHubToken(aliceId, null)
    }
  })

  it('opens sessions in a new tab, folds each section, and allows only its own script', async () => {
    github.reviewRequests['alice-token-tabs'] = [
      {
        owner: 'acme',
        repo: 'widgets',
        number: 2,
        title: 'Rename a file',
        author: 'carol',
        updatedAt: '2026-10-02T09:00:00Z',
      },
    ]
    await server.users.setGitHubToken(aliceId, 'alice-token-tabs')
    try {
      const res = await api('/', { cookie: aliceCookie })
      const page = res.body as string
      expect(page).toContain(
        `<a class="row-title" href="/s/${session.id}/" target="_blank" rel="noopener">`,
      )
      expect(page).not.toMatch(/<a [^>]*href="\/s\/[^"]+\/">/)
      expect(page).toContain('<form method="post" action="/sessions" target="_blank">')
      expect(page.match(/<details open data-section="[^"]+"><summary><h2>/g)).toHaveLength(3)
      expect(page).toContain(
        '<details open data-section="Awaiting your review"><summary><h2>Awaiting your review (1)</h2>',
      )
      expect(page).toContain('<script src="/sections.js"></script>')
      const csp = res.headers.get('content-security-policy')!
      expect(csp).toContain("script-src 'self'")
      expect(csp).not.toMatch(/script-src[^;]*unsafe/)
      expect(csp).toContain("connect-src 'self'")
      expect(page).toContain(
        '<script src="/sections.js"></script><script src="/sessions.js"></script>',
      )
      const sessionsScript = await api('/sessions.js')
      expect(sessionsScript.headers.get('content-type')).toContain('javascript')
      expect(sessionsScript.body).toContain("'/sessions/body' + (fresh ? '?fresh=1' : '')")
      expect(sessionsScript.body).toContain('applySections(template.content)')
      expect(sessionsScript.body).toContain("redirect: 'manual'")
      expect(sessionsScript.body).toContain("res.type === 'opaqueredirect' || res.status === 401")
      expect(sessionsScript.body).toContain('location.reload()')
      expect(sessionsScript.body).toContain("container.querySelector('details.menu[open]')")
      expect(page).toContain(
        '<span class="error" id="sessions-signed-out" hidden>Signed out · reload to sign in again</span>',
      )
      const script = await api('/sections.js')
      expect(script.headers.get('content-type')).toContain('javascript')
      expect(script.body).toContain('localStorage')
      expect(script.body).toContain("'diffity.section:' + details.dataset.section")
    } finally {
      await server.users.setGitHubToken(aliceId, null)
    }
  })

  it('saves the filters from the settings form, and only from this site', async () => {
    expect(
      await form(
        '/settings/review-requests',
        { skipTitles: 'Bump ', includeDrafts: '1' },
        aliceCookie,
        { 'Sec-Fetch-Site': 'cross-site' },
      ),
    ).toMatchObject({ status: 403 })
    expect(await server.users.settings(aliceId)).toEqual({
      skipTitles: [],
      includeDrafts: false,
      skipRepos: [],
      hiddenPulls: [],
      gettingStartedDismissed: false,
      reviewPageOpened: false,
      agentUsed: false,
      changelogSeenId: 4,
      cleanupDays: 14,
    })

    const saved = await form(
      '/settings/review-requests',
      { skipTitles: 'Bump \r\n\r\n release\nBump', includeDrafts: '1' },
      aliceCookie,
    )
    expect(saved.status).toBe(303)
    expect(saved.headers.get('location')).toBe('/settings?saved=review-requests#review-requests')
    expect(await server.users.settings(aliceId)).toEqual({
      skipTitles: ['Bump', 'release'],
      includeDrafts: true,
      skipRepos: [],
      hiddenPulls: [],
      gettingStartedDismissed: false,
      reviewPageOpened: false,
      agentUsed: false,
      changelogSeenId: 4,
      cleanupDays: 14,
    })
    const settings = (await api('/settings', { cookie: aliceCookie })).body as string
    expect(settings).toContain('>Bump\nrelease</textarea>')
    expect(settings).toContain('value="1" checked>')

    await form('/settings/review-requests', { skipTitles: '' }, aliceCookie)
    expect(await server.users.settings(aliceId)).toEqual({
      skipTitles: [],
      includeDrafts: false,
      skipRepos: [],
      hiddenPulls: [],
      gettingStartedDismissed: false,
      reviewPageOpened: false,
      agentUsed: false,
      changelogSeenId: 4,
      cleanupDays: 14,
    })
    expect(await server.users.settings(bobId)).toEqual({
      skipTitles: [],
      includeDrafts: false,
      skipRepos: [],
      hiddenPulls: [],
      gettingStartedDismissed: false,
      reviewPageOpened: false,
      agentUsed: false,
      changelogSeenId: null,
      cleanupDays: 14,
    })
  })

  it('hides a pull request or skips its repository from the menu on each row, counting both as hidden', async () => {
    github.reviewRequests['alice-token-skip'] = [
      {
        owner: 'acme',
        repo: 'widgets',
        number: 1,
        title: 'Change line ten',
        author: 'octocat',
        updatedAt: '2026-10-03T09:15:00Z',
      },
      {
        owner: 'acme',
        repo: 'widgets',
        number: 2,
        title: 'Rename a file',
        author: 'carol',
        updatedAt: '2026-10-02T09:00:00Z',
      },
      {
        owner: 'Other',
        repo: 'tools',
        number: 3,
        title: 'Tooling',
        author: 'carol',
        updatedAt: '2026-10-02T09:00:00Z',
      },
    ]
    github.ownPulls['alice-token-skip'] = [
      {
        owner: 'acme',
        repo: 'widgets',
        number: 5,
        title: 'Mine',
        author: 'alice',
        updatedAt: '2026-10-04T09:15:00Z',
      },
      {
        owner: 'other',
        repo: 'tools',
        number: 6,
        title: 'Also mine',
        author: 'alice',
        updatedAt: '2026-10-04T09:15:00Z',
      },
    ]
    await server.users.setGitHubToken(aliceId, 'alice-token-skip')

    async function sections(): Promise<{ review: string; own: string }> {
      const page = (await api('/', { cookie: aliceCookie })).body as string
      return {
        review: page.slice(
          page.indexOf('Awaiting your review'),
          page.indexOf('Your open pull requests'),
        ),
        own: page.slice(
          page.indexOf('Your open pull requests'),
          page.indexOf('Your review sessions'),
        ),
      }
    }

    try {
      const before = await sections()
      expect(
        before.review.match(
          /<details class="menu"><summary aria-label="More actions" title="More actions">⋯<\/summary>/g,
        ),
      ).toHaveLength(3)
      expect(before.own.match(/<details class="menu">/g)).toHaveLength(2)
      expect(before.review).toContain(
        '<form method="post" action="/sessions/hide-pull"><input type="hidden" name="repo" value="acme/widgets">' +
          '<input type="hidden" name="pr" value="2"><button type="submit">Hide this pull request</button></form>',
      )
      expect(before.review).toContain(
        '<form method="post" action="/sessions/skip-repo"><input type="hidden" name="repo" value="Other/tools">' +
          '<button type="submit">Skip repository Other/tools</button></form>',
      )
      expect(before.review).not.toContain('hidden by your')

      expect(
        await form('/sessions/hide-pull', { repo: 'acme/widgets', pr: '2' }, aliceCookie, {
          'Sec-Fetch-Site': 'cross-site',
        }),
      ).toMatchObject({ status: 403 })
      const hidden = await form(
        '/sessions/hide-pull',
        { repo: 'ACME/widgets', pr: '2' },
        aliceCookie,
      )
      expect(hidden.status).toBe(303)
      expect(hidden.headers.get('location')).toBe('/')
      const afterHide = await sections()
      expect(afterHide.review).toContain('Awaiting your review (2)</h2>')
      expect(afterHide.review).not.toContain('acme/widgets#2<')
      expect(afterHide.review).toContain(
        '<span class="muted">(1 hidden by your <a href="/settings#review-requests">filters</a>)</span>',
      )
      expect(afterHide.own).toContain('Your open pull requests (2)</h2>')

      const skipped = await form('/sessions/skip-repo', { repo: 'other/Tools' }, aliceCookie)
      expect(skipped.status).toBe(303)
      expect(skipped.headers.get('location')).toBe('/')
      const afterSkip = await sections()
      expect(afterSkip.review).toContain('Awaiting your review (1)</h2>')
      expect(afterSkip.review).not.toContain('Other/tools#3')
      expect(afterSkip.review).toContain('(2 hidden by your')
      expect(afterSkip.own).toContain('Your open pull requests (1)</h2>')
      expect(afterSkip.own).not.toContain('other/tools#6')
      expect(afterSkip.own).toContain(
        '(1 hidden by your <a href="/settings#review-requests">filters</a>)',
      )
      expect(await server.users.settings(aliceId)).toMatchObject({
        skipRepos: ['other/tools'],
        hiddenPulls: ['acme/widgets#2'],
      })
      expect(await server.users.settings(bobId)).toMatchObject({
        skipRepos: [],
        hiddenPulls: [],
        gettingStartedDismissed: false,
        reviewPageOpened: false,
      })

      for (const [path, body] of [
        ['/sessions/skip-repo', { repo: 'nothing' }],
        ['/sessions/skip-repo', {}],
        ['/sessions/hide-pull', { repo: 'acme/widgets', pr: 'x' }],
        ['/sessions/hide-pull', { repo: 'acme/widgets', pr: '0' }],
        ['/sessions/hide-pull', { repo: 'acme/widgets', pr: '1.5' }],
        ['/sessions/hide-pull', { repo: 'acme', pr: '1' }],
      ] as const) {
        expect(
          await form(path, body, aliceCookie),
          `${path} ${JSON.stringify(body)}`,
        ).toMatchObject({ status: 400 })
      }
      expect(await server.users.settings(aliceId)).toMatchObject({
        skipRepos: ['other/tools'],
        hiddenPulls: ['acme/widgets#2'],
      })
    } finally {
      await server.users.setGitHubToken(aliceId, null)
      await server.users.setSettings(aliceId, {
        skipRepos: [],
        hiddenPulls: [],
        gettingStartedDismissed: false,
        reviewPageOpened: false,
      })
    }
  })

  it('lists the repositories on Settings, skips the unchecked ones on save, and shows a hidden pull request again', async () => {
    expect((await api('/settings', { cookie: aliceCookie })).body).toContain(
      '<p class="muted">No repositories yet. One appears here once a pull request in it asks for your review or is your own.</p>',
    )
    github.reviewRequests['alice-token-repos'] = [
      {
        owner: 'acme',
        repo: 'widgets',
        number: 1,
        title: 'Change line ten',
        author: 'octocat',
        updatedAt: '2026-10-03T09:15:00Z',
      },
    ]
    github.ownPulls['alice-token-repos'] = [
      {
        owner: 'Other',
        repo: 'tools',
        number: 6,
        title: 'Mine',
        author: 'alice',
        draft: true,
        updatedAt: '2026-10-04T09:15:00Z',
      },
    ]
    await server.users.setGitHubToken(aliceId, 'alice-token-repos')
    await server.users.setSettings(aliceId, {
      skipRepos: ['gone/away'],
      hiddenPulls: ['acme/widgets#2', 'acme/widgets#<3>'],
    })

    function checkbox(key: string, label: string, checked: boolean): string {
      return (
        `<li><label><input type="checkbox" name="repos" value="${key}"${checked ? ' checked' : ''}> ${label}</label>` +
        `<input type="hidden" name="knownRepos" value="${key}"></li>`
      )
    }

    try {
      const page = (await api('/settings', { cookie: aliceCookie })).body as string
      expect(page).toContain('<h3 id="review-requests">Pull request lists</h3>')
      const settingsForm = page.slice(
        page.indexOf('action="/settings/review-requests"'),
        page.indexOf('</form>', page.indexOf('action="/settings/review-requests"')),
      )
      const repos = [
        checkbox('acme/widgets', 'acme/widgets', true),
        checkbox('gone/away', 'gone/away', false),
        checkbox('other/tools', 'Other/tools', true),
      ]
      for (const repo of repos) {
        expect(settingsForm).toContain(repo)
      }
      expect(repos.map(repo => settingsForm.indexOf(repo))).toEqual(
        repos.map(repo => settingsForm.indexOf(repo)).sort((a, b) => a - b),
      )
      expect(settingsForm).toContain(
        'Repositories with an open pull request in your lists. Uncheck one to leave its pull requests out.',
      )
      expect(settingsForm).not.toContain('unhide-pull')
      const hiddenList = page.slice(page.indexOf('<h3>Hidden pull requests</h3>'))
      expect(hiddenList).toContain(
        '<a href="https://github.com/acme/widgets/pull/2">acme/widgets#2</a>',
      )
      expect(hiddenList).toContain(
        '<form class="inline" method="post" action="/settings/unhide-pull"><input type="hidden" name="repo" value="acme/widgets">' +
          '<input type="hidden" name="pr" value="2"><button type="submit" class="small">Show again</button></form>',
      )
      expect(hiddenList).toContain('acme/widgets#&lt;3&gt;')
      expect(hiddenList).not.toContain('<3>')

      const saved = await form(
        '/settings/review-requests',
        [
          ['skipTitles', ''],
          ['knownRepos', 'acme/widgets'],
          ['knownRepos', 'gone/away'],
          ['knownRepos', 'other/tools'],
          ['knownRepos', 'not a repo'],
          ['repos', 'acme/widgets'],
          ['repos', 'Gone/Away'],
        ],
        aliceCookie,
      )
      expect(saved.status).toBe(303)
      expect(await server.users.settings(aliceId)).toMatchObject({
        skipRepos: ['other/tools'],
        hiddenPulls: ['acme/widgets#2', 'acme/widgets#<3>'],
      })
      expect((await api('/', { cookie: aliceCookie })).body).not.toContain('Other/tools#6')
      expect((await api('/settings', { cookie: aliceCookie })).body).toContain(
        checkbox('other/tools', 'Other/tools', false),
      )

      // A repository skipped since the page was loaded is not on it, and stays skipped when the page is saved.
      await server.users.skipRepo(aliceId, 'later/skipped')
      await form(
        '/settings/review-requests',
        [
          ['skipTitles', ''],
          ['knownRepos', 'other/tools'],
        ],
        aliceCookie,
      )
      expect((await server.users.settings(aliceId)).skipRepos).toEqual([
        'later/skipped',
        'other/tools',
      ])
      await server.users.setSettings(aliceId, { skipRepos: ['other/tools'] })

      const shown = await form(
        '/settings/unhide-pull',
        { repo: 'Acme/widgets', pr: '2' },
        aliceCookie,
      )
      expect(shown.status).toBe(303)
      expect(shown.headers.get('location')).toBe('/settings?saved=review-requests#review-requests')
      expect((await server.users.settings(aliceId)).hiddenPulls).toEqual(['acme/widgets#<3>'])
      expect(
        await form('/settings/unhide-pull', { repo: 'acme/widgets', pr: '' }, aliceCookie),
      ).toMatchObject({ status: 400 })
      expect(
        await form('/settings/unhide-pull', { repo: 'acme/widgets', pr: '2' }, aliceCookie, {
          'Sec-Fetch-Site': 'cross-site',
        }),
      ).toMatchObject({ status: 403 })
    } finally {
      await server.users.setGitHubToken(aliceId, null)
      await server.users.setSettings(aliceId, {
        skipRepos: [],
        hiddenPulls: [],
        gettingStartedDismissed: false,
        reviewPageOpened: false,
      })
    }
  })

  it('creates a pull request session from the button, for the signed-in user only', async () => {
    expect(
      await form('/sessions', { repo: 'acme/widgets', pr: '2' }, aliceCookie, {
        'Sec-Fetch-Site': 'cross-site',
      }),
    ).toMatchObject({ status: 403 })
    const anonymous = await api('/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'repo=acme%2Fwidgets&pr=2',
    })
    expect(anonymous.status).toBe(302)
    expect((await server.service.reviews.listSessions(aliceId)).some(s => s.prNumber === 2)).toBe(
      false,
    )

    const created = await form('/sessions', { repo: 'acme/widgets', pr: '2' }, aliceCookie)
    expect(created.status).toBe(303)
    const id = /^\/s\/([^/]+)\/$/.exec(created.headers.get('location') ?? '')?.[1]
    expect(await server.service.reviews.getSession(aliceId, id!)).toMatchObject({
      kind: 'pr',
      prNumber: 2,
      headSha: pr2Head,
    })
    expect(await server.service.reviews.getSession(bobId, id!)).toBeNull()
    expect((await api(`/s/${id}/`, { cookie: bobCookie })).status).toBe(404)

    const bobs = await form('/sessions', { repo: 'acme/widgets', pr: '2' }, bobCookie)
    expect(bobs.headers.get('location')).not.toBe(created.headers.get('location'))
  })

  it('says why no session was created, with a way back', async () => {
    const missing = await form('/sessions', { repo: 'acme/nothing', pr: '1' }, aliceCookie)
    expect(missing.status).toBe(404)
    expect(missing.body).toContain('acme/nothing is not readable without GitHub access')
    expect(missing.body).toContain('<a href="/">Back to your sessions</a>')
    expect((await form('/sessions', { repo: 'acme/widgets', pr: 'x' }, aliceCookie)).status).toBe(
      400,
    )
  })

  it('shows the state of each row’s session, and asks for another review only when none is under way', async () => {
    const ivan = (await server.users.findOrCreate('ivan@example.com')).id
    const ivanCookie = await login(server.base, 'ivan@example.com')
    const ivansSession = (await server.service.createSession(ivan, { repo: 'acme/widgets', pr: 1 }))
      .session
    github.reviewRequests['ivan-token'] = [
      {
        owner: 'acme',
        repo: 'widgets',
        number: 1,
        title: 'Change line ten',
        author: 'octocat',
        updatedAt: '2026-10-03T09:15:00Z',
      },
    ]
    await server.users.setGitHubToken(ivan, 'ivan-token')
    await server.users.setRoutine(ivan, 'https://api.example/fire', 'sk-routine')

    async function actions(): Promise<string> {
      const page = (await api('/', { cookie: ivanCookie })).body as string
      const row = page.slice(page.indexOf('<td class="row-actions">'))
      return row.slice(0, row.indexOf('</td>'))
    }

    const again = `action="/sessions/${ivansSession.id}/review-request"`

    async function set(started: string | null, finished: string | null): Promise<unknown[]> {
      return server.db.query(
        'UPDATE sessions SET review_started_at = $1, review_finished_at = $2 WHERE id = $3',
        [started, finished, ivansSession.id],
      )
    }

    try {
      const none = await actions()
      expect(none).not.toContain('class="badge')
      expect(none).toContain('title="Asks your agent to review this session again">Review</button>')
      expect(none.indexOf(again)).toBeLessThan(none.indexOf('>Open</a>'))
      expect(none.indexOf('>Open</a>')).toBeLessThan(none.indexOf('<details class="menu">'))

      await set('2026-10-03T10:00:00Z', null)
      const reviewing = await actions()
      expect(reviewing).toContain('<span class="badge badge-progress">Reviewing</span>')
      expect(reviewing).not.toContain(again)

      await set('2026-10-03T10:00:00Z', '2026-10-03T10:05:00Z')
      const done = await actions()
      expect(done).toContain('<span class="badge badge-done">Reviewed</span>')
      expect(done).toContain('>Review again</button>')

      await server.live.queueReview(ivan, ivansSession.id)
      expect(await actions()).toContain('<span class="badge badge-progress">Reviewing</span>')
      await server.db.query(
        "UPDATE live_requests SET created_at = '2026-01-01T00:00:00Z' WHERE session_id = $1",
        [ivansSession.id],
      )
      const stale = await actions()
      expect(stale).toContain('>Not picked up</span>')
      expect(stale).toContain('>Review again</button>')
    } finally {
      await server.users.setRoutine(ivan, null, null)
      await server.users.setGitHubToken(ivan, null)
    }
  })
})

describe('old sessions', () => {
  async function form(
    path: string,
    body: Record<string, string>,
    cookie: string,
    headers: Record<string, string> = {},
  ): Promise<{ status: number; body: any; headers: Headers }> {
    return api(path, {
      method: 'POST',
      cookie,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers },
      body: new URLSearchParams(body).toString(),
    })
  }

  it('saves the number of days from Settings, empty or 0 as off, and refuses anything else', async () => {
    const cookie = await login(server.base, 'wendy@example.com')
    const wendy = (await server.users.findOrCreate('wendy@example.com')).id
    const page = (await api('/settings', { cookie })).body as string
    expect(page).toContain('<h3 id="cleanup">Old sessions</h3>')
    expect(page).toContain(
      'name="cleanupDays" class="days" min="0" max="3650" step="1" inputmode="numeric" value="14"',
    )
    expect(page).toContain('Leave empty or 0 to keep sessions until you delete them.')

    expect(
      (
        await form('/settings/cleanup', { cleanupDays: '30' }, cookie, {
          'Sec-Fetch-Site': 'cross-site',
        })
      ).status,
    ).toBe(403)
    expect((await server.users.settings(wendy)).cleanupDays).toBe(14)

    const saved = await form('/settings/cleanup', { cleanupDays: '30' }, cookie)
    expect(saved.status).toBe(303)
    expect(saved.headers.get('location')).toBe('/settings?saved=cleanup#cleanup')
    expect((await server.users.settings(wendy)).cleanupDays).toBe(30)
    const notice = '<p class="notice" role="status" id="settings-notice">Saved.</p>'
    expect((await api('/settings?saved=cleanup', { cookie })).body).toMatch(
      new RegExp(`<h3 id="cleanup">Old sessions</h3>\\s*${notice}`),
    )

    for (const off of ['', '0']) {
      await server.users.setSettings(wendy, { cleanupDays: 30 })
      expect((await form('/settings/cleanup', { cleanupDays: off }, cookie)).status).toBe(303)
      expect({ off, days: (await server.users.settings(wendy)).cleanupDays }).toEqual({
        off,
        days: null,
      })
    }
    expect((await api('/settings', { cookie })).body).toContain('inputmode="numeric" value=""')

    const refused = await form('/settings/cleanup', { cleanupDays: '1.5' }, cookie)
    expect(refused.status).toBe(400)
    expect(refused.body).toMatch(
      /<h3 id="cleanup">Old sessions<\/h3>\s*<p class="error" role="status" id="settings-notice">The number of days must be a whole number from 1 to 3650/,
    )
    expect(refused.body).toContain('inputmode="numeric" value="1.5"')
    expect((await server.users.settings(wendy)).cleanupDays).toBeNull()
  })

  it('deletes a session from the waste basket on its row, asking first, for its owner only', async () => {
    const cookie = await login(server.base, 'xavier@example.com')
    const xavier = (await server.users.findOrCreate('xavier@example.com')).id
    const { session: doomed } = await server.service.reviews.findOrCreateSession({
      userId: xavier,
      owner: 'acme',
      repo: 'widgets',
      kind: 'shas',
      prNumber: null,
      prMeta: null,
      baseSha: 'c'.repeat(40),
      headSha: 'd'.repeat(40),
    })
    await server.service.reviews.createThread({
      userId: xavier,
      sessionId: doomed.id,
      filePath: 'a.ts',
      side: 'new',
      startLine: 1,
      endLine: 1,
      body: 'Finding',
      author: { name: 'Agent', type: 'agent' },
    })
    const sessions = (await api('/', { cookie })).body as string
    expect(sessions).toContain('<summary aria-label="Delete session" title="Delete session"><svg')
    expect(sessions).toContain(
      `<form method="post" action="/sessions/${doomed.id}/delete"><input type="hidden" name="confirm" value="1"><button type="submit" class="btn btn-danger">Delete</button></form>`,
    )
    expect(sessions).toMatch(/updated <time [^>]*data-relative>just now<\/time>/)

    const path = `/sessions/${doomed.id}/delete`
    expect(
      (await form(path, { confirm: '1' }, cookie, { 'Sec-Fetch-Site': 'cross-site' })).status,
    ).toBe(403)
    expect((await form(path, { confirm: '1' }, aliceCookie)).status).toBe(404)
    expect(
      (await form(`/sessions/${doomed.id.slice(0, 8)}/delete`, { confirm: '1' }, cookie)).status,
    ).toBe(404)
    const asked = await form(path, {}, cookie)
    expect(asked.status).toBe(200)
    expect(asked.body).toContain(
      'Delete this session? Its review, comments and walkthrough are deleted. This cannot be undone.',
    )
    expect(asked.body).toContain(`<form method="post" action="${path}"`)
    expect(asked.body).toContain('<a class="btn btn-secondary" href="/">Cancel</a>')
    expect(await server.service.reviews.getSession(xavier, doomed.id)).not.toBeNull()

    const deleted = await form(path, { confirm: '1' }, cookie)
    expect(deleted.status).toBe(303)
    expect(deleted.headers.get('location')).toBe('/?deleted=1')
    expect(await server.service.reviews.getSession(xavier, doomed.id)).toBeNull()
    expect(
      await server.db.query('SELECT 1 FROM threads WHERE session_id = $1', [doomed.id]),
    ).toEqual([])
    expect((await api('/?deleted=1', { cookie })).body).toContain(
      '<h1>Sessions</h1><p class="notice" role="status">Session deleted.</p>',
    )
    expect((await api('/', { cookie })).body).not.toContain('Session deleted.')
    expect((await form(path, { confirm: '1' }, cookie)).status).toBe(404)
  })
})

describe('the getting-started guide', () => {
  async function post(
    path: string,
    cookie: string,
    headers: Record<string, string> = {},
  ): Promise<{ status: number; body: any; headers: Headers }> {
    return api(path, { method: 'POST', cookie, headers })
  }

  /** The titles of the steps marked done. */
  function doneSteps(page: string): string[] {
    return [
      ...page.matchAll(/data-state="done">\s*<summary>.*?<span class="step-title">([^<]+)/g),
    ].map(match => match[1])
  }

  /** A session of the user's on pull request 2, which no agent has reviewed yet. */
  async function emptySession(userId: string): Promise<ReviewSessionRecord> {
    return (await server.service.createSession(userId, { repo: 'acme/widgets', pr: 2 })).session
  }

  async function startReview(sessionId: string): Promise<void> {
    await server.db.query('UPDATE sessions SET review_started_at = $1 WHERE id = $2', [
      '2026-10-03T10:00:00Z',
      sessionId,
    ])
  }

  it('is shown to a new user, with no step done', async () => {
    const cookie = await login(server.base, 'jane@example.com')
    const page = (await api('/', { cookie })).body as string
    expect(page).toContain('<h2 id="getting-started">Getting started</h2>')
    expect(page).toContain('<button type="submit" class="dismiss" aria-label="Dismiss"')
    expect(page).toContain('<a href="/settings#connect-agent">Connect an agent</a>')
    expect(page).toContain('<a href="/settings#call-agent">Call an agent</a>')
    expect(page).toContain(
      'Let diffity start Claude for you</span> <span class="badge">Optional</span></summary>',
    )
    expect(page).toContain('<q>Review &lt;pull request URL&gt; with diffity</q>')
    expect(page).toContain('<strong>That is all you need to use diffity.</strong>')
    expect(page).toContain('<span class="step-title">Add a GitHub token</span>')
    expect(page).toContain(
      `<pre class="wrap" id="guide-command">claude mcp add --transport http diffity ${server.base}/mcp</pre><button type="button" data-copy="guide-command">Copy</button>`,
    )
    expect(page).toContain('<script src="/copy.js"></script>')
    expect(page).toContain('<kbd>k</kbd> keeps a finding')
    expect(page).toContain(
      'Your sessions show here once you follow the getting-started steps above.',
    )
    expect(doneSteps(page)).toEqual([])
    expect(page).not.toContain('(done)')
    const settings = (await api('/settings', { cookie })).body as string
    expect(settings).toContain('<h2 id="connect-agent">Connect an agent</h2>')
    expect(settings).toContain(
      '<h2 id="call-agent">Call an agent <span class="badge">Optional</span></h2>',
    )
    expect(settings).not.toContain('/getting-started/show')
  })

  it('marks each step done as diffity can tell, and uses a waiting pull request as the example', async () => {
    const kate = (await server.users.findOrCreate('kate@example.com')).id
    const cookie = await login(server.base, 'kate@example.com')

    async function page(): Promise<string> {
      return (await api('/', { cookie })).body as string
    }

    github.reviewRequests['kate-token'] = [
      {
        owner: 'acme',
        repo: 'widgets',
        number: 2,
        title: 'Rename a file',
        author: 'carol',
        updatedAt: '2026-10-02T09:00:00Z',
      },
    ]
    try {
      await server.users.setGitHubToken(kate, 'kate-token')
      const connected = await page()
      expect(doneSteps(connected)).toEqual(['Add a GitHub token'])
      expect(connected).toContain('Add a GitHub token<span class="sr-only"> (done)</span>')
      expect(connected).toContain(
        '<q>Review https://github.com/acme/widgets/pull/2 with diffity</q>',
      )

      await server.users.setRoutine(kate, 'https://api.example/fire', 'sk-routine')
      expect(doneSteps(await page())).toEqual([
        'Add a GitHub token',
        'Let diffity start Claude for you',
      ])

      const created = await emptySession(kate)
      expect(doneSteps(await page())).toEqual([
        'Add a GitHub token',
        'Let diffity start Claude for you',
      ])

      await server.db.query(
        'UPDATE sessions SET review_started_at = $1, review_finished_at = $2 WHERE id = $3',
        ['2026-10-03T10:00:00Z', '2026-10-03T10:05:00Z', created.id],
      )
      expect(doneSteps(await page())).toEqual([
        'Add a GitHub token',
        'Connect your agent',
        'Let diffity start Claude for you',
      ])

      expect((await api(`/s/${created.id}/api/info`, { cookie })).status).toBe(200)
      expect(doneSteps(await page())).toEqual([
        'Add a GitHub token',
        'Connect your agent',
        'Let diffity start Claude for you',
        'Read a review',
      ])
    } finally {
      await server.users.setRoutine(kate, null, null)
      await server.users.setGitHubToken(kate, null)
    }
  })

  it('should fold the guide into one line once every required step is done, with a way to show it again', async () => {
    const lara = (await server.users.findOrCreate('lara@example.com')).id
    const cookie = await login(server.base, 'lara@example.com')
    await server.db.query('UPDATE users SET live_polled_at = $1 WHERE id = $2', [Date.now(), lara])
    await server.users.setSettings(lara, { reviewPageOpened: true })
    expect((await api('/', { cookie })).body).not.toContain('<details class="set-up"')

    github.reviewRequests['lara-token'] = []
    await server.users.setGitHubToken(lara, 'lara-token')
    try {
      const page = (await api('/', { cookie })).body as string
      expect(page).toContain(
        '<details class="set-up" data-section="getting-started"><summary>You are set up. Show the guide</summary><section class="getting-started"',
      )
    } finally {
      await server.users.setGitHubToken(lara, null)
    }
  })

  it('should not tick Read a review when another user opens a shared session', async () => {
    const cookie = await login(server.base, 'nora@example.com')
    const nora = (await server.users.findOrCreate('nora@example.com')).id
    const vera = (await server.users.findOrCreate('vera@example.com')).id
    const shared = await emptySession(vera)
    await startReview(shared.id)
    await server.users.setGitHubToken(nora, 'nora-token')
    expect((await api(`/s/${shared.id}/api/info`, { cookie })).body.access).toBe('guest')
    expect((await server.users.settings(nora)).reviewPageOpened).toBe(false)
  })

  it('should tick Read a review once an agent has started the review of the session opened, not for an empty one', async () => {
    const cookie = await login(server.base, 'walt@example.com')
    const walt = (await server.users.findOrCreate('walt@example.com')).id
    const opened = await emptySession(walt)
    const info = `/s/${opened.id}/api/info`
    expect((await api(info, { cookie })).status).toBe(200)
    expect(doneSteps((await api('/', { cookie })).body)).not.toContain('Read a review')

    // The page asks again while it is open, so a review that arrives then counts without a reload.
    await startReview(opened.id)
    await api(info, { cookie })
    expect(doneSteps((await api('/', { cookie })).body)).toContain('Read a review')
  })

  it('should count a connected agent as connected until it is revoked, when it never used diffity', async () => {
    const cookie = await login(server.base, 'yara@example.com')
    const yara = (await server.users.findOrCreate('yara@example.com')).id
    const agent = await connectAgent(server.base, cookie)
    expect(doneSteps((await api('/', { cookie })).body)).toEqual(['Connect your agent'])
    await server.oauth.disconnectClient(yara, agent.clientId)
    expect(doneSteps((await api('/', { cookie })).body)).toEqual([])
  })

  it('should keep Connect your agent done after the first MCP call, with the agent revoked and no session', async () => {
    const cookie = await login(server.base, 'zoe@example.com')
    const zoe = (await server.users.findOrCreate('zoe@example.com')).id
    const agent = await connectAgent(server.base, cookie)
    const called = await fetch(`${server.base}/mcp`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${agent.accessToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    })
    expect(called.status).toBe(200)
    await server.oauth.disconnectClient(zoe, agent.clientId)
    expect(doneSteps((await api('/', { cookie })).body)).toEqual(['Connect your agent'])
  })

  it('should keep Connect your agent done after the user deletes the only session an agent reviewed', async () => {
    const cookie = await login(server.base, 'abel@example.com')
    const abel = (await server.users.findOrCreate('abel@example.com')).id
    const reviewed = await emptySession(abel)
    await startReview(reviewed.id)
    expect(doneSteps((await api('/', { cookie })).body)).toEqual(['Connect your agent'])
    await server.service.reviews.deleteSession(abel, reviewed.id)
    expect(doneSteps((await api('/', { cookie })).body)).toEqual(['Connect your agent'])
  })

  it('counts an agent that polled the queue as connected', async () => {
    const leo = (await server.users.findOrCreate('leo@example.com')).id
    const cookie = await login(server.base, 'leo@example.com')
    await server.db.query('UPDATE users SET live_polled_at = $1 WHERE id = $2', [
      Date.now() - 86_400_000,
      leo,
    ])
    expect(doneSteps((await api('/', { cookie })).body)).toEqual(['Connect your agent'])
    expect((await server.users.settings(leo)).agentUsed).toBe(true)
  })

  it('is dismissed and shown again, per user and only from this site', async () => {
    const mia = (await server.users.findOrCreate('mia@example.com')).id
    const cookie = await login(server.base, 'mia@example.com')
    expect(
      (await post('/getting-started/dismiss', cookie, { 'Sec-Fetch-Site': 'cross-site' })).status,
    ).toBe(403)
    expect((await server.users.settings(mia)).gettingStartedDismissed).toBe(false)

    const dismissed = await post('/getting-started/dismiss', cookie)
    expect(dismissed.status).toBe(303)
    expect(dismissed.headers.get('location')).toBe('/')
    expect((await server.users.settings(mia)).gettingStartedDismissed).toBe(true)
    const page = (await api('/', { cookie })).body as string
    expect(page).not.toContain('Getting started')
    expect(page).toContain(
      'Ask your agent to review a pull request with diffity; <a href="/settings#connect-agent">Settings</a> shows how to connect it.',
    )
    expect((await api('/sessions/body', { cookie })).body).not.toContain('Getting started')
    expect((await api('/', { cookie: aliceCookie })).body).toContain('Getting started')
    const settings = (await api('/settings', { cookie })).body as string
    expect(settings).toContain(
      '<form method="post" action="/getting-started/show"><button type="submit">Show the getting-started guide on the Sessions page</button></form>',
    )

    expect(
      (await post('/getting-started/show', cookie, { 'Sec-Fetch-Site': 'cross-site' })).status,
    ).toBe(403)
    expect((await server.users.settings(mia)).gettingStartedDismissed).toBe(true)
    const shown = await post('/getting-started/show', cookie)
    expect(shown.status).toBe(303)
    expect(shown.headers.get('location')).toBe('/')
    expect((await api('/', { cookie })).body).toContain(
      '<h2 id="getting-started">Getting started</h2>',
    )
    expect((await post('/getting-started/dismiss', '')).status).toBe(302)
  })
})

describe('the changelog', () => {
  function pill(count: number): string {
    return `<a href="/changelog" id="changelog-link">Changelog<span class="pill" aria-label="${count} new" title="${count} new">${count}</span></a>`
  }

  const noPill = '<a href="/changelog" id="changelog-link">Changelog</a>'

  /** The titles of the entries marked new. */
  function newEntries(page: string): string[] {
    return [
      ...page.matchAll(
        /<li class="new"><div class="entry-title">(.*?)<span class="badge badge-new">New<\/span>/g,
      ),
    ].map(match => match[1])
  }

  /** Makes the user's first sign-in older than every entry of the fixture. */
  async function joinedLongAgo(userId: string): Promise<void> {
    await server.db.query('UPDATE users SET created_at = $1 WHERE id = $2', [
      '2020-01-01T00:00:00.000Z',
      userId,
    ])
  }

  it('has a tab after Settings on every page, counting an earlier user’s entries of the last two weeks only', async () => {
    const nina = (await server.users.findOrCreate('nina@example.com')).id
    await joinedLongAgo(nina)
    const cookie = await login(server.base, 'nina@example.com')
    expect((await server.users.settings(nina)).changelogSeenId).toBeNull()

    const sessions = await api('/', { cookie })
    expect(sessions.body).toContain(
      `<nav aria-label="Pages"><a href="/">Sessions</a><a href="/settings">Settings</a>${pill(2)}</nav>`,
    )
    expect((await server.users.settings(nina)).changelogSeenId).toBe(2)
    expect((await api('/settings', { cookie })).body).toContain(pill(2))
    expect((await api(`/s/${'0'.repeat(32)}/`, { cookie })).body).toContain(pill(2))

    const body = await api('/sessions/body', { cookie })
    expect(body.headers.get('x-changelog-unread')).toBe('2')
    expect(body.headers.get('x-version')).toBe(VERSION)
    expect(body.body).not.toContain('changelog-link')
  })

  it('should count no entry as new for a user who joined after the newest one', async () => {
    const cookie = await login(server.base, 'nils@example.com')
    expect((await api('/', { cookie })).body).toContain(noPill)
    expect(newEntries((await api('/changelog', { cookie })).body)).toEqual([])
  })

  it('highlights what is new, then counts it as seen, and never lowers what is stored', async () => {
    const omar = (await server.users.findOrCreate('omar@example.com')).id
    await joinedLongAgo(omar)
    const cookie = await login(server.base, 'omar@example.com')

    const first = await api('/changelog', { cookie })
    expect(first.status).toBe(200)
    const page = first.body as string
    expect(newEntries(page)).toEqual(['Faster &lt;b&gt;pages&lt;/b&gt; &amp; more', 'Third'])
    expect(page).toContain('<p class="entry-text">Pages load &quot;faster&quot;.</p>')
    expect(page).toContain('<li><div class="entry-title">Second</div>')
    expect(page).toContain(`<h2><time datetime="${daysAgo(30)}">`)
    expect(page).toContain('2 new since you last looked.')
    expect(page).toContain(noPill)
    expect(page.indexOf('Faster')).toBeLessThan(page.indexOf('Third'))
    expect(page.indexOf('Third')).toBeLessThan(page.indexOf('Second'))
    expect((await server.users.settings(omar)).changelogSeenId).toBe(4)

    expect((await api('/', { cookie })).body).toContain(noPill)
    expect((await api('/sessions/body', { cookie })).headers.get('x-changelog-unread')).toBe('0')
    const again = (await api('/changelog', { cookie })).body as string
    expect(newEntries(again)).toEqual([])
    expect(again).not.toContain('since you last looked')

    await server.users.markChangelogSeen(omar, 1)
    expect(await server.users.changelogSeen(omar, 0)).toBe(4)
    expect((await server.users.settings(omar)).changelogSeenId).toBe(4)
  })

  it('counts from what a returning user saw, not from the first-visit rule', async () => {
    const cookie = await login(server.base, 'pia@example.com')
    const pia = (await server.users.findOrCreate('pia@example.com')).id
    await server.users.setSettings(pia, { changelogSeenId: 1 })
    expect((await api('/', { cookie })).body).toContain(pill(3))
    expect(newEntries((await api('/changelog', { cookie })).body)).toEqual([
      'Faster &lt;b&gt;pages&lt;/b&gt; &amp; more',
      'Third',
      'Second',
    ])
  })

  it('asks a visitor to sign in first', async () => {
    const res = await api('/changelog')
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe('/login?next=%2Fchangelog')
  })

  it('serves the version to anyone, uncached, and the pages that check it', async () => {
    const version = await api('/version')
    expect(version).toMatchObject({ status: 200, body: { version: VERSION } })
    expect(version.headers.get('cache-control')).toBe('no-store')
    expect(version.headers.get('x-version')).toBe(VERSION)

    const script = await api('/version.js')
    expect(script.headers.get('content-type')).toContain('javascript')
    expect(script.body).toContain("fetch('/version'")
    expect(script.body).toContain("'diffity.reloaded-for-version'")
    expect(script.body).toContain('details.menu[open]')
    expect(script.body).toContain('window.diffityVersionSeen = seen')

    const cookie = await login(server.base, 'quinn@example.com')
    const changelog = await api('/changelog', { cookie })
    expect(changelog.body).toContain(`<meta name="diffity-version" content="${VERSION}">`)
    expect(changelog.body).toContain('<script src="/version.js"></script>')
    const csp = changelog.headers.get('content-security-policy')
    expect(csp).toContain("script-src 'self'")
    expect(csp).toContain("connect-src 'self'")
    expect((await api('/settings', { cookie })).body).toContain(
      '<script src="/version.js"></script>',
    )
    expect((await api('/', { cookie })).body).toContain(
      '<script src="/version.js" data-poll="off"></script>',
    )

    const sessionsScript = (await api('/sessions.js')).body as string
    expect(sessionsScript).toContain("showUnread(res.headers.get('X-Changelog-Unread'))")
    expect(sessionsScript).toContain("window.diffityVersionSeen(res.headers.get('X-Version'))")
  })
})

describe('the review page', () => {
  it('serves the UI with its base injected, to its owner only', async () => {
    const page = await api(`/s/${session.id}/diff?ref=work`, { cookie: aliceCookie })
    expect(page.status).toBe(200)
    expect(page.body).toContain(
      `<head><script>window.__DIFFITY_BASE__="/s/${session.id}";window.__DIFFITY_VERSION__="${VERSION}"</script>`,
    )
    expect(page.headers.get('content-security-policy')).toContain("connect-src 'self'")
    expect((await api(`/s/${session.id}`, { cookie: aliceCookie })).status).toBe(200)

    expect((await api(`/s/${session.id}/`, { cookie: bobCookie })).status).toBe(404)
    expect((await api(`/s/${session.id.slice(0, 8)}/`, { cookie: aliceCookie })).status).toBe(404)
    const anonymous = await api(`/s/${session.id}/`)
    expect(anonymous.status).toBe(302)
    expect(anonymous.headers.get('location')).toBe(
      `/login?next=${encodeURIComponent(`/s/${session.id}/`)}`,
    )
  })

  it('serves the build’s assets to anyone', async () => {
    expect((await api('/assets/app.js')).status).toBe(200)
    expect((await api('/favicon.svg')).status).toBe(200)
  })
})

describe('a server set up without a sign-in method or a built UI', () => {
  it('should say on the sign-in page that no sign-in method is configured, and refuse a posted login', async () => {
    await withServer({ devLogin: false }, async other => {
      const page = await fetch(`${other.base}/login`)
      expect(page.status).toBe(200)
      expect(await page.text()).toContain('No sign-in method is configured on this server.')

      const posted = await fetch(`${other.base}/login`, {
        method: 'POST',
        redirect: 'manual',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Sec-Fetch-Site': 'same-origin',
        },
        body: new URLSearchParams({ email: 'alice@example.com', next: '/' }).toString(),
      })
      expect(posted.status).toBe(404)
      expect(posted.headers.get('set-cookie')).toBeNull()
    })
  })

  it('should answer a review page with 503 and how to build the UI', async () => {
    await withServer({}, async other => {
      const cookie = await login(other.base, 'alice@example.com')
      const userId = (await other.users.findOrCreate('alice@example.com')).id
      const { session: built } = await other.service.createSession(userId, {
        repo: 'acme/widgets',
        base: fixture.base,
        head: fixture.head2,
      })

      const page = await fetch(`${other.base}/s/${built.id}/diff`, { headers: { cookie } })
      expect(page.status).toBe(503)
      expect(await page.text()).toContain(
        '<h1>The review UI is not built</h1><p>Run <code>pnpm build</code> at the repository root.</p>',
      )
    })
  })
})

describe('the UI API', () => {
  function base(): string {
    return `/s/${session.id}/api`
  }

  it('needs a signed-in owner', async () => {
    expect((await api(`${base()}/info`)).status).toBe(401)
    expect((await api(`${base()}/info`, { cookie: bobCookie })).status).toBe(404)
    expect(
      (await api(`${base()}/threads?session=${session.id}`, { cookie: bobCookie })).status,
    ).toBe(404)
    expect((await api(`${base()}/diff`, { cookie: bobCookie })).status).toBe(404)
  })

  it('keeps each user’s preferences, changing only the ones sent and refusing invalid values', async () => {
    async function prefs(
      cookie?: string,
      sid = session.id,
    ): Promise<{ status: number; body: any; headers: Headers }> {
      return api(`/s/${sid}/api/preferences`, { cookie })
    }

    async function update(
      json: unknown,
      cookie = aliceCookie,
    ): Promise<{ status: number; body: any; headers: Headers }> {
      return api(`${base()}/preferences`, { method: 'PATCH', cookie, json })
    }

    expect((await prefs()).status).toBe(401)
    expect((await prefs(aliceCookie)).body).toEqual({})

    const saved = await update({
      theme: 'dark',
      flowSectionOrder: ['interface', 'finding', 'decision'],
      color: 'red',
    })
    expect(saved.status).toBe(200)
    expect(saved.body).toEqual({
      theme: 'dark',
      flowSectionOrder: ['interface', 'finding', 'decision'],
    })
    expect((await update({ wrapLines: false })).body).toEqual({
      theme: 'dark',
      wrapLines: false,
      flowSectionOrder: ['interface', 'finding', 'decision'],
    })

    for (const invalid of [
      { theme: 'blue' },
      { wrapLines: 'no' },
      { linkInReview: 'yes' },
      { flowSectionOrder: ['finding', 'finding', 'decision'] },
      { flowSectionOrder: ['finding'] },
      [1],
    ]) {
      expect((await update(invalid)).status).toBe(400)
    }
    expect((await update({ hideWhitespace: true, theme: 'blue' })).status).toBe(400)
    expect((await prefs(aliceCookie)).body).toEqual({
      theme: 'dark',
      wrapLines: false,
      flowSectionOrder: ['interface', 'finding', 'decision'],
    })

    // Offered values fill only the preferences that have none.
    const offered = await api(`${base()}/preferences?missing=1`, {
      method: 'PATCH',
      cookie: aliceCookie,
      json: { theme: 'light', hideWhitespace: true },
    })
    expect(offered.body).toEqual({
      theme: 'dark',
      wrapLines: false,
      hideWhitespace: true,
      flowSectionOrder: ['interface', 'finding', 'decision'],
    })
    expect((await update({ hideWhitespace: false })).status).toBe(200)
    expect((await update({ linkInReview: true })).body).toMatchObject({ linkInReview: true })
    expect((await prefs(aliceCookie)).body).toMatchObject({ theme: 'dark', linkInReview: true })

    // The same user's preferences through another path, and none of them for somebody else.
    expect((await api(`/s/${bobSession.id}/api/preferences`, { cookie: bobCookie })).body).toEqual(
      {},
    )
    expect((await update({ theme: 'light' }, bobCookie)).status).toBe(200)
    expect((await prefs(aliceCookie)).body).toMatchObject({ theme: 'dark' })
    expect((await prefs(bobCookie, bobSession.id)).body).toEqual({ theme: 'light' })

    // Saving the review-request filters keeps the preferences in the same column.
    await server.users.setSettings(aliceId, { skipTitles: ['Bump'], includeDrafts: true })
    expect(await server.users.preferences(aliceId)).toMatchObject({ theme: 'dark' })
    await server.users.setSettings(aliceId, { skipTitles: [], includeDrafts: false })
  })

  it('describes the session', async () => {
    const info = (await api(`${base()}/info`, { cookie: aliceCookie })).body as RepoInfoResponse
    expect(info).toMatchObject({
      name: 'acme/widgets',
      sessionId: session.id,
      github: null,
    })
    const groups = [
      {
        title: 'Widget',
        files: ['src.ts'],
        note: 'Line ten changes.',
        example: { file: 'src.ts', line: 10, endLine: 10 },
      },
    ]
    await server.service.reviews.setFileGroups(session.userId, session.id, groups)
    expect(
      ((await api(`${base()}/info`, { cookie: aliceCookie })).body as RepoInfoResponse).fileGroups,
    ).toEqual(groups)
    const pr = (await api(`/s/${prSession.id}/api/info`, { cookie: aliceCookie }))
      .body as RepoInfoResponse
    expect(pr).toMatchObject({
      github: { owner: 'acme', repo: 'widgets' },
      branch: 'feature',
      description: '#1 Change line ten',
    })
  })

  it('answers the diff, and what hiding whitespace suppressed', async () => {
    const diff = await api(`${base()}/diff?ref=work`, { cookie: aliceCookie })
    expect(diff.body.files.map((f: { newPath: string }) => f.newPath).sort()).toEqual([
      'added.ts',
      'new-name.ts',
      'src.ts',
    ])
    expect(diff.body.suppressed).toBeNull()
    expect(
      (await api(`${base()}/diff?whitespace=hide`, { cookie: aliceCookie })).body.suppressed,
    ).toEqual({ files: 0, lines: 0 })
  })

  it('answers file content at the base', async () => {
    const old = await api(`${base()}/file/src.ts?ref=work`, { cookie: aliceCookie })
    expect(old.body.content[9]).toBe('line 10 of the widget')
    expect(old.body.content).toHaveLength(30)
    expect((await api(`${base()}/file/added.ts`, { cookie: aliceCookie })).status).toBe(404)
    expect(
      (await api(`${base()}/file/..%2F..%2Fetc%2Fpasswd`, { cookie: aliceCookie })).status,
    ).toBe(404)
  })

  it('keeps comments as the UI expects them, authored by the signed-in user', async () => {
    const created = await api(`${base()}/threads`, {
      method: 'POST',
      cookie: aliceCookie,
      json: {
        sessionId: session.id,
        filePath: 'src.ts',
        side: 'new',
        startLine: 13,
        endLine: 13,
        body: 'Looks odd',
        author: { name: 'Mallory', type: 'agent' },
        anchorContent: 'line 10 changed by the feature',
      },
    })
    expect(created.status).toBe(200)
    const thread = created.body as CommentThread
    expect(thread.comments[0].author).toEqual({ name: 'alice', type: 'user' })

    const reply = await api(`${base()}/threads/${thread.id}/reply`, {
      method: 'POST',
      cookie: aliceCookie,
      json: { body: 'More', author: { name: 'x', type: 'user' }, kind: 'aside' },
    })
    expect(reply.body).toMatchObject({
      body: 'More',
      kind: 'aside',
      author: { name: 'alice', type: 'user' },
    })

    expect(
      (
        await api(`${base()}/threads/${thread.id}/status`, {
          method: 'PATCH',
          cookie: aliceCookie,
          json: { status: 'resolved', summary: 'Done' },
        })
      ).status,
    ).toBe(200)
    expect(
      (
        await api(`${base()}/threads?session=${session.id}&status=resolved`, {
          cookie: aliceCookie,
        })
      ).body,
    ).toHaveLength(1)
    expect((await api(`${base()}/threads?status=bogus`, { cookie: aliceCookie })).status).toBe(400)

    const commentId = thread.comments[0].id
    expect(
      (
        await api(`${base()}/comments/${commentId}`, {
          method: 'PATCH',
          cookie: aliceCookie,
          json: { body: 'Edited' },
        })
      ).status,
    ).toBe(200)
    const listed = (await api(`${base()}/threads?session=${session.id}`, { cookie: aliceCookie }))
      .body as CommentThread[]
    expect(listed[0].comments.map(c => c.body)).toEqual(['Edited', 'More', 'Done'])
    expect(listed[0].comments[2].author).toEqual({ name: 'System', type: 'user' })

    expect(
      (await api(`${base()}/comments/${commentId}`, { method: 'DELETE', cookie: aliceCookie }))
        .status,
    ).toBe(200)
    expect(
      (await api(`${base()}/threads/${thread.id}`, { method: 'DELETE', cookie: aliceCookie }))
        .status,
    ).toBe(200)
    expect(
      (await api(`${base()}/threads?session=${session.id}`, { cookie: aliceCookie })).body,
    ).toEqual([])
  })

  it('refuses a body that names another session, a malformed one, and invalid JSON', async () => {
    const wrong = await api(`${base()}/threads`, {
      method: 'POST',
      cookie: aliceCookie,
      json: {
        sessionId: prSession.id,
        filePath: 'a',
        side: 'new',
        startLine: 1,
        endLine: 1,
        body: 'x',
        author: { name: 'a', type: 'user' },
      },
    })
    expect(wrong.status).toBe(400)
    expect(
      (await api(`${base()}/threads?session=${prSession.id}`, { cookie: aliceCookie })).status,
    ).toBe(400)
    const malformed = await api(`${base()}/threads`, {
      method: 'POST',
      cookie: aliceCookie,
      json: { sessionId: session.id },
    })
    expect(malformed.status).toBe(400)
    expect(malformed.body.error).toContain('filePath')
    const invalid = await api(`${base()}/threads`, {
      method: 'POST',
      cookie: aliceCookie,
      headers: { 'Content-Type': 'application/json' },
      body: '{nope',
    })
    expect(invalid.status).toBe(400)
    expect(invalid.body.error).toBe('Request body must be valid JSON')
  })

  it('deletes every thread of the session and nothing else', async () => {
    async function create(sid: string): Promise<{ status: number; body: any; headers: Headers }> {
      return api(`/s/${sid}/api/threads`, {
        method: 'POST',
        cookie: aliceCookie,
        json: {
          sessionId: sid,
          filePath: 'src.ts',
          side: 'new',
          startLine: 1,
          endLine: 1,
          body: 'x',
          author: { name: 'a', type: 'user' },
        },
      })
    }

    await create(session.id)
    await create(prSession.id)
    expect(
      (
        await api(`${base()}/threads`, {
          method: 'DELETE',
          cookie: aliceCookie,
          json: { sessionId: session.id },
        })
      ).status,
    ).toBe(200)
    expect(
      (await api(`${base()}/threads?session=${session.id}`, { cookie: aliceCookie })).body,
    ).toEqual([])
    expect(
      (await api(`/s/${prSession.id}/api/threads?session=${prSession.id}`, { cookie: aliceCookie }))
        .body,
    ).toHaveLength(1)
  })

  it('keeps a thread, comment or tour of one session out of another’s URL', async () => {
    const thread = await server.service.reviews.createThread({
      userId: aliceId,
      sessionId: prSession.id,
      filePath: 'src.ts',
      side: 'new',
      startLine: 1,
      endLine: 1,
      body: 'In the PR session',
      author: { name: 'a', type: 'agent' },
    })
    await server.service.reviews.createTour(aliceId, prSession.id, 'Order', '')
    expect(
      (
        await api(`${base()}/threads/${thread.id}/reply`, {
          method: 'POST',
          cookie: aliceCookie,
          json: { body: 'x', author: { name: 'a', type: 'user' } },
        })
      ).status,
    ).toBe(404)
    expect(
      (
        await api(`${base()}/threads/${thread.id}/status`, {
          method: 'PATCH',
          cookie: aliceCookie,
          json: { status: 'dismissed' },
        })
      ).status,
    ).toBe(404)
    expect(
      (await api(`${base()}/threads/${thread.id}`, { method: 'DELETE', cookie: aliceCookie }))
        .status,
    ).toBe(404)
    expect(
      (
        await api(`${base()}/comments/${thread.comments[0].id}`, {
          method: 'PATCH',
          cookie: aliceCookie,
          json: { body: 'x' },
        })
      ).status,
    ).toBe(404)
    expect(
      (
        await api(`${base()}/comments/${thread.comments[0].id}`, {
          method: 'DELETE',
          cookie: aliceCookie,
        })
      ).status,
    ).toBe(404)
    expect(
      (await api(`${base()}/tours?session=${session.id}`, { cookie: aliceCookie })).body,
    ).toEqual([])
    // And bob, through his own session, reaches none of it either.
    const bobBase = `/s/${bobSession.id}/api`
    expect(
      (await api(`${bobBase}/threads/${thread.id}`, { method: 'DELETE', cookie: bobCookie }))
        .status,
    ).toBe(404)
    expect(
      (await api(`${bobBase}/tours?session=${bobSession.id}`, { cookie: bobCookie })).body,
    ).toEqual([])
    expect((await server.service.reviews.getThread(aliceId, thread.id))?.status).toBe('open')
  })

  it('lists tours with their steps', async () => {
    const tour = await server.service.reviews.createTour(
      aliceId,
      session.id,
      'Reading order',
      'why',
    )
    await server.service.reviews.addTourStep(aliceId, tour.id, {
      filePath: 'src.ts',
      startLine: 10,
      endLine: 10,
      body: 'b',
      annotation: 'a',
    })
    const listed = (await api(`${base()}/tours?session=${session.id}`, { cookie: aliceCookie }))
      .body as Tour[]
    expect(listed.map(t => t.topic)).toEqual(['Reading order'])
    expect(listed[0].steps).toHaveLength(1)
  })

  it('answers the GitHub details of a pull request session only', async () => {
    expect((await api(`${base()}/github/details`, { cookie: aliceCookie })).body).toBeNull()
    expect(
      (await api(`/s/${prSession.id}/api/github/details`, { cookie: aliceCookie })).body,
    ).toMatchObject({
      prNumber: 1,
      prTitle: 'Change line ten',
      headSha: fixture.head1,
    })
    expect(
      (
        await api(`${base()}/github/create-review`, {
          method: 'POST',
          cookie: aliceCookie,
          json: { event: 'COMMENT', body: 'x' },
        })
      ).status,
    ).toBe(400)
  })

  it('refuses a write from another site', async () => {
    async function forged(
      headers: Record<string, string>,
    ): Promise<{ status: number; body: any; headers: Headers }> {
      return api(`${base()}/threads`, {
        method: 'POST',
        cookie: aliceCookie,
        headers,
        json: {
          sessionId: session.id,
          filePath: 'src.ts',
          side: 'new',
          startLine: 1,
          endLine: 1,
          body: 'x',
          author: { name: 'a', type: 'user' },
        },
      })
    }

    expect((await forged({ 'Sec-Fetch-Site': 'cross-site' })).status).toBe(403)
    expect(
      (await forged({ 'Sec-Fetch-Site': 'same-origin', Origin: 'https://evil.example' })).status,
    ).toBe(403)
    expect((await forged({ 'Sec-Fetch-Site': 'same-origin', Origin: server.base })).status).toBe(
      200,
    )
  })

  it('answers anything else with a JSON 404', async () => {
    expect(await api('/nope')).toMatchObject({ status: 404, body: { error: 'Not found' } })
  })

  it('answers a browser at an unknown address with a page that leads to the sessions', async () => {
    const html = { Accept: 'text/html,application/xhtml+xml,*/*;q=0.8' }
    const page = await api('/nonsense', { cookie: aliceCookie, headers: html })
    expect(page.status).toBe(404)
    expect(page.headers.get('content-type')).toContain('text/html')
    expect(page.body).toContain('Page not found')
    expect(page.body).toContain('<a href="/">Your sessions</a>')

    for (const path of ['/api/nonsense', '/mcp/nonsense', '/.well-known/nonsense']) {
      expect(await api(path, { headers: html })).toMatchObject({
        status: 404,
        body: { error: 'Not found' },
      })
    }
    expect(await api('/nonsense', { method: 'POST', headers: html })).toMatchObject({
      status: 404,
      body: { error: 'Not found' },
    })
  })
})

/** Runs `use` against a second server without a UI build, with these config changes, and closes it after. */
async function withServer(
  config: Partial<TestServer['config']>,
  use: (other: TestServer) => Promise<void>,
): Promise<void> {
  const otherDir = tempDir('http-other')
  const other = await startTestServer(
    otherDir,
    github.url,
    { remoteUrl: fixture.remoteUrl, uiDir: null },
    config,
  )
  try {
    await use(other)
  } finally {
    await other.close()
    removeDir(otherDir)
  }
}
