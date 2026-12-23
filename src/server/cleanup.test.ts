import { randomBytes } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { CommentThread, TourStep } from '../shared/api/index.js'
import { SessionCleanup } from './cleanup.js'
import type { Db } from './db.js'
import { Reviews } from './reviews.js'
import type { ReviewSessionRecord } from './reviews.js'
import { memoryDb } from './test/helpers.js'
import { DEFAULT_CLEANUP_DAYS, Users, cleanupDaysFromForm } from './users.js'

const DAY_MS = 24 * 60 * 60 * 1000
const NOW = Date.now()
const agent = { name: 'Agent', type: 'agent' as const }

let db: Db
let reviews: Reviews
let users: Users
let cleanup: SessionCleanup
let alice: string
let bob: string
let shaCounter = 0

beforeEach(async () => {
  db = await memoryDb()
  reviews = new Reviews(db)
  users = new Users(db, randomBytes(32))
  cleanup = new SessionCleanup(users, reviews)
  alice = (await users.findOrCreate('alice@example.com')).id
  bob = (await users.findOrCreate('bob@example.com')).id
})

afterEach(async () => {
  await db.close()
})

describe('the cleanup setting', () => {
  it('is 14 days until it is set, off once set to off, and a stored number of days otherwise', async () => {
    expect((await users.settings(alice)).cleanupDays).toBe(DEFAULT_CLEANUP_DAYS)
    expect(DEFAULT_CLEANUP_DAYS).toBe(14)
    await users.setSettings(alice, { cleanupDays: null })
    expect((await users.settings(alice)).cleanupDays).toBeNull()
    await users.setSettings(alice, { skipTitles: ['Bump'] })
    expect((await users.settings(alice)).cleanupDays).toBeNull()
    await users.setSettings(alice, { cleanupDays: 30 })
    expect((await users.settings(alice)).cleanupDays).toBe(30)
    await db.query(
      `UPDATE users SET settings = settings || '{"cleanupDays": "soon"}'::jsonb WHERE id = $1`,
      [alice],
    )
    expect((await users.settings(alice)).cleanupDays).toBe(DEFAULT_CLEANUP_DAYS)
    expect((await users.settings(bob)).cleanupDays).toBe(DEFAULT_CLEANUP_DAYS)
  })

  it('reads the form: empty or 0 is off, 1 to 3650 days is on, anything else is refused', () => {
    expect(cleanupDaysFromForm('')).toBeNull()
    expect(cleanupDaysFromForm('  ')).toBeNull()
    expect(cleanupDaysFromForm('0')).toBeNull()
    expect(cleanupDaysFromForm('00')).toBeNull()
    expect(cleanupDaysFromForm('1')).toBe(1)
    expect(cleanupDaysFromForm(' 14 ')).toBe(14)
    expect(cleanupDaysFromForm('3650')).toBe(3650)
    for (const refused of ['3651', '-1', '1.5', '1e2', 'abc', '14 days']) {
      expect({ refused, days: cleanupDaysFromForm(refused) }).toEqual({ refused, days: undefined })
    }
  })

  it('lists only the users with the setting on, with their number of days', async () => {
    await users.setSettings(bob, { cleanupDays: null })
    const carol = (await users.findOrCreate('carol@example.com')).id
    await users.setSettings(carol, { cleanupDays: 3 })
    expect(await users.cleanupSchedules()).toEqual(
      expect.arrayContaining([
        { userId: alice, days: 14 },
        { userId: carol, days: 3 },
      ]),
    )
    expect((await users.cleanupSchedules()).some(schedule => schedule.userId === bob)).toBe(false)
  })
})

