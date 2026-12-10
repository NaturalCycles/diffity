import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { render, cleanup, screen, waitFor, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { parseDiff } from '@diffity/parser';
import type {
  CommentThread,
  DiffResponse,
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

function mountDiffPage(url = '/diff?mode=diff') {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter(
    [{
      path: '/diff',
      loader: () => ({ ref: 'work', theme: 'light', view: 'unified' }),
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
  });

  it('says when the diff has nothing to show', async () => {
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
    } finally {
      vi.stubGlobal('fetch', stubbedFetch);
    }
  });
});

describe('the browser tab title', () => {
  it('names the session and follows the review from running to done', async () => {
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

      cleanup();
      expect(document.title).toBe('diffity');
    } finally {
      vi.stubGlobal('fetch', stubbedFetch);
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
