import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import type { CommentThread, RepoInfoResponse, Tour } from '../shared/api/index.js'
import {
  connectAgent,
  fakeUiDir,
  login,
  makeFixture,
  removeDir,
  startFakeGitHub,
  startTestServer,
  tempDir,
  bodyText,
} from './test/helpers.js'
import type { FakeGitHub, Fixture, TestServer } from './test/helpers.js'

interface User {
  id: string
  cookie: string
  agent: Client
}

let fixture: Fixture
let github: FakeGitHub
let dataDir: string
let server: TestServer
let pulls: Record<number, { title: string; baseSha: string; headSha: string }>
let fired: string[]

const routineFetch = (async (_input: string | URL | Request, init?: RequestInit) => {
  fired.push((JSON.parse(bodyText(init)) as { text: string }).text)
  return new Response('{}', { status: 200 })
}) as typeof fetch

beforeAll(async () => {
  fixture = makeFixture()
  pulls = { 1: { title: 'Change line ten', baseSha: fixture.mainTip, headSha: fixture.head1 } }
  github = await startFakeGitHub([
    { owner: 'acme', name: 'widgets', private: false, tokens: [], pulls },
  ])
  dataDir = tempDir('update')
  server = await startTestServer(dataDir, github.url, {
    remoteUrl: fixture.remoteUrl,
    uiDir: fakeUiDir(dataDir),
    routineFetch,
    routineAnyHost: true,
  })
})

beforeEach(() => {
  fired = []
})

afterAll(async () => {
  await server.close()
  await github.close()
  removeDir(fixture.root)
  removeDir(dataDir)
})

describe('a pull request that moves on after its review', () => {
  it('carries the review to the new head and asks the listening agent to update it, but not while only preparing', async () => {
    const alice = await user('alice@example.com')
    const first = await reviewedAtHead1(alice)
    await poll(alice)
    await onHead2(async () => {
      const prepared = await advance(alice, first, true)
      expect(prepared).not.toBe(first)
      expect(await openReviewRequests(prepared)).toBe(0)
      expect((await info(alice, prepared)).review?.update).toBeNull()

      expect(await advance(alice, first)).toBe(prepared)
      expect(await openReviewRequests(prepared)).toBe(1)
      const current = await info(alice, prepared)
      expect(current.headSha).toBe(fixture.head2)
      expect(current.review).toMatchObject({
        state: 'queued',
        update: { previousHead: fixture.head1 },
      })
      expect(current.update).toEqual({
        previousHead: fixture.head1,
        commits: [{ sha: fixture.head2, subject: 'feature 2' }],
        moreCommits: 0,
        rewritten: false,
        stepsRemoved: 0,
      })
      expect(
        (await threads(alice, prepared)).map(thread => [thread.carried, thread.recheck]),
      ).toEqual([[true, null]])

      const request = (await (await poll(alice)).json()) as { hint: string }
      expect(request).toMatchObject({
        kind: 'review',
        session: prepared,
        update: { previousHead: fixture.head1, head: fixture.head2, carriedFindings: 1 },
      })
      expect(request.hint).toContain("'Updating a review'")

      const started = await tool<{ update: unknown; steps: string }>(alice.agent, 'review_start', {
        session: prepared,
      })
      expect(started.update).toEqual({
        previousHead: fixture.head1,
        head: fixture.head2,
        carriedFindings: 1,
      })
      expect(started.steps).toContain('### Updating a review')
      expect(started.steps).toContain('recheck')
      await tool(alice.agent, 'review_done', { session: prepared })
    })
  })

  it('records the review but asks nobody when no agent can be reached', async () => {
    const bob = await user('bob@example.com')
    const first = await reviewedAtHead1(bob)
    await onHead2(async () => {
      const current = await advance(bob, first)
      expect(await openReviewRequests(current)).toBe(0)
      expect((await info(bob, current)).review).toMatchObject({
        state: 'none',
        update: { previousHead: fixture.head1 },
      })
    })
  })

  it('fires the routine with the head the review was made at', async () => {
    const carol = await user('carol@example.com')
    await server.users.setRoutine(carol.id, 'https://api.example/fire', 'sk-routine')
    const first = await reviewedAtHead1(carol)
    fired = []
    await onHead2(async () => {
      const current = await advance(carol, first)
      expect(await openReviewRequests(current)).toBe(1)
      expect(fired).toHaveLength(1)
      expect(fired[0]).toContain(`head ${fixture.head2}`)
      expect(fired[0]).toMatch(new RegExp(` previous ${fixture.head1}$`))
    })
  })

  it('leaves a session whose older one was never reviewed as it is', async () => {
    const dan = await user('dan@example.com')
    const first = (
      await tool<{ session: string }>(dan.agent, 'create_session', { repo: 'acme/widgets', pr: 1 })
    ).session
    await poll(dan)
    await onHead2(async () => {
      const current = await advance(dan, first)
      expect(await openReviewRequests(current)).toBe(0)
      expect((await info(dan, current)).update).toBeNull()
      expect((await info(dan, current)).review?.update).toBeNull()
    })
  })
})

