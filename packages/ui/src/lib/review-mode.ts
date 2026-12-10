import type { CommentThread, ReviewState, Tour } from '@diffity/api';
import { isReviewPending } from '../hooks/use-review-arrival';
import { findingBody } from './findings';

export const REVIEW_MODES = ['flow', 'diff'] as const;
export type ReviewMode = (typeof REVIEW_MODES)[number];

export function isReviewMode(value: unknown): value is ReviewMode {
  return value === 'flow' || value === 'diff';
}

/**
 * The URL's `mode` wins, then the reader's last choice on this session, then `flow` while an agent
 * is on its review or when there is something to walk through: an open finding by an agent, or a
 * finished walkthrough.
 */
export function resolveMode(
  fromUrl: string | null,
  stored: string | null,
  threads: CommentThread[],
  tours: Tour[] | undefined,
  reviewState: ReviewState | undefined,
): ReviewMode {
  if (isReviewMode(fromUrl)) {
    return fromUrl;
  }
  if (isReviewMode(stored)) {
    return stored;
  }
  return isReviewPending(reviewState) || hasOpenAgentFinding(threads) || !!tours?.some(tour => tour.status === 'ready')
    ? 'flow'
    : 'diff';
}

function hasOpenAgentFinding(threads: CommentThread[]): boolean {
  return threads.some(thread =>
    thread.status === 'open'
    && findingBody(thread) !== null
    && thread.comments.find(comment => comment.kind === 'review')?.author.type === 'agent');
}

function storageKey(sessionId: string): string {
  return `diffity:mode:${sessionId}`;
}

export function readStoredMode(sessionId: string): string | null {
  try {
    return localStorage.getItem(storageKey(sessionId));
  } catch {
    return null;
  }
}

export function writeStoredMode(sessionId: string, mode: ReviewMode): void {
  try {
    localStorage.setItem(storageKey(sessionId), mode);
  } catch {
    // Without storage the choice lasts until the page reloads.
  }
}
