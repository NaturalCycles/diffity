export const REVIEW_MODES = ['flow', 'diff'] as const;
export type ReviewMode = (typeof REVIEW_MODES)[number];

export function isReviewMode(value: unknown): value is ReviewMode {
  return value === 'flow' || value === 'diff';
}

/**
 * The URL's `mode` wins, then the reader's last choice on this session, then `flow`: a session
 * opens on its brief, also before an agent has reviewed it. A page without a session has no flow.
 */
export function resolveMode(fromUrl: string | null, stored: string | null, hasSession: boolean): ReviewMode {
  if (isReviewMode(fromUrl)) {
    return fromUrl;
  }
  if (isReviewMode(stored)) {
    return stored;
  }
  return hasSession ? 'flow' : 'diff';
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
