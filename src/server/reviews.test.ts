import { randomBytes } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { CommentThread, ReviewRun } from '../shared/api/index.js'
import { unreadAnswer } from '../shared/review-items.js'
import type { Db } from './db.js'
import { REVIEW_STALE_MS } from './live.js'
import { AmbiguousIdError, Reviews, reviewRun } from './reviews.js'
import type { ReviewSessionRecord } from './reviews.js'
import { memoryDb } from './test/helpers.js'
import { Users, WEB_SESSION_MAX_AGE_SECONDS, WebSessions } from './users.js'

let db: Db
let reviews: Reviews
let users: Users
let alice: string
let bob: string
let session: ReviewSessionRecord

const agent = { name: 'Agent', type: 'agent' as const }

beforeEach(async () => {
  db = await memoryDb()
  reviews = new Reviews(db)
  users = new Users(db, randomBytes(32))
  alice = (await users.findOrCreate('Alice@Example.com', 'Alice')).id
  bob = (await users.findOrCreate('bob@example.com')).id
  session = (
    await reviews.findOrCreateSession({
      userId: alice,
      owner: 'acme',
      repo: 'widgets',
      kind: 'shas',
      prNumber: null,
      prMeta: null,
      baseSha: 'a'.repeat(40),
      headSha: 'b'.repeat(40),
    })
  ).session
})

afterEach(async () => {
  await db.close()
})

async function thread(userId = alice, sessionId = session.id): Promise<CommentThread> {
  return reviews.createThread({
    userId,
    sessionId,
    filePath: 'a.ts',
    side: 'new',
    startLine: 1,
    endLine: 2,
    body: 'Finding',
    author: agent,
  })
}

describe('users', () => {
  it('finds a user by normalised email', async () => {
    const again = await users.findOrCreate('alice@example.com')
    expect(again.id).toBe(alice)
    expect(again.name).toBe('Alice')
    expect(await users.get('missing')).toBeNull()
  })

  it('stores the GitHub token encrypted, and cannot read it back with another key', async () => {
    await users.setGitHubToken(alice, 'ghp_plaintext')
    expect(JSON.stringify(await db.query('SELECT * FROM users'))).not.toContain('ghp_plaintext')
    expect(await users.gitHubToken(alice)).toBe('ghp_plaintext')
    expect(await new Users(db, randomBytes(32)).gitHubToken(alice)).toBeNull()
    await users.setGitHubToken(alice, null)
    expect(await users.gitHubToken(alice)).toBeNull()
  })

  it('keeps only a hash of the web session cookie, and honours expiry and sign-out', async () => {
    const sessions = new WebSessions(db)
    const token = await sessions.create(alice, 1000)
    expect(JSON.stringify(await db.query('SELECT * FROM web_sessions'))).not.toContain(token)
    expect(await sessions.userFor(token, 2000)).toBe(alice)
    expect(await sessions.userFor(token, 1000 + WEB_SESSION_MAX_AGE_SECONDS * 1000 + 1)).toBeNull()
    expect(await sessions.userFor(undefined)).toBeNull()
    expect(await sessions.userFor('forged')).toBeNull()
    await sessions.destroy(token)
    await sessions.destroy(undefined)
    expect(await sessions.userFor(token, 2000)).toBeNull()
  })
})

