import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { ReviewResult } from '../../shared/api/index.js'
import type { CommentThread } from '../components/comments/types.js'
import { createReviewOnGitHub, MovedOnError, PendingExistsError } from '../lib/api.js'
import type { GitHubDetails, PostedReviewEvent, ReviewEvent } from '../lib/api.js'
import { reviewBody } from '../lib/review-link.js'
import {
  canSubmitReview,
  isSubmittable,
  movedOnNote,
  submitLabel,
  summaryFromGeneralThreads,
  threadToPayload,
  wasSubmitted,
} from '../lib/review-submission.js'
import { advanceAndGo, saveReviewDraft, takeReviewDraft } from '../lib/session-head.js'
import type { ReviewDraft } from '../lib/session-head.js'

interface ReviewSubmissionInput {
  /** Null when the session has no pull request, which leaves nothing to submit to. */
  details: GitHubDetails | null
  threads: CommentThread[]
  sessionId: string | null
  /** An agent is still writing findings, so the review is not ready to post. */
  reviewInProgress?: boolean
  /**
   * Whether this review takes up a saved draft, decided once: at mount, or at the first render
   * after that where it is not null and the session is known. True by default.
   */
  restore?: boolean | null
  /** Called after the forge took the review, with the type the review was posted as. */
  onSubmitted: (result: ReviewResult, event: PostedReviewEvent) => void
}

export type ReviewSubmission = ReturnType<typeof useReviewSubmission>

/**
 * A review being put together for the pull request: its type, which comments go, an optional
 * summary, and the submission. A draft saved by an update to a newer head is taken up on mount.
 */
