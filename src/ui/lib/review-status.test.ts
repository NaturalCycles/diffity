import { describe, it, expect } from 'vitest'
import type { ReviewRun, ReviewState, ReviewUpdate, Tour } from '../../shared/api/index.js'
import { makeComment, makeThread } from '../test/wire.js'
import {
  canAskForReview,
  canReviewAgain,
  isReviewOutstanding,
  isUnreviewed,
  offersReviewRequest,
  reviewStatus,
} from './review-status.js'

const now = new Date('2026-12-10T12:00:00Z')
const fiveMinutesAgo = '2026-12-10T11:55:00Z'

function run(state: ReviewState, fields: Partial<ReviewRun> = {}): ReviewRun {
  return { state, queuedAt: null, startedAt: null, doneAt: null, note: '', ...fields }
}

const quiet = { findings: 0, agentCalled: false, ready: false }

describe('the review status in words', () => {
  it.each([
    [
      'queued',
      run('queued', { queuedAt: fiveMinutesAgo }),
      quiet,
      { label: 'Queued for your agent', detail: 'since 5 minutes ago' },
    ],
    ['queued without a time', run('queued'), quiet, { label: 'Queued for your agent', detail: '' }],
    [
      'queued with the routine called',
      run('queued', { queuedAt: fiveMinutesAgo }),
      { ...quiet, agentCalled: true },
      { label: 'Agent called, starting…', detail: 'since 5 minutes ago' },
    ],
    [
      'queued after a failed routine call',
      run('queued'),
      { ...quiet, callFailed: true },
      { label: 'Diffity could not call your routine', detail: '' },
    ],
    [
      'claimed',
      run('claimed', { queuedAt: fiveMinutesAgo }),
      quiet,
      { label: 'Your agent picked this up…', detail: 'queued 5 minutes ago' },
    ],
    [
      'reviewing with nothing found',
      run('reviewing'),
      quiet,
      { label: 'Reviewing…', detail: 'no findings yet' },
    ],
    [
      'reviewing with one finding',
      run('reviewing'),
      { ...quiet, findings: 1 },
      { label: 'Reviewing…', detail: '1 finding so far' },
    ],
    [
      'reviewing with a start and a note',
      run('reviewing', { startedAt: fiveMinutesAgo, note: 'first pass' }),
      { ...quiet, findings: 3 },
      { label: 'Reviewing…', detail: '3 findings so far · started 5 minutes ago · first pass' },
    ],
    ['stale', run('stale'), quiet, { label: 'No agent picked this up', detail: '' }],
    [
      'stale with the routine called',
      run('stale'),
      { ...quiet, agentCalled: true },
      { label: 'Agent called, starting…', detail: '' },
    ],
    [
      'stale after a failed routine call',
      run('stale'),
      { ...quiet, callFailed: true },
      { label: 'Diffity could not call your routine', detail: '' },
    ],
    [
      'reviewing after a failed routine call',
      run('reviewing'),
      { ...quiet, callFailed: true },
      { label: 'Reviewing…', detail: 'no findings yet' },
    ],
    [
      'done while the page was open',
      run('done'),
      { ...quiet, ready: true },
      { label: 'Review ready', detail: '' },
    ],
    ['done', run('done'), quiet, null],
    ['none', run('none'), quiet, null],
  ] as const)('says %s', (_case, review, context, expected) => {
    expect(reviewStatus(review, context, now)).toEqual(expected)
  })
})

describe('an outstanding review', () => {
  it('is one asked for and not finished, picked up or not', () => {
    const outstanding = (
      ['none', 'queued', 'stale', 'claimed', 'reviewing', 'done'] as const
    ).filter(isReviewOutstanding)
    expect(outstanding).toEqual(['queued', 'stale', 'claimed', 'reviewing'])
    expect(isReviewOutstanding(undefined)).toBe(false)
  })
})

describe('asking for a review', () => {
  it('gets picked up by a listening agent or a routine diffity can call', () => {
    expect(canAskForReview(true, false)).toBe(true)
    expect(canAskForReview(false, true)).toBe(true)
    expect(canAskForReview(false, false)).toBe(false)
  })
})

describe('asking an agent for a review', () => {
  const finding = makeThread({
    comments: [makeComment({ body: 'P2: Greet the reviewer by name.' })],
  })
  const ownComment = makeThread({
    comments: [makeComment({ body: 'A note to self.', author: { name: 'You', type: 'user' } })],
  })
  const tour: Tour = {
    id: 'tour',
    sessionId: 's',
    topic: 'Walkthrough',
    body: '',
    status: 'ready',
    createdAt: '',
    steps: [],
  }
  const carried = { previousHead: 'a'.repeat(40) }

  it('counts a session as unreviewed only with no agent work on it', () => {
    expect(isUnreviewed({ review: run('none') }, undefined, [])).toBe(true)
    expect(isUnreviewed({ review: run('none') }, [], [ownComment])).toBe(true)
    expect(isUnreviewed({ review: run('none') }, [], [finding])).toBe(false)
    expect(isUnreviewed({ review: run('none') }, [tour], [])).toBe(false)
    expect(isUnreviewed({ review: run('done') }, [], [])).toBe(false)
    const update: ReviewUpdate = {
      previousHead: carried.previousHead,
      commits: [],
      moreCommits: 0,
      rewritten: false,
      stepsRemoved: 0,
    }
    expect(isUnreviewed({ review: run('none'), update }, [], [])).toBe(false)
  })

  it('offers the request bar for a first review or an update, and a review again on a session that holds one', () => {
    expect(offersReviewRequest(run('none'), true)).toBe(true)
    expect(offersReviewRequest(run('none', { update: carried }), false)).toBe(true)
    expect(offersReviewRequest(run('none'), false)).toBe(false)
    expect(offersReviewRequest(run('done'), false)).toBe(false)

    expect(canReviewAgain(run('done'), false)).toBe(true)
    expect(canReviewAgain(run('none'), false)).toBe(true)
    expect(canReviewAgain(run('none'), true)).toBe(false)
    expect(canReviewAgain(run('none', { update: carried }), false)).toBe(false)
    for (const state of ['queued', 'claimed', 'reviewing', 'stale'] as const) {
      expect(canReviewAgain(run(state), false)).toBe(false)
    }
  })
})
