import type { ReviewRun } from '../../lib/api';
import { canAskForReview, reviewStatus } from '../../lib/review-status';
import { Spinner } from '../icons/spinner';
import { StaleReviewHint } from '../layout/review-banner';
import { FlowButton } from './flow-button';
import { READ_ONLY_TITLE, useReadOnly } from '../../lib/read-only';

interface ReviewWaitingProps {
  review: ReviewRun;
  findings: number;
  agentListening: boolean;
  agentCalled: boolean;
  agentReachable: boolean;
  onRequestReview: () => void;
  /** The pull request on GitHub; null for a session without one. */
  prUrl: string | null;
  onOpenDiff: () => void;
}

const MAX_FINDING_BARS = 12;

/**
 * Stands in for the flow while the agent's review is under way. The findings are not shown until
 * the review is done; only their number shapes the build-up.
 */
export function ReviewWaiting(props: ReviewWaitingProps) {
  const { review, findings, agentListening, agentCalled, agentReachable, onRequestReview, prUrl, onOpenDiff } = props;
  const readOnly = useReadOnly();
  const stale = review.state === 'stale';
  const status = reviewStatus(review, { findings, agentCalled, ready: review.state === 'done' });

  return (
    <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden" data-testid="review-waiting">
      <div className="flex flex-col gap-10 w-full max-w-3xl mx-auto px-4 sm:px-6 py-10 sm:py-16">
        <div className="flex flex-col items-center gap-3 text-center">
          <div role="status" className="flex flex-col items-center gap-1.5">
            <span className="flex items-center gap-2 text-base font-semibold text-text">
              {!stale && <Spinner className="w-4 h-4 text-accent shrink-0" />}
              {status?.label}
            </span>
            {status?.detail && <span className="text-sm text-text-secondary break-words">{status.detail}</span>}
          </div>
          {stale && (
            <>
              <p className="max-w-[60ch] text-sm text-text-secondary"><StaleReviewHint /></p>
              {canAskForReview(agentListening, agentReachable) && (
                <FlowButton variant="primary" onClick={onRequestReview} disabled={readOnly} title={readOnly ? READ_ONLY_TITLE : undefined}>
                  Ask again
                </FlowButton>
              )}
            </>
          )}
        </div>

        {!stale && <BuildUp findings={findings} />}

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
          <FlowButton variant="quiet" onClick={onOpenDiff}>Open the diff</FlowButton>
        </div>
      </div>
    </div>
  );
}

/** A ghost of the brief, with one bar for each finding written so far. */
function BuildUp(props: { findings: number }) {
  const bars = Math.min(props.findings, MAX_FINDING_BARS);
  return (
    <div aria-hidden="true" data-testid="review-build-up" className="flex flex-col gap-6 animate-pulse motion-reduce:animate-none">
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
          <div key={index} data-testid="review-build-up-finding" className="h-2 w-8 rounded-full bg-accent/30" />
        ))}
      </div>
    </div>
  );
}
