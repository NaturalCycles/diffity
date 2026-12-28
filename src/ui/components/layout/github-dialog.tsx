import dayjs from 'dayjs'
import relativeTime from 'dayjs/plugin/relativeTime'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { useDecisions } from '../../hooks/use-decisions.js'
import { useReviewSubmission } from '../../hooks/use-review-submission.js'
import { pullCommentsFromGitHub } from '../../lib/api.js'
import type { GitHubDetails } from '../../lib/api.js'
import { useExample } from '../../lib/example.js'
import { isOwnThread, undecidedFindingIds } from '../../lib/flow-items.js'
import type { ReviewProgress } from '../../lib/flow-items.js'
import { pullOutcome } from '../../lib/pull-outcome.js'
import { READ_ONLY_TITLE, useReadOnly } from '../../lib/read-only.js'
import { wasSubmitted } from '../../lib/review-submission.js'
import type { CommentThread } from '../comments/types.js'
import { DownloadIcon } from '../icons/download-icon.js'
import { GitHubIcon } from '../icons/github-icon.js'
import { UploadIcon } from '../icons/upload-icon.js'
import { XIcon } from '../icons/x-icon.js'
import { ExamplePostNote } from './example-post-note.js'
import { ApproveNote, DecidedLine } from './open-points.js'
import { ReviewEventButtons } from './review-event-buttons.js'

dayjs.extend(relativeTime)

interface GitHubDialogProps {
  details: GitHubDetails
  threads: CommentThread[]
  sessionId: string | null
  /** The reader's older sessions of the same pull request, whose decisions carry over as they do in the flow. */
  earlierSessions?: readonly string[]
  /** The signed-in user's id. */
  viewerId?: string
  /** What the reader decided of what there is; absent where the page does not know it. */
  progress?: ReviewProgress
  /** How many files of the diff the steps do not show and the reader has not marked Viewed. */
  filesNotShown?: number
  /** An agent is still writing findings, so the review is not ready to post. */
  reviewInProgress?: boolean
  onPulled: () => void
  onClose: () => void
}

