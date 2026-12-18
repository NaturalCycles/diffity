import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { render, cleanup, screen, waitFor, fireEvent, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { parseDiff } from '@diffity/parser';
import type {
  CommentThread,
  DiffResponse,
  GitHubDetails,
  RepoInfoResponse,
  ReviewRun,
  Tour,
} from '@diffity/api';
import { makeThread, makeComment } from './helpers/wire';

// Shiki loads a wasm highlighter in an effect; the page renders plain tokens while it is null,
// which is the state this smoke test pins anyway.
vi.mock('../src/hooks/use-highlighter', () => ({
  useHighlighter: () => ({ highlight: () => null, ready: false }),
}));

import { DiffPage } from '../src/components/diff/diff-page';
import { saveDecided } from '../src/lib/flow-progress';

const RAW_DIFF = `diff --git a/src/greeter.ts b/src/greeter.ts
index 1111111..2222222 100644
--- a/src/greeter.ts
+++ b/src/greeter.ts
@@ -1,3 +1,3 @@
 export function greet() {
-  return 'hello';
+  return 'hello, reviewer';
 }
`;

const info: RepoInfoResponse = {
  name: 'repo',
  branch: 'main',
  root: '/tmp/repo',
  description: 'Unstaged changes',
  sessionId: 's1',
  review: null,
  github: null,
  severities: ['P1', 'P2', 'P3'],
};

const diff: DiffResponse = { ...parseDiff(RAW_DIFF), suppressed: null };

const threads: CommentThread[] = [makeThread({
  sessionId: 's1',
  filePath: 'src/greeter.ts',
  startLine: 2,
  endLine: 2,
  comments: [makeComment({ body: 'P2: greet the reviewer by name' })],
})];

const tours: Tour[] = [];

/** One answer per route, so a page whose wiring breaks names the surface that stopped asking. */
function stubbedFetch(input: RequestInfo | URL): Promise<Response> {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const { pathname } = new URL(url, 'http://localhost');

  const answers: Record<string, unknown> = {
    '/api/info': info,
    '/api/diff': diff,
    '/api/threads': threads,
    '/api/tours': tours,
  };
  // Unknown paths fail loudly with their name: a surface added later must extend the fixture,
  // not pass on an accidental {}.
  if (!(pathname in answers)) {
    return Promise.resolve(
      new Response(JSON.stringify({ error: `unstubbed: ${pathname}` }), { status: 404 }),
    );
  }
  return Promise.resolve(
    new Response(JSON.stringify(answers[pathname]), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }),
  );
}

// jsdom lays nothing out: every element is 0×0, so the virtualized file list would see a
// 0-height viewport and render no files at all. A fixed 800px world is enough for every surface
// asserted here — @tanstack/virtual-core reads offsetWidth/offsetHeight, hence the properties.
class InertResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

let queryClient: QueryClient;

beforeAll(() => {
  vi.stubGlobal('fetch', stubbedFetch);
  vi.stubGlobal('ResizeObserver', InertResizeObserver);
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1200);
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
    width: 1200, height: 800, top: 0, left: 0, bottom: 800, right: 1200, x: 0, y: 0,
    toJSON: () => ({}),
  } as DOMRect);
});