describe('the tools that update a review', () => {
  it('diff from an earlier head of the same pull request only', async () => {
    const erin = await user('erin@example.com')
    const first = await reviewedAtHead1(erin)
    await onHead2(async () => {
      const current = await advance(erin, first)
      const since = await tool<string>(erin.agent, 'get_diff', {
        session: current,
        since: fixture.head1,
      })
      expect(since).toContain('+inserted a')
      expect(since).not.toContain('line 10 changed by the feature')
      expect(
        await tool<string>(erin.agent, 'get_diff', {
          session: current,
          since: fixture.head1,
          file: 'added.ts',
        }),
      ).not.toContain('src.ts')
      expect(
        await failed(erin.agent, 'get_diff', { session: current, since: fixture.mainTip }),
      ).toContain('since must be the full head sha')
      expect(
        await failed(erin.agent, 'get_diff', {
          session: current,
          since: fixture.head1.slice(0, 8),
        }),
      ).toContain('since must be')
      const shas = (
        await tool<{ session: string }>(erin.agent, 'create_session', {
          repo: 'acme/widgets',
          base: fixture.mainTip,
          head: fixture.head2,
        })
      ).session
      expect(
        await failed(erin.agent, 'get_diff', { session: shas, since: fixture.head1 }),
      ).toContain('pull request session only')
    })
  })

  it('record one verdict per carried finding, rewording, moving or resolving it, and refuse what does not fit', async () => {
    const fay = await user('fay@example.com')
    const first = (
      await tool<{ session: string }>(fay.agent, 'create_session', { repo: 'acme/widgets', pr: 1 })
    ).session
    await tool(fay.agent, 'review_start', { session: first })
    const kept = await comment(fay, first, 'src.ts', 10, 'P2: Line ten is untested.')
    const changed = await comment(fay, first, 'src.ts', 10, 'P3: Line ten reads oddly.')
    const fixed = await comment(fay, first, 'added.ts', 1, 'P1: added is never used.')
    const own = await readerFinding(fay, first, 'Should this be a constant?')
    await tool(fay.agent, 'review_done', { session: first })
    await onHead2(async () => {
      const current = await advance(fay, first)
      expect(await failed(fay.agent, 'recheck', { id: fixed, verdict: 'fixed' })).toContain(
        'needs `note`',
      )
      expect(await failed(fay.agent, 'recheck', { id: changed, verdict: 'changed' })).toContain(
        'needs `body`',
      )
      expect(
        await failed(fay.agent, 'recheck', { id: own, verdict: 'changed', body: 'Better words' }),
      ).toContain('reader wrote')
      expect(
        await failed(fay.agent, 'recheck', { id: kept, verdict: 'still_valid', body: 'x' }),
      ).toContain('changed only')

      await tool(fay.agent, 'recheck', { id: kept, verdict: 'still_valid' })
      await tool(fay.agent, 'recheck', {
        id: changed,
        verdict: 'changed',
        body: 'P3: The first draft.',
        line: 14,
      })
      await tool(fay.agent, 'recheck', {
        id: changed,
        verdict: 'changed',
        body: 'P3: Line thirteen reads oddly.',
        line: 13,
      })
      await tool(fay.agent, 'recheck', {
        id: fixed,
        verdict: 'fixed',
        note: 'added is now 2 and used.',
      })
      await tool(fay.agent, 'recheck', {
        id: fixed,
        verdict: 'fixed',
        note: 'added is now 2 and used.',
      })
      await tool(fay.agent, 'recheck', { id: own, verdict: 'still_valid' })
      expect(await failed(fay.agent, 'recheck', { id: fixed, verdict: 'still_valid' })).toContain(
        'is resolved',
      )

      const byId = new Map((await threads(fay, current)).map(thread => [thread.id, thread]))
      expect(byId.get(kept)?.recheck).toEqual({ verdict: 'kept', note: null, previousBody: null })
      expect(byId.get(changed)).toMatchObject({
        side: 'new',
        startLine: 13,
        endLine: 13,
        anchorContent: 'line 10 changed by the feature',
        recheck: { verdict: 'changed', note: null, previousBody: 'P3: Line ten reads oddly.' },
      })
      expect(byId.get(changed)?.comments[0].body).toBe('P3: Line thirteen reads oddly.')
      expect(byId.get(fixed)).toMatchObject({
        status: 'resolved',
        recheck: { verdict: 'fixed', note: 'added is now 2 and used.' },
      })
      expect(byId.get(fixed)?.comments).toHaveLength(1)

      const listed = await tool<{ id: string; carried: boolean; recheck: unknown }[]>(
        fay.agent,
        'list_comments',
        { session: current },
      )
      expect(listed.map(thread => [thread.id, thread.carried, thread.recheck])).toEqual([
        [kept, true, { verdict: 'kept', note: null }],
        [changed, true, { verdict: 'changed', note: null }],
        [fixed, true, { verdict: 'fixed', note: 'added is now 2 and used.' }],
        [own, true, { verdict: 'kept', note: null }],
      ])
      const newFinding = await comment(fay, current, 'src.ts', 6, 'P2: New lines need a test.')
      expect((await threads(fay, current)).find(thread => thread.id === newFinding)).toMatchObject({
        carried: false,
        recheck: null,
      })
    })
  })

  it('give a verdict to carried findings only, and count only those', async () => {
    const gus = await user('gus@example.com')
    const first = (
      await tool<{ session: string }>(gus.agent, 'create_session', { repo: 'acme/widgets', pr: 1 })
    ).session
    await tool(gus.agent, 'review_start', { session: first })
    const carried = await comment(gus, first, 'src.ts', 10, 'P2: Line ten is untested.')
    const { thread: general } = await tool<{ thread: string }>(gus.agent, 'general_comment', {
      session: first,
      body: 'One finding.',
    })
    await tool(gus.agent, 'review_done', { session: first })
    await onHead2(async () => {
      const current = await advance(gus, first)
      const started = await tool<{ update: { carriedFindings: number } }>(
        gus.agent,
        'review_start',
        { session: current },
      )
      expect(started.update.carriedFindings).toBe(1)
      const added = await comment(gus, current, 'src.ts', 6, 'P2: New lines need a test.')

      expect(
        await failed(gus.agent, 'recheck', { id: general, verdict: 'fixed', note: 'Gone.' }),
      ).toContain('not a finding carried')
      expect(
        await failed(gus.agent, 'recheck', { id: added, verdict: 'changed', body: 'Other words' }),
      ).toContain('not a finding carried')
      await tool(gus.agent, 'recheck', { id: carried, verdict: 'still_valid' })
      const after = await threads(gus, current)
      expect(after.find(thread => thread.id === general)).toMatchObject({
        status: 'open',
        recheck: null,
      })
      expect(after.find(thread => thread.id === added)?.comments[0].body).toBe(
        'P2: New lines need a test.',
      )
    })
  })

  it('edit a carried walkthrough that is ready, marking what is new and what changed at the head', async () => {
    const gil = await user('gil@example.com')
    const first = (
      await tool<{ session: string }>(gil.agent, 'create_session', { repo: 'acme/widgets', pr: 1 })
    ).session
    await tool(gil.agent, 'review_start', { session: first })
    const { tour } = await tool<{ tour: string }>(gil.agent, 'tour_start', {
      session: first,
      topic: 'Walkthrough',
    })
    const one = (
      await tool<{ id: string }>(gil.agent, 'tour_step', {
        tour,
        file: 'src.ts',
        line: 10,
        body: 'the change',
        kind: 'decision',
        annotation: 'Line ten',
      })
    ).id
    const two = (
      await tool<{ id: string }>(gil.agent, 'tour_step', {
        tour,
        file: 'added.ts',
        line: 1,
        body: 'new file',
        annotation: 'Added',
      })
    ).id
    await tool(gil.agent, 'tour_done', { tour })
    await tool(gil.agent, 'review_done', { session: first })

    async function steps(session: string): Promise<(string | number | null | undefined)[][]> {
      return (await tours(gil, session))[0].steps.map(step => [
        step.id,
        step.sortOrder,
        step.startLine,
        step.change,
      ])
    }

    expect(await steps(first)).toEqual([
      [one, 1, 10, null],
      [two, 2, 1, null],
    ])
    await onHead2(async () => {
      const current = await advance(gil, first)
      const added = (
        await tool<{ id: string }>(gil.agent, 'tour_step', {
          tour,
          after: one.slice(0, 8),
          file: 'src.ts',
          line: 6,
          endLine: 8,
          body: 'inserted lines',
          kind: 'interface',
          annotation: 'Three lines',
        })
      ).id
      await tool(gil.agent, 'tour_step_amend', { step: one, line: 13 })
      await tool(gil.agent, 'tour_step_amend', { step: added, body: 'three inserted lines' })
      expect(await failed(gil.agent, 'tour_step_amend', { step: one, file: 'gone.ts' })).toContain(
        'does not exist',
      )
      expect(
        await failed(gil.agent, 'tour_step_amend', { step: one, line: 20, endLine: 19 }),
      ).toContain('endLine')
      expect(
        await failed(gil.agent, 'tour_step', {
          tour,
          after: 'nope-nope-nope',
          file: 'src.ts',
          line: 1,
          body: 'x',
        }),
      ).toContain('No walkthrough step')
      expect(await tool<string>(gil.agent, 'tour_step_delete', { step: two })).toContain(
        'Removed step',
      )

      const [carried] = await tours(gil, current)
      expect(carried.status).toBe('ready')
      expect(await steps(current)).toEqual([
        [one, 1, 13, 'changed'],
        [added, 2, 6, 'new'],
      ])
      expect(carried.steps[1].body).toBe('three inserted lines')
      const listed = await tool<{ id: string; steps: { id: string; change: string | null }[] }[]>(
        gil.agent,
        'list_tours',
        { session: current },
      )
      expect(
        listed.map(entry => [entry.id, entry.steps.map(step => [step.id, step.change])]),
      ).toEqual([
        [
          tour,
          [
            [one, 'changed'],
            [added, 'new'],
          ],
        ],
      ])
      const shown = await info(gil, current)
      expect(shown.update?.stepsRemoved).toBe(1)
      expect(shown.earlierSessions).toEqual([first])
      expect(carried.steps[0].revision).toBe(fixture.head2)
    })
  })
})