export function useReviewSubmission(input: ReviewSubmissionInput) {
  const { details, threads, sessionId, reviewInProgress, restore = true, onSubmitted } = input
  const [draft] = useState(() => (restore && sessionId ? takeReviewDraft(sessionId) : null))
  const restoreDecided = useRef(restore !== null && sessionId !== null)
  const [restored, setRestored] = useState(draft !== null)
  const [event, setEvent] = useState<ReviewEvent>(draft?.event ?? 'COMMENT')
  const submittable = useMemo(() => threads.filter(isSubmittable), [threads])
  /**
   * A thread's id when it goes by default, `+id` when the reader checked it, and `-id` when the
   * reader unchecked it.
   */
  const [selected, setSelected] = useState<Set<string>>(
    () => new Set(draft ? draftMarkers(draft) : []),
  )
  /** Threads that go only when the reader checks them: on the flow's post screen, the findings not decided yet. */
  const [undecided, setUndecidedState] = useState<ReadonlySet<string>>(NONE)
  // The caller may hand over a new set with the same ids on every render; keeping the old one ends the update there.
  const setUndecided = useCallback((next: ReadonlySet<string>) => {
    setUndecidedState(prev => (sameIds(prev, next) ? prev : next))
  }, [])
  const [summary, setSummary] = useState(draft?.summary ?? '')
  // A review needs no summary: each finding stands on its line. One is written only on request.
  const [summaryOpen, setSummaryOpen] = useState(draft?.summary != null)
  /** The pull request's head, when posting found it had moved on since this session's. */
  const [movedTo, setMovedTo] = useState<string | null>(null)
  /** The post that found the pull request moved on was "Continue on GitHub", so posting anyway continues there too. */
  const [movedWhilePending, setMovedWhilePending] = useState(false)
  /** The pull request's files page, when GitHub already holds an unsubmitted review of the reader's there. */
  const [pendingExists, setPendingExists] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [updating, setUpdating] = useState(false)

  // Everything open is selected by default, including threads arriving from the agent while
  // the review is being put together, unless `undecided` holds it; deselecting is the deliberate act.
  useEffect(() => {
    // The same set back when nothing is added, so a new but equal list of threads settles.
    setSelected(prev => {
      let next = prev
      for (const thread of submittable) {
        if (!prev.has(thread.id) && !prev.has(`-${thread.id}`) && !wasSubmitted(thread)) {
          next = next === prev ? new Set(prev) : next
          next.add(thread.id)
        }
      }
      return next
    })
  }, [submittable])

  useEffect(() => {
    if (restoreDecided.current || restore === null || sessionId === null) {
      return
    }
    restoreDecided.current = true
    const late = restore ? takeReviewDraft(sessionId) : null
    if (late) {
      applyDraft(late)
    }
  }, [restore, sessionId])

  /** Takes up a draft found after mount, keeping the default selection of the rest. */
  function applyDraft(late: ReviewDraft) {
    setEvent(late.event)
    setSummary(late.summary ?? '')
    setSummaryOpen(late.summary != null)
    setSelected(prev => {
      const next = new Set(prev)
      for (const id of late.deselected) {
        next.delete(id)
        next.delete(`+${id}`)
        next.add(`-${id}`)
      }
      for (const id of late.included) {
        next.delete(`-${id}`)
        next.add(`+${id}`)
      }
      return next
    })
    setRestored(true)
  }

  // The session link the post screen adds to the summary; part of what is sent, not of the summary the reader edits.
  const [link, setLink] = useState<string | null>(null)

  function isChosen(id: string) {
    return selected.has(`+${id}`) || (selected.has(id) && !undecided.has(id))
  }

  const chosen = submittable.filter(thread => isChosen(thread.id))
  const canSubmit =
    !!details &&
    canSubmitReview({
      event,
      comments: chosen.length,
      summary: reviewBody(summary, link),
      reviewInProgress,
    })
  const canContinueOnGitHub =
    !!details &&
    canSubmitReview({
      event: 'PENDING',
      comments: chosen.length,
      summary: reviewBody(summary, link),
      reviewInProgress,
    })

  function toggle(id: string) {
    const checked = isChosen(id)
    setSelected(prev => {
      const next = new Set(prev)
      if (checked) {
        next.delete(id)
        next.delete(`+${id}`)
        // Remembered so the default-select effect does not re-add it.
        next.add(`-${id}`)
      } else {
        next.delete(`-${id}`)
        next.add(id)
        // Only where the check is what makes it go: the marker counts as a change to the review.
        if (undecided.has(id)) {
          next.add(`+${id}`)
        }
      }
      return next
    })
  }

  /** Forgets the reader's own check or uncheck of a comment, so that it goes or stays by the default again. */
  const resetChoice = useCallback((id: string) => {
    setSelected(prev => {
      if (!prev.has(`+${id}`) && !prev.has(`-${id}`)) {
        return prev
      }
      const next = new Set(prev)
      next.delete(`+${id}`)
      next.delete(`-${id}`)
      next.add(id)
      return next
    })
  }, [])

  function toggleAll() {
    if (chosen.length === submittable.length) {
      setSelected(new Set(submittable.map(thread => `-${thread.id}`)))
      return
    }
    setSelected(
      new Set(
        submittable.flatMap(thread =>
          undecided.has(thread.id) ? [thread.id, `+${thread.id}`] : [thread.id],
        ),
      ),
    )
  }

  /** Opens the summary, starting from the general comments. */
  function openSummary() {
    setSummary(summaryFromGeneralThreads(threads))
    setSummaryOpen(true)
  }

  /**
   * With `allowOutdated` the review goes to the reviewed commit although the pull request moved on.
   * The session link is added to the summary in what is sent only, so posting again adds it once.
   */
  async function submit(allowOutdated = false) {
    if (!canSubmit) {
      return
    }
    await send(event, allowOutdated, null)
  }

  /**
   * Sends the review to GitHub without submitting it and opens the pull request's files page there,
   * where the reader finishes it. The tab opens in the click itself, before the request, so that a
   * pop-up blocker lets it through; it is closed again when nothing was started.
   */
  function continueOnGitHub(allowOutdated = false) {
    if (!canContinueOnGitHub) {
      return
    }
    const tab = window.open('about:blank', '_blank')
    if (tab) {
      tab.opener = null
    }
    void send('PENDING', allowOutdated, tab)
  }

  /** Answers the moved-on question with the kind of post that asked it. */
  function postAnyway() {
    return movedWhilePending ? continueOnGitHub(true) : void submit(true)
  }

  /** `tab`: the window opened for a review continued on GitHub; null when there is none to fill. */
  async function send(kind: PostedReviewEvent, allowOutdated: boolean, tab: Window | null) {
    if (!details) {
      tab?.close()
      return
    }
    const pending = kind === 'PENDING'
    setSubmitting(true)
    setPendingExists(null)
    try {
      const result = await createReviewOnGitHub({
        event: kind,
        body: reviewBody(summary, link),
        comments: chosen.map(threadToPayload),
        ...(allowOutdated ? { allowOutdated } : {}),
      })

      const rejected = `${result.failed} comment${result.failed === 1 ? '' : 's'} rejected`
      // GitHub can take a review while the server held back comments it could not place.
      if (!result.accepted && (result.failed > 0 || result.errors.length > 0)) {
        tab?.close()
        const refused = pending ? 'Review not started on GitHub' : 'Review not submitted'
        // A refused approval or summary has no comment to count, only GitHub's reason.
        toast.error(result.failed > 0 ? `${refused} — ${rejected}` : refused, {
          description: result.errors.join('\n'),
        })
        return
      }
      if (!result.accepted && pending) {
        tab?.close()
        toast.error('Review not started on GitHub', {
          description: 'Every chosen comment is already on the pull request.',
        })
        return
      }
      const skipped = result.skipped > 0 ? ` (${result.skipped} already on the PR)` : ''
      const comments = `${result.submitted} comment${result.submitted === 1 ? '' : 's'}`
      const posted = pending
        ? `Started a review on GitHub with ${comments}${skipped}`
        : postedNote(result.submitted, comments, summary.trim() !== '', skipped)
      const filesUrl = result.reviewUrl ?? `${details.prUrl}/files`
      if (pending && tab) {
        tab.location.href = filesUrl
      }
      const finish = pending
        ? 'Finish it on GitHub: choose Comment, Approve or Request changes there.'
        : null
      // Without a tab, the pop-up was blocked; the link goes with the message instead.
      const open =
        pending && !tab
          ? { label: 'Open on GitHub', onClick: () => window.open(filesUrl, '_blank', 'noopener') }
          : undefined
      if (result.failed > 0) {
        toast.warning(`${posted} — ${rejected}`, {
          description: result.errors.join('\n'),
          action: open,
        })
      } else {
        const moved = movedOnNote({
          commitSha: result.commitSha,
          headSha: movedTo ?? details.headSha,
        })
        const description = [finish, moved].filter(Boolean).join(' ')
        toast.success(posted, { ...(description ? { description } : {}), action: open })
      }
      // What went out is on the pull request now; resending it is chosen again, not assumed.
      const sent = new Set(
        result.failed > 0 ? result.submittedThreadIds : chosen.map(thread => thread.id),
      )
      setSelected(prev => {
        const next = new Set(prev)
        for (const id of sent) {
          next.delete(id)
          next.delete(`+${id}`)
        }
        return next
      })
      setEvent('COMMENT')
      setSummary('')
      setSummaryOpen(false)
      setMovedTo(null)
      onSubmitted(result, kind)
    } catch (err) {
      tab?.close()
      if (err instanceof MovedOnError) {
        setMovedTo(err.headSha)
        setMovedWhilePending(pending)
        return
      }
      if (err instanceof PendingExistsError) {
        setPendingExists(err.url)
        return
      }
      toast.error(pending ? 'Failed to start the review on GitHub' : 'Failed to submit review', {
        description: err instanceof Error ? err.message : 'Unknown error',
      })
    } finally {
      setSubmitting(false)
    }
  }

  /** Keeps the review as a draft for the session `next`, which takes it up when it opens. */
  function saveDraft(next: string) {
    return saveReviewDraft(next, {
      summary: summaryOpen ? summary : null,
      event,
      deselected: deselectedIds(selected),
      included: includedIds(selected),
    })
  }

  // The review can still be edited while the move to the newer head is being prepared.
  const saveDraftNow = useRef(saveDraft)
  saveDraftNow.current = saveDraft

  /** Moves to the pull request's current head, taking the review along as a draft. */
  async function update() {
    if (!sessionId) {
      return
    }
    setUpdating(true)
    try {
      const left = await advanceAndGo(sessionId, next => saveDraftNow.current(next))
      if (!left) {
        setUpdating(false)
        setMovedTo(null)
      }
    } catch (err) {
      setUpdating(false)
      toast.error('Could not update to the pull request’s current head', {
        description: err instanceof Error ? err.message : 'Unknown error',
      })
    }
  }

  return {
    /** Whether a saved draft was taken up. */
    restored,
    /** The reader changed the review from its defaults: the type, a summary, or an unchecked comment. */
    dirty:
      event !== 'COMMENT' ||
      summary.trim() !== '' ||
      deselectedIds(selected).length > 0 ||
      includedIds(selected).length > 0,
    submittable,
    chosen,
    /** Whether a thread goes with the review. */
    isChosen,
    undecided,
    setUndecided,
    canSubmit,
    /** Whether "Continue on GitHub" has something to send: a comment or a summary. */
    canContinueOnGitHub,
    setLink,
    event,
    setEvent,
    toggle,
    toggleAll,
    resetChoice,
    summary,
    setSummary,
    summaryOpen,
    openSummary,
    movedTo,
    /** The moved-on question came from "Continue on GitHub". */
    movedWhilePending,
    /** The pull request's files page, when GitHub already holds an unsubmitted review of the reader's. */
    pendingExists,
    submitting,
    updating,
    submit,
    continueOnGitHub,
    postAnyway,
    update,
    saveDraft,
    submitLabel: submitLabel(event, chosen.length, summary.trim() !== ''),
  }
}