describe('deleting sessions not updated for a while', () => {
  it('deletes an untouched old session and keeps a new one', async () => {
    const old = await sessionOf(alice, 30)
    const fresh = await sessionOf(alice, 1)
    expect(await cleanup.run(NOW)).toEqual(new Map([[alice, 1]]))
    expect(await reviews.getSession(alice, old.id)).toBeNull()
    expect(await reviews.getSession(alice, fresh.id)).not.toBeNull()
  })

  it('keeps an old session with a recent comment, walkthrough step, review or agent poll', async () => {
    const commented = await sessionOf(alice, 30)
    const thread = await reviews.createThread({
      userId: alice,
      sessionId: commented.id,
      filePath: 'a.ts',
      side: 'new',
      startLine: 1,
      endLine: 1,
      body: 'Finding',
      author: agent,
      createdAt: iso(30),
    })
    await reviews.addReply(alice, thread.id, 'Answer', agent, 'review', iso(2))
    await db.query('UPDATE threads SET created_at = $1, updated_at = $1 WHERE id = $2', [
      iso(30),
      thread.id,
    ])
    await db.query('UPDATE sessions SET edited_at = NULL WHERE id = $1', [commented.id])

    const walked = await sessionOf(alice, 30)
    const tour = await reviews.createTour(alice, walked.id, 'Order', '')
    await reviews.addTourStep(alice, tour.id, {
      filePath: 'a.ts',
      startLine: 1,
      endLine: 1,
      body: '',
      annotation: '',
    })
    await db.query('UPDATE tours SET created_at = $1 WHERE id = $2', [iso(30), tour.id])

    const reviewed = await sessionOf(alice, 30)
    await db.query(
      'UPDATE sessions SET review_started_at = $1, review_finished_at = $2 WHERE id = $3',
      [iso(20), iso(3), reviewed.id],
    )

    const polled = await sessionOf(alice, 30)
    await db.query('UPDATE sessions SET live_polled_at = $1 WHERE id = $2', [
      NOW - 2 * DAY_MS,
      polled.id,
    ])

    const untouched = await sessionOf(alice, 30)
    await db.query('UPDATE sessions SET live_polled_at = $1, routine_fired_at = $1 WHERE id = $2', [
      NOW - 20 * DAY_MS,
      untouched.id,
    ])

    expect(await cleanup.run(NOW)).toEqual(new Map([[alice, 1]]))
    expect(await remainingIds(alice)).toEqual(
      new Set([commented.id, walked.id, reviewed.id, polled.id]),
    )
    const listed = (await reviews.listSessions(alice)).find(session => session.id === commented.id)
    expect(listed?.updatedAt).toBe(iso(2))
  })

  it('keeps an old session whose review was edited, deleted in part, regrouped or marked done recently', async () => {
    const commentEdited = await sessionOf(alice, 30)
    const edited = await oldThread(commentEdited.id)
    await reviews.editComment(alice, edited.comments[0]?.id ?? '', 'Reworded')

    const commentDeleted = await sessionOf(alice, 30)
    const thread = await oldThread(commentDeleted.id)
    await reviews.addReply(alice, thread.id, 'Answer', agent, 'review', iso(30))
    await db.query('UPDATE threads SET updated_at = $1 WHERE id = $2', [iso(30), thread.id])
    const reply = (await reviews.threadsForSession(alice, commentDeleted.id))[0]?.comments[1]
    await reviews.deleteComment(alice, reply?.id ?? '')

    const stepAmended = await sessionOf(alice, 30)
    const amended = await oldStep(stepAmended.id)
    await reviews.amendTourStep(
      alice,
      amended.id,
      { filePath: 'a.ts', startLine: 2, endLine: 2, body: 'New', annotation: '' },
      null,
    )

    const stepDeleted = await sessionOf(alice, 30)
    await reviews.deleteTourStep(alice, (await oldStep(stepDeleted.id)).id)

    const threadDeleted = await sessionOf(alice, 30)
    await reviews.deleteThread(alice, (await oldThread(threadDeleted.id)).id)

    const threadsCleared = await sessionOf(alice, 30)
    await oldThread(threadsCleared.id)
    await reviews.deleteThreadsForSession(alice, threadsCleared.id)

    const tourDeleted = await sessionOf(alice, 30)
    const deletedTour = await reviews.getTour(alice, (await oldStep(tourDeleted.id)).tourId)
    await reviews.deleteTour(alice, deletedTour?.id ?? '')

    const tourDone = await sessionOf(alice, 30)
    await reviews.updateTourStatus(alice, (await oldStep(tourDone.id)).tourId, 'ready')

    const grouped = await sessionOf(alice, 30)
    await reviews.setFileGroups(alice, grouped.id, [{ title: 'All', files: ['a.ts'] }])

    const untouched = await sessionOf(alice, 30)
    await oldThread(untouched.id)
    await oldStep(untouched.id)

    expect(await cleanup.run(Date.now())).toEqual(new Map([[alice, 1]]))
    expect(await remainingIds(alice)).toEqual(
      new Set([
        commentEdited.id,
        commentDeleted.id,
        stepAmended.id,
        stepDeleted.id,
        threadDeleted.id,
        threadsCleared.id,
        tourDeleted.id,
        tourDone.id,
        grouped.id,
      ]),
    )
  })

  it('keeps an old empty session a review was just copied into', async () => {
    const source = await sessionOf(alice, 30)
    await oldThread(source.id)
    const copy = await sessionOf(bob, 30)
    expect(
      await reviews.copySessionReview(
        { userId: alice, sessionId: source.id },
        { userId: bob, sessionId: copy.id },
      ),
    ).toBe(true)
    expect(await cleanup.run(Date.now())).toEqual(new Map([[alice, 1]]))
    expect(await remainingIds(bob)).toEqual(new Set([copy.id]))
  })

  it('skips a session whose request an agent holds, and deletes a review an agent started long ago and never finished', async () => {
    const reviewing = await sessionOf(alice, 30)
    await db.query('UPDATE sessions SET review_started_at = $1 WHERE id = $2', [
      iso(20),
      reviewing.id,
    ])
    const claimed = await sessionOf(alice, 30)
    await db.query(
      `INSERT INTO live_requests (id, user_id, session_id, kind, created_at, claimed_at, claim_expires_at)
       VALUES ('q1', $1, $2, 'review', $3, $4, $5)`,
      [alice, claimed.id, iso(30), NOW - 20 * DAY_MS, NOW + 60_000],
    )
    const lapsed = await sessionOf(alice, 30)
    await db.query(
      `INSERT INTO live_requests (id, user_id, session_id, kind, created_at, claimed_at, claim_expires_at)
       VALUES ('q2', $1, $2, 'review', $3, $4, $5)`,
      [alice, lapsed.id, iso(30), NOW - 20 * DAY_MS, NOW - 20 * DAY_MS + 60_000],
    )
    expect(await cleanup.run(NOW)).toEqual(new Map([[alice, 2]]))
    expect(await remainingIds(alice)).toEqual(new Set([claimed.id]))
  })

  it('follows each user’s own setting and deletes nothing when it is off', async () => {
    const alices = await sessionOf(alice, 10)
    const bobs = await sessionOf(bob, 400)
    await users.setSettings(bob, { cleanupDays: null })
    expect(await cleanup.run(NOW)).toEqual(new Map())
    await users.setSettings(alice, { cleanupDays: 7 })
    expect(await cleanup.run(NOW)).toEqual(new Map([[alice, 1]]))
    expect(await reviews.getSession(alice, alices.id)).toBeNull()
    expect(await reviews.getSession(bob, bobs.id)).not.toBeNull()
  })

  it('keeps an old session that just got old comments from GitHub or an agent verdict', async () => {
    const imported = await sessionOf(alice, 30)
    const importedThread = await reviews.createThread({
      userId: alice,
      sessionId: imported.id,
      filePath: 'a.ts',
      side: 'new',
      startLine: 1,
      endLine: 1,
      body: 'Finding',
      author: agent,
      createdAt: iso(30),
    })
    await db.query('UPDATE threads SET updated_at = $1 WHERE id = $2', [iso(30), importedThread.id])

    const rechecked = await sessionOf(alice, 30)
    const thread = await oldThread(rechecked.id)
    await reviews.recordRecheck(alice, thread.id, {
      verdict: 'kept',
      note: null,
      previousBody: null,
      headSha: 'h',
    })

    expect(await cleanup.run(NOW)).toEqual(new Map())
    expect(await remainingIds(alice)).toEqual(new Set([imported.id, rechecked.id]))
  })

  it('keeps an old session that open work was just moved into', async () => {
    const source = await sessionOf(alice, 30)
    await oldThread(source.id)
    const destination = await sessionOf(alice, 30)

    await reviews.moveOpenWork(alice, [source.id], destination.id)

    expect(await cleanup.run(NOW)).toEqual(new Map([[alice, 1]]))
    expect(await remainingIds(alice)).toEqual(new Set([destination.id]))
  })

  it('leaves no rows of a deleted session behind', async () => {
    const old = await sessionOf(alice, 30)
    const thread = await reviews.createThread({
      userId: alice,
      sessionId: old.id,
      filePath: 'a.ts',
      side: 'new',
      startLine: 1,
      endLine: 1,
      body: 'Finding',
      author: agent,
      createdAt: iso(30),
    })
    const tour = await reviews.createTour(alice, old.id, 'Order', '')
    await reviews.addTourStep(alice, tour.id, {
      filePath: 'a.ts',
      startLine: 1,
      endLine: 1,
      body: '',
      annotation: '',
    })
    const comment = thread.comments[0]
    await db.query(
      `INSERT INTO live_requests (id, user_id, session_id, thread_id, comment_id, kind, created_at, answered_at)
       VALUES ('ask', $1, $2, $3, $4, 'ask', $5, $6)`,
      [alice, old.id, thread.id, comment?.id, iso(30), NOW - 30 * DAY_MS],
    )
    await db.query(
      `INSERT INTO live_tokens (token_hash, user_id, session_id, expires_at, scope) VALUES ('t', $1, $2, $3, 'session')`,
      [alice, old.id, NOW + DAY_MS],
    )
    await db.query('INSERT INTO flow_decisions VALUES ($1, $2, $3, $4)', [
      alice,
      old.id,
      '[]',
      iso(0),
    ])
    await db.query('UPDATE threads SET updated_at = $1 WHERE id = $2', [iso(30), thread.id])
    await db.query('UPDATE comments SET created_at = $1', [iso(30)])
    await db.query('UPDATE tours SET created_at = $1', [iso(30)])
    await db.query('UPDATE tour_steps SET created_at = $1', [iso(30)])
    await db.query('UPDATE sessions SET edited_at = NULL WHERE id = $1', [old.id])

    expect(await cleanup.run(NOW)).toEqual(new Map([[alice, 1]]))
    for (const table of [
      'threads',
      'comments',
      'tours',
      'tour_steps',
      'live_requests',
      'live_tokens',
      'flow_decisions',
    ]) {
      expect({ table, rows: (await db.query(`SELECT 1 FROM ${table}`)).length }).toEqual({
        table,
        rows: 0,
      })
    }
  })

  it('deletes one session of its user only on request', async () => {
    const mine = await sessionOf(alice, 0)
    expect(await reviews.deleteSession(bob, mine.id)).toBe(false)
    expect(await reviews.getSession(alice, mine.id)).not.toBeNull()
    expect(await reviews.deleteSession(alice, mine.id)).toBe(true)
    expect(await reviews.getSession(alice, mine.id)).toBeNull()
  })
})

