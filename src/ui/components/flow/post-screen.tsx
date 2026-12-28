import { useEffect, useId, useMemo } from 'react'
import type { PostedReview } from '../../../shared/api/index.js'
import { useLinkInReview } from '../../hooks/use-link-in-review.js'
import type { LinkInReview } from '../../hooks/use-link-in-review.js'
import type { ReviewSubmission } from '../../hooks/use-review-submission.js'
import type { GitHubDetails } from '../../lib/api.js'
import { cn } from '../../lib/cn.js'
import type { FileNotShown } from '../../lib/coverage.js'
import { useExample } from '../../lib/example.js'
import type { Finding } from '../../lib/findings.js'
import { isOwnThread } from '../../lib/flow-items.js'
import type { FlowItem, ReviewProgress } from '../../lib/flow-items.js'
import { READ_ONLY_TITLE, useReadOnly } from '../../lib/read-only.js'
import { reviewLinkLine } from '../../lib/review-link.js'
import { findingOf } from '../../lib/review-submission.js'
import type { CommentThread } from '../comments/types.js'
import { GENERAL_THREAD_FILE_PATH } from '../comments/types.js'
import { CheckIcon } from '../icons/check-icon.js'
import { GitHubIcon } from '../icons/github-icon.js'
import { ExamplePostNote } from '../layout/example-post-note.js'
import { ApproveNote, DecidedLine } from '../layout/open-points.js'
import { ReviewEventButtons } from '../layout/review-event-buttons.js'
import { OnPrLink, postedLink, postedSentence } from './brief.js'
import { ClampedMarkdown } from './clamped-markdown.js'
import { FlowButton, flowButtonClass } from './flow-button.js'
import { NextPullNote } from './next-pull.js'
import { SeverityChip } from './severity-chip.js'
import { StillOpen } from './still-open.js'

interface PostScreenProps {
  /** The flow's findings not on the pull request yet, which give the rows their severity and order. */
  toPost: Finding[]
  dismissed: Finding[]
  /** Opens a dismissed finding again; absent where the reader may not. */
  onRestore?: (finding: Finding) => void
  /** How many threads are already on the pull request, read on their own screen. */
  onPr: number
  /** How many of them the pull request's author wrote. */
  onPrByAuthor: number
  onOpenOnPr: () => void
  /** How far the reader is in each part of the flow. */
  progress: ReviewProgress
  /** The decisions and interface changes the reader has not decided. */
  undecidedSteps: FlowItem[]
  /** The files that no step shows and that the reader has not marked Viewed. */
  filesNotShown: FileNotShown[]
  /** Goes to an item of the flow by its key. */
  onOpenItem: (key: string) => void
  /** Opens the diff at a file. */
  onOpenFile: (path: string) => void
  /** Null when the session has no pull request to post to. */
  details: GitHubDetails | null
  reviewInProgress: boolean
  /** The page is moving to the pull request's current head, so nothing is sent from here meanwhile. */
  leaving: boolean
  /** The review being put together, offered only the threads not on the pull request yet. */
  review: ReviewSubmission
  /** The repository's name, which says who can open the link. */
  repoName: string
  /** The last review posted from this session, or null when none was. */
  posted: PostedReview | null
  onBack: () => void
}

/** A comment the review can send: a flow finding, or another open thread with a review comment. */
interface PostRow {
  thread: CommentThread
  finding: Finding | null
}

