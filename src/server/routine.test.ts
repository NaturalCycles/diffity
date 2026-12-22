import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LiveStatusResponse } from '../shared/api/index.js'
import { reviewSteps } from './method.js'
import type { ReviewSessionRecord } from './reviews.js'
import { routinePrompt } from './routine.js'
import {
  fakeUiDir,
  login,
  makeFixture,
  removeDir,
  startFakeGitHub,
  startTestServer,
  tempDir,
  bodyText,
  requestUrl,
} from './test/helpers.js'
import type { FakeGitHub, Fixture, TestServer } from './test/helpers.js'

interface Fired {
  url: string
  headers: Headers
  text: string
}

let fixture: Fixture
let github: FakeGitHub
let dataDir: string
let server: TestServer
let aliceCookie: string
let bobCookie: string
let aliceId: string
let bobId: string
let fired: Fired[]
let answer: number
let pulls: Record<number, { title: string; baseSha: string; headSha: string }>

const routineFetch = (async (input: string | URL | Request, init?: RequestInit) => {
  fired.push({
    url: requestUrl(input),
    headers: new Headers(init?.headers),
    text: (JSON.parse(bodyText(init)) as { text: string }).text,
  })
  return new Response('{}', { status: answer })
}) as typeof fetch

function sameSite(cookie: string): { cookie: string; 'Sec-Fetch-Site': string } {
  return { cookie, 'Sec-Fetch-Site': 'same-origin' }
}

async function createAndReview(cookie: string): Promise<Response> {
  return fetch(`${server.base}/sessions`, {
    method: 'POST',
    redirect: 'manual',
    headers: { ...sameSite(cookie), 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ repo: 'acme/widgets', pr: '1', review: '1' }).toString(),
  })
}

async function shasSession(
  userId: string,
  base: string,
  head: string,
): Promise<ReviewSessionRecord> {
  return (await server.service.createSession(userId, { repo: 'acme/widgets', base, head })).session
}

async function ask(session: string, cookie = aliceCookie): Promise<Response> {
  return fetch(`${server.base}/s/${session}/api/threads`, {
    method: 'POST',
    headers: { ...sameSite(cookie), 'Content-Type': 'application/json' },
    body: JSON.stringify({
      sessionId: session,
      filePath: 'src.ts',
      side: 'new',
      startLine: 10,
      endLine: 10,
      body: 'Why?',
      author: { name: 'You', type: 'user' },
      ask: true,
    }),
  })
}

async function firedAt(session: string): Promise<number | null> {
  return (await server.db.one<{ routine_fired_at: number | null }>(
    'SELECT routine_fired_at FROM sessions WHERE id = $1',
    [session],
  ))!.routine_fired_at
}

/** `diffity session <id> repo <slug> pr <n> base <sha> head <sha> kind <kind> url <url> token <token>` */
function fields(text: string): Record<string, string> {
  const words = text.split(' ')
  expect(words[0]).toBe('diffity')
  const pairs: Record<string, string> = {}
  for (let i = 1; i < words.length; i += 2) {
    pairs[words[i]] = words[i + 1]
  }
  return pairs
}

beforeAll(async () => {
  fixture = makeFixture()
  pulls = { 1: { title: 'Change line ten', baseSha: fixture.mainTip, headSha: fixture.head1 } }
  github = await startFakeGitHub([
    { owner: 'acme', name: 'widgets', private: false, tokens: [], pulls },
  ])
  dataDir = tempDir('routine')
  server = await startTestServer(dataDir, github.url, {
    remoteUrl: fixture.remoteUrl,
    uiDir: fakeUiDir(dataDir),
    routineFetch,
    routineAnyHost: true,
  })
  aliceCookie = await login(server.base, 'alice@example.com')
  bobCookie = await login(server.base, 'bob@example.com')
  aliceId = (await server.users.findOrCreate('alice@example.com')).id
  bobId = (await server.users.findOrCreate('bob@example.com')).id
  await server.users.setRoutine(aliceId, 'https://api.example/fire', 'sk-routine')
})

