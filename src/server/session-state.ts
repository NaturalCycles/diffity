import type { PostedReviewEvent, ReviewState } from '../shared/api/index.js'
import {
  itemsToDecide,
  reviewProgress,
  unpostedComment,
  unreadAnswer,
} from '../shared/review-items.js'
import type { PartProgress } from '../shared/review-items.js'
import type { Decisions } from './decisions.js'
import type { PrSessionSummary, Reviews } from './reviews.js'

/** `total` and `decided` are over all parts of the flow. */
export interface SessionState extends PartProgress {
  review: ReviewState
  /** The pull request has commits the session does not show yet. */
  moved: boolean
  /** The review is of an older head; no agent was asked about the commits since. */
  carried: boolean
  posted: PostedReviewEvent | null
  /** Something added after the last review was posted from the session is still to decide or to post. */
  newSincePost: boolean
}

export type SessionBadgeKind =
  | 'new-commits'
  | 'reviewing'
  | 'not-picked-up'
  | 'ready-to-read'
  | 'in-progress'
  | 'ready-to-post'
  | 'posted'

export interface BadgeText {
  label: string
  /** One sentence that explains the label. */
  title: string
}

export interface SessionBadge extends BadgeText {
  kind: SessionBadgeKind
}

export interface SessionBadges {
  state: SessionBadge | null
  /** How many answers of the agent the user has not seen; null when there are none. */
  answers: BadgeText | null
}

export type BadgesOf = (session: PrSessionSummary, moved: boolean) => SessionBadges

/** The badges of these sessions of the user, from the progress as the review page counts it. */
export async function sessionBadges(
  deps: { reviews: Reviews; decisions: Decisions },
  userId: string,
  sessions: PrSessionSummary[],
): Promise<BadgesOf> {
  const ids = [...new Set(sessions.map(session => session.id))]
  const [facts, decisions] = await Promise.all([
    deps.reviews.reviewFacts(userId, ids),
    deps.decisions.loadAll(userId, ids),
  ])
  return (session, moved) => {
    const { threads, activeTour } = facts.get(session.id) ?? { threads: [], activeTour: null }
    const decided = new Set(decisions.get(session.id))
    const parts = Object.values(reviewProgress(threads, activeTour, decided))
    const posted = session.postedReview

    function isNew(added: { createdAt: string } | null): boolean {
      return posted !== null && added !== null && added.createdAt > posted.at
    }

    return {
      state: sessionBadge({
        review: session.review,
        moved,
        carried: session.carried,
        posted: posted?.event ?? null,
        total: parts.reduce((sum, part) => sum + part.total, 0),
        decided: parts.reduce((sum, part) => sum + part.decided, 0),
        newSincePost:
          threads.some(thread => isNew(unpostedComment(thread))) ||
          itemsToDecide(threads, activeTour).some(
            item => isNew(item) && !decided.has(item.decidedKey),
          ),
      }),
      answers: answersBadge(threads.filter(thread => unreadAnswer(thread) !== null).length),
    }
  }
}

/**
 * Where the user's session stands: the agent's work first, then the user's own. Null for a session
 * that holds no review and that no agent was asked to review.
 */
export function sessionBadge(state: SessionState): SessionBadge | null {
  const { review, moved, carried, posted, total, decided, newSincePost } = state
  if (moved) {
    return {
      kind: 'new-commits',
      label: 'New commits',
      title: 'The pull request has commits the session does not show yet',
    }
  }
  if (review === 'queued' || review === 'claimed' || review === 'reviewing') {
    return {
      kind: 'reviewing',
      label: 'Reviewing',
      title: 'The agent’s review is not finished yet',
    }
  }
  if (review === 'stale') {
    return {
      kind: 'not-picked-up',
      label: 'Not picked up',
      title: 'No agent took the review request',
    }
  }
  if (posted && !newSincePost) {
    return { kind: 'posted', ...POSTED_BADGES[posted] }
  }
  if (posted && decided === total) {
    return {
      kind: 'ready-to-post',
      label: 'Ready to post',
      title: 'A comment that was added since your last review is not posted yet',
    }
  }
  if (carried && decided === total) {
    return {
      kind: 'new-commits',
      label: 'New commits',
      title: 'No agent has reviewed the commits added since your earlier session',
    }
  }
  if (total === 0) {
    return review === 'none'
      ? null
      : {
          kind: 'ready-to-read',
          label: 'Ready to read',
          title: 'The agent’s review is done and left nothing to decide',
        }
  }
  if (decided === 0) {
    return {
      kind: 'ready-to-read',
      label: 'Ready to read',
      title: 'You have not decided anything in the agent’s review yet',
    }
  }
  if (decided < total) {
    return {
      kind: 'in-progress',
      label: `${decided} of ${total} decided`,
      title: `You have decided ${decided} of the ${total} findings, decisions, and interface changes in the agent’s review`,
    }
  }
  return {
    kind: 'ready-to-post',
    label: 'Ready to post',
    title: 'You have decided everything, and no review was posted from this session yet',
  }
}

function answersBadge(unread: number): BadgeText | null {
  if (unread === 0) {
    return null
  }
  return unread === 1
    ? {
        label: '1 answer',
        title: 'The agent answered a question, and you have not read the answer',
      }
    : {
        label: `${unread} answers`,
        title: `The agent answered ${unread} questions, and you have not read the answers`,
      }
}

const POSTED_BADGES: Record<PostedReviewEvent, BadgeText> = {
  APPROVE: { label: 'Approved', title: 'An approval was posted from this session' },
  REQUEST_CHANGES: {
    label: 'Changes requested',
    title: 'A review that requests changes was posted from this session',
  },
  COMMENT: {
    label: 'Comments posted',
    title: 'A review with comments was posted from this session',
  },
  PENDING: {
    label: 'Sent to GitHub',
    title: 'The comments were sent to a review on GitHub that was not submitted yet',
  },
}