/** The flow's last screen, where the review is put together and posted to the pull request. */
// oxlint-disable-next-line complexity -- one component for every state of the post screen
export function PostScreen(props: PostScreenProps) {
  const {
    toPost,
    dismissed,
    onRestore,
    onPr,
    onPrByAuthor,
    onOpenOnPr,
    progress,
    undecidedSteps,
    filesNotShown,
    onOpenItem,
    onOpenFile,
    details,
    reviewInProgress,
    leaving,
    review,
    repoName,
    posted,
    onBack,
  } = props
  const { submittable, chosen, movedTo, movedWhilePending, pendingExists, submitting, updating } =
    review
  const readOnly = useReadOnly()
  const example = useExample()
  const lockedTitle = readOnly ? READ_ONLY_TITLE : undefined
  const linkInReview = useLinkInReview()
  const ownReview = !readOnly && !example
  const link = linkInReview?.checked && ownReview ? linkInReview.url : null
  const { setLink } = review
  useEffect(() => {
    setLink(link)
  }, [setLink, link])
  const rows = useMemo(() => postRows(submittable, toPost), [submittable, toPost])
  const ready = chosen.length
  const allPosted = !!posted && submittable.length === 0
  let reason: string | null = null
  if (!details) {
    reason = 'Posting needs a pull request session.'
  } else if (reviewInProgress) {
    reason = 'A review is still in progress. Post once it finishes.'
  }

  return (
    <div className="flex flex-col gap-7">
      {posted && (
        <div className="flex flex-col gap-3">
          <PostedNote posted={posted} prUrl={details?.prUrl ?? null} prominent={allPosted} />
          {ownReview && <NextPullNote postedAt={posted.at} />}
        </div>
      )}
      <section className="flex flex-col gap-2.5">
        <div className="text-xs font-semibold uppercase tracking-wider text-text-secondary">
          Post
        </div>
        <h1 className="text-3xl font-bold leading-tight text-text">
          {heading(ready, allPosted ? posted : null)}
        </h1>
        <DecidedLine progress={progress} />
      </section>

      <StillOpen
        findings={progress.finding.total - progress.finding.decided}
        steps={undecidedSteps}
        files={filesNotShown}
        onOpenItem={onOpenItem}
        onOpenFile={onOpenFile}
      />

      {(rows.length + dismissed.length > 0 || onPr > 0) && (
        <div className="flex flex-col gap-3">
          {rows.length + dismissed.length > 0 && (
            <ul
              className="border border-border rounded-lg bg-bg-secondary overflow-hidden divide-y divide-border"
              aria-label="Findings"
            >
              {rows.map(row => (
                <PostRowItem
                  key={row.thread.id}
                  row={row}
                  checked={review.isChosen(row.thread.id)}
                  undecided={review.undecided.has(row.thread.id)}
                  onToggle={() => review.toggle(row.thread.id)}
                />
              ))}
              {dismissed.map(finding => (
                <DismissedRow
                  key={finding.thread.id}
                  finding={finding}
                  onRestore={onRestore ? () => onRestore(finding) : undefined}
                />
              ))}
            </ul>
          )}
          {onPr > 0 && <OnPrLink count={onPr} byAuthor={onPrByAuthor} onOpen={onOpenOnPr} />}
        </div>
      )}

      {details && (
        <div className="flex flex-col gap-3">
          <ReviewEventButtons
            value={review.event}
            onChange={review.setEvent}
            ownPullRequest={details.viewerDidAuthor}
            buttonClassName="min-h-9 px-3 text-sm"
          />
          {review.summaryOpen ? (
            <textarea
              aria-label="Summary"
              className="w-full h-24 px-3 py-2 border border-border rounded-lg bg-bg text-sm text-text outline-none focus:border-accent focus:ring-1 focus:ring-accent/20 resize-y placeholder:text-text-muted"
              placeholder="What the reviewer should take away, beyond the comments on the lines. Markdown."
              value={review.summary}
              onChange={e => review.setSummary(e.target.value)}
              readOnly={readOnly}
              title={lockedTitle}
              autoFocus
            />
          ) : (
            <button
              type="button"
              className="self-start text-sm text-accent hover:text-accent-hover cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              onClick={review.openSummary}
              disabled={readOnly}
              title={lockedTitle}
            >
              Write a summary
            </button>
          )}
          {linkInReview && ownReview && <LinkInReviewOption link={linkInReview} repo={repoName} />}
        </div>
      )}

      {details && movedTo && (
        <div
          role="alertdialog"
          aria-label="The pull request has moved on"
          data-testid="moved-on-confirm"
          className="flex flex-col gap-3 px-4 py-3 rounded-lg border border-accent/40 bg-accent/10 text-sm text-text"
        >
          <p>
            The pull request has moved on to <code>{movedTo.slice(0, 7)}</code> since{' '}
            <code>{details.headSha.slice(0, 7)}</code>, the commit you reviewed. Update to see the
            new code; open findings and this draft come along. Or post to the reviewed commit, where
            GitHub marks lines changed since as outdated.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <FlowButton
              onClick={review.postAnyway}
              disabled={
                readOnly ||
                submitting ||
                updating ||
                leaving ||
                !(movedWhilePending ? review.canContinueOnGitHub : review.canSubmit)
              }
              title={lockedTitle}
            >
              {movedWhilePending
                ? `Continue on GitHub with ${details.headSha.slice(0, 7)}`
                : `Post to ${details.headSha.slice(0, 7)} anyway`}
            </FlowButton>
            <FlowButton
              onClick={() => void review.update()}
              disabled={readOnly || submitting || updating || leaving}
              title={lockedTitle}
            >
              Update to {movedTo.slice(0, 7)}
            </FlowButton>
          </div>
        </div>
      )}

      {details && pendingExists && (
        <div
          role="alert"
          data-testid="pending-exists"
          className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-lg border border-accent/40 bg-accent/10 text-sm text-text"
        >
          <p>
            You already have a review in progress on GitHub. Submit or discard it there, then try
            again.
          </p>
          <a
            href={pendingExists}
            target="_blank"
            rel="noreferrer"
            className={flowButtonClass('secondary')}
          >
            <GitHubIcon className="w-4 h-4" aria-hidden="true" />
            Open the pull request on GitHub
          </a>
        </div>
      )}

      <div className="flex flex-col gap-2">
        {details && !readOnly && !details.viewerDidAuthor && (
          <ApproveNote
            progress={progress}
            filesNotShown={filesNotShown.length}
            approving={review.event === 'APPROVE'}
            className="text-sm"
          />
        )}
        <div className="flex flex-wrap items-center gap-3">
          <FlowButton
            variant={allPosted ? 'secondary' : 'primary'}
            onClick={() => void review.submit()}
            disabled={
              readOnly || example || submitting || leaving || !!movedTo || !review.canSubmit
            }
            title={lockedTitle}
          >
            {review.submitLabel}
          </FlowButton>
          {details && !readOnly && (
            <FlowButton
              onClick={() => review.continueOnGitHub()}
              disabled={
                example || submitting || leaving || !!movedTo || !review.canContinueOnGitHub
              }
              title="Add these comments to a review on GitHub without submitting it, and open the pull request there to finish."
            >
              <GitHubIcon className="w-4 h-4" aria-hidden="true" />
              Continue on GitHub
            </FlowButton>
          )}
          <FlowButton onClick={onBack}>Back</FlowButton>
          {reason && <span className="text-xs text-text-secondary">{reason}</span>}
        </div>
        {example && <ExamplePostNote className="max-w-[64ch] text-sm text-text" />}
        {details && !readOnly && !example && (
          <span className="text-xs text-text-muted">
            You choose Comment, Approve or Request changes on GitHub.
          </span>
        )}
      </div>
    </div>
  )
}

