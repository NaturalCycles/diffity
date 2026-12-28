import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type {
  CommentThread,
  CopySessionResponse,
  RepoInfoResponse,
  Tour,
} from '../shared/api/index.js'
import { unreadAnswer } from '../shared/review-items.js'
import type { ReviewSessionRecord } from './reviews.js'
import {
  fakeUiDir,
  login,
  makeFixture,
  removeDir,
  startFakeGitHub,
  startTestServer,
  tempDir,
} from './test/helpers.js'
import type { FakeGitHub, Fixture, TestServer } from './test/helpers.js'
import { READ_ONLY_MESSAGE } from './ui-api.js'

let fixture: Fixture
let github: FakeGitHub
let dataDir: string
let server: TestServer
let aliceCookie: string
let bobCookie: string
let carolCookie: string
let daveCookie: string
let aliceId: string
let bobId: string
let carolId: string
let session: ReviewSessionRecord
let postedThread: CommentThread
let askThread: CommentThread

async function api(
  path: string,
  init: { method?: string; cookie?: string; json?: unknown } = {},
): Promise<{ status: number; body: any }> {
  const headers: Record<string, string> = {}
  if (init.cookie) {
    headers['cookie'] = init.cookie
  }
  if (init.json !== undefined) {
    headers['Content-Type'] = 'application/json'
  }
  if (init.method && init.method !== 'GET') {
    headers['Sec-Fetch-Site'] = 'same-origin'
  }
  const res = await fetch(`${server.base}${path}`, {
    method: init.method ?? 'GET',
    headers,
    redirect: 'manual',
    body: init.json === undefined ? undefined : JSON.stringify(init.json),
  })
  const text = await res.text()
  let body: unknown = text
  try {
    body = JSON.parse(text)
  } catch {
    // An HTML page.
  }
  return { status: res.status, body }
}

/** Every route of the UI API that changes something, each with a body it would accept from the owner. */
function mutatingRoutes(
  sid: string,
  thread: CommentThread,
): { method: string; path: string; json?: unknown }[] {
  const base = `/s/${sid}/api`
  const comment = thread.comments[0].id
  return [
    {
      method: 'POST',
      path: `${base}/threads`,
      json: {
        sessionId: sid,
        filePath: 'src.ts',
        side: 'new',
        startLine: 10,
        endLine: 10,
        body: 'x',
        author: { name: 'a', type: 'user' },
      },
    },
    { method: 'DELETE', path: `${base}/threads`, json: { sessionId: sid } },
    {
      method: 'POST',
      path: `${base}/threads/${thread.id}/reply`,
      json: { body: 'x', author: { name: 'a', type: 'user' } },
    },
    {
      method: 'POST',
      path: `${base}/threads/${thread.id}/reply`,
      json: { body: 'x', author: { name: 'a', type: 'user' }, ask: true },
    },
    { method: 'PATCH', path: `${base}/threads/${thread.id}/status`, json: { status: 'dismissed' } },
    { method: 'PATCH', path: `${base}/threads/${thread.id}/seen`, json: { commentId: comment } },
    { method: 'DELETE', path: `${base}/threads/${thread.id}` },
    { method: 'PATCH', path: `${base}/comments/${comment}`, json: { body: 'x' } },
    { method: 'DELETE', path: `${base}/comments/${comment}` },
    { method: 'POST', path: `${base}/advance`, json: {} },
    { method: 'POST', path: `${base}/review-request`, json: {} },
    {
      method: 'POST',
      path: `${base}/github/create-review`,
      json: { event: 'COMMENT', body: 'x', comments: [] },
    },
    { method: 'POST', path: `${base}/github/pull-comments`, json: { sessionId: sid } },
  ]
}

function readRoutes(sid: string): string[] {
  const base = `/s/${sid}/api`
  return [
    `/s/${sid}/`,
    `${base}/info`,
    `${base}/diff`,
    `${base}/file/src.ts`,
    `${base}/threads?session=${sid}`,
    `${base}/tours?session=${sid}`,
    `${base}/live/status`,
    `${base}/github/details`,
  ]
}