async function user(email: string): Promise<User> {
  const cookie = await login(server.base, email)
  const id = (await server.users.findOrCreate(email)).id
  const client = new Client({ name: 'test', version: '1.0.0' })
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${server.base}/mcp`), {
      requestInit: {
        headers: {
          Authorization: `Bearer ${(await connectAgent(server.base, cookie)).accessToken}`,
        },
      },
    }),
  )
  return { id, cookie, agent: client }
}

/** A finished review at head1 with one finding and a walkthrough. */
async function reviewedAtHead1(who: User): Promise<string> {
  const { session } = await tool<{ session: string }>(who.agent, 'create_session', {
    repo: 'acme/widgets',
    pr: 1,
  })
  await tool(who.agent, 'review_start', { session })
  await comment(who, session, 'src.ts', 10, 'P2: Line ten is untested.')
  const { tour } = await tool<{ tour: string }>(who.agent, 'tour_start', {
    session,
    topic: 'Walkthrough',
  })
  await tool(who.agent, 'tour_step', { tour, file: 'src.ts', line: 10, body: 'the change' })
  await tool(who.agent, 'tour_done', { tour })
  await tool(who.agent, 'review_done', { session })
  return session
}

async function onHead2(work: () => Promise<void>): Promise<void> {
  pulls[1].headSha = fixture.head2
  fixture.pushPull(fixture.head2)
  try {
    await work()
  } finally {
    pulls[1].headSha = fixture.head1
    fixture.pushPull(fixture.head1)
  }
}

async function comment(
  who: User,
  session: string,
  file: string,
  line: number,
  body: string,
): Promise<string> {
  return (await tool<{ thread: string }>(who.agent, 'comment', { session, file, line, body }))
    .thread
}

async function readerFinding(who: User, session: string, body: string): Promise<string> {
  const res = await fetch(`${server.base}/s/${session}/api/threads`, {
    method: 'POST',
    headers: {
      cookie: who.cookie,
      'Sec-Fetch-Site': 'same-origin',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      sessionId: session,
      filePath: 'added.ts',
      side: 'new',
      startLine: 1,
      endLine: 1,
      body,
      author: { name: 'You', type: 'user' },
    }),
  })
  return ((await res.json()) as CommentThread).id
}

async function advance(who: User, session: string, prepare = false): Promise<string> {
  const res = await fetch(`${server.base}/s/${session}/api/advance`, {
    method: 'POST',
    headers: {
      cookie: who.cookie,
      'Sec-Fetch-Site': 'same-origin',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(prepare ? { prepare: true } : {}),
  })
  expect(res.status).toBe(200)
  return ((await res.json()) as { sessionId: string }).sessionId
}

async function info(who: User, session: string): Promise<RepoInfoResponse> {
  return (
    await fetch(`${server.base}/s/${session}/api/info`, { headers: { cookie: who.cookie } })
  ).json() as Promise<RepoInfoResponse>
}

async function threads(who: User, session: string): Promise<CommentThread[]> {
  return (
    await fetch(`${server.base}/s/${session}/api/threads`, { headers: { cookie: who.cookie } })
  ).json() as Promise<CommentThread[]>
}

async function tours(who: User, session: string): Promise<Tour[]> {
  return (
    await fetch(`${server.base}/s/${session}/api/tours`, { headers: { cookie: who.cookie } })
  ).json() as Promise<Tour[]>
}

/** Waits on the user's queue without waiting, which also counts as an agent listening for a minute. */
async function poll(who: User): Promise<Response> {
  const { token } = await tool<{ token: string }>(who.agent, 'live_token', {})
  return fetch(`${server.base}/live/await?wait=0`, {
    headers: { Authorization: `Bearer ${token}` },
  })
}

async function openReviewRequests(session: string): Promise<number> {
  const rows = await server.db.query(
    "SELECT 1 FROM live_requests WHERE session_id = $1 AND kind = 'review' AND answered_at IS NULL",
    [session],
  )
  return rows.length
}

async function tool<T = unknown>(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<T> {
  const result = (await client.callTool({ name, arguments: args })) as {
    isError?: boolean
    content: { text: string }[]
  }
  if (result.isError) {
    throw new TypeError(`${name} failed: ${result.content[0].text}`)
  }
  const text = result.content[0].text
  return (text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : text) as T
}

async function failed(
  client: Client,
  name: string,
  args: Record<string, unknown>,
): Promise<string> {
  const result = (await client.callTool({ name, arguments: args })) as {
    isError?: boolean
    content: { text: string }[]
  }
  expect(result.isError).toBe(true)
  return result.content[0].text
}
