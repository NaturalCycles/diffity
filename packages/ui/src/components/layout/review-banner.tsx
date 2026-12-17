import type { ReviewRun } from '../../lib/api';
import { canAskForReview, offersReviewRequest, reviewStatus } from '../../lib/review-status';
import { Spinner } from '../icons/spinner';
import { READ_ONLY_TITLE, useReadOnly } from '../../lib/read-only';

interface ReviewBannerProps {
  review: ReviewRun;
  findings: number;
  /** The review finished while this page was open, and the reader has not taken it in yet. */
  ready: boolean;
  /** Takes the finished review in and shows it from its brief. */
  onOpenReview: () => void;
  /** No agent has done any review work on the session, so the bar asks for the first review. */
  unreviewed: boolean;
  /** An agent waits on this session or on the user's queue, so a review asked for now gets picked up. */
  agentListening?: boolean;
  /** Diffity called the user's routine for this session and it has not started listening yet. */
  agentCalled?: boolean;
  /** Diffity has a routine to call for this user, so a review asked for now gets picked up even with no agent listening. */
  agentReachable?: boolean;
  /** Diffity's last call to the user's routine for this session failed, and no agent is listening. */
  callFailed?: boolean;
  onRequestReview?: () => void;
}

const BAR = 'flex items-center gap-2 px-4 py-2 border-b text-xs text-text';

/**
 * Deliberately loud while a review is under way: the difference between "nothing found" and "not
 * finished looking" is the difference between approving a change and approving it too early.
 */
export function ReviewBanner(props: ReviewBannerProps) {
  const {
    review, findings, ready, onOpenReview, unreviewed, agentListening = false, agentCalled = false, agentReachable = false, callFailed = false,
    onRequestReview,
  } = props;
  const readOnly = useReadOnly();
  const canRequest = canAskForReview(agentListening, agentReachable) && !!onRequestReview;
  const status = reviewStatus(review, { findings, agentCalled, ready, callFailed });
  const requestButton = (label: string) => (
    <button
      type="button"
      onClick={onRequestReview}
      disabled={readOnly}
      title={readOnly ? READ_ONLY_TITLE : undefined}
      className="px-2 py-0.5 rounded border border-accent/60 text-accent hover:bg-accent/15 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
    >
      {label}
    </button>
  );

  if ((review.state === 'queued' || review.state === 'stale') && callFailed && status) {
    return (
      <div role="alert" data-testid="review-banner" data-state="call-failed" className={`${BAR} flex-wrap border-deleted/40 bg-deleted/10`}>
        <span className="font-medium">{status.label}</span>
        <span className="text-text-secondary"><RoutineFailedHint /></span>
        {canRequest && <span className="ml-auto">{requestButton('Ask again')}</span>}
      </div>
    );
  }

  if (review.state === 'queued' && status) {
    return (
      <div role="status" data-testid="review-banner" data-state="queued" className={`${BAR} border-accent/40 bg-accent/10`}>
        <Spinner className="w-3.5 h-3.5 text-accent shrink-0" />
        <span className="font-medium">{status.label}</span>
        {status.detail && <span className="text-text-secondary">{status.detail}</span>}
      </div>
    );
  }

  if (review.state === 'claimed' && status) {
    return (
      <div role="status" data-testid="review-banner" data-state="claimed" className={`${BAR} border-accent/40 bg-accent/10`}>
        <Spinner className="w-3.5 h-3.5 text-accent shrink-0" />
        <span className="font-medium">{status.label}</span>
        {status.detail && <span className="text-text-secondary">{status.detail}</span>}
      </div>
    );
  }

  if (review.state === 'reviewing' && status) {
    return (
      <div role="status" data-testid="review-banner" data-state="reviewing" className={`${BAR} border-accent/40 bg-accent/10`}>
        <Spinner className="w-3.5 h-3.5 text-accent shrink-0" />
        <span className="font-medium">{status.label}</span>
        <span className="text-text-secondary">{status.detail}</span>
        <span className="ml-auto text-text-muted">Wait for it to finish before approving.</span>
      </div>
    );
  }

  if (review.state === 'stale' && status) {
    return (
      <div role="status" data-testid="review-banner" data-state="stale" className={`${BAR} border-border bg-bg-secondary`}>
        <span className="font-medium">{status.label}</span>
        <span className="text-text-secondary"><StaleReviewHint /></span>
        {canRequest && <span className="ml-auto">{requestButton('Ask again')}</span>}
      </div>
    );
  }

  if (review.state === 'done' && status) {
    return (
      <div role="status" data-testid="review-banner" data-state="ready" className={`${BAR} border-accent/40 bg-accent/10`}>
        <span className="font-medium">{status.label}</span>
        <button
          type="button"
          onClick={onOpenReview}
          className="px-2 py-0.5 rounded border border-accent/60 text-accent hover:bg-accent/15 cursor-pointer"
        >
          Open the review
        </button>
      </div>
    );
  }

  if (canRequest && offersReviewRequest(review, unreviewed)) {
    return (
      <div data-testid="review-banner" data-state={review.state} className={`${BAR} border-border bg-bg-secondary`}>
        <span className="text-text-secondary">{agentListening ? 'An agent is listening.' : 'Diffity calls your routine when you ask.'}</span>
        {requestButton(review.update ? 'Ask your agent to update the review' : 'Ask your agent to review')}
      </div>
    );
  }

  return null;
}

/** What to do about a routine diffity could not call. */
export function RoutineFailedHint() {
  return <>Check the fire URL and key under “Call an agent” on <a href="/settings#call-agent" className="text-accent underline">Settings</a>, then ask again.</>;
}

/** What to do about a review nobody picked up. */
export function StaleReviewHint() {
  return <>Ask an agent to review it with the diffity <code>review</code> prompt, or to attend your queue.</>;
}
