import type { ReviewState } from './api.js';
import { isReviewOutstanding } from './review-status.js';

export const PLAIN_TITLE = 'diffity';

/** An agent's review is queued or running, or the agent is answering a request. */
export const WORKING_SYMBOL = '◌';
/** The review is done and no review was posted to the pull request from this session since. */
export const NOT_POSTED_SYMBOL = '●';
/** The review is done and a review was posted to the pull request from this session since it started. */
export const POSTED_SYMBOL = '✓';

export interface PageTitleInput {
  reviewState: ReviewState | undefined;
  /** The agent has taken a request on this session and not answered it yet. */
  agentWorking: boolean;
  /** When the agent's last review run started, or null when none did. */
  reviewStartedAt: string | null;
  /** When a review was last posted from this session to its pull request, or null when none was. */
  postedAt: string | null;
  /** The pull request's title, once its details are loaded. */
  prTitle: string | null;
  /** The session's own description, used when there is no pull request title. */
  description: string;
  /** The pull request's repository, or null when the session has no pull request. */
  github: { owner: string; repo: string } | null;
  /** The pull request's number, once its details are loaded. */
  prNumber: number | null;
  /** The repository's name, used when the session has no pull request. */
  repoName: string;
}

/**
 * The browser tab title of a review page: `<symbol> <title> · <owner/repo>#<number>`, leaving out
 * the parts that are not known. `diffity` while the page has nothing loaded.
 */
export function pageTitle(input: PageTitleInput | null): string {
  if (!input) {
    return PLAIN_TITLE;
  }
  const label = [titleOf(input), whereOf(input)].filter(part => part !== '').join(' · ') || PLAIN_TITLE;
  const symbol = reviewSymbol(input);
  return symbol ? `${symbol} ${label}` : label;
}

/** The review's state as a tab symbol; null when no review was ever asked for. */
export function reviewSymbol(
  input: Pick<PageTitleInput, 'reviewState' | 'agentWorking' | 'reviewStartedAt' | 'postedAt'>,
): string | null {
  if (input.agentWorking || isReviewOutstanding(input.reviewState)) {
    return WORKING_SYMBOL;
  }
  if (input.reviewState === 'done') {
    return postedSinceReview(input) ? POSTED_SYMBOL : NOT_POSTED_SYMBOL;
  }
  return null;
}

/**
 * A post belongs to the last review run when it came after that run started: the automated review
 * posts before it reports itself done, and a run started after a post has findings the post did
 * not carry. Both times are ISO strings from the server.
 */
function postedSinceReview(input: Pick<PageTitleInput, 'reviewStartedAt' | 'postedAt'>): boolean {
  return input.postedAt !== null && (input.reviewStartedAt === null || input.postedAt >= input.reviewStartedAt);
}

function titleOf(input: PageTitleInput): string {
  return (input.prTitle || input.description).trim();
}

function whereOf(input: PageTitleInput): string {
  if (!input.github) {
    return input.repoName.trim();
  }
  const repo = `${input.github.owner}/${input.github.repo}`;
  return input.prNumber === null ? repo : `${repo}#${input.prNumber}`;
}
