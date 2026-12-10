import { describe, it, expect } from 'vitest';
import type { ReviewRun, ReviewState } from '@diffity/api';
import { canAskForReview, isReviewOutstanding, reviewStatus } from '../src/lib/review-status';

const now = new Date('2026-12-10T12:00:00Z');
const fiveMinutesAgo = '2026-12-10T11:55:00Z';

function run(state: ReviewState, fields: Partial<ReviewRun> = {}): ReviewRun {
  return { state, queuedAt: null, startedAt: null, doneAt: null, note: '', ...fields };
}

const quiet = { findings: 0, agentCalled: false, ready: false };

describe('the review status in words', () => {
  it.each([
    ['queued', run('queued', { queuedAt: fiveMinutesAgo }), quiet, { label: 'Queued for your agent', detail: 'since 5 minutes ago' }],
    ['queued without a time', run('queued'), quiet, { label: 'Queued for your agent', detail: '' }],
    ['claimed', run('claimed', { queuedAt: fiveMinutesAgo }), quiet, { label: 'Your agent picked this up…', detail: 'queued 5 minutes ago' }],
    ['reviewing with nothing found', run('reviewing'), quiet, { label: 'Reviewing…', detail: 'no findings yet' }],
    ['reviewing with one finding', run('reviewing'), { ...quiet, findings: 1 }, { label: 'Reviewing…', detail: '1 finding so far' }],
    [
      'reviewing with a start and a note',
      run('reviewing', { startedAt: fiveMinutesAgo, note: 'first pass' }),
      { ...quiet, findings: 3 },
      { label: 'Reviewing…', detail: '3 findings so far · started 5 minutes ago · first pass' },
    ],
    ['stale', run('stale'), quiet, { label: 'No agent picked this up', detail: '' }],
    ['stale with the routine called', run('stale'), { ...quiet, agentCalled: true }, { label: 'Agent called, starting…', detail: '' }],
    ['done while the page was open', run('done'), { ...quiet, ready: true }, { label: 'Review ready', detail: '' }],
    ['done', run('done'), quiet, null],
    ['none', run('none'), quiet, null],
  ] as const)('says %s', (_case, review, context, expected) => {
    expect(reviewStatus(review, context, now)).toEqual(expected);
  });
});

describe('an outstanding review', () => {
  it('is one asked for and not finished, picked up or not', () => {
    const outstanding = (['none', 'queued', 'stale', 'claimed', 'reviewing', 'done'] as const).filter(isReviewOutstanding);
    expect(outstanding).toEqual(['queued', 'stale', 'claimed', 'reviewing']);
    expect(isReviewOutstanding(undefined)).toBe(false);
  });
});

describe('asking for a review', () => {
  it('gets picked up by a listening agent or a routine diffity can call', () => {
    expect(canAskForReview(true, false)).toBe(true);
    expect(canAskForReview(false, true)).toBe(true);
    expect(canAskForReview(false, false)).toBe(false);
  });
});