afterAll(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

afterEach(() => {
  cleanup();
  queryClient?.clear();
});

function mountDiffPage(url = '/diff?mode=diff', view: 'unified' | 'split' = 'unified') {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter(
    [{
      path: '/diff',
      loader: () => ({ ref: 'work', theme: 'light', view }),
      Component: DiffPage,
    }],
    { initialEntries: [url] },
  );
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

// The page orchestrates threads, live status, tours, presence and the diff itself; a wiring
// mistake in any of them is exactly what a stubbed-fetch mount catches.
describe('the diff page, mounted whole', () => {
  it('renders every main surface from one stubbed fetch', async () => {
    mountDiffPage();

    // Asserted on the page's text as one retried block: the queries land in no fixed order, the
    // sidebar renders paths as directory + name, and word-diff splits a changed line into token
    // spans no single-node matcher can see.
    await waitFor(() => {
      const text = document.body.textContent ?? '';
      expect(text).toContain('greeter.ts');
      expect(text).toContain('hello, reviewer');
      expect(text).toContain('General comments');
      expect(text).toContain('P2: greet the reviewer by name');
    }, { timeout: 4000 });

    // The toolbar's view switch, and the thread really anchored — an unanchorable one would
    // render its body in the orphan fallback instead.
    expect(screen.getByRole('button', { name: 'Unified' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Split' })).toBeTruthy();
    expect(screen.queryByTestId('threads-without-file')).toBeNull();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toMatch(/^Unstaged changes/);
    expect(screen.getByRole('navigation', { name: 'Changed files' }).textContent).toContain('greeter.ts');
  });

  it('says when the diff has nothing to show, under the toolbar', async () => {
    const empty: DiffResponse = { ...parseDiff(''), suppressed: null };
    vi.stubGlobal('fetch', (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (new URL(url, 'http://localhost').pathname === '/api/diff') {
        return Promise.resolve(new Response(JSON.stringify(empty), { status: 200 }));
      }
      return stubbedFetch(input);
    });
    try {
      mountDiffPage();

      await screen.findByText(/no changes|nothing to/i, undefined, { timeout: 4000 });
      expect(screen.getByRole('heading', { level: 1 }).textContent).toMatch(/^Unstaged changes/);
      expect(screen.getByTitle('More options')).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Flow' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Split' })).toBeNull();
    } finally {
      vi.stubGlobal('fetch', stubbedFetch);
    }
  });
});

describe('the diff on a phone', () => {
  it('starts with the file list closed and shows the diff unified, keeping the split the reader chose', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(width < 48rem)',
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    try {
      mountDiffPage('/diff?mode=diff', 'split');

      await waitFor(() => expect(document.body.textContent).toContain('hello, reviewer'), { timeout: 4000 });
      expect(screen.queryByRole('navigation', { name: 'Changed files' })).toBeNull();
      expect(screen.getByRole('button', { name: 'Split' }).getAttribute('aria-pressed')).toBe('true');
      expect(document.querySelector('table.code-table col.w-5')).not.toBeNull();

      fireEvent.click(screen.getByTitle('Show sidebar'));
      expect(screen.getByRole('navigation', { name: 'Changed files' }).textContent).toContain('greeter.ts');
    } finally {
      vi.stubGlobal('matchMedia', undefined);
    }
  });
});

describe('a session no agent has reviewed', () => {
  it('opens in the flow on its brief, which says so, with the diff one click away', async () => {
    const none: ReviewRun = { state: 'none', queuedAt: null, startedAt: null, doneAt: null, note: '' };
    vi.stubGlobal('fetch', (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const { pathname } = new URL(url, 'http://localhost');
      if (pathname === '/api/info') {
        return Promise.resolve(Response.json({ ...info, review: none }));
      }
      if (pathname === '/api/threads') {
        return Promise.resolve(Response.json([]));
      }
      return stubbedFetch(input);
    });
    try {
      mountDiffPage('/diff');

      await screen.findByTestId('review-flow', undefined, { timeout: 4000 });
      expect(screen.getByTestId('not-reviewed').textContent).toBe('No agent has reviewed this change yet.');

      fireEvent.click(screen.getByRole('button', { name: 'Diff' }));

      await waitFor(() => {
        expect(screen.queryByTestId('review-flow')).toBeNull();
        expect(document.body.textContent).toContain('hello, reviewer');
      }, { timeout: 4000 });
    } finally {
      vi.stubGlobal('fetch', stubbedFetch);
    }
  });
});

describe('the browser tab title', () => {
  it('names the session and follows the review from running to done to posted', async () => {
    const review: ReviewRun = { state: 'reviewing', queuedAt: null, startedAt: null, doneAt: null, note: '' };
    let current: RepoInfoResponse = { ...info, review };
    vi.stubGlobal('fetch', (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (new URL(url, 'http://localhost').pathname === '/api/info') {
        return Promise.resolve(new Response(JSON.stringify(current), { status: 200 }));
      }
      return stubbedFetch(input);
    });
    try {
      document.title = 'diffity';
      mountDiffPage();

      await waitFor(() => expect(document.title).toBe('◌ Unstaged changes · repo'), { timeout: 4000 });

      current = { ...info, review: { ...review, state: 'done' } };
      await queryClient.invalidateQueries({ queryKey: ['repo-info'] });

      await waitFor(() => expect(document.title).toBe('● Unstaged changes · repo'), { timeout: 4000 });

      current = { ...current, postedReview: { url: null, event: 'COMMENT', at: '2026-12-10T10:00:00.000Z' } };
      await queryClient.invalidateQueries({ queryKey: ['repo-info'] });

      await waitFor(() => expect(document.title).toBe('✓ Unstaged changes · repo'), { timeout: 4000 });

      cleanup();
      expect(document.title).toBe('diffity');
    } finally {
      vi.stubGlobal('fetch', stubbedFetch);
    }
  });
});

describe('coming back from GitHub', () => {
  it('asks GitHub again while a review sent from the session is pending there', async () => {
    const pending: RepoInfoResponse = {
      ...info, github: { owner: 'acme', repo: 'widgets' },
      postedReview: { url: 'https://github.com/acme/widgets/pull/1/files', event: 'PENDING', at: '2026-12-10T10:00:00.000Z' },
    };
    let detailsAsked = 0;
    vi.stubGlobal('fetch', (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const { pathname } = new URL(url, 'http://localhost');
      if (pathname === '/api/info') {
        return Promise.resolve(new Response(JSON.stringify(pending), { status: 200 }));
      }
      if (pathname === '/api/github/details') {
        detailsAsked++;
        return Promise.resolve(new Response('null', { status: 200 }));
      }
      return stubbedFetch(input);
    });
    try {
      mountDiffPage();
      await waitFor(() => expect(detailsAsked).toBe(1), { timeout: 4000 });

      document.dispatchEvent(new Event('visibilitychange'));

      await waitFor(() => expect(detailsAsked).toBe(2), { timeout: 4000 });
    } finally {
      vi.stubGlobal('fetch', stubbedFetch);
    }
  });
});

describe('posting from the flow', () => {
  it('turns the title to posted and shows the posted review on the post screen at once', async () => {
    const reviewUrl = 'https://github.com/acme/widgets/pull/7#pullrequestreview-9';
    const details: GitHubDetails = {
      prNumber: 7, prTitle: 'Greet the reviewer', prUrl: 'https://github.com/acme/widgets/pull/7', prCreatedAt: '2026-12-01T00:00:00Z',
      headSha: 'abc1234567', commentCount: 0, prAuthor: 'octo-author', viewerDidAuthor: false, prBody: '', reviews: [],
    };
    const done: ReviewRun = { state: 'done', queuedAt: null, startedAt: null, doneAt: '2026-12-10T10:00:00.000Z', note: '' };
    let onPr: RepoInfoResponse = { ...info, review: done, github: { owner: 'acme', repo: 'widgets' } };
    let infoRequests = 0;
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const { pathname } = new URL(url, 'http://localhost');
      const json = (value: unknown) => Promise.resolve(Response.json(value));
      if (pathname === '/api/info') {
        infoRequests++;
        return json(onPr);
      }
      if (pathname === '/api/github/details') {
        return json(details);
      }
      if (pathname === '/api/github/pull-comments') {
        return json({ pulled: 0, resolved: 0, skipped: 0, resolutionUnavailable: false, unmapped: 0 });
      }
      if (init?.method === 'POST' && pathname === '/api/github/create-review') {
        // As the server does: the session holds the posted review from now on.
        onPr = { ...onPr, postedReview: { url: reviewUrl, event: 'COMMENT', at: '2026-12-10T10:05:00.000Z' } };
        return json({
          submitted: 1, submittedThreadIds: [threads[0].id], commentIds: [], skipped: 0, failed: 0, errors: [], accepted: true, reviewUrl,
          commitSha: details.headSha,
        });
      }
      return stubbedFetch(input);
    });
    try {
      document.title = 'diffity';
      // Kept in the flow, so the post screen checks it.
      saveDecided('s1', ['finding:t1']);
      mountDiffPage('/diff?mode=flow&at=post');
      const post = await screen.findByRole('button', { name: 'Post 1 comment' }, { timeout: 4000 });
      await waitFor(() => expect(document.title).toBe('● Greet the reviewer · acme/widgets#7'), { timeout: 4000 });
      expect(screen.queryByTestId('posted-review')).toBeNull();
      const before = infoRequests;

      fireEvent.click(post);

      const note = await screen.findByTestId('posted-review', undefined, { timeout: 4000 });
      expect(note.textContent).toContain('Comments posted on GitHub');
      expect(within(note).getByRole('link', { name: 'View the review on GitHub' }).getAttribute('href')).toBe(reviewUrl);
      expect(document.title).toBe('✓ Greet the reviewer · acme/widgets#7');
      await waitFor(() => expect(infoRequests).toBeGreaterThan(before));
    } finally {
      vi.stubGlobal('fetch', stubbedFetch);
      localStorage.clear();
    }
  });
});

describe('the toolbar comment navigation in the flow', () => {
  it('opens the diff at the comment it moves to', async () => {
    // jsdom has no scrolling, and the diff scrolls the thread into view once it is there.
    const scrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = () => {};
    try {
      mountDiffPage('/diff?mode=flow');
      await screen.findByTestId('review-flow', undefined, { timeout: 4000 });

      fireEvent.click(screen.getByTitle('Next comment'));

      await waitFor(() => {
        expect(screen.queryByTestId('review-flow')).toBeNull();
        expect(document.querySelector(`[data-thread-id="${threads[0].id}"]`)?.classList.contains('flash-thread')).toBe(true);
      }, { timeout: 4000 });
    } finally {
      Element.prototype.scrollIntoView = scrollIntoView;
    }
  });
});
