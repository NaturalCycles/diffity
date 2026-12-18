import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from 'vitest';
import { render, cleanup, screen, waitFor, fireEvent, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { parseDiff } from '@diffity/parser';
import type { CommentThread, DiffResponse, RepoInfoResponse, ReviewRequestResponse, ReviewRun, ReviewState } from '@diffity/api';
import { makeThread, makeComment } from './helpers/wire';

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

const REVIEW_AGAIN = 'Review again';

function run(state: ReviewState): ReviewRun {
  return { state, queuedAt: null, startedAt: null, doneAt: null, note: '' };
}

function infoWith(review: ReviewRun, access: RepoInfoResponse['access'] = 'owner'): RepoInfoResponse {
  return {
    name: 'acme/widgets',
    branch: 'feature',
    root: 'github.com/acme/widgets',
    description: 'Greet the reviewer',
    sessionId: 's1',
    review,
    github: null,
    severities: ['P1', 'P2', 'P3'],
    access,
    ...(access === 'guest' ? { sharedBy: 'Alice', earlierSessions: [] } : {}),
  };
}

const diff: DiffResponse = { ...parseDiff(RAW_DIFF), suppressed: null };

const agentFinding: CommentThread = makeThread({
  id: 'finding',
  sessionId: 's1',
  filePath: 'src/greeter.ts',
  startLine: 2,
  endLine: 2,
  comments: [makeComment({ id: 'c1', body: 'P2: Greet the reviewer by name.' })],
});

let info: RepoInfoResponse;
let threads: CommentThread[];
let posted: string[];
let queryClient: QueryClient;

function stubbedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const { pathname } = new URL(url, 'http://localhost');
  const method = (init?.method ?? 'GET').toUpperCase();
  if (pathname === '/api/review-request' && method === 'POST') {
    posted.push(pathname);
    const queued: ReviewRun = { ...run('queued'), queuedAt: new Date().toISOString(), startedAt: info.review?.startedAt ?? null, doneAt: info.review?.doneAt ?? null };
    info = { ...info, review: queued };
    return Promise.resolve(Response.json({ ...queued, sessionId: 's1' } satisfies ReviewRequestResponse));
  }
  const answers: Record<string, unknown> = {
    '/api/info': info,
    '/api/diff': diff,
    '/api/threads': threads,
    '/api/tours': [],
    '/api/live/status': { listening: true, lastPollAt: new Date().toISOString(), working: 0, calledAt: null, callFailedAt: null, routine: false },
  };
  if (!(pathname in answers)) {
    return Promise.resolve(Response.json({ error: `unstubbed: ${pathname}` }, { status: 404 }));
  }
  return Promise.resolve(Response.json(answers[pathname]));
}

class InertResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeAll(() => {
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

beforeEach(() => {
  posted = [];
  threads = [agentFinding];
  info = infoWith({ ...run('done'), startedAt: '2026-12-10T09:00:00.000Z', doneAt: '2026-12-10T10:00:00.000Z' });
  vi.stubGlobal('fetch', stubbedFetch);
});

afterEach(() => {
  cleanup();
  queryClient?.clear();
});

function mountPage(url: string) {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createMemoryRouter(
    [{ path: '/diff', loader: () => ({ theme: 'light', view: 'unified' }), Component: DiffPage }],
    { initialEntries: [url] },
  );
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

/** Waits for the page and for the agent to show as listening, which is when a request is offered. */
async function loaded() {
  await screen.findByText('Agent listening', undefined, { timeout: 4000 });
}

function openMenu() {
  fireEvent.click(screen.getByTitle('More options'));
}

describe.each(['flow', 'diff'] as const)('a reviewed session in the %s', mode => {
  it('shows no request bar, and asks again from the options menu, which shows the review queued', async () => {
    mountPage(`/diff?mode=${mode}`);
    await loaded();
    expect(screen.queryByTestId('review-banner')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Ask your agent to review' })).toBeNull();

    openMenu();
    fireEvent.click(screen.getByRole('button', { name: REVIEW_AGAIN }));

    await waitFor(() => expect(posted).toEqual(['/api/review-request']));
    if (mode === 'flow') {
      expect(await screen.findByTestId('review-waiting')).toBeTruthy();
    } else {
      await waitFor(() => expect(screen.getByTestId('review-banner').dataset.state).toBe('queued'));
    }
    openMenu();
    expect(screen.queryByRole('button', { name: REVIEW_AGAIN })).toBeNull();
  });

  it('counts an agent finding as a review even before the review is marked done', async () => {
    info = infoWith(run('none'));
    mountPage(`/diff?mode=${mode}`);
    await loaded();
    expect(screen.queryByTestId('review-banner')).toBeNull();
    openMenu();
    expect(screen.getByRole('button', { name: REVIEW_AGAIN })).toBeTruthy();
  });
});

describe('an unreviewed session', () => {
  beforeEach(() => {
    threads = [];
    info = infoWith(run('none'));
  });

  it('in the diff offers the first review in the bar and not in the menu', async () => {
    mountPage('/diff?mode=diff');
    await loaded();

    expect(screen.getByTestId('review-banner').dataset.state).toBe('none');
    openMenu();
    expect(screen.queryByRole('button', { name: REVIEW_AGAIN })).toBeNull();
    expect(screen.queryByTestId('review-next-step')).toBeNull();
    fireEvent.click(within(screen.getByTestId('review-banner')).getByRole('button', { name: 'Ask your agent to review' }));
    await waitFor(() => expect(posted).toEqual(['/api/review-request']));
  });

  it('on the brief offers the first review once, in the brief, while the bar keeps saying who is listening', async () => {
    mountPage('/diff?mode=flow');
    await loaded();

    const bar = screen.getByTestId('review-banner');
    expect(bar.textContent).toContain('An agent is listening.');
    expect(within(bar).queryByRole('button')).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Ask your agent to review' })).toHaveLength(1);
    openMenu();
    expect(screen.queryByRole('button', { name: REVIEW_AGAIN })).toBeNull();
    fireEvent.click(within(screen.getByTestId('review-next-step')).getByRole('button', { name: 'Ask your agent to review' }));
    await waitFor(() => expect(posted).toEqual(['/api/review-request']));
  });
  it('keeps the bar’s button on a finding the reader wrote, where the brief is not shown', async () => {
    threads = [makeThread({
      id: 'mine', sessionId: 's1', filePath: 'src/greeter.ts', startLine: 2, endLine: 2,
      comments: [makeComment({ id: 'm1', body: 'Rename this.', author: { name: 'Alice', type: 'user' } })],
    })];
    mountPage('/diff?mode=flow&at=finding:mine');
    await loaded();

    expect(screen.queryByTestId('review-next-step')).toBeNull();
    expect(within(screen.getByTestId('review-banner')).getByRole('button', { name: 'Ask your agent to review' })).toBeTruthy();
  });

  it.each(['finding:gone', 'on-pr'])('offers the first review once when the address %s falls back to the brief', async at => {
    mountPage(`/diff?mode=flow&at=${at}`);
    await loaded();

    expect(screen.getByTestId('review-next-step')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Ask your agent to review' })).toHaveLength(1);
  });
});

describe('a reviewed session shared with a guest', () => {
  it('has no review again in the menu', async () => {
    info = infoWith({ ...run('done'), startedAt: '2026-12-10T09:00:00.000Z', doneAt: '2026-12-10T10:00:00.000Z' }, 'guest');
    mountPage('/diff?mode=flow');
    await screen.findByTestId('shared-banner', undefined, { timeout: 4000 });
    openMenu();
    expect(screen.queryByRole('button', { name: REVIEW_AGAIN })).toBeNull();
  });
});
