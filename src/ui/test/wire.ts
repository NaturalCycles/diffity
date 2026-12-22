import type { Comment, CommentThread } from '../components/comments/types.js';

/** A wire-complete comment, as the server sends it, with the fields a test cares about on top. */
export function makeComment(overrides: Partial<Comment> = {}): Comment {
  return {
    id: 'c1',
    author: { name: 'Agent', type: 'agent' },
    body: '',
    kind: 'review',
    createdAt: '',
    ...overrides,
  };
}

/** A wire-complete thread, as the server sends it, with the fields a test cares about on top. */
export function makeThread(overrides: Partial<CommentThread> = {}): CommentThread {
  return {
    id: 't1',
    sessionId: 'sess',
    filePath: 'src/a.ts',
    side: 'new',
    startLine: 10,
    endLine: 10,
    status: 'open',
    anchorContent: null,
    createdAt: '',
    updatedAt: '',
    submittedAt: null,
    submittedReviewUrl: null,
    submittedHeadSha: null,
    submittedBody: null,
    githubCommentId: null,
    stepId: null,
    comments: [],
    ...overrides,
  };
}

/** The URL a stubbed `fetch` was called with, whichever form the caller passed. */
export function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') {
    return input;
  }
  if (input instanceof URL) {
    return input.href;
  }
  return input.url;
}

/** The body a stubbed `fetch` was sent, when it is text; the app sends JSON text. */
export function bodyText(init: RequestInit | undefined): string {
  return typeof init?.body === 'string' ? init.body : '';
}