describe('isolation', () => {
  it('hides every session, thread, comment and tour of another user', async () => {
    const t = await thread()
    const tour = await reviews.createTour(alice, session.id, 'Order', '')
    await reviews.addTourStep(alice, tour.id, {
      filePath: 'a.ts',
      startLine: 1,
      endLine: 1,
      body: '',
      annotation: '',
    })

    expect(await reviews.getSession(bob, session.id)).toBeNull()
    expect(await reviews.getSession(bob, session.id.slice(0, 8))).toBeNull()
    expect(await reviews.listSessions(bob)).toEqual([])
    expect(await reviews.getThread(bob, t.id)).toBeNull()
    expect(await reviews.threadsForSession(bob, session.id)).toEqual([])
    expect(await reviews.findComment(bob, t.comments[0].id)).toBeNull()
    expect(await reviews.getTour(bob, tour.id)).toBeNull()
    expect(await reviews.toursForSession(bob, session.id)).toEqual([])
  })

  it('lets no write of another user land', async () => {
    const t = await thread()
    const commentId = t.comments[0].id
    const tour = await reviews.createTour(alice, session.id, 'Order', '')

    await reviews.updateThreadStatus(bob, t.id, 'dismissed')
    await reviews.editComment(bob, commentId, 'hijacked')
    await reviews.deleteComment(bob, commentId)
    await reviews.deleteThread(bob, t.id)
    await reviews.deleteThreadsForSession(bob, session.id)
    await reviews.updateTourStatus(bob, tour.id, 'ready')
    await reviews.deleteTour(bob, tour.id)
    await reviews.startReview(bob, session.id, 'not mine')
    await reviews.moveOpenWork(bob, [session.id], session.id)
    await reviews.setFileGroups(bob, session.id, [{ title: 'Not mine', files: ['a.ts'] }])

    const after = (await reviews.getThread(alice, t.id))!
    expect(after.status).toBe('open')
    expect(after.comments[0].body).toBe('Finding')
    expect((await reviews.getTour(alice, tour.id))?.status).toBe('building')
    expect((await reviews.getSession(alice, session.id))?.review.state).toBe('none')
    expect((await reviews.getSession(alice, session.id))?.fileGroups).toBeNull()
  })
})

describe('ids', () => {
  it('accepts a full id or an 8-character prefix, and refuses an ambiguous one', async () => {
    const t = await thread()
    expect((await reviews.getThread(alice, t.id.slice(0, 8)))?.id).toBe(t.id)
    expect(await reviews.getThread(alice, t.id.slice(0, 7))).toBeNull()
    expect((await reviews.getSession(alice, session.id.slice(0, 8)))?.id).toBe(session.id)

    const first = await reviews.createTour(alice, session.id, 'One', '')
    await db.query("UPDATE tours SET id = 'abcdefgh-1' WHERE id = $1", [first.id])
    const second = await reviews.createTour(alice, session.id, 'Two', '')
    await db.query("UPDATE tours SET id = 'abcdefgh-2' WHERE id = $1", [second.id])
    await expect(reviews.getTour(alice, 'abcdefgh')).rejects.toThrow(AmbiguousIdError)
    expect((await reviews.getTour(alice, 'abcdefgh-2'))?.topic).toBe('Two')
    expect(await reviews.getTour(bob, 'abcdefgh')).toBeNull()
  })

  it('takes a prefix literally rather than as a pattern', async () => {
    await thread()
    expect(await reviews.getThread(alice, '%%%%%%%%')).toBeNull()
    expect(await reviews.getThread(alice, '________')).toBeNull()
  })
})

