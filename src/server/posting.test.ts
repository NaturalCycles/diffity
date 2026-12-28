import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type {
  GitHubDetails,
  PullCommentsResult,
  RepoInfoResponse,
  ReviewResult,
  CommentThread,
} from '../shared/api/index.js'
import type { ReviewSessionRecord } from './reviews.js'
import {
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
let prSession: ReviewSessionRecord
let shasSession: ReviewSessionRecord

let repoPulls: Record<number, { title: string; baseSha: string; headSha: string; author: string }>

async function post(
  sessionId: string,
  path: string,
  json: unknown,
  cookie = aliceCookie,
): Promise<{ status: number; body: any }> {
  const res = await fetch(`${server.base}/s/${sessionId}/api${path}`, {
    method: 'POST',
    headers: { cookie, 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin' },
    body: JSON.stringify(json),
  })
  return { status: res.status, body: await res.json() }
}

async function info(sessionId: string, cookie = aliceCookie): Promise<RepoInfoResponse> {
  return (
    await fetch(`${server.base}/s/${sessionId}/api/info`, { headers: { cookie } })
  ).json() as Promise<RepoInfoResponse>
}

beforeAll(async () => {
  fixture = makeFixture()
  repoPulls = {
    1: {
      title: 'Change line ten',
      baseSha: fixture.mainTip,
      headSha: fixture.head1,
      author: 'alice-gh',
    },
  }
  github = await startFakeGitHub([
    { owner: 'acme', name: 'widgets', private: true, tokens: ['alice-token'], pulls: repoPulls },
  ])
  github.logins['alice-token'] = 'alice-gh'
  dataDir = tempDir('posting')
  server = await startTestServer(dataDir, github.url, { remoteUrl: fixture.remoteUrl })
  aliceCookie = await login(server.base, 'alice@example.com')
  bobCookie = await login(server.base, 'bob@example.com')
  aliceId = (await server.users.findOrCreate('alice@example.com')).id
  await server.users.setGitHubToken(aliceId, 'alice-token')
  prSession = (await server.service.createSession(aliceId, { repo: 'acme/widgets', pr: 1 })).session
  shasSession = (
    await server.service.createSession(aliceId, {
      repo: 'acme/widgets',
      base: fixture.base,
      head: fixture.head2,
    })
  ).session
})

afterAll(async () => {
  await server.close()
  await github.close()
  removeDir(fixture.root)
  removeDir(dataDir)
})

async function finding(line: number, body: string): Promise<CommentThread> {
  return server.service.reviews.createThread({
    userId: aliceId,
    sessionId: prSession.id,
    filePath: 'src.ts',
    side: 'new',
    startLine: line,
    endLine: line,
    body,
    author: { name: 'Agent', type: 'agent' },
  })
}

describe('posting a review', () => {
  it('sends the findings GitHub can take in one review against the session head, and records them as sent', async () => {
    const onTen = await finding(10, 'P1: line ten changed without a test')
    const res = await post(prSession.id, '/github/create-review', {
      event: 'COMMENT',
      body: 'One finding.',
      comments: [
        {
          threadId: onTen.id,
          filePath: 'src.ts',
          side: 'RIGHT',
          endLine: 10,
          body: onTen.comments[0].body,
        },
        { filePath: 'README.md', side: 'RIGHT', endLine: 1, body: 'Not in the diff' },
        { filePath: 'src.ts', side: 'RIGHT', endLine: 30, body: 'Not a diff line' },
      ],
    })
    expect(res.status).toBe(200)
    const result = res.body as ReviewResult
    expect(result).toMatchObject({
      submitted: 1,
      submittedThreadIds: [onTen.id],
      skipped: 0,
      failed: 2,
      commitSha: fixture.head1,
    })
    expect(result.errors.join('\n')).toMatch(
      /README\.md — not in the pull request's diff[\s\S]*src\.ts:30/,
    )
    expect(result.reviewUrl).toContain('#pullrequestreview-')
    expect(github.postedReviews.at(-1)).toEqual({
      commit_id: fixture.head1,
      event: 'COMMENT',
      body: 'One finding.',
      comments: [{ path: 'src.ts', side: 'RIGHT', line: 10, body: onTen.comments[0].body }],
    })
    const sent = (await server.service.reviews.getThread(aliceId, onTen.id))!
    expect(sent).toMatchObject({
      submittedReviewUrl: result.reviewUrl,
      submittedHeadSha: fixture.head1,
      submittedBody: onTen.comments[0].body,
    })
    expect(sent.githubCommentId).toBe(result.commentIds[0].githubCommentId)
  })

  it('never sends a finding twice, and a comment review with nothing new posts nothing', async () => {
    const [sent] = await server.service.reviews.threadsForSession(aliceId, prSession.id)
    const before = github.postedReviews.length
    const res = await post(prSession.id, '/github/create-review', {
      event: 'COMMENT',
      comments: [
        {
          threadId: sent.id,
          filePath: 'src.ts',
          side: 'RIGHT',
          endLine: 10,
          body: 'Reworded since',
        },
      ],
    })
    expect(res.body).toMatchObject({ submitted: 0, skipped: 1, reviewUrl: null })
    expect(github.postedReviews).toHaveLength(before)
  })

  it('reports GitHub refusing the review without marking anything sent', async () => {
    const other = await finding(11, 'P2: another')
    github.failReviewWith = 422
    try {
      const res = await post(prSession.id, '/github/create-review', {
        event: 'REQUEST_CHANGES',
        comments: [
          {
            threadId: other.id,
            filePath: 'src.ts',
            side: 'RIGHT',
            endLine: 11,
            body: 'P2: another',
          },
        ],
      })
      expect(res.body).toMatchObject({ submitted: 0, failed: 1, accepted: false, reviewUrl: null })
      expect(res.body.errors[0]).toContain('Line could not be resolved')
      expect((await server.service.reviews.getThread(aliceId, other.id))!.submittedAt).toBeNull()
    } finally {
      github.failReviewWith = null
      await server.service.reviews.deleteThread(aliceId, other.id)
    }
  })

  it('refuses a session that is no pull request, a user without GitHub, an empty comment, and a moved head', async () => {
    expect((await post(shasSession.id, '/github/create-review', { event: 'APPROVE' })).status).toBe(
      400,
    )
    expect(
      (await post(prSession.id, '/github/create-review', { event: 'COMMENT', body: ' ' })).status,
    ).toBe(400)
    expect((await post(prSession.id, '/github/create-review', { event: 'LGTM' })).status).toBe(400)

    const bobId = (await server.users.findOrCreate('bob@example.com')).id
    const bobs = await server.service.reviews.findOrCreateSession({
      userId: bobId,
      owner: 'acme',
      repo: 'widgets',
      kind: 'pr',
      prNumber: 1,
      prMeta: null,
      baseSha: fixture.base,
      headSha: fixture.head1,
    })
    const refused = await post(
      bobs.session.id,
      '/github/create-review',
      { event: 'APPROVE' },
      bobCookie,
    )
    expect(refused.status).toBe(403)
    expect(refused.body.error).toContain('Connect GitHub first')
  })

  it('refuses a moved head with what it moved to, and posts against the reviewed commit when asked to anyway', async () => {
    repoPulls[1].headSha = fixture.head2
    try {
      const before = github.postedReviews.length
      const moved = await post(prSession.id, '/github/create-review', { event: 'APPROVE' })
      expect(moved.status).toBe(409)
      expect(moved.body).toMatchObject({
        code: 'moved_on',
        headSha: fixture.head2,
        sessionHeadSha: fixture.head1,
      })
      expect(moved.body.error).toContain('create_session { repo: "acme/widgets", pr: 1 }')
      expect(github.postedReviews).toHaveLength(before)

      const anyway = await post(prSession.id, '/github/create-review', {
        event: 'APPROVE',
        allowOutdated: true,
      })
      expect(anyway.status).toBe(200)
      expect(anyway.body).toMatchObject({ commitSha: fixture.head1 })
      expect(github.postedReviews.at(-1)).toMatchObject({
        commit_id: fixture.head1,
        event: 'APPROVE',
      })
    } finally {
      repoPulls[1].headSha = fixture.head1
    }
  })

  it('records on the session the last review GitHub took, a bare approval too, and nothing for one it refused', async () => {
    repoPulls[2] = {
      title: 'The same change again',
      baseSha: fixture.mainTip,
      headSha: fixture.head1,
      author: 'alice-gh',
    }
    const { session } = await server.service.reviews.findOrCreateSession({
      userId: aliceId,
      owner: 'acme',
      repo: 'widgets',
      kind: 'pr',
      prNumber: 2,
      prMeta: null,
      baseSha: fixture.mainTip,
      headSha: fixture.head1,
    })
    expect((await info(session.id)).postedReview).toBeNull()

    github.failReviewWith = 422
    try {
      expect(
        (await post(session.id, '/github/create-review', { event: 'APPROVE' })).body,
      ).toMatchObject({ reviewUrl: null })
    } finally {
      github.failReviewWith = null
    }
    expect((await info(session.id)).postedReview).toBeNull()

    const approved = await post(session.id, '/github/create-review', { event: 'APPROVE' })
    expect(approved.body.reviewUrl).toContain('#pullrequestreview-')
    const posted = (await info(session.id)).postedReview
    expect(posted).toEqual({
      url: approved.body.reviewUrl,
      event: 'APPROVE',
      at: expect.any(String),
    })

    const commented = await post(session.id, '/github/create-review', {
      event: 'COMMENT',
      body: 'A summary only.',
    })
    expect((await info(session.id)).postedReview).toMatchObject({
      url: commented.body.reviewUrl,
      event: 'COMMENT',
    })
    expect((await info(shasSession.id)).postedReview).toBeNull()
  })
})

describe('pulling comments', () => {
  it('brings in GitHub threads with their replies, resolves what the author resolved there, and leaves out lines this code lacks', async () => {
    const [sent] = await server.service.reviews.threadsForSession(aliceId, prSession.id)
    const base = {
      start_line: null,
      in_reply_to_id: null,
      created_at: '2026-09-03T10:00:00Z',
      pull: 1,
      review_id: null,
    }
    github.comments.push(
      {
        ...base,
        id: 1,
        path: 'src.ts',
        line: 12,
        side: 'RIGHT',
        body: 'Why?',
        user: { login: 'carol', type: 'User' },
      },
      {
        ...base,
        id: 2,
        path: 'src.ts',
        line: 12,
        side: 'RIGHT',
        body: 'Because',
        in_reply_to_id: 1,
        user: { login: 'ci-bot', type: 'Bot' },
      },
      {
        ...base,
        id: 3,
        path: 'added.ts',
        line: 40,
        side: 'RIGHT',
        body: 'Past the end',
        user: { login: 'carol', type: 'User' },
      },
    )
    github.resolved.add(sent.githubCommentId!)

    const res = await post(prSession.id, '/github/pull-comments', { sessionId: prSession.id })
    expect(res.status).toBe(200)
    expect(res.body as PullCommentsResult).toEqual({
      pulled: 1,
      skipped: 1,
      resolved: 1,
      resolutionUnavailable: false,
      unmapped: 1,
    })

    const threads = await server.service.reviews.threadsForSession(aliceId, prSession.id)
    expect(threads.find(t => t.id === sent.id)?.status).toBe('resolved')
    const pulled = threads.find(t => t.githubCommentId === 1)!
    expect(pulled).toMatchObject({ filePath: 'src.ts', side: 'new', startLine: 12, endLine: 12 })
    expect(pulled.comments.map(c => [c.author, c.body, c.createdAt])).toEqual([
      [{ name: 'carol', type: 'user' }, 'Why?', '2026-09-03T10:00:00.000Z'],
      [{ name: 'ci-bot', type: 'agent' }, 'Because', '2026-09-03T10:00:00.000Z'],
    ])
    expect(pulled.createdAt).toBe('2026-09-03T10:00:00.000Z')

    const again = await post(prSession.id, '/github/pull-comments', { sessionId: prSession.id })
    expect(again.body).toMatchObject({ pulled: 0, skipped: 2 })
  })

  it('refuses a body naming another session', async () => {
    expect(
      (await post(prSession.id, '/github/pull-comments', { sessionId: shasSession.id })).status,
    ).toBe(400)
  })
})

describe('GitHub details', () => {
  it('should say who the viewer is, whether they wrote the pull request, and what each review said', async () => {
    const res = await fetch(`${server.base}/s/${prSession.id}/api/github/details`, {
      headers: { cookie: aliceCookie },
    })
    const details = (await res.json()) as GitHubDetails
    expect(details).toMatchObject({
      prNumber: 1,
      viewerDidAuthor: true,
      viewerLogin: 'alice-gh',
      headSha: fixture.head1,
      prAuthor: 'alice-gh',
      reviewsUnknown: false,
    })
    expect(details.commentCount).toBe(github.comments.length)
    expect(details.reviews.map(review => [review.author, review.state])).toEqual([
      ['carol', 'APPROVED'],
      ['dave', 'COMMENTED'],
    ])
  })

  it('should keep what the session stored, and say that the reviews are unknown, when GitHub cannot be read', async () => {
    const reviews = vi
      .spyOn(server.service.github, 'reviews')
      .mockRejectedValue(new Error('GitHub is down'))
    try {
      const res = await fetch(`${server.base}/s/${prSession.id}/api/github/details`, {
        headers: { cookie: aliceCookie },
      })
      expect(await res.json()).toMatchObject({
        prBody: 'What the change is for',
        prAuthor: 'alice-gh',
        reviews: [],
        reviewsUnknown: true,
      })
    } finally {
      reviews.mockRestore()
    }
  })
})

describe('a pull request that moved on', () => {
  it('is current until the head moves, then advances to a session at the new head that the old one points to', async () => {
    expect((await info(prSession.id)).movedOn).toBeNull()
    const same = await post(prSession.id, '/advance', {})
    expect(same.body).toEqual({ sessionId: prSession.id, headSha: fixture.head1 })

    repoPulls[1].headSha = fixture.head2
    fixture.pushPull(fixture.head2)
    try {
      expect((await post(prSession.id, '/advance', {}, bobCookie)).status).toBe(404)
      const advanced = await post(prSession.id, '/advance', {})
      expect(advanced.status).toBe(200)
      expect(advanced.body.headSha).toBe(fixture.head2)
      expect(advanced.body.sessionId).not.toBe(prSession.id)

      expect((await info(prSession.id)).movedOn).toEqual({
        headSha: fixture.head2,
        sessionId: advanced.body.sessionId,
      })
      expect((await info(advanced.body.sessionId)).movedOn).toBeNull()
      expect((await post(prSession.id, '/advance', {})).body.sessionId).toBe(
        advanced.body.sessionId,
      )
    } finally {
      repoPulls[1].headSha = fixture.head1
      fixture.pushPull(fixture.head1)
    }
  })

  it('never moves a session of no pull request', async () => {
    const commits = (
      await server.service.createSession(aliceId, {
        repo: 'acme/widgets',
        base: fixture.mainTip,
        head: fixture.head2,
      })
    ).session
    expect((await post(commits.id, '/advance', {})).body).toEqual({
      sessionId: commits.id,
      headSha: fixture.head2,
    })
    expect((await info(commits.id)).movedOn).toBeNull()
  })
})

describe('continuing a review on GitHub', () => {
  // A user of their own, as a user has one session per pair of commits and Alice's pairs are taken.
  let carolCookie: string
  let carolId: string
  let session: ReviewSessionRecord

  beforeAll(async () => {
    carolCookie = await login(server.base, 'carol@example.com')
    carolId = (await server.users.findOrCreate('carol@example.com')).id
    await server.users.setGitHubToken(carolId, 'alice-token')
    repoPulls[3] = {
      title: 'A review to finish on GitHub',
      baseSha: fixture.mainTip,
      headSha: fixture.head1,
      author: 'dave-gh',
    }
    session = (
      await server.service.reviews.findOrCreateSession({
        userId: carolId,
        owner: 'acme',
        repo: 'widgets',
        kind: 'pr',
        prNumber: 3,
        prMeta: null,
        baseSha: fixture.mainTip,
        headSha: fixture.head1,
      })
    ).session
  })

  it('sends the review without an event, which leaves it pending, and records it as PENDING with the files page', async () => {
    const thread = await server.service.reviews.createThread({
      userId: carolId,
      sessionId: session.id,
      filePath: 'src.ts',
      side: 'new',
      startLine: 10,
      endLine: 10,
      body: 'P2: worth a look',
      author: { name: 'Agent', type: 'agent' },
    })
    const res = await post(
      session.id,
      '/github/create-review',
      {
        event: 'PENDING',
        body: 'Started here.',
        comments: [
          {
            threadId: thread.id,
            filePath: 'src.ts',
            side: 'RIGHT',
            endLine: 10,
            body: 'P2: worth a look',
          },
        ],
      },
      carolCookie,
    )
    const filesUrl = 'https://github.com/acme/widgets/pull/3/files'
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({
      accepted: true,
      submitted: 1,
      submittedThreadIds: [thread.id],
      reviewUrl: filesUrl,
    })
    const sent = github.postedReviews.at(-1)
    expect(sent).toEqual({
      commit_id: fixture.head1,
      body: 'Started here.',
      comments: [{ path: 'src.ts', side: 'RIGHT', line: 10, body: 'P2: worth a look' }],
    })
    expect(sent).not.toHaveProperty('event')
    expect((await info(session.id, carolCookie)).postedReview).toEqual({
      url: filesUrl,
      event: 'PENDING',
      at: expect.any(String),
    })
    expect((await server.service.reviews.getThread(carolId, thread.id))!.submittedReviewUrl).toBe(
      filesUrl,
    )
  })

  it('refuses an empty one, like a plain comment', async () => {
    const res = await post(
      session.id,
      '/github/create-review',
      { event: 'PENDING', body: ' ' },
      carolCookie,
    )
    expect(res.status).toBe(400)
    expect(res.body.error).toContain('needs a summary or at least one comment')
  })

  it('says a review is already in progress on GitHub when GitHub refuses a second, and records nothing', async () => {
    repoPulls[4] = {
      title: 'One pending review only',
      baseSha: fixture.mainTip,
      headSha: fixture.head2,
      author: 'dave-gh',
    }
    const { session: other } = await server.service.reviews.findOrCreateSession({
      userId: carolId,
      owner: 'acme',
      repo: 'widgets',
      kind: 'pr',
      prNumber: 4,
      prMeta: null,
      baseSha: fixture.mainTip,
      headSha: fixture.head2,
    })
    const thread = await server.service.reviews.createThread({
      userId: carolId,
      sessionId: other.id,
      filePath: 'src.ts',
      side: 'new',
      startLine: 6,
      endLine: 6,
      body: 'P3: a nit',
      author: { name: 'Agent', type: 'agent' },
    })
    github.failReviewWith = 422
    github.failReviewError = 'User can only have one pending review per pull request'
    try {
      const res = await post(
        other.id,
        '/github/create-review',
        {
          event: 'PENDING',
          comments: [
            {
              threadId: thread.id,
              filePath: 'src.ts',
              side: 'RIGHT',
              endLine: 6,
              body: 'P3: a nit',
            },
          ],
        },
        carolCookie,
      )
      expect(res.status).toBe(409)
      expect(res.body).toEqual({
        error:
          'You already have a review in progress on GitHub. Submit or discard it there, then try again.',
        code: 'pending_exists',
        url: 'https://github.com/acme/widgets/pull/4/files',
      })
    } finally {
      github.failReviewWith = null
      github.failReviewError = 'Line could not be resolved'
    }
    expect((await info(other.id, carolCookie)).postedReview).toBeNull()
    expect((await server.service.reviews.getThread(carolId, thread.id))!.submittedAt).toBeNull()
  })

  /** Pulls from GitHub as Carol, which first looks up her pending review there. */
  async function pullFromGitHub(sessionId: string): Promise<void> {
    expect(
      (await post(sessionId, '/github/pull-comments', { sessionId }, carolCookie)).status,
    ).toBe(200)
  }

  async function carolsSession(
    prNumber: number,
    baseSha: string,
    headSha: string,
  ): Promise<ReviewSessionRecord> {
    repoPulls[prNumber] = { title: `Pull ${prNumber}`, baseSha, headSha, author: 'dave-gh' }
    return (
      await server.service.reviews.findOrCreateSession({
        userId: carolId,
        owner: 'acme',
        repo: 'widgets',
        kind: 'pr',
        prNumber,
        prMeta: null,
        baseSha,
        headSha,
      })
    ).session
  }

  async function carolsFinding(
    sessionId: string,
    line: number,
    body: string,
  ): Promise<CommentThread> {
    return server.service.reviews.createThread({
      userId: carolId,
      sessionId,
      filePath: 'src.ts',
      side: 'new',
      startLine: line,
      endLine: line,
      body,
      author: { name: 'Agent', type: 'agent' },
    })
  }

  it('forgets a review discarded on GitHub, so its comments can be posted again', async () => {
    const discarded = await carolsSession(5, fixture.base, fixture.head1)
    const thread = await carolsFinding(discarded.id, 10, 'P2: send me again')
    const comment = {
      threadId: thread.id,
      filePath: 'src.ts',
      side: 'RIGHT',
      endLine: 10,
      body: 'P2: send me again',
    }
    expect(
      (
        await post(
          discarded.id,
          '/github/create-review',
          { event: 'PENDING', comments: [comment] },
          carolCookie,
        )
      ).body,
    ).toMatchObject({ accepted: true, submitted: 1 })
    const pending = github.pendingReviews.find(review => review.pull === 5)
    expect(pending).toBeDefined()

    github.pendingReviews = github.pendingReviews.filter(review => review !== pending)
    github.comments = github.comments.filter(one => one.review_id !== pending?.id)
    await pullFromGitHub(discarded.id)

    expect((await info(discarded.id, carolCookie)).postedReview).toBeNull()
    expect(await server.service.reviews.getThread(carolId, thread.id)).toMatchObject({
      submittedAt: null,
      submittedReviewUrl: null,
      githubCommentId: null,
    })
    const again = await post(
      discarded.id,
      '/github/create-review',
      { event: 'COMMENT', comments: [comment] },
      carolCookie,
    )
    expect(again.body).toMatchObject({ accepted: true, submitted: 1, skipped: 0 })
  })

  it('keeps the marks of a review submitted on GitHub, and takes the verdict it was submitted with', async () => {
    const pending = github.pendingReviews.find(review => review.pull === 3)
    expect(pending).toBeDefined()
    if (!pending) {
      return
    }
    pending.state = 'APPROVED'
    const [thread] = await server.service.reviews.threadsForSession(carolId, session.id)
    await pullFromGitHub(session.id)

    expect((await info(session.id, carolCookie)).postedReview).toMatchObject({
      event: 'APPROVE',
      url: pending.htmlUrl,
    })
    expect((await server.service.reviews.getThread(carolId, thread.id))?.submittedAt).not.toBeNull()
  })

  it('frees a comment whose draft was deleted from a review still pending on GitHub', async () => {
    const drafts = await carolsSession(6, fixture.base, fixture.head2)
    const deleted = await carolsFinding(drafts.id, 6, 'P3: deleted on GitHub')
    const kept = await carolsFinding(drafts.id, 7, 'P3: kept on GitHub')
    const res = await post(
      drafts.id,
      '/github/create-review',
      {
        event: 'PENDING',
        comments: [deleted, kept].map(thread => ({
          threadId: thread.id,
          filePath: 'src.ts',
          side: 'RIGHT',
          endLine: thread.endLine,
          body: thread.comments[0].body,
        })),
      },
      carolCookie,
    )
    expect(res.body).toMatchObject({ accepted: true, submitted: 2 })
    const deletedId = (await server.service.reviews.getThread(carolId, deleted.id))?.githubCommentId
    expect(deletedId).toBeTypeOf('number')

    github.comments = github.comments.filter(one => one.id !== deletedId)
    await pullFromGitHub(drafts.id)

    expect((await server.service.reviews.getThread(carolId, deleted.id))?.submittedAt).toBeNull()
    expect((await server.service.reviews.getThread(carolId, kept.id))?.submittedAt).not.toBeNull()
    expect((await info(drafts.id, carolCookie)).postedReview).toMatchObject({ event: 'PENDING' })
  })
})

describe('the drafts of a pending review', () => {
  interface Reader {
    id: string
    cookie: string
  }
  let erin: Reader
  let gina: Reader

  beforeAll(async () => {
    erin = await reader('erin@example.com')
    gina = await reader('gina@example.com')
  })

  it('frees a finding carried to a newer session once the pending review it went in is discarded', async () => {
    const older = await sessionOf(erin, 7, fixture.mainTip, fixture.head1)
    const thread = await findingIn(erin, older.id, 10, 'P2: carried to the next head')
    await sendPending(erin, older.id, [thread])
    const newer = await sessionOf(erin, 7, fixture.mainTip, fixture.head2)
    expect(await server.service.reviews.moveOpenWork(erin.id, [older.id], newer.id)).toEqual([
      thread.id,
    ])

    discard(7)
    await pullFromGitHub(erin, newer.id)

    expect(await server.service.reviews.getThread(erin.id, thread.id)).toMatchObject({
      sessionId: newer.id,
      submittedAt: null,
      submittedReviewUrl: null,
      githubCommentId: null,
    })
    expect((await server.service.reviews.getSession(erin.id, older.id))?.postedReview).toBeNull()
  })

  it('frees a draft deleted on GitHub before the review was submitted, and keeps the rest sent', async () => {
    const session = await sessionOf(erin, 8, fixture.base, fixture.head2)
    const deleted = await findingIn(erin, session.id, 6, 'P3: deleted before submitting')
    const kept = await findingIn(erin, session.id, 7, 'P3: submitted')
    await sendPending(erin, session.id, [deleted, kept])
    const deletedId = (await server.service.reviews.getThread(erin.id, deleted.id))?.githubCommentId
    expect(deletedId).toBeTypeOf('number')

    github.comments = github.comments.filter(one => one.id !== deletedId)
    const review = github.pendingReviews.find(one => one.pull === 8)
    expect(review).toBeDefined()
    if (review) {
      review.state = 'COMMENTED'
    }
    await pullFromGitHub(erin, session.id)

    expect((await server.service.reviews.getThread(erin.id, deleted.id))?.submittedAt).toBeNull()
    expect((await server.service.reviews.getThread(erin.id, kept.id))?.submittedAt).not.toBeNull()
    expect((await info(session.id, erin.cookie)).postedReview).toMatchObject({
      event: 'COMMENT',
      url: review?.htmlUrl,
    })
  })

  it('copies a draft of a review still pending as unsent, as only its author sees it on GitHub', async () => {
    const source = await sessionOf(erin, 10, fixture.base, fixture.head1)
    const draft = await findingIn(erin, source.id, 10, 'P2: still a draft')
    await sendPending(erin, source.id, [draft])
    const frank = (await server.users.findOrCreate('frank@example.com')).id
    const { session: destination } = await server.service.reviews.findOrCreateSession({
      userId: frank,
      owner: 'acme',
      repo: 'widgets',
      kind: 'pr',
      prNumber: 10,
      prMeta: null,
      baseSha: fixture.base,
      headSha: fixture.head1,
    })

    expect(
      await server.service.reviews.copySessionReview(
        { userId: erin.id, sessionId: source.id },
        { userId: frank, sessionId: destination.id },
      ),
    ).toBe(true)

    const [copy] = await server.service.reviews.threadsForSession(frank, destination.id)
    expect(copy).toMatchObject({
      submittedAt: null,
      submittedReviewUrl: null,
      submittedBody: null,
      githubCommentId: null,
    })
  })

  it('leaves the drafts of a newer pending review alone when reconciling with a session loaded before it', async () => {
    const session = await sessionOf(gina, 11, fixture.base, fixture.head2)
    const first = await findingIn(gina, session.id, 6, 'P3: in the first review')
    await sendPending(gina, session.id, [first])
    const stale = await server.service.reviews.getSession(gina.id, session.id)
    const second = await findingIn(gina, session.id, 7, 'P3: in the second review')
    await sendPending(gina, session.id, [second])

    expect(stale).not.toBeNull()
    if (stale) {
      await server.service.pullComments(stale)
    }

    expect((await server.service.reviews.getThread(gina.id, first.id))?.submittedAt).not.toBeNull()
    expect((await server.service.reviews.getThread(gina.id, second.id))?.submittedAt).not.toBeNull()
  })

  async function reader(email: string): Promise<Reader> {
    const cookie = await login(server.base, email)
    const id = (await server.users.findOrCreate(email)).id
    await server.users.setGitHubToken(id, 'alice-token')
    return { id, cookie }
  }

  async function sessionOf(
    who: Reader,
    prNumber: number,
    baseSha: string,
    headSha: string,
  ): Promise<ReviewSessionRecord> {
    repoPulls[prNumber] = { title: `Pull ${prNumber}`, baseSha, headSha, author: 'dave-gh' }
    return (
      await server.service.reviews.findOrCreateSession({
        userId: who.id,
        owner: 'acme',
        repo: 'widgets',
        kind: 'pr',
        prNumber,
        prMeta: null,
        baseSha,
        headSha,
      })
    ).session
  }

  async function findingIn(
    who: Reader,
    sessionId: string,
    line: number,
    body: string,
  ): Promise<CommentThread> {
    return server.service.reviews.createThread({
      userId: who.id,
      sessionId,
      filePath: 'src.ts',
      side: 'new',
      startLine: line,
      endLine: line,
      body,
      author: { name: 'Agent', type: 'agent' },
    })
  }

  async function sendPending(
    who: Reader,
    sessionId: string,
    threads: { id: string; endLine: number; comments: { body: string }[] }[],
  ): Promise<void> {
    const res = await post(
      sessionId,
      '/github/create-review',
      {
        event: 'PENDING',
        comments: threads.map(thread => ({
          threadId: thread.id,
          filePath: 'src.ts',
          side: 'RIGHT',
          endLine: thread.endLine,
          body: thread.comments[0].body,
        })),
      },
      who.cookie,
    )
    expect(res.body).toMatchObject({ accepted: true, submitted: threads.length })
  }

  /** Discards the pull request's pending review on GitHub, with its draft comments. */
  function discard(prNumber: number): void {
    const review = github.pendingReviews.find(one => one.pull === prNumber)
    expect(review).toBeDefined()
    github.pendingReviews = github.pendingReviews.filter(one => one !== review)
    github.comments = github.comments.filter(one => one.review_id !== review?.id)
  }

  async function pullFromGitHub(who: Reader, sessionId: string): Promise<void> {
    expect((await post(sessionId, '/github/pull-comments', { sessionId }, who.cookie)).status).toBe(
      200,
    )
  }
})