beforeAll(async () => {
  fixture = makeFixture()
  github = await startFakeGitHub([
    {
      owner: 'acme',
      name: 'widgets',
      private: true,
      tokens: ['alice-token', 'bob-token'],
      pulls: { 1: { title: 'Change line ten', baseSha: fixture.mainTip, headSha: fixture.head1 } },
    },
  ])
  github.logins['alice-token'] = 'alice-gh'
  github.logins['bob-token'] = 'bob-gh'
  github.logins['carol-token'] = 'carol-gh'
  dataDir = tempDir('sharing')
  server = await startTestServer(dataDir, github.url, {
    remoteUrl: fixture.remoteUrl,
    uiDir: fakeUiDir(dataDir),
  })
  aliceCookie = await login(server.base, 'alice@example.com')
  bobCookie = await login(server.base, 'bob@example.com')
  carolCookie = await login(server.base, 'carol@example.com')
  daveCookie = await login(server.base, 'dave@example.com')
  aliceId = (await server.users.findOrCreate('alice@example.com')).id
  bobId = (await server.users.findOrCreate('bob@example.com')).id
  carolId = (await server.users.findOrCreate('carol@example.com')).id
  await server.users.setGitHubToken(aliceId, 'alice-token', 'alice-gh')
  await server.users.setGitHubToken(bobId, 'bob-token', 'bob-gh')
  await server.users.setGitHubToken(carolId, 'carol-token', 'carol-gh')

  const reviews = server.service.reviews
  session = (await server.service.createSession(aliceId, { repo: 'acme/widgets', pr: 1 })).session
  await reviews.startReview(aliceId, session.id, 'Read with care')
  const agent = { name: 'Claude', type: 'agent' as const }
  const open = await reviews.createThread({
    userId: aliceId,
    sessionId: session.id,
    filePath: 'src.ts',
    side: 'new',
    startLine: 10,
    endLine: 10,
    body: 'P1: line ten changed without a test',
    author: agent,
    anchorContent: 'line 10 changed by the feature',
  })
  await reviews.addReply(
    aliceId,
    open.id,
    'Is this tested elsewhere?',
    { name: 'alice', type: 'user' },
    'aside',
  )
  await reviews.addReply(aliceId, open.id, 'No.', agent, 'aside')
  const dismissed = await reviews.createThread({
    userId: aliceId,
    sessionId: session.id,
    filePath: 'added.ts',
    side: 'new',
    startLine: 1,
    endLine: 1,
    body: 'P2: a constant',
    author: agent,
  })
  await reviews.updateThreadStatus(aliceId, dismissed.id, 'dismissed')
  const posted = await reviews.createThread({
    userId: aliceId,
    sessionId: session.id,
    filePath: 'src.ts',
    side: 'new',
    startLine: 9,
    endLine: 9,
    body: 'P2: posted',
    author: agent,
  })
  const unposted = await reviews.createThread({
    userId: aliceId,
    sessionId: session.id,
    filePath: 'src.ts',
    side: 'new',
    startLine: 8,
    endLine: 8,
    body: 'P2: posted without an id',
    author: agent,
  })
  await reviews.markThreadsSubmitted(
    aliceId,
    [
      { threadId: posted.id, body: 'P2: posted', githubCommentId: 4242 },
      { threadId: unposted.id, body: 'P2: posted without an id' },
    ],
    {
      reviewUrl: 'https://github.com/acme/widgets/pull/1#pullrequestreview-1',
      headSha: session.headSha,
    },
  )
  postedThread = (await reviews.getThread(aliceId, posted.id))!
  const tour = await reviews.createTour(aliceId, session.id, 'Reading order', 'Start at src.ts')
  const decision = await reviews.addTourStep(aliceId, tour.id, {
    filePath: 'src.ts',
    startLine: 10,
    endLine: 10,
    body: 'The change',
    annotation: 'a',
    kind: 'decision',
  })
  await reviews.addTourStep(
    aliceId,
    tour.id,
    {
      filePath: 'added.ts',
      startLine: 1,
      endLine: 1,
      body: 'The new file',
      annotation: 'b',
      kind: 'interface',
    },
    { changedAt: session.headSha },
  )
  askThread = await reviews.createThread({
    userId: aliceId,
    sessionId: session.id,
    filePath: 'src.ts',
    side: 'new',
    startLine: 7,
    endLine: 7,
    body: 'Why line seven?',
    author: { name: 'alice', type: 'user' },
    kind: 'aside',
    stepId: decision.id,
  })
  await server.live.ask(aliceId, session.id, askThread.id, askThread.comments[0].id)
  await reviews.updateTourStatus(aliceId, tour.id, 'ready')
  await reviews.setFileGroups(aliceId, session.id, [
    { title: 'Widget', files: ['src.ts', 'added.ts'], note: 'Line ten.' },
  ])
  await reviews.recordPostedReview(aliceId, session.id, {
    id: 1,
    url: 'https://github.com/acme/widgets/pull/1#pullrequestreview-1',
    event: 'COMMENT',
  })
  await reviews.finishReview(aliceId, session.id)
  session = (await reviews.getSession(aliceId, session.id))!
})