describe('threads', () => {
  it('reopens a finding when a person replies, not when an agent does', async () => {
    const t = await thread()
    await reviews.updateThreadStatus(alice, t.id, 'resolved', 'Fixed it', agent)
    await reviews.addReply(alice, t.id, 'Noted', agent, 'aside')
    expect((await reviews.getThread(alice, t.id))?.status).toBe('resolved')
    await reviews.addReply(alice, t.id, 'Not fixed', { name: 'Alice', type: 'user' })
    const after = (await reviews.getThread(alice, t.id))!
    expect(after.status).toBe('open')
    expect(after.comments.map(c => c.body)).toEqual(['Finding', 'Fixed it', 'Noted', 'Not fixed'])
    expect(after.comments[2].kind).toBe('aside')
    expect(await reviews.threadsForSession(alice, session.id, 'resolved')).toEqual([])
  })

  it('should mark an answer as seen for its owner only, never back to an older one, and not as an update of the session', async () => {
    const { id } = await thread()
    const other = await thread()
    await reviews.addReply(alice, id, 'Why?', { name: 'Alice', type: 'user' }, 'aside')
    const first = await reviews.addReply(alice, id, 'Because.', agent, 'aside')
    const second = await reviews.addReply(alice, id, 'And more.', agent, 'aside')

    async function seen(): Promise<string | null | undefined> {
      return (await reviews.getThread(alice, id))?.seenCommentId
    }

    await db.query(
      "UPDATE threads SET created_at = '2026-01-01T00:00:00Z', updated_at = '2026-01-01T00:00:00Z'",
    )
    const [before] = await reviews.listSessions(alice)
    expect(await seen()).toBeNull()

    await reviews.markAnswerSeen(bob, id, first.id)
    await reviews.markAnswerSeen(alice, other.id, first.id)
    await reviews.markAnswerSeen(alice, id, 'missing')
    expect(await seen()).toBeNull()
    expect((await reviews.getThread(alice, other.id))?.seenCommentId).toBeNull()

    await reviews.markAnswerSeen(alice, id, second.id)
    await reviews.markAnswerSeen(alice, id, first.id)
    expect(await seen()).toBe(second.id)
    expect((await reviews.getThread(alice, id))?.updatedAt).toBe('2026-01-01T00:00:00Z')
    expect(await reviews.listSessions(alice)).toEqual([before])
  })

  it('should not call an older answer unread once the one seen last is deleted', async () => {
    const { id } = await thread()
    await reviews.addReply(alice, id, 'Why?', { name: 'Alice', type: 'user' }, 'aside')
    const first = await reviews.addReply(alice, id, 'Because.', agent, 'aside')
    const second = await reviews.addReply(alice, id, 'And more.', agent, 'aside')
    await reviews.markAnswerSeen(alice, id, second.id)
    await reviews.deleteComment(alice, second.id)
    expect((await reviews.getThread(alice, id))?.seenCommentId).toBe(first.id)
  })

  it('takes the thread away with its last comment', async () => {
    const t = await thread()
    await reviews.deleteComment(alice, t.comments[0].id)
    expect(await reviews.getThread(alice, t.id)).toBeNull()
  })

  it('records a review run on the session', async () => {
    await reviews.startReview(alice, session.id, 'first pass')
    expect((await reviews.getSession(alice, session.id))?.review).toMatchObject({
      state: 'reviewing',
      note: 'first pass',
      doneAt: null,
    })
    await reviews.finishReview(alice, session.id)
    const done = (await reviews.getSession(alice, session.id))!.review
    expect(done.state).toBe('done')
    expect(done.doneAt).not.toBeNull()
  })
})

describe('a review’s state', () => {
  const now = Date.parse('2026-10-07T12:00:00Z')

  function at(ms: number): string {
    return new Date(now - ms).toISOString()
  }

  function row(fields: Partial<Parameters<typeof reviewRun>[0]>): ReviewRun {
    return reviewRun(
      {
        review_started_at: null,
        review_finished_at: null,
        review_note: '',
        review_queued_at: null,
        review_claim_expires_at: null,
        ...fields,
      },
      now,
    )
  }

  it('is none until something happens, and done once a review finished', () => {
    expect(row({})).toEqual({
      state: 'none',
      queuedAt: null,
      startedAt: null,
      doneAt: null,
      note: '',
      update: null,
    })
    expect(row({ review_started_at: at(5000), review_finished_at: at(1000) }).state).toBe('done')
  })

  it('is queued while it waits, and stale once nobody held it for too long', () => {
    expect(row({ review_queued_at: at(1000) })).toMatchObject({
      state: 'queued',
      queuedAt: at(1000),
    })
    expect(row({ review_queued_at: at(REVIEW_STALE_MS) }).state).toBe('stale')
    expect(row({ review_queued_at: at(REVIEW_STALE_MS), review_claim_expires_at: now }).state).toBe(
      'stale',
    )
  })

  it('is claimed while an agent holds it without having started, and back to waiting when the claim runs out', () => {
    expect(row({ review_queued_at: at(1000), review_claim_expires_at: now + 1000 }).state).toBe(
      'claimed',
    )
    expect(
      row({ review_queued_at: at(REVIEW_STALE_MS), review_claim_expires_at: now + 1000 }).state,
    ).toBe('claimed')
    expect(row({ review_queued_at: at(1000), review_claim_expires_at: now }).state).toBe('queued')
    expect(
      row({
        review_queued_at: at(1000),
        review_claim_expires_at: now + 1000,
        review_started_at: at(500),
      }).state,
    ).toBe('reviewing')
  })

  it('is reviewing once an agent started, queued or not, and a new request after a finished review is queued again', () => {
    expect(row({ review_started_at: at(1000) }).state).toBe('reviewing')
    expect(
      row({ review_queued_at: at(REVIEW_STALE_MS * 2), review_started_at: at(1000) }).state,
    ).toBe('reviewing')
    expect(
      row({ review_queued_at: at(1000), review_started_at: at(9000), review_finished_at: at(5000) })
        .state,
    ).toBe('queued')
  })
})

