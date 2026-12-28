import dayjs from 'dayjs'
import relativeTime from 'dayjs/plugin/relativeTime'
import type { CommentThread, RepoInfoResponse } from '../../shared/api/index.js'
import { isOwnAgentFinding } from '../../shared/review-items.js'
import { isReviewPending } from '../hooks/use-review-arrival.js'
import type { ReviewRun, ReviewState, Tour } from './api.js'

dayjs.extend(relativeTime)

export interface ReviewStatus {
  label: string
  /** Said after the label in quieter text; empty when there is nothing to add. */
  detail: string
}

/** A review was asked for and has not finished: an agent is on it, or nobody picked it up. */
export function isReviewOutstanding(state: ReviewState | undefined): boolean {
  return isReviewPending(state) || state === 'stale'
}

/** Whether asking for a review now gets it picked up. */
export function canAskForReview(agentListening: boolean, agentReachable: boolean): boolean {
  return agentListening || agentReachable
}

/**
 * No agent has done any review work on the session. A dismissed finding or a walkthrough is still
 * an agent's work, and the reader's own comment is not.
 */
export function isUnreviewed(
  info: Pick<RepoInfoResponse, 'review' | 'update'>,
  tours: Tour[] | undefined,
  threads: CommentThread[],
): boolean {
  return (
    info.review?.state === 'none' &&
    !info.update &&
    !tours?.length &&
    !threads.some(isOwnAgentFinding)
  )
}

/** The session holds a review at its head, which the reader can ask an agent to do again. */
export function canReviewAgain(review: ReviewRun, unreviewed: boolean): boolean {
  return (
    (review.state === 'done' || review.state === 'none') && !offersReviewRequest(review, unreviewed)
  )
}

/**
 * The request bar asks for a review only when it would be the first one, or an update of a review
 * carried from an older head, so a finished review does not look outdated.
 */
export function offersReviewRequest(review: ReviewRun, unreviewed: boolean): boolean {
  return review.state === 'none' && (!!review.update || unreviewed)
}

const UPDATING = 'Updating the review for the new commits'
const AGENT_CALLED = 'Agent called, starting…'
const ROUTINE_FAILED = 'Diffity could not call your routine'

/**
 * How far the agent's review has come, in words; null when there is nothing to say. A review being
 * updated for a newer head says so in place of the first review's label. `agentCalled` and
 * `callFailed` hold only while no agent listens: diffity called the user's routine, or the call failed.
 */
export function reviewStatus(
  review: ReviewRun,
  context: { findings: number; agentCalled: boolean; ready: boolean; callFailed?: boolean },
  now: Date = new Date(),
): ReviewStatus | null {
  function ago(at: string) {
    return dayjs(at).from(now)
  }

  if ((review.state === 'queued' || review.state === 'stale') && context.callFailed) {
    return { label: ROUTINE_FAILED, detail: '' }
  }
  switch (review.state) {
    case 'queued': {
      const since = review.queuedAt ? `since ${ago(review.queuedAt)}` : ''
      if (review.update) {
        return { label: UPDATING, detail: since }
      }
      return { label: context.agentCalled ? AGENT_CALLED : 'Queued for your agent', detail: since }
    }
    case 'claimed': {
      return {
        label: review.update ? UPDATING : 'Your agent picked this up…',
        detail: review.queuedAt ? `queued ${ago(review.queuedAt)}` : '',
      }
    }
    case 'reviewing': {
      const { findings } = context
      const found =
        findings === 0
          ? 'no findings yet'
          : `${findings} finding${findings === 1 ? '' : 's'} so far`
      const started = review.startedAt ? ` · started ${ago(review.startedAt)}` : ''
      const note = review.note ? ` · ${review.note}` : ''
      return { label: review.update ? UPDATING : 'Reviewing…', detail: `${found}${started}${note}` }
    }
    case 'stale': {
      return { label: context.agentCalled ? AGENT_CALLED : 'No agent picked this up', detail: '' }
    }
    case 'done': {
      return context.ready ? { label: 'Review ready', detail: '' } : null
    }
    default: {
      return null
    }
  }
}
