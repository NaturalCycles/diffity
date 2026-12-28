import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { GENERAL_THREAD_FILE_PATH } from '../shared/api/index.js'
import type { NextPullResponse, PostedReviewEvent, TourStepKind } from '../shared/api/index.js'
import { sessionBadge } from './session-state.js'
import type { SessionBadgeKind, SessionState } from './session-state.js'
import {
  fakeUiDir,
  login,
  makeFixture,
  removeDir,
  startFakeGitHub,
  startTestServer,
} from './test/helpers.js'
import type { FakeGitHub, FakeReviewRequest, Fixture, TestServer } from './test/helpers.js'

describe('sessionBadge', () => {
  const DONE: SessionState = {
    review: 'done',
    moved: false,
    carried: false,
    posted: null,
    total: 12,
    decided: 0,
    newSincePost: false,
  }

  it.each([
    { name: 'no review was asked for', state: { review: 'none', total: 0 }, expected: null },
    {
      name: 'the pull request moved on, whatever else is true',
      state: { moved: true, review: 'reviewing', posted: 'APPROVE' },
      expected: { kind: 'new-commits', label: 'New commits' },
    },
    {
      name: 'the review waits for an agent',
      state: { review: 'queued' },
      expected: { kind: 'reviewing', label: 'Reviewing' },
    },
    {
      name: 'an agent took the review',
      state: { review: 'claimed' },
      expected: { kind: 'reviewing', label: 'Reviewing' },
    },
    {
      name: 'an agent reviews again after a post',
      state: { review: 'reviewing', posted: 'COMMENT', decided: 5 },
      expected: { kind: 'reviewing', label: 'Reviewing' },
    },
    {
      name: 'no agent took the review',
      state: { review: 'stale', decided: 5 },
      expected: { kind: 'not-picked-up', label: 'Not picked up' },
    },
    {
      name: 'nothing is decided',
      state: {},
      expected: { kind: 'ready-to-read', label: 'Ready to read' },
    },
    {
      name: 'the agent found nothing',
      state: { total: 0 },
      expected: { kind: 'ready-to-read', label: 'Ready to read' },
    },
    {
      name: 'findings came without a review run',
      state: { review: 'none' },
      expected: { kind: 'ready-to-read', label: 'Ready to read' },
    },
    {
      name: 'some are decided',
      state: { decided: 3 },
      expected: { kind: 'in-progress', label: '3 of 12 decided' },
    },
    {
      name: 'all are decided',
      state: { decided: 12 },
      expected: { kind: 'ready-to-post', label: 'Ready to post' },
    },
    {
      name: 'all are decided, but no agent reviewed the newer commits',
      state: { carried: true, review: 'none', decided: 12 },
      expected: { kind: 'new-commits', label: 'New commits' },
    },
    {
      name: 'an earlier review without any item is all there is for the newer commits',
      state: { carried: true, review: 'none', total: 0 },
      expected: { kind: 'new-commits', label: 'New commits' },
    },
    {
      name: 'some of an earlier review are decided',
      state: { carried: true, review: 'none', decided: 3 },
      expected: { kind: 'in-progress', label: '3 of 12 decided' },
    },
    {
      name: 'an approval was posted for the newer commits as well',
      state: { carried: true, review: 'none', decided: 12, posted: 'APPROVE' },
      expected: { kind: 'posted', label: 'Approved' },
    },
    {
      name: 'an approval was posted with items left undecided',
      state: { decided: 3, posted: 'APPROVE' },
      expected: { kind: 'posted', label: 'Approved' },
    },
    {
      name: 'changes were requested',
      state: { decided: 12, posted: 'REQUEST_CHANGES' },
      expected: { kind: 'posted', label: 'Changes requested' },
    },
    {
      name: 'comments were posted',
      state: { decided: 12, posted: 'COMMENT' },
      expected: { kind: 'posted', label: 'Comments posted' },
    },
    {
      name: 'the comments wait in a pending review',
      state: { decided: 12, posted: 'PENDING' },
      expected: { kind: 'posted', label: 'Sent to GitHub' },
    },
    {
      name: 'a review without any item was approved',
      state: { total: 0, posted: 'APPROVE' },
      expected: { kind: 'posted', label: 'Approved' },
    },
    {
      name: 'something new came after the post',
      state: { decided: 11, posted: 'APPROVE', newSincePost: true },
      expected: { kind: 'in-progress', label: '11 of 12 decided' },
    },
    {
      name: 'something new came after the post and is decided',
      state: { decided: 12, posted: 'APPROVE', newSincePost: true },
      expected: { kind: 'ready-to-post', label: 'Ready to post' },
    },
    {
      name: 'the reader wrote a comment after they approved a review without any item',
      state: { total: 0, posted: 'APPROVE', newSincePost: true },
      expected: { kind: 'ready-to-post', label: 'Ready to post' },
    },
    {
      name: 'the reader wrote a comment after they posted on commits no agent reviewed',
      state: { carried: true, review: 'none', decided: 12, posted: 'COMMENT', newSincePost: true },
      expected: { kind: 'ready-to-post', label: 'Ready to post' },
    },
  ] satisfies {
    name: string
    state: Partial<SessionState>
    expected: { kind: SessionBadgeKind; label: string } | null
  }[])('should say $expected.label when $name', ({ state, expected }) => {
    const badge = sessionBadge({ ...DONE, ...state })
    expect(badge && { kind: badge.kind, label: badge.label }).toEqual(expected)
  })
})

