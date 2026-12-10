import dayjs from 'dayjs';
import relativeTime from 'dayjs/plugin/relativeTime';
import type { ReviewRun, ReviewState } from './api';
import { isReviewPending } from '../hooks/use-review-arrival';

dayjs.extend(relativeTime);

export interface ReviewStatus {
  label: string;
  /** Said after the label in quieter text; empty when there is nothing to add. */
  detail: string;
}

/** A review was asked for and has not finished: an agent is on it, or nobody picked it up. */
export function isReviewOutstanding(state: ReviewState | undefined): boolean {
  return isReviewPending(state) || state === 'stale';
}

/** Whether asking for a review now gets it picked up. */
export function canAskForReview(agentListening: boolean, agentReachable: boolean): boolean {
  return agentListening || agentReachable;
}

const UPDATING = 'Updating the review for the new commits';

/**
 * How far the agent's review has come, in words; null when there is nothing to say. A review being
 * updated for a newer head says so in place of the first review's label.
 */
export function reviewStatus(
  review: ReviewRun,
  context: { findings: number; agentCalled: boolean; ready: boolean },
  now: Date = new Date(),
): ReviewStatus | null {
  const ago = (at: string) => dayjs(at).from(now);
  switch (review.state) {
    case 'queued':
      return { label: review.update ? UPDATING : 'Queued for your agent', detail: review.queuedAt ? `since ${ago(review.queuedAt)}` : '' };
    case 'claimed':
      return { label: review.update ? UPDATING : 'Your agent picked this up…', detail: review.queuedAt ? `queued ${ago(review.queuedAt)}` : '' };
    case 'reviewing': {
      const { findings } = context;
      const found = findings === 0 ? 'no findings yet' : `${findings} finding${findings === 1 ? '' : 's'} so far`;
      const started = review.startedAt ? ` · started ${ago(review.startedAt)}` : '';
      const note = review.note ? ` · ${review.note}` : '';
      return { label: review.update ? UPDATING : 'Reviewing…', detail: `${found}${started}${note}` };
    }
    case 'stale':
      return { label: context.agentCalled ? 'Agent called, starting…' : 'No agent picked this up', detail: '' };
    case 'done':
      return context.ready ? { label: 'Review ready', detail: '' } : null;
    default:
      return null;
  }
}
