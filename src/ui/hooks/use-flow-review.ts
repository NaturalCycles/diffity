import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ReviewResult } from '../../shared/api/index.js'
import type { CommentThread } from '../components/comments/types.js'
import type { GitHubDetails, PostedReviewEvent } from '../lib/api.js'
import type { ReviewMode } from '../lib/review-mode.js'
import { wasSubmitted } from '../lib/review-submission.js'
import { holdUnsavedWork } from '../lib/sign-in.js'
import { useReviewSubmission } from './use-review-submission.js'
import type { ReviewSubmission } from './use-review-submission.js'

interface FlowReviewInput {
  details: GitHubDetails | null
  threads: CommentThread[]
  sessionId: string | null
  reviewInProgress: boolean
  /** Null until the page knows its mode. */
  mode: ReviewMode | null
  /** Called after the forge took the review, with the type the review was posted as. */
  onPosted: (result: ReviewResult, event: PostedReviewEvent) => void
}

export interface FlowReview {
  review: ReviewSubmission
  /** A saved draft was taken up and the flow has not shown it on its post screen yet. */
  showDraft: boolean
  onDraftShown: () => void
  /** How many reviews GitHub took from this page. */
  posts: number
}

/**
 * The review the flow's post screen puts together, held by the page so it outlives the flow's
 * screens and a switch to the diff. It is offered only the threads not on the pull request yet.
 * A saved draft is taken up only when the page opens in the flow; in the diff the toolbar's dialog
 * takes it. While changed from its defaults or being submitted, the review counts as unsaved work
 * for leaving the page.
 */
export function useFlowReview(input: FlowReviewInput): FlowReview {
  const { details, threads, sessionId, reviewInProgress, mode, onPosted } = input
  const [posts, setPosts] = useState(0)
  const onSubmitted = useCallback(
    (result: ReviewResult, event: PostedReviewEvent) => {
      if (result.accepted) {
        setPosts(count => count + 1)
      }
      onPosted(result, event)
    },
    [onPosted],
  )
  const unposted = useMemo(() => threads.filter(thread => !wasSubmitted(thread)), [threads])
  const review = useReviewSubmission({
    details,
    threads: unposted,
    sessionId,
    reviewInProgress,
    restore: mode === null ? null : mode === 'flow',
    onSubmitted,
  })
  const holding = review.dirty || review.submitting
  useEffect(() => (holding ? holdUnsavedWork() : undefined), [holding])
  const [draftShown, setDraftShown] = useState(false)
  const onDraftShown = useCallback(() => setDraftShown(true), [])
  return { review, showDraft: review.restored && !draftShown, onDraftShown, posts }
}