/** `allPosted`: the last review, when nothing is left to post. */
function heading(ready: number, allPosted: PostedReview | null): string {
  if (ready > 0) {
    return `${plural(ready, 'comment')} ready for the PR`
  }
  if (!allPosted) {
    return 'No new comments for the PR'
  }
  return allPosted.event === 'PENDING' ? 'Sent to a review on GitHub' : 'Review posted'
}

/**
 * What the last post was, with a link to see it on GitHub. `prominent` gives the link the weight
 * of the primary button, for when nothing is left to post.
 */
function PostedNote(props: { posted: PostedReview; prUrl: string | null; prominent: boolean }) {
  const { posted, prUrl, prominent } = props
  const link = postedLink(posted, prUrl)

  return (
    <div
      role="status"
      data-testid="posted-review"
      className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 rounded-lg border border-border bg-bg-secondary"
    >
      <span className="inline-flex items-center gap-2 text-sm font-semibold text-text">
        <CheckIcon className="w-4 h-4 text-accent" aria-hidden="true" />
        {postedSentence(posted.event)}
      </span>
      {link && (
        <a
          href={link.href}
          target="_blank"
          rel="noreferrer"
          className={flowButtonClass(prominent ? 'primary' : 'secondary')}
        >
          <GitHubIcon className="w-4 h-4" aria-hidden="true" />
          {link.label}
        </a>
      )}
    </div>
  )
}