export function GitHubDialog(props: GitHubDialogProps) {
  const {
    details,
    threads,
    sessionId,
    earlierSessions,
    viewerId,
    progress,
    filesNotShown = 0,
    reviewInProgress,
    onPulled,
    onClose,
  } = props
  const readOnly = useReadOnly()
  const example = useExample()
  const lockedTitle = readOnly ? READ_ONLY_TITLE : undefined
  const { commentCount } = details
  const [pulling, setPulling] = useState(false)
  const review = useReviewSubmission({
    details,
    threads,
    sessionId,
    reviewInProgress,
    onSubmitted: result => {
      // The page shows the posted review in its title and GitHub's comment count here, so it reads both again.
      onPulled()
      // With comments held back the dialog stays, so what is still chosen is not lost.
      if (result.failed === 0) {
        onClose()
      }
    },
  })
  const { submittable, chosen, canSubmit, movedTo, submitting, updating, setUndecided } = review
  const { decided } = useDecisions(sessionId, earlierSessions, viewerId)
  // The same rule as the flow's post screen: an agent's finding the reader has not kept is unchecked until they check it.
  useEffect(() => {
    setUndecided(readOnly || !sessionId ? new Set<string>() : undecidedFindingIds(threads, decided))
  }, [readOnly, sessionId, decided, threads, setUndecided])

  useEffect(() => {
    function handleKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        onClose()
      }
    }

    globalThis.addEventListener('keydown', handleKey)
    return () => globalThis.removeEventListener('keydown', handleKey)
  }, [onClose])

  async function handlePull() {
    if (!sessionId || commentCount === 0 || readOnly) {
      return
    }
    setPulling(true)
    try {
      const result = await pullCommentsFromGitHub(sessionId)
      const outcome = pullOutcome(result)
      toast[outcome.kind](outcome.message)
      if (outcome.refresh) {
        onPulled()
      }
    } catch (err) {
      toast.error('Failed to pull comments', {
        description: err instanceof Error ? err.message : 'Unknown error',
      })
    } finally {
      setPulling(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-label="Post to GitHub"
        data-post-dialog
        className="bg-bg rounded-xl shadow-lg w-full max-w-lg mx-4 font-sans max-h-[85vh] flex flex-col"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-start justify-between px-4 pt-4 pb-2">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 mb-1">
              <GitHubIcon className="w-4 h-4 text-text shrink-0" />
              <span className="text-sm font-semibold text-text truncate">{details.prTitle}</span>
            </div>
            <div className="flex items-center gap-1.5 text-[11px] text-text-muted pl-6">
              <span>#{details.prNumber}</span>
              <span>&middot;</span>
              <span>opened {dayjs(details.prCreatedAt).fromNow()}</span>
            </div>
          </div>
          <button
            onClick={onClose}
            aria-label="Close"
            title="Close"
            className="p-1 rounded-md text-text-muted hover:text-text hover:bg-hover transition-colors cursor-pointer shrink-0 mt-0.5"
          >
            <XIcon className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="px-4 pb-4 pt-2 space-y-3 overflow-y-auto">
          {progress && <DecidedLine progress={progress} className="text-xs" />}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-[11px] font-medium uppercase tracking-wider text-text-secondary">
                Summary
              </span>
              <span className="text-[11px] text-text-muted">Markdown</span>
            </div>
            {review.summaryOpen ? (
              <textarea
                aria-label="Summary"
                className="w-full h-20 px-2.5 py-2 border border-border rounded-md bg-bg text-xs outline-none focus:border-accent focus:ring-1 focus:ring-accent/20 resize-y placeholder:text-text-muted"
                placeholder="What the reviewer should take away, beyond the comments on the lines."
                value={review.summary}
                onChange={e => review.setSummary(e.target.value)}
                readOnly={readOnly}
                title={lockedTitle}
                autoFocus
              />
            ) : (
              <div className="flex flex-wrap items-center gap-2 px-2.5 py-2 border border-dashed border-border rounded-md text-[11px] text-text-muted">
                <span className="flex-1 min-w-40">
                  No summary. Each comment stands on its line.
                </span>
                <button
                  type="button"
                  className="px-2 py-1 rounded-md border border-border bg-bg text-text-secondary hover:bg-hover cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                  onClick={review.openSummary}
                  disabled={readOnly}
                  title={lockedTitle}
                >
                  Write a summary
                </button>
              </div>
            )}
          </div>

          <div>
            <div className="flex items-center justify-between mb-1.5">
              <span className="text-[11px] font-medium uppercase tracking-wider text-text-secondary">
                Comments
              </span>
              {submittable.length > 0 && (
                <button
                  className="text-[11px] text-accent hover:underline cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                  onClick={review.toggleAll}
                  disabled={readOnly}
                  title={lockedTitle}
                >
                  {chosen.length === submittable.length ? 'Deselect all' : 'Select all'}
                </button>
              )}
            </div>
            {submittable.length === 0 ? (
              <div className="text-xs text-text-muted py-2">
                No open comments. A summary on its own still makes a review.
              </div>
            ) : (
              <ul className="border border-border rounded-md divide-y divide-border max-h-56 overflow-y-auto">
                {submittable.map(thread => (
                  <li key={thread.id} className="flex gap-2 px-2.5 py-2">
                    <input
                      type="checkbox"
                      checked={review.isChosen(thread.id)}
                      onChange={() => review.toggle(thread.id)}
                      disabled={readOnly}
                      title={lockedTitle}
                      className="accent-accent cursor-pointer w-3 h-3 mt-0.5 shrink-0 disabled:cursor-not-allowed"
                      aria-label={`Include ${thread.filePath}:${lineLabel(thread)}`}
                    />
                    <button
                      className="min-w-0 flex-1 text-left cursor-pointer disabled:cursor-not-allowed"
                      onClick={() => review.toggle(thread.id)}
                      disabled={readOnly}
                      title={lockedTitle}
                    >
                      <div className="flex items-baseline gap-1.5">
                        <span className="text-[11px] font-medium text-text truncate">
                          {thread.filePath}
                        </span>
                        <span className="text-[11px] text-text-muted tabular-nums shrink-0">
                          {lineLabel(thread)}
                        </span>
                        {isOwnThread(thread) && (
                          <span className="text-[10px] text-text-secondary shrink-0">
                            your comment
                          </span>
                        )}
                        {review.undecided.has(thread.id) && (
                          <span className="text-[10px] text-text-muted shrink-0">not decided</span>
                        )}
                        {wasSubmitted(thread) && (
                          <span className="text-[10px] text-text-muted shrink-0">
                            already on the pull request
                          </span>
                        )}
                        {thread.comments.length > 1 && (
                          <span className="text-[10px] text-text-muted shrink-0">
                            +{thread.comments.length - 1} repl
                            {thread.comments.length === 2 ? 'y' : 'ies'} · not sent
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-text-secondary line-clamp-2">
                        {thread.comments[0]?.body}
                      </div>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {!readOnly && review.undecided.size > 0 && (
              <div className="text-[11px] text-text-secondary mt-1.5">
                Findings you have not kept are not checked.
              </div>
            )}
          </div>

          {reviewInProgress && (
            <div className="flex items-center gap-2 px-2.5 py-2 rounded-md border border-accent/40 bg-accent/10 text-[11px] text-text">
              A review is still in progress — more findings may arrive. Wait for it to finish before
              submitting.
            </div>
          )}

          {progress && !readOnly && !details.viewerDidAuthor && (
            <ApproveNote
              progress={progress}
              filesNotShown={filesNotShown}
              approving={review.event === 'APPROVE'}
              className="text-xs"
            />
          )}

          {movedTo ? (
            <div
              role="alertdialog"
              aria-label="The pull request has moved on"
              data-testid="moved-on-confirm"
              className="space-y-2 px-2.5 py-2 rounded-md border border-accent/40 bg-accent/10 text-[11px] text-text"
            >
              <div>
                The pull request has moved on to <code>{movedTo.slice(0, 7)}</code> since{' '}
                <code>{details.headSha.slice(0, 7)}</code>, the commit you reviewed. Update to see
                the new code; open findings and this draft come along. Or post to the reviewed
                commit, where GitHub marks lines changed since as outdated.
              </div>
              <div className="flex items-center gap-2 justify-end">
                <button
                  type="button"
                  onClick={() => void review.submit(true)}
                  disabled={readOnly || submitting || updating || !canSubmit}
                  title={lockedTitle}
                  className="px-3 py-1.5 text-xs font-medium rounded-md border border-border bg-bg hover:bg-hover text-text-secondary cursor-pointer disabled:opacity-50"
                >
                  Post to {details.headSha.slice(0, 7)} anyway
                </button>
                <button
                  type="button"
                  onClick={() => void review.update()}
                  disabled={readOnly || submitting || updating || !sessionId}
                  title={lockedTitle}
                  className="px-3 py-1.5 text-xs font-medium rounded-md bg-button text-white hover:bg-button-hover cursor-pointer disabled:opacity-50"
                >
                  Update to {movedTo.slice(0, 7)}
                </button>
              </div>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <ReviewEventButtons
                value={review.event}
                onChange={review.setEvent}
                ownPullRequest={details.viewerDidAuthor}
                className="flex-1"
              />
              <button
                onClick={() => void review.submit()}
                disabled={readOnly || example || submitting || !canSubmit}
                title={lockedTitle}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-button text-white hover:bg-button-hover transition-colors cursor-pointer disabled:opacity-50 shrink-0"
              >
                {submitting ? (
                  <span className="w-3 h-3 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                ) : (
                  <UploadIcon className="w-3 h-3" />
                )}
                {review.submitLabel}
              </button>
            </div>
          )}

          {example && <ExamplePostNote className="text-xs text-text" />}

          <div className="flex items-center justify-between py-2.5 px-3 bg-bg-secondary rounded-lg">
            <div>
              <div className="text-xs font-medium text-text">
                {commentCount} comment{commentCount === 1 ? '' : 's'} on GitHub
              </div>
              <div className="text-[11px] text-text-muted mt-0.5">Review comments on the PR</div>
            </div>
            {commentCount > 0 && sessionId && !example && (
              <button
                onClick={handlePull}
                disabled={readOnly || pulling}
                title={lockedTitle}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-bg-tertiary text-text-secondary hover:text-text transition-colors cursor-pointer disabled:opacity-50 shrink-0"
              >
                {pulling ? (
                  <span className="w-3 h-3 border-2 border-text-muted/30 border-t-text-muted rounded-full animate-spin" />
                ) : (
                  <DownloadIcon className="w-3 h-3" />
                )}
                Pull from PR
              </button>
            )}
          </div>

          {!example && (
            <a
              href={details.prUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center justify-center gap-1.5 w-full py-2 text-xs text-text-muted hover:text-text transition-colors"
            >
              Open on GitHub
              <svg
                className="w-3 h-3"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M6 3h7v7" />
                <path d="M13 3L6 10" />
              </svg>
            </a>
          )}
        </div>
      </div>
    </div>
  )
}

function lineLabel(thread: CommentThread): string {
  return thread.startLine === thread.endLine
    ? `${thread.startLine}`
    : `${thread.startLine}-${thread.endLine}`
}
