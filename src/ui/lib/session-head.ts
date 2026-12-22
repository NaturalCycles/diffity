import { advanceSession } from './api.js';
import type { ReviewEvent } from './api.js';
import { appBase } from './base.js';

/** The same view of another session: the page is served under `/s/<session>`, and the rest of the URL carries over. */
export function sessionHref(
  sessionId: string,
  location: { pathname: string; search: string; hash: string },
  base = appBase(),
): string {
  const rest = base && location.pathname.startsWith(base) ? location.pathname.slice(base.length) : location.pathname;
  return `/s/${encodeURIComponent(sessionId)}${rest || '/'}${location.search}${location.hash}`;
}

/** Replaced in tests, where the page cannot leave. */
export const navigation = {
  replace: (href: string) => globalThis.location.replace(href),
  assign: (href: string) => globalThis.location.assign(href),
};

export function goToSession(sessionId: string): void {
  navigation.replace(sessionHref(sessionId, globalThis.location));
}

/**
 * Moves the page to the session at the pull request's current head. False when this session is
 * already it, so the page stays. With `mayLeave` the destination is made first and asked again
 * once it is ready, and the findings move only when the page is still free to go; making a new
 * session can take long enough for the reader to have started something here.
 */
export async function advanceAndGo(
  currentSessionId: string,
  beforeLeaving?: (sessionId: string) => void,
  mayLeave?: () => boolean,
): Promise<boolean> {
  if (mayLeave) {
    const prepared = await advanceSession(true);
    if (prepared.sessionId === currentSessionId || !mayLeave()) {
      return false;
    }
  }
  const { sessionId } = await advanceSession();
  if (sessionId === currentSessionId) {
    return false;
  }
  beforeLeaving?.(sessionId);
  goToSession(sessionId);
  return true;
}

/** What the reader had written in the post dialog, kept across the move to a newer session. */
export interface ReviewDraft {
  summary: string | null;
  event: ReviewEvent;
  deselected: string[];
  /** Comments the reader checked that do not go by default, such as findings not decided yet. */
  included: string[];
}

const DRAFT_KEY = 'diffity:review-draft:';

export function saveReviewDraft(sessionId: string, draft: ReviewDraft): void {
  try {
    sessionStorage.setItem(DRAFT_KEY + sessionId, JSON.stringify(draft));
  } catch {
    // Without storage the draft is lost; the findings themselves carry over on the server.
  }
}

export function hasReviewDraft(sessionId: string): boolean {
  try {
    return sessionStorage.getItem(DRAFT_KEY + sessionId) !== null;
  } catch {
    return false;
  }
}

/** Read once: a draft restored into the dialog is the dialog's from then on. */
export function takeReviewDraft(sessionId: string): ReviewDraft | null {
  try {
    const raw = sessionStorage.getItem(DRAFT_KEY + sessionId);
    sessionStorage.removeItem(DRAFT_KEY + sessionId);
    if (!raw) {
      return null;
    }
    const draft = JSON.parse(raw) as Partial<ReviewDraft>;
    return {
      summary: typeof draft.summary === 'string' ? draft.summary : null,
      event: draft.event === 'APPROVE' || draft.event === 'REQUEST_CHANGES' ? draft.event : 'COMMENT',
      deselected: stringIds(draft.deselected),
      included: stringIds(draft.included),
    };
  } catch {
    return null;
  }
}

function stringIds(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
}