/** Guests do not get it: they cannot post. */
function LinkInReviewOption(props: { link: LinkInReview; repo: string }) {
  const { link, repo } = props
  const checkboxId = useId()

  return (
    <div className="flex items-start gap-2 text-sm">
      <input
        id={checkboxId}
        type="checkbox"
        checked={link.checked}
        onChange={e => link.setChecked(e.target.checked)}
        className="accent-accent cursor-pointer w-4 h-4 mt-0.5 shrink-0"
      />
      <div className="flex flex-col gap-0.5 min-w-0">
        <label htmlFor={checkboxId} className="cursor-pointer text-text">
          Add a link to this review in diffity
        </label>
        <span className="text-xs text-text-muted">
          Anyone signed in to diffity who can read {repo} can open it read-only.
        </span>
        {link.checked && (
          <span data-testid="review-link-line" className="text-xs text-text-secondary break-all">
            Adds: {reviewLinkLine(link.url)}
          </span>
        )}
      </div>
    </div>
  )
}

/** The threads the review can send: the flow's findings in the flow's order, then any other such thread. */
function postRows(submittable: CommentThread[], toPost: Finding[]): PostRow[] {
  const offered = new Map(submittable.map(thread => [thread.id, thread]))
  const rows: PostRow[] = []
  for (const finding of toPost) {
    const thread = offered.get(finding.thread.id)
    if (thread) {
      rows.push({ thread, finding })
      offered.delete(thread.id)
    }
  }
  for (const thread of offered.values()) {
    rows.push({ thread, finding: null })
  }
  return rows
}

/** `undecided`: a finding the reader has neither kept nor dismissed, which goes only when they check it. */
function PostRowItem(props: {
  row: PostRow
  checked: boolean
  undecided: boolean
  onToggle: () => void
}) {
  const { row, checked, undecided, onToggle } = props
  const readOnly = useReadOnly()
  const { thread, finding } = row
  const place = placeOf(thread)
  const checkboxId = useId()

  // The body sits outside the label, so its toggle and links do not check or uncheck the row.
  return (
    <li className={cn('flex items-start gap-3 px-5 py-4 min-w-0', !checked && 'text-text-muted')}>
      <input
        id={checkboxId}
        type="checkbox"
        checked={checked}
        onChange={onToggle}
        disabled={readOnly}
        title={readOnly ? READ_ONLY_TITLE : undefined}
        className="accent-accent cursor-pointer w-4 h-4 mt-0.5 shrink-0 disabled:cursor-not-allowed"
        aria-label={`Include ${place}`}
      />
      <div className="flex flex-col gap-1.5 min-w-0 grow">
        <label
          htmlFor={checkboxId}
          className={cn(
            'flex flex-wrap items-center gap-2',
            readOnly ? 'cursor-not-allowed' : 'cursor-pointer',
          )}
        >
          {finding && <SeverityChip severity={finding.severity} rank={finding.rank} />}
          <span className="font-mono text-xs text-text-secondary break-all">{place}</span>
          {isOwnThread(thread) && <span className="text-xs text-text-secondary">your comment</span>}
          {undecided && <span className="text-xs text-text-muted">not decided</span>}
        </label>
        <ClampedMarkdown
          content={findingOf(thread) ?? ''}
          className={cn('text-sm break-words', checked && 'text-text')}
        />
      </div>
    </li>
  )
}

/** `onRestore` absent: the reader may not restore it. */
function DismissedRow(props: { finding: Finding; onRestore?: () => void }) {
  const { finding, onRestore } = props

  return (
    <li className="flex flex-col gap-1.5 px-5 py-4 min-w-0 text-text-muted">
      <span className="flex flex-wrap items-center gap-2">
        <SeverityChip severity={finding.severity} rank={finding.rank} />
        <span className="font-mono text-xs text-text-secondary break-all">
          {placeOf(finding.thread)}
        </span>
        <span className="text-xs">marked not a problem</span>
        {onRestore && (
          <button
            type="button"
            className="ml-auto text-xs text-accent hover:text-accent-hover cursor-pointer"
            onClick={onRestore}
            aria-label={`Restore ${placeOf(finding.thread)}`}
          >
            Restore
          </button>
        )}
      </span>
      <span className="text-sm break-words">{finding.title}</span>
    </li>
  )
}

function placeOf(thread: CommentThread): string {
  if (thread.filePath === GENERAL_THREAD_FILE_PATH) {
    return 'General'
  }
  const lines =
    thread.startLine === thread.endLine
      ? `${thread.startLine}`
      : `${thread.startLine}-${thread.endLine}`
  return `${thread.filePath}:${lines}`
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`
}