/** What a submitted review sent, so a review that was only a summary does not read as "0 comments". */
function postedNote(
  submitted: number,
  comments: string,
  withSummary: boolean,
  skipped: string,
): string {
  if (submitted === 0 && withSummary) {
    return `Summary posted${skipped}`
  }
  return `Submitted ${comments}${withSummary ? ' and the summary' : ''} as one review${skipped}`
}

const NONE: ReadonlySet<string> = new Set()

function sameIds(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return a.size === b.size && [...a].every(id => b.has(id))
}

/**
 * The comments the reader unchecked, from the markers alone: the list of threads can be empty
 * while it loads, or lose threads while the session moves to a newer head.
 */
function deselectedIds(selected: Set<string>): string[] {
  return [...selected].filter(key => key.startsWith('-')).map(key => key.slice(1))
}

/**
 * The comments that go because the reader checked them, from the markers alone, as `deselectedIds`: a restored
 * check counts before the threads show whether it is still needed.
 */
function includedIds(selected: Set<string>): string[] {
  return [...selected].filter(key => key.startsWith('+')).map(key => key.slice(1))
}

function draftMarkers(draft: ReviewDraft): string[] {
  return [...draft.deselected.map(id => `-${id}`), ...draft.included.map(id => `+${id}`)]
}
