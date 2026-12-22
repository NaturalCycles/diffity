import type { CommentKind, CommentThread } from '../components/comments/types.js'
import { GENERAL_THREAD_FILE_PATH, isThreadResolved } from '../components/comments/types.js'
import type { PostedReviewEvent, PrComment, ReviewEvent } from './api.js'
import { originOf } from './findings.js'

export function isReviewComment(comment: { kind?: CommentKind }): boolean {
  return (comment.kind ?? 'review') === 'review'
}

/**
 * Only the finding travels. Everything said after it was said to work out what the finding should
 * say, so the way to get an answer onto the pull request is to amend the finding, not to ship the
 * conversation that produced it.
 */
export function findingOf(thread: CommentThread): string | undefined {
  return thread.comments.find(isReviewComment)?.body
}

export function threadToPayload(thread: CommentThread): PrComment {
  const finding = findingOf(thread)

  return {
    threadId: thread.id,
    filePath: thread.filePath,
    side: thread.side === 'old' ? 'LEFT' : 'RIGHT',
    startLine: thread.startLine === thread.endLine ? null : thread.startLine,
    endLine: thread.endLine,
    body: finding ?? '',
  }
}

export function isSubmittable(thread: CommentThread): boolean {
  return (
    !isThreadResolved(thread) &&
    thread.filePath !== GENERAL_THREAD_FILE_PATH &&
    thread.comments.some(isReviewComment)
  )
}

export function isGeneral(thread: CommentThread): boolean {
  return !isThreadResolved(thread) && thread.filePath === GENERAL_THREAD_FILE_PATH
}

/**
 * General comments belong to no line, so they seed the review's summary rather than being
 * dropped, which is what happened when only line comments could be pushed.
 */
export function summaryFromGeneralThreads(threads: CommentThread[]): string {
  return threads
    .filter(isGeneral)
    .map(findingOf)
    .filter(body => !!body)
    .join('\n\n')
}

export const REVIEW_EVENT_LABELS: Record<ReviewEvent, string> = {
  COMMENT: 'Comment',
  APPROVE: 'Approve',
  REQUEST_CHANGES: 'Request changes',
}

/**
 * The submit button's words: what the review does, then how many comments go with it, and whether a
 * summary goes too. A plain comment review with no comments has only its summary to send.
 */
export function submitLabel(event: ReviewEvent, comments: number, withSummary = false): string {
  const attached = `${comments} comment${comments === 1 ? '' : 's'}`
  const summary = withSummary ? ' and summary' : ''
  if (event === 'COMMENT') {
    return comments > 0 ? `Post ${attached}${summary}` : 'Post summary'
  }
  if (comments > 0) {
    return `${REVIEW_EVENT_LABELS[event]} with ${attached}${summary}`
  }
  return withSummary ? `${REVIEW_EVENT_LABELS[event]} with summary` : REVIEW_EVENT_LABELS[event]
}

/** Said where the reader keeps or dismisses findings: nothing about those decisions reaches the server. */
export const SAVED_IN_BROWSER = 'Your decisions are saved in this browser only.'

/**
 * A plain comment needs something to say, and so does a review to finish on GitHub. A verdict does
 * not: an approval with nothing attached is a normal thing to send, and the forge accepts it.
 */
export function canSubmitReview(input: {
  event: PostedReviewEvent
  comments: number
  summary: string
  reviewInProgress?: boolean
}): boolean {
  if (input.reviewInProgress) {
    return false
  }

  if (input.event !== 'COMMENT' && input.event !== 'PENDING') {
    return true
  }

  return input.comments > 0 || input.summary.trim().length > 0
}

/**
 * What to say about where a submitted review landed: nothing when it went to the pull request's
 * head, and one line when the author had pushed since, so the review went to the commit that was
 * actually reviewed. GitHub marks any line the author has changed since as outdated, which is the
 * right outcome and worth knowing about.
 */
export function movedOnNote(input: { commitSha: string; headSha: string }): string | null {
  return input.commitSha === input.headSha
    ? null
    : 'Posted against the commit you reviewed; the pull request has moved on since.'
}

/** Already on the pull request, so resending has to be asked for rather than assumed. */
export function wasSubmitted(thread: CommentThread): boolean {
  return originOf(thread) !== 'local'
}
