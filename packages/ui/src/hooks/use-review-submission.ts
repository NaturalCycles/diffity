import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import type { ReviewResult } from '@diffity/api';
import { createReviewOnGitHub, MovedOnError, type GitHubDetails, type ReviewEvent } from '../lib/api';
import { advanceAndGo, saveReviewDraft, takeReviewDraft } from '../lib/session-head';
import type { CommentThread } from '../components/comments/types';
import {
  canSubmitReview,
  isSubmittable,
  movedOnNote,
  submitLabel,
  summaryFromGeneralThreads,
  threadToPayload,
  wasSubmitted,
} from '../lib/review-submission';

interface ReviewSubmissionInput {
  /** Null when the session has no pull request, which leaves nothing to submit to. */
  details: GitHubDetails | null;
  threads: CommentThread[];
  sessionId: string | null;
  /** An agent is still writing findings, so the review is not ready to post. */
  reviewInProgress?: boolean;
  /** Called after the forge took the review. */
  onSubmitted: (result: ReviewResult) => void;
}

export type ReviewSubmission = ReturnType<typeof useReviewSubmission>;

/**
 * A review being put together for the pull request: its type, which comments go, an optional
 * summary, and the submission. A draft saved by an update to a newer head is taken up on mount.
 */
export function useReviewSubmission(input: ReviewSubmissionInput) {
  const { details, threads, sessionId, reviewInProgress, onSubmitted } = input;
  const [draft] = useState(() => (sessionId ? takeReviewDraft(sessionId) : null));
  const [event, setEvent] = useState<ReviewEvent>(draft?.event ?? 'COMMENT');
  const submittable = useMemo(() => threads.filter(isSubmittable), [threads]);
  const [selected, setSelected] = useState<Set<string>>(() => new Set(draft?.deselected.map(id => `-${id}`)));
  const [summary, setSummary] = useState(draft?.summary ?? '');
  // A review needs no summary: each finding stands on its line. One is written only on request.
  const [summaryOpen, setSummaryOpen] = useState(draft?.summary != null);
  /** The pull request's head, when posting found it had moved on since this session's. */
  const [movedTo, setMovedTo] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [updating, setUpdating] = useState(false);

  // Everything open is selected by default, including threads arriving from the agent while
  // the review is being put together; deselecting is the deliberate act.
  useEffect(() => {
    setSelected(prev => {
      const next = new Set(prev);
      for (const thread of submittable) {
        if (!prev.has(`-${thread.id}`) && !wasSubmitted(thread)) {
          next.add(thread.id);
        }
      }
      return next;
    });
  }, [submittable]);

  const chosen = submittable.filter(thread => selected.has(thread.id));
  const canSubmit = !!details && canSubmitReview({
    event,
    comments: chosen.length,
    summary,
    reviewInProgress,
  });

  const toggle = (id: string) => {
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
        // Remembered so the default-select effect does not re-add it.
        next.add(`-${id}`);
      } else {
        next.delete(`-${id}`);
        next.add(id);
      }
      return next;
    });
  };

  const toggleAll = () => {
    if (chosen.length === submittable.length) {
      setSelected(new Set(submittable.map(thread => `-${thread.id}`)));
      return;
    }
    setSelected(new Set(submittable.map(thread => thread.id)));
  };

  /** Opens the summary, starting from the general comments. */
  const openSummary = () => {
    setSummary(summaryFromGeneralThreads(threads));
    setSummaryOpen(true);
  };

  /** With `allowOutdated` the review goes to the reviewed commit although the pull request moved on. */
  const submit = async (allowOutdated = false) => {
    if (!canSubmit || !details) {
      return;
    }
    setSubmitting(true);
    try {
      const result = await createReviewOnGitHub({
        event,
        body: summary,
        comments: chosen.map(threadToPayload),
        ...(allowOutdated ? { allowOutdated } : {}),
      });

      if (result.failed > 0) {
        toast.error(`Review not submitted — ${result.failed} comment${result.failed !== 1 ? 's' : ''} rejected`, {
          description: result.errors.join('\n'),
        });
      } else {
        const skipped = result.skipped > 0 ? ` (${result.skipped} already on the PR)` : '';
        const moved = movedOnNote({ commitSha: result.commitSha, headSha: movedTo ?? details.headSha });
        toast.success(
          `Submitted ${result.submitted} comment${result.submitted !== 1 ? 's' : ''} as one review${skipped}`,
          moved ? { description: moved } : undefined,
        );
        // What went out is on the pull request now; resending it is chosen again, not assumed.
        setSelected(prev => {
          const next = new Set(prev);
          for (const thread of chosen) {
            next.delete(thread.id);
          }
          return next;
        });
        setEvent('COMMENT');
        setSummary('');
        setSummaryOpen(false);
        setMovedTo(null);
        onSubmitted(result);
      }
    } catch (err) {
      if (err instanceof MovedOnError) {
        setMovedTo(err.headSha);
        return;
      }
      toast.error('Failed to submit review', {
        description: err instanceof Error ? err.message : 'Unknown error',
      });
    } finally {
      setSubmitting(false);
    }
  };

  /** Moves to the pull request's current head, taking the review along as a draft. */
  const update = async () => {
    if (!sessionId) {
      return;
    }
    setUpdating(true);
    try {
      const left = await advanceAndGo(sessionId, next => saveReviewDraft(next, {
        summary: summaryOpen ? summary : null,
        event,
        deselected: submittable.filter(thread => !selected.has(thread.id)).map(thread => thread.id),
      }));
      if (!left) {
        setUpdating(false);
        setMovedTo(null);
      }
    } catch (err) {
      setUpdating(false);
      toast.error('Could not update to the pull request’s current head', {
        description: err instanceof Error ? err.message : 'Unknown error',
      });
    }
  };

  return {
    /** Whether a saved draft was taken up on mount. */
    restored: draft !== null,
    submittable,
    chosen,
    /** Whether a thread goes with the review. */
    isChosen: (id: string) => selected.has(id),
    canSubmit,
    event,
    setEvent,
    toggle,
    toggleAll,
    summary,
    setSummary,
    summaryOpen,
    openSummary,
    movedTo,
    submitting,
    updating,
    submit,
    update,
    submitLabel: submitLabel(event, chosen.length),
  };
}
