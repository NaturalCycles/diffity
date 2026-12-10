import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { render, cleanup, screen, waitFor, within, act, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { parseDiff } from '@diffity/parser';
import type { CommentThread, DiffResponse, RepoInfoResponse, Tour } from '@diffity/api';
import { makeComment, makeThread } from './helpers/wire';

vi.mock('../src/hooks/use-highlighter', () => ({
  useHighlighter: () => ({ highlight: () => null, ready: false }),
}));

import { DiffPage } from '../src/components/diff/diff-page';

const BIG_LINES = 50;
const RAW_DIFF = `diff --git a/src/greeter.ts b/src/greeter.ts
index 1111111..2222222 100644
--- a/src/greeter.ts
+++ b/src/greeter.ts
@@ -1,3 +1,3 @@
 export function greet() {
-  return 'hello';
+  return 'hello, reviewer';
 }
diff --git a/src/big.ts b/src/big.ts
new file mode 100644
index 0000000..3333333
--- /dev/null
+++ b/src/big.ts
@@ -0,0 +1,${BIG_LINES} @@
${Array.from({ length: BIG_LINES }, (_, index) => `+export const big${index} = ${index};`).join('\n')}
`;

const diff: DiffResponse = { ...parseDiff(RAW_DIFF), suppressed: null };

const info: RepoInfoResponse = {
  name: 'acme/widgets',
  branch: 'feature',
  root: 'github.com/acme/widgets',
  description: 'Greet the reviewer',
  sessionId: 's1',
  review: null,
  github: null,
  severities: ['P1', 'P2', 'P3'],
};

const threads: CommentThread[] = [makeThread({
  id: 'f1',
  sessionId: 's1',
  filePath: 'src/greeter.ts',
  startLine: 2,
  endLine: 2,
  comments: [makeComment({ body: 'P2: Greet the reviewer by name.' })],
})];

const tours: Tour[] = [];

function stubbedFetch(input: RequestInfo | URL): Promise<Response> {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const { pathname } = new URL(url, 'http://localhost');
  const answers: Record<string, unknown> = {
    '/api/info': info,
    '/api/diff': diff,
    '/api/threads': threads,
    '/api/tours': tours,
  };
  if (!(pathname in answers)) {
    return Promise.resolve(new Response(JSON.stringify({ error: `unstubbed: ${pathname}` }), { status: 404 }));
  }
  return Promise.resolve(new Response(JSON.stringify(answers[pathname]), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  }));
}

class InertResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

let queryClient: QueryClient;
const scrollIntoView = Element.prototype.scrollIntoView;

beforeAll(() => {
  vi.stubGlobal('fetch', stubbedFetch);
  vi.stubGlobal('ResizeObserver', InertResizeObserver);
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1200);
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
    width: 1200, height: 800, top: 0, left: 0, bottom: 800, right: 1200, x: 0, y: 0,
    toJSON: () => ({}),
  } as DOMRect);
  // jsdom has no scrolling, and the diff scrolls what it opens at into view.
  Element.prototype.scrollIntoView = () => {};
});

afterAll(() => {
  Element.prototype.scrollIntoView = scrollIntoView;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

afterEach(() => {
  cleanup();
  queryClient?.clear();
  localStorage.clear();
});

function mountPage(url: string) {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter(
    [{ path: '/diff', loader: () => ({ ref: 'work', theme: 'light', view: 'unified' }), Component: DiffPage }],
    { initialEntries: [url] },
  );
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

function search(router: ReturnType<typeof mountPage>): Record<string, string> {
  return Object.fromEntries(new URLSearchParams(router.state.location.search));
}

async function back(router: ReturnType<typeof mountPage>) {
  await act(() => router.navigate(-1));
}

describe('the browser history of the review page', () => {
  it('names the settled mode in the URL in place of the entry it loaded on', async () => {
    const router = mountPage('/diff?ref=work');

    await screen.findByTestId('review-flow', undefined, { timeout: 4000 });
    await waitFor(() => expect(search(router)).toEqual({ ref: 'work', mode: 'flow' }));
    expect(router.state.historyAction).toBe('REPLACE');
  });

  it('goes back from a file opened in the diff to the brief it was opened from', async () => {
    const router = mountPage('/diff?mode=flow');
    const groups = within(await screen.findByRole('list', { name: 'Groups' }, { timeout: 4000 }));

    const big = groups.getByRole('button', { name: 'src/big.ts' });
    expect(big.hasAttribute('aria-expanded')).toBe(false);
    fireEvent.click(big);

    await waitFor(() => expect(document.body.textContent).toContain('hello, reviewer'), { timeout: 4000 });
    expect(screen.queryByTestId('review-flow')).toBeNull();
    expect(search(router).mode).toBe('diff');

    await back(router);
    const flow = await screen.findByTestId('review-flow');
    expect(within(flow).getByRole('heading', { level: 1 }).textContent).toBe('Greet the reviewer');
  });

  it('goes back from the diff to the finding it was opened from', async () => {
    const router = mountPage('/diff?mode=flow');
    fireEvent.click(await screen.findByRole('button', { name: /Start here/ }, { timeout: 4000 }));
    expect(await screen.findByText('Finding 1 of 1')).toBeTruthy();

    fireEvent.click(within(screen.getByRole('region', { name: 'Code' })).getByRole('button', { name: 'Open in the diff' }));
    await waitFor(() => expect(screen.queryByTestId('review-flow')).toBeNull());

    await back(router);
    expect(await screen.findByText('Finding 1 of 1')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Greet the reviewer by name.');
  });

  it('goes back to the flow from a switch made with the toolbar', async () => {
    const router = mountPage('/diff?mode=flow');
    await screen.findByTestId('review-flow', undefined, { timeout: 4000 });

    fireEvent.click(screen.getByRole('button', { name: 'Diff' }));
    await waitFor(() => expect(screen.queryByTestId('review-flow')).toBeNull());
    expect(localStorage.getItem('diffity:mode:s1')).toBe('diff');

    await back(router);
    expect(await screen.findByTestId('review-flow')).toBeTruthy();
  });
});
