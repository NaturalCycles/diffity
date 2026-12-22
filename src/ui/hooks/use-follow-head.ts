import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { MovedOn } from '../lib/api.js'
import { advanceAndGo } from '../lib/session-head.js'
import { readPageState, safeToLeave } from '../lib/sign-in.js'

/** A review for the pull request held by the page, which a move to a newer head must not lose. */
export interface FollowedReview {
  dirty: boolean
  submitting: boolean
  saveDraft: (nextSessionId: string) => void
}

function postDialogOpen(doc: Document = document): boolean {
  return doc.querySelector('[data-post-dialog]') !== null
}

/**
 * A page opened on an outdated session moves to the current one before the reader starts. Later it
 * follows the head only while nobody is looking at it — the tab hidden, or just shown again — and
 * only when nothing would be lost: no draft (a review held in memory counts, see `holdUnsavedWork`),
 * no field being edited, no save under way, no post dialog open. Otherwise, and always while the
 * reader is on the page, a head that moves is offered as an update instead, which takes a changed
 * `review` along as a draft and does nothing while it is being submitted. It never moves while a
 * review of this session is queued or under way, whose findings would land where the reader no
 * longer looks.
 */
export function useFollowHead(
  sessionId: string | null,
  movedOn: MovedOn | null | undefined,
  reviewing = false,
  review?: FollowedReview,
) {
  const checked = useRef(false)
  // Read when the server answers, which can be after a review was asked for meanwhile.
  const reviewingNow = useRef(reviewing)
  reviewingNow.current = reviewing
  const reviewNow = useRef(review)
  reviewNow.current = review
  const inFlight = useRef(false)
  const [updating, setUpdating] = useState(false)

  const update = useCallback(
    async (mayLeave?: () => boolean, beforeLeaving?: (next: string) => void) => {
      if (!sessionId || inFlight.current) {
        return
      }
      inFlight.current = true
      setUpdating(true)
      try {
        if (!(await advanceAndGo(sessionId, beforeLeaving, mayLeave))) {
          inFlight.current = false
          setUpdating(false)
        }
      } catch (err) {
        inFlight.current = false
        setUpdating(false)
        toast.error('Could not update to the pull request’s current head', {
          description: err instanceof Error ? err.message : undefined,
        })
      }
    },
    [sessionId],
  )

  const followIfUnattended = useCallback(() => {
    function unattended() {
      return !reviewingNow.current && safeToLeave(readPageState()) && !postDialogOpen()
    }

    if (!movedOn || !unattended()) {
      return
    }
    void update(unattended)
  }, [movedOn, update])

  useEffect(() => {
    if (!sessionId) {
      return
    }
    if (!checked.current) {
      checked.current = true
      if (movedOn && !reviewing) {
        void update(() => !reviewingNow.current && safeToLeave(readPageState()))
      }
      return
    }
    if (document.visibilityState === 'hidden') {
      followIfUnattended()
    }
  }, [sessionId, movedOn, reviewing, update, followIfUnattended])

  useEffect(() => {
    document.addEventListener('visibilitychange', followIfUnattended)
    return () => document.removeEventListener('visibilitychange', followIfUnattended)
  }, [followIfUnattended])

  /** The reader's own update: a changed review goes along as a draft; none while it is being submitted. */
  const updateAsked = useCallback(() => {
    const held = reviewNow.current
    if (held?.submitting) {
      return
    }
    // Read when the server has answered: the review can still be edited while the request runs.
    void update(undefined, next => {
      const latest = reviewNow.current
      if (latest?.dirty) {
        latest.saveDraft(next)
      }
    })
  }, [update])

  return { movedOn: movedOn ?? null, updating, update: updateAsked }
}