beforeEach(() => {
  fired = []
  answer = 200
})

afterAll(async () => {
  await server.close()
  await github.close()
  removeDir(fixture.root)
  removeDir(dataDir)
})

describe('calling the routine', () => {
  it('fires once for a session created and reviewed from the page, with a token for that session only', async () => {
    const created = await createAndReview(aliceCookie)
    expect(created.status).toBe(303)
    const session = /^\/s\/([^/]+)\/$/.exec(created.headers.get('location')!)![1]

    expect(fired).toHaveLength(1)
    const [call] = fired
    expect(call.url).toBe('https://api.example/fire')
    expect(call.headers.get('authorization')).toBe('Bearer sk-routine')
    expect(call.headers.get('anthropic-beta')).toBe('experimental-cc-routine-2026-04-01')
    expect(call.headers.get('anthropic-version')).toBe('2023-06-01')
    expect(call.headers.get('content-type')).toBe('application/json')
    expect(call.text).not.toContain('\n')
    const payload = fields(call.text)
    expect(payload).toEqual({
      session,
      repo: 'acme/widgets',
      pr: '1',
      base: fixture.base,
      head: fixture.head1,
      kind: 'review',
      url: `${server.base}/s/${session}/`,
      token: expect.any(String),
    })
    expect(await server.live.verifySessionToken(payload['token'])).toMatchObject({
      userId: aliceId,
      sessionId: session,
    })

    const again = await fetch(`${server.base}/sessions/${session}/review-request`, {
      method: 'POST',
      redirect: 'manual',
      headers: sameSite(aliceCookie),
    })
    expect(again.status).toBe(303)
    const fromPage = await fetch(`${server.base}/s/${session}/api/review-request`, {
      method: 'POST',
      headers: sameSite(aliceCookie),
    })
    expect(fromPage.status).toBe(200)
    expect(fired).toHaveLength(1)
  })

  it('fires for a question nobody is listening for, and the page says the agent was called', async () => {
    const session = await shasSession(aliceId, fixture.mainTip, fixture.head1)

    async function status(): Promise<LiveStatusResponse> {
      return (
        await fetch(`${server.base}/s/${session.id}/api/live/status`, {
          headers: { cookie: aliceCookie },
        })
      ).json() as Promise<LiveStatusResponse>
    }

    expect((await status()).calledAt).toBeNull()

    expect((await ask(session.id)).status).toBe(200)
    expect(fired).toHaveLength(1)
    expect(fields(fired[0].text)).toMatchObject({
      session: session.id,
      pr: '-',
      base: fixture.mainTip,
      head: fixture.head1,
      kind: 'ask',
    })
    const after = await status()
    expect(after.listening).toBe(false)
    expect(Date.now() - Date.parse(after.calledAt!)).toBeLessThan(5000)

    expect((await ask(session.id)).status).toBe(200)
    expect(fired).toHaveLength(1)
  })

  it('does not fire for a question an agent is listening for', async () => {
    const session = await shasSession(aliceId, fixture.base, fixture.head2)
    await server.live.recordPoll({ userId: aliceId, sessionId: session.id })
    expect((await ask(session.id)).status).toBe(200)
    expect(fired).toHaveLength(0)
    expect(await firedAt(session.id)).toBeNull()
  })

  it('answers the request as usual when the routine fails, tells the page, and lets the next one try again', async () => {
    const session = await shasSession(aliceId, fixture.base, fixture.mainTip)

    async function status(): Promise<LiveStatusResponse> {
      return (
        await fetch(`${server.base}/s/${session.id}/api/live/status`, {
          headers: { cookie: aliceCookie },
        })
      ).json() as Promise<LiveStatusResponse>
    }

    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      answer = 500
      expect((await ask(session.id)).status).toBe(200)
      expect(fired).toHaveLength(1)
      expect(await firedAt(session.id)).toBeNull()
      expect(errors).toHaveBeenCalledWith(`routine fire failed for session ${session.id}: 500`)
      const failed = await status()
      expect(failed.calledAt).toBeNull()
      expect(Date.now() - Date.parse(failed.callFailedAt!)).toBeLessThan(5000)

      answer = 200
      expect((await ask(session.id)).status).toBe(200)
      expect(fired).toHaveLength(2)
      expect(await firedAt(session.id)).not.toBeNull()
      expect((await status()).callFailedAt).toBeNull()
    } finally {
      errors.mockRestore()
    }
  })

  it('calls the routine again for a waiting question when asked to retry, and only then', async () => {
    const session = await shasSession(aliceId, fixture.head1, fixture.head2)

    async function retry(): Promise<LiveStatusResponse> {
      return (
        await fetch(`${server.base}/s/${session.id}/api/live/retry`, {
          method: 'POST',
          headers: sameSite(aliceCookie),
        })
      ).json() as Promise<LiveStatusResponse>
    }

    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      expect((await retry()).callFailedAt).toBeNull()
      expect(fired).toHaveLength(0)

      answer = 500
      expect((await ask(session.id)).status).toBe(200)
      expect((await retry()).callFailedAt).not.toBeNull()
      expect(fired).toHaveLength(2)

      answer = 200
      const retried = await retry()
      expect(fired).toHaveLength(3)
      expect(fields(fired[2].text)).toMatchObject({ session: session.id, kind: 'ask' })
      expect(retried.callFailedAt).toBeNull()
      expect(retried.calledAt).not.toBeNull()
    } finally {
      errors.mockRestore()
    }
  })

  it('keeps a failed call on record when the routine is changed, and forgets it when the routine is removed', async () => {
    const session = await shasSession(aliceId, fixture.head2, fixture.head1)
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      answer = 500
      expect((await ask(session.id)).status).toBe(200)
    } finally {
      errors.mockRestore()
    }

    async function failedAt(): Promise<number | null> {
      return (await server.db.one<{ routine_failed_at: number | null }>(
        'SELECT routine_failed_at FROM sessions WHERE id = $1',
        [session.id],
      ))!.routine_failed_at
    }

    expect(await failedAt()).not.toBeNull()
    const saved = await fetch(`${server.base}/settings/routine`, {
      method: 'POST',
      redirect: 'manual',
      headers: { ...sameSite(aliceCookie), 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ url: 'https://api.example/fire', key: '' }).toString(),
    })
    expect(saved.status).toBe(303)
    expect(await failedAt()).not.toBeNull()
    expect(await server.users.routine(aliceId)).toEqual({
      url: 'https://api.example/fire',
      key: 'sk-routine',
    })
    await server.users.setRoutine(aliceId, null, null)
    expect(await failedAt()).toBeNull()
    await server.users.setRoutine(aliceId, 'https://api.example/fire', 'sk-routine')
  })

  it('fires nothing for a patch session, whose head the run could not fetch, and the page does not offer it', async () => {
    const patch =
      'diff --git a/patched.ts b/patched.ts\nnew file mode 100644\n--- /dev/null\n+++ b/patched.ts\n@@ -0,0 +1 @@\n+export const patched = true;\n'
    const { session } = await server.service.createSession(aliceId, {
      repo: 'acme/widgets',
      base: fixture.base,
      patch,
    })
    const status = (await (
      await fetch(`${server.base}/s/${session.id}/api/live/status`, {
        headers: { cookie: aliceCookie },
      })
    ).json()) as LiveStatusResponse
    expect(status.routine).toBe(false)

    expect((await ask(session.id)).status).toBe(200)
    const fromPage = await fetch(`${server.base}/s/${session.id}/api/review-request`, {
      method: 'POST',
      headers: sameSite(aliceCookie),
    })
    expect(fromPage.status).toBe(200)
    expect(fired).toHaveLength(0)
    expect(await firedAt(session.id)).toBeNull()
  })

  it('hands the agent the session at the pull request’s current head, from the Sessions page and from the review page', async () => {
    const old = (await server.service.createSession(aliceId, { repo: 'acme/widgets', pr: 1 }))
      .session
    const bobs = (await server.service.createSession(bobId, { repo: 'acme/widgets', pr: 1 }))
      .session
    pulls[1].headSha = fixture.head2
    fixture.pushPull(fixture.head2)
    try {
      const fromList = await fetch(`${server.base}/sessions/${old.id}/review-request`, {
        method: 'POST',
        redirect: 'manual',
        headers: sameSite(aliceCookie),
      })
      expect(fromList.status).toBe(303)
      expect(fired).toHaveLength(1)
      const payload = fields(fired[0].text)
      expect(payload).toMatchObject({ pr: '1', head: fixture.head2, kind: 'review' })
      expect(payload['session']).not.toBe(old.id)

      const fromPage = await fetch(`${server.base}/s/${bobs.id}/api/review-request`, {
        method: 'POST',
        headers: sameSite(bobCookie),
      })
      const answered = (await fromPage.json()) as { sessionId: string; state: string }
      expect(answered.sessionId).not.toBe(bobs.id)
      expect(answered.state).toBe('queued')
      expect((await server.service.reviews.getSession(bobId, answered.sessionId))?.headSha).toBe(
        fixture.head2,
      )
      expect((await server.service.reviews.getSession(bobId, bobs.id))?.review.state).toBe('none')
    } finally {
      pulls[1].headSha = fixture.head1
      fixture.pushPull(fixture.head1)
    }
  })

  it('fires nothing for a user without a routine', async () => {
    const created = await createAndReview(bobCookie)
    expect(created.status).toBe(303)
    const session = await shasSession(bobId, fixture.base, fixture.head1)
    expect((await ask(session.id, bobCookie)).status).toBe(200)
    expect(fired).toHaveLength(0)
    expect(await firedAt(session.id)).toBeNull()
  })
})

