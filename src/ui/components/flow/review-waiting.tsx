import type { ReviewRun } from '../../lib/api.js'
import { READ_ONLY_TITLE, useReadOnly } from '../../lib/read-only.js'
import { canAskForReview, reviewStatus } from '../../lib/review-status.js'
import { Spinner } from '../icons/spinner.js'
import { AskInChatHint, RoutineFailedHint } from '../layout/review-banner.js'
import { FlowButton } from './flow-button.js'

interface ReviewWaitingProps {
  review: ReviewRun
  findings: number
  agentListening: boolean
  agentCalled: boolean
  agentReachable: boolean
  /** Diffity's last call to the user's routine for this session failed, and no agent is listening. */
  callFailed?: boolean
  onRequestReview: () => void
  /** The pull request on GitHub; null for a session without one. */
  prUrl: string | null
  onOpenDiff: () => void
}

const MAX_FINDING_BARS = 12

/**
 * Stands in for the flow while the agent's review is under way. The findings are not shown until
 * the review is done; only their number shapes the build-up.
 */
export function ReviewWaiting(props: ReviewWaitingProps) {
  const {
    review,
    findings,
    agentListening,
    agentCalled,
    agentReachable,
    callFailed = false,
    onRequestReview,
    prUrl,
    onOpenDiff,
  } = props
  const readOnly = useReadOnly()
  const failed = callFailed && (review.state === 'queued' || review.state === 'stale')
  const stopped = failed || review.state === 'stale'
  const status = reviewStatus(review, {
    findings,
    agentCalled,
    ready: review.state === 'done',
    callFailed,
  })

  return (
    <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden" data-testid="review-waiting">
      <div className="flex flex-col gap-10 w-full max-w-3xl mx-auto px-4 sm:px-6 py-10 sm:py-16">
        <div className="flex flex-col items-center gap-3 text-center">
          <div role={failed ? 'alert' : 'status'} className="flex flex-col items-center gap-1.5">
            <span className="flex items-center gap-2 text-base font-semibold text-text">
              {!stopped && <Spinner className="w-4 h-4 text-accent shrink-0" />}
              {status?.label}
            </span>
            {status?.detail && (
              <span className="text-sm text-text-secondary break-words">{status.detail}</span>
            )}
          </div>
          {stopped && (
            <>
              <p className="max-w-[60ch] text-sm text-text-secondary">
                {failed ? <RoutineFailedHint /> : <AskInChatHint prUrl={prUrl} />}
              </p>
              {canAskForReview(agentListening, agentReachable) && (
                <FlowButton
                  variant="primary"
                  onClick={onRequestReview}
                  disabled={readOnly}
                  title={readOnly ? READ_ONLY_TITLE : undefined}
                >
                  Ask again
                </FlowButton>
              )}
            </>
          )}
        </div>

        {!stopped && <BuildUp findings={findings} />}

        <div className="flex flex-wrap items-center justify-center gap-3">
          {prUrl && (
            <a
              href={prUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center min-h-11 px-4 rounded-lg border border-border bg-bg-secondary text-sm font-semibold text-text hover:bg-hover"
            >
              Open the pull request on GitHub
            </a>
          )}
          <FlowButton variant="quiet" onClick={onOpenDiff}>
            Open the diff
          </FlowButton>
        </div>
      </div>
    </div>
  )
}

/** A ghost of the brief, with one bar for each finding written so far. */
function BuildUp(props: { findings: number }) {
  const bars = Math.min(props.findings, MAX_FINDING_BARS)
  return (
    <div
      aria-hidden="true"
      data-testid="review-build-up"
      className="flex flex-col gap-6 animate-pulse motion-reduce:animate-none"
    >
      <div className="flex flex-col gap-3">
        <div className="h-8 w-3/4 rounded bg-bg-secondary" />
        <div className="h-3 w-full rounded bg-bg-secondary" />
        <div className="h-3 w-5/6 rounded bg-bg-secondary" />
      </div>
      <div className="flex flex-wrap gap-3">
        {[1, 2, 3].map(card => (
          <div key={card} className="h-28 grow basis-40 rounded-lg border border-border bg-bg" />
        ))}
      </div>
      <div className="flex flex-wrap gap-1.5 min-h-2">
        {Array.from({ length: bars }, (_, index) => (
          <div
            key={index}
            data-testid="review-build-up-finding"
            className="h-2 w-8 rounded-full bg-accent/30"
          />
        ))}
      </div>
    </div>
  )
}