afterAll(async () => {
  await server.close()
  await github.close()
  removeDir(fixture.root)
  removeDir(dataDir)
})

describe('a session shared by its link', () => {
  it('answers 404 to a user who cannot read the repository, or has no GitHub connection, on every route', async () => {
    const before = await server.service.reviews.threadsForSession(aliceId, session.id)
    for (const cookie of [carolCookie, daveCookie]) {
      for (const path of readRoutes(session.id)) {
        expect({ path, status: (await api(path, { cookie })).status }).toEqual({
          path,
          status: 404,
        })
      }
      for (const route of [
        ...mutatingRoutes(session.id, before[0]),
        { method: 'POST', path: `/s/${session.id}/api/copy`, json: {} },
      ]) {
        expect({ route, status: (await api(route.path, { ...route, cookie })).status }).toEqual({
          route,
          status: 404,
        })
      }
    }
    const page = await api(`/s/${session.id}/`, { cookie: carolCookie })
    expect(page.body).toContain(
      'No such session, or you cannot read its repository. Connect GitHub on',
    )
    expect(page.body).not.toContain('Connect GitHub to open this session')
    const missing = await api('/s/00000000-0000-0000-0000-000000000000/', { cookie: bobCookie })
    expect(missing.status).toBe(404)
    expect(missing.body).toContain(
      'No such session, or you cannot read its repository. Connect GitHub on',
    )
    expect(await server.service.reviews.threadsForSession(aliceId, session.id)).toEqual(before)
    expect(await server.service.reviews.listSessions(carolId)).toEqual([])
  })

  it('asks a user without a GitHub connection to connect it, for any session id, and returns to the page after', async () => {
    for (const sid of [session.id, '00000000-0000-0000-0000-000000000000']) {
      const path = `/s/${sid}/diff?mode=flow&at=finding%3Ax`
      const page = await api(path, { cookie: daveCookie })
      expect(page.status).toBe(404)
      expect(page.body).toContain('Connect GitHub to open this session')
      expect(page.body).not.toContain('No such session')
      expect(page.body).toContain(`href="/github/connect?next=${encodeURIComponent(path)}"`)
    }
  })

  it('shows the owner’s data to a user who can read the repository', async () => {
    const base = `/s/${session.id}/api`
    expect((await api(`/s/${session.id}/`, { cookie: bobCookie })).status).toBe(200)
    const info = (await api(`${base}/info`, { cookie: bobCookie })).body as RepoInfoResponse
    const owner = (await api(`${base}/info`, { cookie: aliceCookie })).body as RepoInfoResponse
    expect(owner.access).toBe('owner')
    expect(owner.sharedBy).toBeUndefined()
    expect(owner.viewerId).toBe(aliceId)
    expect(info).toMatchObject({
      access: 'guest',
      sharedBy: (await server.users.get(aliceId))!.name,
      sessionId: session.id,
      earlierSessions: [],
      viewerId: bobId,
      fileGroups: owner.fileGroups,
      review: owner.review,
      postedReview: owner.postedReview,
    })

    const threads = (await api(`${base}/threads?session=${session.id}`, { cookie: bobCookie }))
      .body as CommentThread[]
    const ownThreads = (await api(`${base}/threads?session=${session.id}`, { cookie: aliceCookie }))
      .body as CommentThread[]
    expect(threads).toEqual(ownThreads.map(thread => ({ ...thread, seenCommentId: undefined })))
    expect(threads).toHaveLength(5)
    expect(
      (await api(`${base}/threads?session=${session.id}&status=dismissed`, { cookie: bobCookie }))
        .body,
    ).toHaveLength(1)
    const tours = (await api(`${base}/tours?session=${session.id}`, { cookie: bobCookie }))
      .body as Tour[]
    expect(tours).toEqual(
      (await api(`${base}/tours?session=${session.id}`, { cookie: aliceCookie })).body,
    )
    expect(tours[0].steps).toHaveLength(2)
    expect((await api(`${base}/diff`, { cookie: bobCookie })).body.files.length).toBeGreaterThan(0)
    expect((await api(`${base}/file/src.ts`, { cookie: bobCookie })).body.content[9]).toBe(
      'line 10 of the widget',
    )
    const reviewsAsked = vi.spyOn(server.service.github, 'reviews')
    expect((await api(`${base}/github/details`, { cookie: bobCookie })).body).toMatchObject({
      prNumber: 1,
    })
    // With the guest's own token, so GitHub does not list the owner's pending review.
    expect(reviewsAsked.mock.calls.map(call => call[0])).toEqual(['bob-token'])
    reviewsAsked.mockRestore()
    expect((await api(`${base}/live/status`, { cookie: bobCookie })).body).toEqual({
      listening: false,
      lastPollAt: null,
      working: 0,
      calledAt: null,
      callFailedAt: null,
      routine: false,
    })
    // The preferences are the signed-in user's own.
    expect(
      (
        await api(`${base}/preferences`, {
          method: 'PATCH',
          cookie: bobCookie,
          json: { theme: 'dark' },
        })
      ).status,
    ).toBe(200)
    expect(await server.users.preferences(aliceId)).toEqual({})
  })

  it('refuses every change from a guest with 403 and changes nothing', async () => {
    const reviews = server.service.reviews
    const threads = await reviews.threadsForSession(aliceId, session.id)
    const tours = await reviews.toursForSession(aliceId, session.id)
    const stored = await reviews.getSession(aliceId, session.id)
    const requests = github.requests.length
    for (const route of mutatingRoutes(session.id, threads[0])) {
      const res = await api(route.path, { ...route, cookie: bobCookie })
      expect({ route, status: res.status, error: res.body.error }).toEqual({
        route,
        status: 403,
        error: READ_ONLY_MESSAGE,
      })
    }
    expect(await reviews.threadsForSession(aliceId, session.id)).toEqual(threads)
    expect(await reviews.toursForSession(aliceId, session.id)).toEqual(tours)
    expect(await reviews.getSession(aliceId, session.id)).toEqual(stored)
    expect(await reviews.listSessions(bobId)).toEqual([])
    expect(github.requests.slice(requests).filter(request => !request.startsWith('GET'))).toEqual(
      [],
    )
  })

  it('should tell only the owner which answers are unread, also when a guest copies the session', async () => {
    const { reviews } = server.service
    const shared = (
      await reviews.findOrCreateSession({
        userId: aliceId,
        owner: 'acme',
        repo: 'widgets',
        kind: 'shas',
        prNumber: null,
        prMeta: null,
        baseSha: fixture.mainTip,
        headSha: fixture.head2,
      })
    ).session
    for (const body of ['Seen?', 'Not seen?']) {
      const asked = await reviews.createThread({
        userId: aliceId,
        sessionId: shared.id,
        filePath: 'src.ts',
        side: 'new',
        startLine: 7,
        endLine: 7,
        body,
        author: { name: 'alice', type: 'user' },
        kind: 'aside',
      })
      const answer = await reviews.addReply(
        aliceId,
        asked.id,
        'Yes.',
        { name: 'Agent', type: 'agent' },
        'aside',
      )
      if (body === 'Seen?') {
        const path = `/s/${shared.id}/api/threads/${asked.id}/seen`
        const mark = { method: 'PATCH', json: { commentId: answer.id } }
        expect((await api(path, { ...mark, cookie: bobCookie })).status).toBe(403)
        expect((await reviews.getThread(aliceId, asked.id))?.seenCommentId).toBeNull()
        expect((await api(path, { ...mark, cookie: aliceCookie })).status).toBe(200)
      }
    }

    async function unread(cookie: string, sessionId = shared.id): Promise<string[]> {
      const { body } = await api(`/s/${sessionId}/api/threads?session=${sessionId}`, { cookie })
      return (body as CommentThread[])
        .filter(thread => unreadAnswer(thread) !== null)
        .map(thread => thread.comments[0].body)
    }

    expect(await unread(aliceCookie)).toEqual(['Not seen?'])
    expect(await unread(bobCookie)).toEqual([])

    const { sessionId } = (
      await api(`/s/${shared.id}/api/copy`, { method: 'POST', cookie: bobCookie, json: {} })
    ).body as CopySessionResponse
    expect(sessionId).not.toBe(shared.id)
    expect(await unread(bobCookie, sessionId)).toEqual([])
    await reviews.deleteSession(bobId, sessionId)
    await reviews.deleteSession(aliceId, shared.id)
  })

  it('needs the full id from a guest', async () => {
    const prefix = session.id.slice(0, 8)
    expect((await api(`/s/${prefix}/`, { cookie: bobCookie })).status).toBe(404)
    expect((await api(`/s/${prefix}/api/info`, { cookie: bobCookie })).status).toBe(404)
    expect(await server.service.viewSession(bobId, prefix)).toBeNull()
    expect(await server.service.viewSession(aliceId, prefix)).toMatchObject({
      access: 'owner',
      session: { id: session.id },
    })
  })

  it('copies the review into the guest’s own session, and copies nothing a second time', async () => {
    const reviews = server.service.reviews
    // A step that no longer exists has no copy, so a thread asked on it is copied without one.
    await server.db.query('UPDATE threads SET tour_step_id = $1 WHERE id = $2', [
      'gone',
      postedThread.id,
    ])
    const sourceThreads = await reviews.threadsForSession(aliceId, session.id)
    const sourceTours = await reviews.toursForSession(aliceId, session.id)
    const requests = github.requests.length

    const res = await api(`/s/${session.id}/api/copy`, {
      method: 'POST',
      cookie: bobCookie,
      json: {},
    })
    expect(res.status).toBe(200)
    const answer = res.body as CopySessionResponse
    expect(answer.copied).toBe(true)
    expect(answer.url).toBe(`${server.base}/s/${answer.sessionId}/`)
    expect(github.requests).toHaveLength(requests)

    const copy = (await reviews.getSession(bobId, answer.sessionId))!
    expect(copy).toMatchObject({
      kind: 'pr',
      prNumber: 1,
      prMeta: session.prMeta,
      baseSha: session.baseSha,
      headSha: session.headSha,
      fileGroups: session.fileGroups,
      postedReview: null,
      updateFromSha: session.updateFromSha,
      stepsRemoved: session.stepsRemoved,
      review: {
        state: 'done',
        startedAt: session.review.startedAt,
        doneAt: session.review.doneAt,
        note: 'Read with care',
      },
    })

    const threads = await reviews.threadsForSession(bobId, copy.id)
    // The thread posted without a known GitHub comment comes along too, still marked as posted.
    const kept = sourceThreads
    expect(
      threads.find(thread => thread.comments[0].body === 'P2: posted without an id')?.submittedAt,
    ).not.toBeNull()
    expect(threads).toHaveLength(kept.length)

    function strip(thread: CommentThread): Record<string, unknown> {
      return {
        ...thread,
        id: undefined,
        sessionId: undefined,
        stepId: undefined,
        // In the copy every answer counts as seen; see the test on unread answers.
        seenCommentId: undefined,
        comments: thread.comments.map(comment => ({ ...comment, id: undefined, ask: undefined })),
      }
    }

    const posted = threads.find(thread => thread.githubCommentId === 4242)!
    expect(posted).toMatchObject({
      submittedAt: null,
      submittedReviewUrl: null,
      submittedHeadSha: null,
      submittedBody: null,
    })
    expect(strip(posted)).toEqual({
      ...strip(postedThread),
      submittedAt: null,
      submittedReviewUrl: null,
      submittedHeadSha: null,
      submittedBody: null,
    })
    expect(threads.filter(thread => thread !== posted).map(strip)).toEqual(
      kept.filter(thread => thread.id !== postedThread.id).map(strip),
    )
    expect(threads.map(thread => thread.status).sort()).toEqual([
      'dismissed',
      'open',
      'open',
      'open',
      'open',
    ])
    expect(
      threads.every(
        thread =>
          thread.sessionId === copy.id && !sourceThreads.some(source => source.id === thread.id),
      ),
    ).toBe(true)
    // The question was pending for alice's agent; bob's copy holds it as a plain comment.
    const asked = threads.find(thread => thread.comments[0].body === 'Why line seven?')!
    expect(sourceThreads.find(thread => thread.id === askThread.id)!.comments[0].ask).toBe(
      'pending',
    )
    expect(asked.comments[0].ask).toBeUndefined()
    expect(asked.comments[0].kind).toBe('aside')

    // A copied carried review names a head only alice's sessions have; bob's agent can still diff from it.
    await server.db.query('UPDATE sessions SET update_from_sha = $1 WHERE id = $2', [
      session.baseSha,
      copy.id,
    ])
    const carriedCopy = (await reviews.getSession(bobId, copy.id))!
    expect(await server.service.diffSince(carriedCopy, session.baseSha)).toContain('@@')
    await expect(server.service.diffSince(carriedCopy, 'f'.repeat(40))).rejects.toThrow(
      'since must be',
    )
    await server.db.query('UPDATE sessions SET update_from_sha = $1 WHERE id = $2', [
      session.updateFromSha,
      copy.id,
    ])

    const tours = await reviews.toursForSession(bobId, copy.id)

    function stripTour(tour: Tour): Record<string, unknown> {
      return {
        ...tour,
        id: undefined,
        sessionId: undefined,
        steps: tour.steps.map(step => ({ ...step, id: undefined, tourId: undefined })),
      }
    }

    expect(tours.map(stripTour)).toEqual(sourceTours.map(stripTour))
    expect(tours[0].steps.map(step => [step.kind, step.change])).toEqual([
      ['decision', null],
      ['interface', 'new'],
    ])
    // A question keeps its step, as the copy's step; one on a step that is gone has none.
    expect(sourceThreads.find(thread => thread.id === askThread.id)?.stepId).toBe(
      sourceTours[0].steps[0].id,
    )
    expect(asked.stepId).toBe(tours[0].steps[0].id)
    expect(threads.filter(thread => thread.id !== asked.id).map(thread => thread.stepId)).toEqual([
      null,
      null,
      null,
      null,
    ])

    // The source is unchanged.
    expect(await reviews.threadsForSession(aliceId, session.id)).toEqual(sourceThreads)
    expect(await reviews.toursForSession(aliceId, session.id)).toEqual(sourceTours)

    // Bob's copy is his own: he can change it, and the change stays out of alice's session.
    const own = `/s/${copy.id}/api`
    expect(
      ((await api(`${own}/info`, { cookie: bobCookie })).body as RepoInfoResponse).access,
    ).toBe('owner')
    expect(
      (
        await api(`${own}/threads/${posted.id}/status`, {
          method: 'PATCH',
          cookie: bobCookie,
          json: { status: 'dismissed' },
        })
      ).status,
    ).toBe(200)
    expect((await reviews.getThread(aliceId, postedThread.id))!.status).toBe('open')

    // A second copy finds bob's session holding work and leaves it alone.
    const before = await reviews.threadsForSession(bobId, copy.id)
    const again = (
      await api(`/s/${session.id}/api/copy`, { method: 'POST', cookie: bobCookie, json: {} })
    ).body as CopySessionResponse
    expect(again).toEqual({ sessionId: copy.id, url: answer.url, copied: false })
    expect(await reviews.threadsForSession(bobId, copy.id)).toEqual(before)
  })

  it('leaves the copier’s own work alone', async () => {
    const reviews = server.service.reviews
    const users = server.users
    const eveCookie = await login(server.base, 'eve@example.com')
    const eveId = (await users.findOrCreate('eve@example.com')).id
    await users.setGitHubToken(eveId, 'bob-token', 'bob-gh')
    const own = (
      await reviews.findOrCreateSession({
        userId: eveId,
        owner: session.owner,
        repo: session.repo,
        kind: session.kind,
        prNumber: session.prNumber,
        prMeta: session.prMeta,
        baseSha: session.baseSha,
        headSha: session.headSha,
      })
    ).session
    await reviews.createTour(eveId, own.id, 'Eve’s own', '')
    const answer = (
      await api(`/s/${session.id}/api/copy`, { method: 'POST', cookie: eveCookie, json: {} })
    ).body as CopySessionResponse
    expect(answer).toMatchObject({ sessionId: own.id, copied: false })
    expect(await reviews.threadsForSession(eveId, own.id)).toEqual([])
    expect((await reviews.toursForSession(eveId, own.id)).map(tour => tour.topic)).toEqual([
      'Eve’s own',
    ])
    expect(
      await reviews.copySessionReview(
        { userId: aliceId, sessionId: session.id },
        { userId: eveId, sessionId: own.id },
      ),
    ).toBe(false)

    // A walkthrough without steps is copied as well.
    const carols = (
      await reviews.findOrCreateSession({
        userId: carolId,
        owner: session.owner,
        repo: session.repo,
        kind: session.kind,
        prNumber: session.prNumber,
        prMeta: session.prMeta,
        baseSha: session.baseSha,
        headSha: session.headSha,
      })
    ).session
    expect(
      await reviews.copySessionReview(
        { userId: eveId, sessionId: own.id },
        { userId: carolId, sessionId: carols.id },
      ),
    ).toBe(true)
    expect(
      (await reviews.toursForSession(carolId, carols.id)).map(tour => [
        tour.topic,
        tour.steps.length,
      ]),
    ).toEqual([['Eve’s own', 0]])

    // The owner copying their own session gets the session itself back.
    const self = (
      await api(`/s/${session.id}/api/copy`, { method: 'POST', cookie: aliceCookie, json: {} })
    ).body as CopySessionResponse
    expect(self).toMatchObject({ sessionId: session.id, copied: false })
  })

  it('asks GitHub once per user and repository within the cache window', async () => {
    const service = server.service

    function repoCalls(): number {
      return github.requests.filter(request => request === 'GET /repos/acme/widgets').length
    }

    const frankId = (await server.users.findOrCreate('frank@example.com')).id
    await server.users.setGitHubToken(frankId, 'frank-token', null)
    const t = Date.now() + 60 * 60_000

    let calls = repoCalls()
    expect(await service.viewSession(frankId, session.id, t)).toBeNull()
    expect(await service.viewSession(frankId, session.id, t + 29_000)).toBeNull()
    expect(repoCalls()).toBe(calls + 1)
    expect(await service.viewSession(frankId, session.id, t + 31_000)).toBeNull()
    expect(repoCalls()).toBe(calls + 2)

    // Another token is asked about at once; a yes is then kept for five minutes.
    await server.users.setGitHubToken(frankId, 'bob-token', 'bob-gh')
    calls = repoCalls()
    expect(await service.viewSession(frankId, session.id, t + 40_000)).toMatchObject({
      access: 'guest',
    })
    for (const later of [1000, 60_000, 299_000]) {
      expect(await service.viewSession(frankId, session.id, t + 40_000 + later)).toMatchObject({
        access: 'guest',
      })
    }
    expect(repoCalls()).toBe(calls + 1)
    expect(await service.viewSession(frankId, session.id, t + 40_000 + 300_000)).toMatchObject({
      access: 'guest',
    })
    expect(repoCalls()).toBe(calls + 2)
  })
})