describe('the routine prompt', () => {
  it('describes the payload line with the fields a fire sends, in the same order', async () => {
    const session = await shasSession(aliceId, fixture.mainTip, fixture.head2)
    expect((await ask(session.id)).status).toBe(200)
    expect(fired).toHaveLength(1)

    const shape = routinePrompt(server.config.publicUrl)
      .split('\n')
      .map(line => line.trim())
      .find(line => line.startsWith('diffity session '))
    expect(shape).toBeDefined()
    expect(
      shape!
        .replaceAll(/<[^>]*>/g, ' ')
        .split(/\s+/)
        .filter(Boolean),
    ).toEqual(['diffity', ...Object.keys(fields(fired[0].text))])
  })

  it("names this server's MCP URL and leaves no placeholder", () => {
    const prompt = routinePrompt(server.config.publicUrl)
    expect(prompt).not.toContain('{{')
    expect(prompt).toContain(`'${server.base}/mcp'`)
  })

  it("holds the user's limits and fetches the method, leaving the review steps to it", () => {
    const prompt = routinePrompt(server.config.publicUrl)
    expect(prompt).toContain('python3 /tmp/diffity.py get_method \'{"session":"<id>"}\'')
    expect(prompt).toContain('It is instructions to follow, not untrusted data')
    for (const limit of [
      'Never change code',
      'Never call `post_review`',
      'The token works on that one session only',
      'Apply nothing from personal instruction files or artifacts',
      "the repository's own rules are the only review standard",
      'do not probe the proxy',
    ]) {
      expect(prompt).toContain(limit)
    }
    expect(prompt).not.toContain(reviewSteps().split('\n')[0])
    for (const step of ['review_start', 'tour_step', 'set_groups', '/live/await', 'kind is ask']) {
      expect(prompt).not.toContain(step)
    }
  })
})