function iso(daysAgo: number): string {
  return new Date(NOW - daysAgo * DAY_MS).toISOString()
}

/** A new session of the user, created `daysAgo` days ago. */
async function sessionOf(userId: string, daysAgo: number): Promise<ReviewSessionRecord> {
  shaCounter++
  const { session } = await reviews.findOrCreateSession({
    userId,
    owner: 'acme',
    repo: 'widgets',
    kind: 'shas',
    prNumber: null,
    prMeta: null,
    baseSha: 'a'.repeat(40),
    headSha: String(shaCounter).padStart(40, '0'),
  })
  await db.query('UPDATE sessions SET created_at = $1 WHERE id = $2', [iso(daysAgo), session.id])
  return session
}

async function remainingIds(userId: string): Promise<Set<string>> {
  return new Set(
    (await db.query<{ id: string }>('SELECT id FROM sessions WHERE user_id = $1', [userId])).map(
      row => row.id,
    ),
  )
}

async function oldThread(sessionId: string): Promise<CommentThread> {
  const thread = await reviews.createThread({
    userId: alice,
    sessionId,
    filePath: 'a.ts',
    side: 'new',
    startLine: 1,
    endLine: 1,
    body: 'Finding',
    author: agent,
    createdAt: iso(30),
  })
  await db.query('UPDATE threads SET updated_at = $1 WHERE id = $2', [iso(30), thread.id])
  await db.query('UPDATE sessions SET edited_at = NULL WHERE id = $1', [sessionId])
  return thread
}

async function oldStep(sessionId: string): Promise<TourStep> {
  const tour = await reviews.createTour(alice, sessionId, 'Order', '')
  const step = await reviews.addTourStep(alice, tour.id, {
    filePath: 'a.ts',
    startLine: 1,
    endLine: 1,
    body: '',
    annotation: '',
  })
  await db.query('UPDATE tours SET created_at = $1 WHERE id = $2', [iso(30), tour.id])
  await db.query('UPDATE tour_steps SET created_at = $1 WHERE id = $2', [iso(30), step.id])
  return step
}