describe('tours', () => {
  it('numbers steps in the order they are added and lists them with the tour', async () => {
    const tour = await reviews.createTour(alice, session.id, 'Order', 'why')
    await reviews.addTourStep(alice, tour.id, {
      filePath: 'b.ts',
      startLine: 3,
      endLine: 4,
      body: 'second file',
      annotation: 'x',
    })
    await reviews.addTourStep(alice, tour.id, {
      filePath: 'a.ts',
      startLine: 1,
      endLine: 1,
      body: 'first',
      annotation: '',
    })
    await reviews.updateTourStatus(alice, tour.id, 'ready')
    const [listed] = await reviews.toursForSession(alice, session.id)
    expect(listed.status).toBe('ready')
    expect(listed.steps.map(s => [s.sortOrder, s.filePath])).toEqual([
      [1, 'b.ts'],
      [2, 'a.ts'],
    ])
    await reviews.deleteTour(alice, tour.id)
    expect(await reviews.toursForSession(alice, session.id)).toEqual([])
  })

  it("keeps each step's kind, a stop when none is given", async () => {
    const tour = await reviews.createTour(alice, session.id, 'Walkthrough', '')
    const decision = await reviews.addTourStep(alice, tour.id, {
      filePath: 'a.ts',
      startLine: 1,
      endLine: 2,
      body: 'What it means',
      annotation: 'Retries stop at three',
      kind: 'decision',
    })
    await reviews.addTourStep(alice, tour.id, {
      filePath: 'a.ts',
      startLine: 4,
      endLine: 4,
      body: 'x',
      annotation: 'y',
      kind: 'interface',
    })
    await reviews.addTourStep(alice, tour.id, {
      filePath: 'b.ts',
      startLine: 1,
      endLine: 1,
      body: 'read',
      annotation: '',
    })
    expect(decision.kind).toBe('decision')
    const [listed] = await reviews.toursForSession(alice, session.id)
    expect(listed.steps.map(step => step.kind)).toEqual(['decision', 'interface', 'stop'])
  })
})

describe('file groups', () => {
  it('are none until set, and are replaced and cleared as a whole', async () => {
    expect(session.fileGroups).toBeNull()
    await reviews.setFileGroups(alice, session.id, [{ title: 'Core', files: ['a.ts', 'b.ts'] }])
    expect((await reviews.getSession(alice, session.id))?.fileGroups).toEqual([
      { title: 'Core', files: ['a.ts', 'b.ts'] },
    ])
    await reviews.setFileGroups(alice, session.id, [{ title: 'Tests', files: ['a.test.ts'] }])
    expect((await reviews.getSession(alice, session.id))?.fileGroups).toEqual([
      { title: 'Tests', files: ['a.test.ts'] },
    ])
    await reviews.setFileGroups(alice, session.id, null)
    expect((await reviews.getSession(alice, session.id))?.fileGroups).toBeNull()
  })

  it('come along with moved work unless the destination has its own', async () => {
    const newer = (
      await reviews.findOrCreateSession({
        userId: alice,
        owner: 'acme',
        repo: 'widgets',
        kind: 'shas',
        prNumber: null,
        prMeta: null,
        baseSha: 'a'.repeat(40),
        headSha: 'c'.repeat(40),
      })
    ).session
    const newest = (
      await reviews.findOrCreateSession({
        userId: alice,
        owner: 'acme',
        repo: 'widgets',
        kind: 'shas',
        prNumber: null,
        prMeta: null,
        baseSha: 'a'.repeat(40),
        headSha: 'd'.repeat(40),
      })
    ).session
    await reviews.setFileGroups(alice, session.id, [{ title: 'Old', files: ['a.ts'] }])
    await reviews.moveOpenWork(alice, [session.id], newer.id)
    expect((await reviews.getSession(alice, newer.id))?.fileGroups).toEqual([
      { title: 'Old', files: ['a.ts'] },
    ])

    await reviews.setFileGroups(alice, newest.id, [{ title: 'Own', files: ['b.ts'] }])
    await reviews.moveOpenWork(alice, [newer.id], newest.id)
    expect((await reviews.getSession(alice, newest.id))?.fileGroups).toEqual([
      { title: 'Own', files: ['b.ts'] },
    ])
  })
})