describe('the reader’s progress on the server', () => {
  const AFTER_THE_POST = '2099-01-01T00:00:00.000Z'
  let fixture: Fixture
  let github: FakeGitHub
  let server: TestServer
  let pulls: Record<number, { title: string; baseSha: string; headSha: string }>
  let alice: Person
  let bob: Person
  /** Alice's session of pull request 1 at its first head. */
  let sid: string
  /** The tokens that may read the repository. */
  const tokens: string[] = []

  interface Person {
    id: string
    cookie: string
  }

  beforeAll(async () => {
    fixture = makeFixture()
    pulls = {
      1: { title: 'Change line ten', baseSha: fixture.mainTip, headSha: fixture.head1 },
      9: { title: 'Orphan', baseSha: fixture.mainTip, headSha: fixture.orphan },
    }
    github = await startFakeGitHub([
      { owner: 'acme', name: 'widgets', private: true, tokens, pulls },
    ])
    server = await startTestServer(fixture.root, github.url, {
      remoteUrl: fixture.remoteUrl,
      uiDir: fakeUiDir(fixture.root),
    })
    alice = await person('alice')
    bob = await person('bob')
    await waitFor(bob, [])
  })

  beforeEach(async () => {
    await server.db.query('DELETE FROM sessions')
    movePullTo(fixture.head1)
    await waitFor(alice, [request(1, 'Change line ten')])
    sid = await createSession(alice, 1)
    await finishReview(sid)
  })

  afterAll(async () => {
    await server.close()
    await github.close()
    removeDir(fixture.root)
  })

  describe('on the Sessions page', () => {
    it.each([
      {
        name: 'a review that waits for an agent',
        prepare: async () => {
          await server.live.queueReview(alice.id, sid)
        },
        badge: 'progress: Reviewing',
      },
      {
        name: 'a review no agent took',
        prepare: async () => {
          await server.live.queueReview(alice.id, sid)
          await server.db.query("UPDATE live_requests SET created_at = '2026-01-01T00:00:00Z'")
        },
        badge: 'danger: Not picked up',
      },
      { name: 'a finished review', prepare: async () => {}, badge: 'progress: Ready to read' },
      {
        name: 'a review partly decided',
        prepare: async ({ keys }) => {
          await decide(alice, sid, [
            keys[0],
            `kept:${keys[0]}`,
            keys[1],
            'viewed:src.ts',
            'finding:gone',
          ])
        },
        badge: 'progress: 2 of 4 decided',
      },
      {
        name: 'a review all decided',
        prepare: async ({ keys }) => decide(alice, sid, keys),
        badge: 'progress: Ready to post',
      },
      {
        name: 'an approval',
        prepare: async () => posted('APPROVE'),
        badge: 'done: Approved',
      },
      {
        name: 'requested changes',
        prepare: async () => posted('REQUEST_CHANGES'),
        badge: 'done: Changes requested',
      },
      {
        name: 'posted comments',
        prepare: async () => posted('COMMENT'),
        badge: 'done: Comments posted',
      },
      {
        name: 'a pending review',
        prepare: async () => posted('PENDING'),
        badge: 'done: Sent to GitHub',
      },
      {
        name: 'a finding that came after the post',
        prepare: async ({ keys }) => {
          await decide(alice, sid, keys)
          await posted('APPROVE')
          await finding(sid, { createdAt: AFTER_THE_POST })
        },
        badge: 'progress: 4 of 5 decided',
      },
      {
        name: 'a finding that came after the post and was kept',
        prepare: async ({ keys }) => {
          await decide(alice, sid, keys)
          await posted('APPROVE')
          const id = await finding(sid, { createdAt: AFTER_THE_POST })
          await decide(alice, sid, [`finding:${id}`, `kept:finding:${id}`])
        },
        badge: 'progress: Ready to post',
      },
      {
        name: 'a comment the reader wrote after the post',
        prepare: async ({ keys }) => {
          await decide(alice, sid, keys)
          await posted('APPROVE')
          await finding(sid, {
            createdAt: AFTER_THE_POST,
            author: { name: 'alice', type: 'user' },
          })
        },
        badge: 'progress: Ready to post',
      },
      {
        name: 'a finding that came after the post in an older talk with the agent',
        prepare: async ({ keys }) => {
          const id = await finding(sid, { author: { name: 'alice', type: 'user' }, kind: 'aside' })
          await decide(alice, sid, keys)
          await posted('APPROVE')
          const answer = await server.service.reviews.addReply(
            alice.id,
            id,
            'P2: A finding.',
            { name: 'Agent', type: 'agent' },
            'review',
            AFTER_THE_POST,
          )
          await server.service.reviews.markAnswerSeen(alice.id, id, answer.id)
          await decide(alice, sid, [`finding:${id}`, `kept:finding:${id}`])
        },
        badge: 'progress: Ready to post',
      },
      {
        name: 'a comment on the whole change the reader wrote after the post',
        prepare: async ({ keys }) => {
          await decide(alice, sid, keys)
          await posted('APPROVE')
          await finding(sid, {
            createdAt: AFTER_THE_POST,
            filePath: GENERAL_THREAD_FILE_PATH,
            author: { name: 'alice', type: 'user' },
          })
        },
        badge: 'progress: Ready to post',
      },
      {
        name: 'a note of the agent on the whole change after the post',
        prepare: async ({ keys }) => {
          await decide(alice, sid, keys)
          await posted('APPROVE')
          await finding(sid, { createdAt: AFTER_THE_POST, filePath: GENERAL_THREAD_FILE_PATH })
        },
        badge: 'done: Approved',
      },
      {
        name: 'a finding that came after the post and was marked not a problem',
        prepare: async ({ keys }) => {
          await decide(alice, sid, keys)
          await posted('APPROVE')
          const id = await finding(sid, { createdAt: AFTER_THE_POST })
          await server.db.query("UPDATE threads SET status = 'dismissed' WHERE id = $1", [id])
        },
        badge: 'done: Approved',
      },
      {
        name: 'a question to the agent after the post',
        prepare: async ({ keys }) => {
          await decide(alice, sid, keys)
          await posted('APPROVE')
          await finding(sid, {
            createdAt: AFTER_THE_POST,
            author: { name: 'alice', type: 'user' },
            kind: 'aside',
          })
        },
        badge: 'done: Approved',
      },
    ] satisfies {
      name: string
      prepare: (review: { keys: string[] }) => Promise<void>
      badge: string
    }[])('should show $name as "$badge" in both lists', async ({ prepare, badge }) => {
      await prepare({ keys: await writeReview(sid) })
      expect(await badges(alice)).toEqual([badge, badge])
    })

    it('should count the answers the reader has not seen next to the state, also without one, until they are seen', async () => {
      const { reviews } = server.service
      const you = { name: 'alice', type: 'user' as const }
      const agent = { name: 'Agent', type: 'agent' as const }
      const asked = await finding(sid)
      const question = await finding(sid, { author: you, kind: 'aside' })
      await reviews.addReply(alice.id, asked, 'Why?', you, 'aside')
      expect(await badges(alice)).toEqual(['progress: Ready to read', 'progress: Ready to read'])

      const answers = [
        { thread: asked, comment: await reviews.addReply(alice.id, asked, 'So.', agent, 'aside') },
        {
          thread: question,
          comment: await reviews.addReply(alice.id, question, 'So.', agent, 'aside'),
        },
      ]
      const both = ['progress: Ready to read', 'progress: 2 answers']
      expect(await badges(alice)).toEqual([...both, ...both])

      await seen(answers[0])
      const one = ['progress: Ready to read', 'progress: 1 answer']
      expect(await badges(alice)).toEqual([...one, ...one])
      await server.db.query("UPDATE threads SET status = 'resolved' WHERE id = $1", [asked])
      await server.db.query(
        'UPDATE sessions SET review_started_at = NULL, review_finished_at = NULL',
      )
      expect(await badges(alice)).toEqual(['progress: 1 answer', 'progress: 1 answer'])

      await seen(answers[1])
      expect(await badges(alice)).toEqual([])

      async function seen(answer: { thread: string; comment: { id: string } }): Promise<void> {
        const res = await patch(alice, `/s/${sid}/api/threads/${answer.thread}/seen`, {
          commentId: answer.comment.id,
        })
        expect(res.status).toBe(200)
      }
    })

    it('should show new commits in the pull request list, and the state of the session below it', async () => {
      await decide(alice, sid, await writeReview(sid))
      movePullTo(fixture.head2)
      await waitFor(alice, [request(1, 'Change line ten', '2099-01-01T00:00:00Z')])
      expect(await badges(alice)).toEqual(['attention: New commits', 'progress: Ready to post'])
    })

    it('should show no state for a session no agent reviewed, and one for a review that found nothing', async () => {
      expect(await badges(alice)).toEqual(['progress: Ready to read', 'progress: Ready to read'])
      await server.db.query(
        'UPDATE sessions SET review_started_at = NULL, review_finished_at = NULL',
      )
      expect(await badges(alice)).toEqual([])
    })

    it('should count the newest walkthrough and leave out what the reader does not decide', async () => {
      await writeReview(sid)
      await walkthrough(sid, ['decision'])
      await finding(sid, { author: { name: 'alice', type: 'user' } })
      await finding(sid, { githubCommentId: 7 })
      const dismissed = await finding(sid)
      await server.db.query("UPDATE threads SET status = 'dismissed' WHERE id = $1", [dismissed])
      expect(await badges(alice)).toContain('progress: 1 of 4 decided')
    })

    it('should count an amended step as undecided until it is decided again', async () => {
      const keys = await writeReview(sid)
      await decide(alice, sid, keys)
      const stepId = keys[2].slice('step:'.length)
      await server.db.query(
        "UPDATE tour_steps SET change = 'changed', changed_head_sha = $1 WHERE id = $2",
        [fixture.head1, stepId],
      )
      expect(await badges(alice)).toContain('progress: 3 of 4 decided')
      await decide(alice, sid, [`step:${stepId}@${fixture.head1.slice(0, 7)}`])
      expect(await badges(alice)).toContain('progress: Ready to post')
    })

    it('should not count the decisions of a guest', async () => {
      await decide(bob, sid, await writeReview(sid))
      expect(await badges(alice)).toEqual(['progress: Ready to read', 'progress: Ready to read'])
      expect(await badges(bob)).toEqual([])
    })

    it('should not count a session of another user on the same pull request', async () => {
      const bobs = await createSession(bob, 1)
      await finishReview(bobs)
      await decide(bob, bobs, await writeReview(bobs))
      await decide(alice, sid, (await writeReview(sid)).slice(1))
      expect(await badges(bob)).toEqual(['progress: Ready to post'])
      expect(await badges(alice)).toEqual(['progress: 3 of 4 decided', 'progress: 3 of 4 decided'])
    })

    it('should name the commit of each session, and count the decisions of an earlier session in a newer one', async () => {
      movePullTo(fixture.head2)
      const newer = await createSession(alice, 1)
      await finishReview(newer)
      const [first] = await writeReview(newer)
      await decide(alice, sid, [first])

      const rows = await sessionRows(alice)
      expect(rows.map(row => row.meta)).toEqual([
        `acme/widgets · ${fixture.head2.slice(0, 7)} · updated just now`,
        `acme/widgets · ${fixture.head1.slice(0, 7)} · older commit · updated just now`,
      ])
      expect(rows[0].badge).toBe('progress: 1 of 4 decided')
      expect(
        await server.db.query('SELECT 1 FROM flow_decisions WHERE session_id = $1', [newer]),
      ).toEqual([])
    })

    it('should show new commits for a decided review that no agent has checked against them', async () => {
      await decide(alice, sid, await writeReview(sid))
      movePullTo(fixture.head2)
      const newer = await createSession(alice, 1)
      expect((await sessionRows(alice))[0].badge).toBe('attention: New commits')

      await finishReview(newer)
      expect((await sessionRows(alice))[0].badge).toBe('progress: Ready to post')
    })

    it('should show the progress of the example without a request to GitHub', async () => {
      const carol = await person('carol')
      const before = github.requests.length
      const opened = await post(carol, '/example')
      const example = sessionIn(opened)
      expect(await badges(carol)).toEqual(['progress: Ready to read'])

      const [thread] = await server.service.reviews.threadsForSession(carol.id, example)
      await decide(carol, example, [`finding:${thread.id}`])
      expect(await badges(carol)).toEqual([expect.stringMatching(/^progress: 1 of \d+ decided$/)])
      expect(github.requests).toHaveLength(before)
    })
  })

  describe('the next pull request to review', () => {
    it('should name the first other one that waits for the reader, with how many more there are', async () => {
      await waitFor(alice, [
        request(1, 'Change line ten'),
        request(9, 'Orphan', '2026-10-05T09:15:00Z'),
        request(12, 'Another'),
      ])
      expect(await nextPull(alice, sid)).toEqual({
        next: {
          owner: 'acme',
          repo: 'widgets',
          number: 9,
          title: 'Orphan',
          author: 'octocat',
          updatedAt: '2026-10-05T09:15:00Z',
          session: null,
        },
        more: 1,
        agentReachable: false,
      })
    })

    it('should lead to the session that has a review to read or go on with', async () => {
      await waitFor(alice, [request(12, 'Another'), request(9, 'Orphan')])
      const ninth = await createSession(alice, 9)
      await finishReview(ninth)
      const [first] = await writeReview(ninth)
      expect((await nextPull(alice, sid)).next).toMatchObject({
        number: 9,
        session: { id: ninth, started: false },
      })
      await decide(alice, ninth, [first])
      expect((await nextPull(alice, sid)).next?.session).toEqual({ id: ninth, started: true })
    })

    it('should say that nothing else waits, and that an agent can be asked', async () => {
      await server.users.setRoutine(alice.id, 'https://api.example/fire', 'sk-routine')
      try {
        expect(await nextPull(alice, sid)).toEqual({ next: null, more: 0, agentReachable: true })
      } finally {
        await server.users.setRoutine(alice.id, null, null)
      }
    })

    it('should be refused on the example, and to a user without GitHub access, without a request to GitHub', async () => {
      const dave = await person('dave')
      const example = sessionIn(await post(dave, '/example'))
      const before = github.requests.length
      const refused = await get(dave, `/s/${example}/api/next-pull`)
      expect(refused.status).toBe(403)
      expect(await refused.json()).toEqual({
        error: 'This is an example, so no pull request follows it.',
      })

      await server.users.setGitHubToken(alice.id, null)
      expect((await get(alice, `/s/${sid}/api/next-pull`)).status).toBe(403)
      expect(github.requests).toHaveLength(before)
    })

    it('should answer another user from their own list', async () => {
      await waitFor(bob, [request(12, 'For Bob')])
      expect((await nextPull(bob, sid)).next?.title).toBe('For Bob')
    })
  })

  /** Two findings, a decision, an interface change and a stop, and the keys the reader's decisions on them have. */
  async function writeReview(sessionId: string): Promise<string[]> {
    const findings = [await finding(sessionId), await finding(sessionId)]
    const steps = await walkthrough(sessionId, ['decision', 'interface', 'stop'])
    return [...findings.map(id => `finding:${id}`), ...steps.slice(0, 2).map(id => `step:${id}`)]
  }

  async function finding(
    sessionId: string,
    overrides: Partial<Parameters<typeof server.service.reviews.createThread>[0]> = {},
  ): Promise<string> {
    const thread = await server.service.reviews.createThread({
      userId: await ownerOf(sessionId),
      sessionId,
      filePath: 'src.ts',
      side: 'new',
      startLine: 10,
      endLine: 10,
      body: 'P2: A finding.',
      author: { name: 'Agent', type: 'agent' },
      ...overrides,
    })
    return thread.id
  }

  async function walkthrough(sessionId: string, kinds: TourStepKind[]): Promise<string[]> {
    const { reviews } = server.service
    const userId = await ownerOf(sessionId)
    const tour = await reviews.createTour(userId, sessionId, 'Walkthrough', '')
    const ids: string[] = []
    for (const kind of kinds) {
      const step = await reviews.addTourStep(userId, tour.id, {
        filePath: 'src.ts',
        startLine: 10,
        endLine: 10,
        body: '',
        annotation: kind,
        kind,
      })
      ids.push(step.id)
    }
    return ids
  }

  async function ownerOf(sessionId: string): Promise<string> {
    const [row] = await server.db.query<{ user_id: string }>(
      'SELECT user_id FROM sessions WHERE id = $1',
      [sessionId],
    )
    return row.user_id
  }

  async function posted(event: PostedReviewEvent): Promise<void> {
    await server.service.reviews.recordPostedReview(alice.id, sid, { id: 1, url: null, event })
  }

  async function finishReview(sessionId: string): Promise<void> {
    await server.db.query(
      'UPDATE sessions SET review_started_at = $1, review_finished_at = $2 WHERE id = $3',
      ['2026-10-03T10:00:00Z', '2026-10-03T10:05:00Z', sessionId],
    )
  }

  async function decide(who: Person, sessionId: string, add: string[]): Promise<void> {
    const res = await patch(who, `/s/${sessionId}/api/decisions`, { add })
    expect(res.status).toBe(200)
  }

  async function patch(who: Person, path: string, body: unknown): Promise<Response> {
    return fetch(`${server.base}${path}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
      headers: {
        cookie: who.cookie,
        'Content-Type': 'application/json',
        'Sec-Fetch-Site': 'same-origin',
      },
    })
  }

  /** Every badge of the page's lists, as "<colour>: <label>", from the page's refresh. */
  async function badges(who: Person): Promise<string[]> {
    return badgesIn(await sessionsBody(who))
  }

  async function sessionRows(who: Person): Promise<{ meta: string; badge: string | undefined }[]> {
    const html = await sessionsBody(who)
    const list = html.slice(html.indexOf('Your review sessions'))
    return list
      .split('<tr>')
      .filter(row => row.includes('row-meta'))
      .map(row => ({
        meta: (/<div class="row-meta">(.*?)<\/div>/s.exec(row)?.[1] ?? '').replaceAll(
          /<[^>]*>/g,
          '',
        ),
        badge: badgesIn(row)[0],
      }))
  }

  function badgesIn(html: string): string[] {
    return [
      ...html.matchAll(/<span class="badge badge-(\w+)" title="[^"]+\w">([^<]+)<\/span>/g),
    ].map(([, colour, label]) => `${colour}: ${label}`)
  }

  async function sessionsBody(who: Person): Promise<string> {
    const res = await get(who, '/sessions/body')
    expect(res.status).toBe(200)
    return res.text()
  }

  async function nextPull(who: Person, sessionId: string): Promise<NextPullResponse> {
    const res = await get(who, `/s/${sessionId}/api/next-pull`)
    expect(res.status).toBe(200)
    return (await res.json()) as NextPullResponse
  }

  async function get(who: Person, path: string): Promise<Response> {
    return fetch(`${server.base}${path}`, { headers: { cookie: who.cookie } })
  }

  async function post(who: Person, path: string): Promise<Response> {
    return fetch(`${server.base}${path}`, {
      method: 'POST',
      redirect: 'manual',
      headers: { cookie: who.cookie, 'Sec-Fetch-Site': 'same-origin' },
    })
  }

  function sessionIn(res: Response): string {
    return /^\/s\/([^/]+)\/$/.exec(res.headers.get('location') ?? '')?.[1] ?? ''
  }

  async function person(name: string): Promise<Person> {
    const cookie = await login(server.base, `${name}@example.com`)
    return { id: (await server.users.findOrCreate(`${name}@example.com`)).id, cookie }
  }

  /** What waits for the user's review. The token is a new one each time, because the server keeps the list per token. */
  async function waitFor(who: Person, requests: FakeReviewRequest[]): Promise<void> {
    const token = `token-${tokens.length}`
    tokens.push(token)
    github.reviewRequests[token] = requests
    await server.users.setGitHubToken(who.id, token, 'reader-gh')
  }

  async function createSession(who: Person, pr: number): Promise<string> {
    return (await server.service.createSession(who.id, { repo: 'acme/widgets', pr })).session.id
  }

  function movePullTo(headSha: string): void {
    pulls[1].headSha = headSha
    fixture.pushPull(headSha)
  }

  function request(
    number: number,
    title: string,
    updatedAt = '2026-10-03T09:15:00Z',
  ): FakeReviewRequest {
    return { owner: 'acme', repo: 'widgets', number, title, author: 'octocat', updatedAt }
  }
})