describe('carrying a review to a newer head', () => {
  async function at(head: string): Promise<ReviewSessionRecord> {
    return (
      await reviews.findOrCreateSession({
        userId: alice,
        owner: 'acme',
        repo: 'widgets',
        kind: 'pr',
        prNumber: 4,
        prMeta: null,
        baseSha: 'a'.repeat(40),
        headSha: head.repeat(40),
      })
    ).session
  }

  async function reviewed(head: string): Promise<ReviewSessionRecord> {
    const reviewedSession = await at(head)
    await reviews.startReview(alice, reviewedSession.id, '')
    await reviews.finishReview(alice, reviewedSession.id)
    return reviewedSession
  }

  async function updateFrom(id: string): Promise<string | null | undefined> {
    return (await reviews.getSession(alice, id))?.updateFromSha
  }

  it('marks the moved threads as carried to the new head, and records the head of the finished review', async () => {
    const first = await reviewed('1')
    const finding = await thread(alice, first.id)
    const second = await at('2')
    expect(await reviews.moveOpenWork(alice, [first.id], second.id)).toEqual([finding.id])
    expect((await reviews.getThread(alice, finding.id))?.carried).toBe(true)
    expect(await updateFrom(second.id)).toBe('1'.repeat(40))
    expect((await reviews.getSession(alice, second.id))?.review.update).toEqual({
      previousHead: '1'.repeat(40),
    })

    const own = await thread(alice, second.id)
    expect((await reviews.getThread(alice, own.id))?.carried).toBe(false)
  })

  it('should keep which answers were seen', async () => {
    const first = await reviewed('1')
    const [read, unread] = [await thread(alice, first.id), await thread(alice, first.id)]
    for (const { id } of [read, unread]) {
      await reviews.addReply(alice, id, 'Why?', { name: 'Alice', type: 'user' }, 'aside')
    }
    const answer = await reviews.addReply(alice, read.id, 'Because.', agent, 'aside')
    await reviews.addReply(alice, unread.id, 'Because.', agent, 'aside')
    await reviews.markAnswerSeen(alice, read.id, answer.id)

    const second = await at('2')
    await reviews.moveOpenWork(alice, [first.id], second.id)
    const carried = await reviews.threadsForSession(alice, second.id)
    expect(carried.map(moved => unreadAnswer(moved)?.body ?? null)).toEqual([null, 'Because.'])
  })

  it('keeps the head of the last finished review across hops with no review in between', async () => {
    const first = await reviewed('1')
    await thread(alice, first.id)
    const second = await at('2')
    await reviews.moveOpenWork(alice, [first.id], second.id)
    const third = await at('3')
    await reviews.moveOpenWork(alice, [second.id, first.id], third.id)
    expect(await updateFrom(third.id)).toBe('1'.repeat(40))

    await reviews.startReview(alice, third.id, '')
    await reviews.finishReview(alice, third.id)
    const fourth = await at('4')
    await reviews.moveOpenWork(alice, [third.id, second.id, first.id], fourth.id)
    expect(await updateFrom(fourth.id)).toBe('3'.repeat(40))
  })

  it('records nothing when no earlier review finished, or when the destination is under review already', async () => {
    const first = await at('1')
    await thread(alice, first.id)
    const second = await at('2')
    await reviews.moveOpenWork(alice, [first.id], second.id)
    expect(await updateFrom(second.id)).toBeNull()
    expect((await reviews.getSession(alice, second.id))?.review.update).toBeNull()

    const done = await reviewed('5')
    const started = await at('6')
    await reviews.startReview(alice, started.id, '')
    await reviews.moveOpenWork(alice, [done.id], started.id)
    expect(await updateFrom(started.id)).toBeNull()
  })

  it('shows a verdict only at the head it was given at', async () => {
    const first = await reviewed('1')
    const finding = await thread(alice, first.id)
    const second = await at('2')
    await reviews.moveOpenWork(alice, [first.id], second.id)
    await reviews.recordRecheck(alice, finding.id, {
      verdict: 'changed',
      note: null,
      previousBody: 'Finding',
      headSha: '2'.repeat(40),
    })
    await reviews.recordRecheck(alice, finding.id, {
      verdict: 'changed',
      note: null,
      previousBody: 'Second wording',
      headSha: '2'.repeat(40),
    })
    expect((await reviews.getThread(alice, finding.id))?.recheck).toEqual({
      verdict: 'changed',
      note: null,
      previousBody: 'Finding',
    })

    const third = await at('3')
    await reviews.moveOpenWork(alice, [second.id], third.id)
    expect(await reviews.getThread(alice, finding.id)).toMatchObject({
      carried: true,
      recheck: null,
    })
  })

  it('keeps the head of the last rewording as the revision across later verdicts and carries', async () => {
    const first = await reviewed('1')
    const finding = await thread(alice, first.id)
    expect((await reviews.getThread(alice, finding.id))?.revision).toBeNull()
    const second = await at('2')
    await reviews.moveOpenWork(alice, [first.id], second.id)
    await reviews.recordRecheck(alice, finding.id, {
      verdict: 'changed',
      note: null,
      previousBody: 'Finding',
      headSha: '2'.repeat(40),
    })
    expect((await reviews.getThread(alice, finding.id))?.revision).toBe('2'.repeat(40))

    const third = await at('3')
    await reviews.moveOpenWork(alice, [second.id], third.id)
    expect((await reviews.getThread(alice, finding.id))?.revision).toBe('2'.repeat(40))
    await reviews.recordRecheck(alice, finding.id, {
      verdict: 'kept',
      note: null,
      previousBody: null,
      headSha: '3'.repeat(40),
    })
    expect((await reviews.getThread(alice, finding.id))?.revision).toBe('2'.repeat(40))
  })

  it("keeps the head of the last amendment as a step's revision, and not the head it was added at", async () => {
    const first = await reviewed('1')
    const tour = await reviews.createTour(alice, first.id, 'Walkthrough', '')
    const step = {
      filePath: 'a.ts',
      startLine: 1,
      endLine: 1,
      body: 'b',
      annotation: 'a',
      kind: 'decision' as const,
    }
    const old = await reviews.addTourStep(alice, tour.id, step)
    const second = await at('2')
    await reviews.moveOpenWork(alice, [first.id], second.id)
    const added = await reviews.addTourStep(alice, tour.id, step, { changedAt: '2'.repeat(40) })
    await reviews.amendTourStep(alice, old.id, { ...step, body: 'amended' }, '2'.repeat(40))
    expect(await reviews.getTourStep(alice, added.id)).toMatchObject({
      change: 'new',
      revision: null,
    })
    expect(await reviews.getTourStep(alice, old.id)).toMatchObject({
      change: 'changed',
      revision: '2'.repeat(40),
    })

    const third = await at('3')
    await reviews.moveOpenWork(alice, [second.id], third.id)
    expect(await reviews.getTourStep(alice, old.id)).toMatchObject({
      change: null,
      revision: '2'.repeat(40),
    })
  })

  it('counts the steps removed during the update at its head, but not one added at that head', async () => {
    const first = await reviewed('1')
    const tour = await reviews.createTour(alice, first.id, 'Walkthrough', '')
    const step = { filePath: 'a.ts', startLine: 1, endLine: 1, body: 'b', annotation: 'a' }
    const one = await reviews.addTourStep(alice, tour.id, step)
    const two = await reviews.addTourStep(alice, tour.id, step)
    const outside = await reviews.addTourStep(alice, tour.id, step)
    const second = await at('2')
    await reviews.moveOpenWork(alice, [first.id], second.id)
    const added = await reviews.addTourStep(alice, tour.id, step, { changedAt: '2'.repeat(40) })

    await reviews.deleteTourStep(alice, one.id, '2'.repeat(40))
    await reviews.deleteTourStep(alice, two.id, '2'.repeat(40))
    await reviews.deleteTourStep(alice, added.id, '2'.repeat(40))
    await reviews.deleteTourStep(alice, outside.id)
    expect((await reviews.getSession(alice, second.id))?.stepsRemoved).toBe(2)
    expect((await reviews.getSession(alice, first.id))?.stepsRemoved).toBe(0)
  })

  it('lists the earlier sessions of the same pull request, newest first', async () => {
    const first = await at('1')
    const second = await at('2')
    const third = await at('3')
    expect(await reviews.earlierPrSessionIds(alice, third.id)).toEqual([second.id, first.id])
    expect(await reviews.earlierPrSessionIds(alice, first.id)).toEqual([])
  })
})
