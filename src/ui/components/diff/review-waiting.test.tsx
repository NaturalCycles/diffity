import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, cleanup, screen, waitFor, within, act, fireEvent } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { describe, it, expect, afterAll, beforeEach, afterEach, vi } from 'vitest'
import type {
  CommentThread,
  DiffResponse,
  GitHubDetails,
  LiveStatusResponse,
  RepoInfoResponse,
  ReviewRun,
  ReviewState,
  Tour,
} from '../../../shared/api/index.js'
import { parseDiff } from '../../../shared/parser/index.js'
import { forgetAutoPulls } from '../../hooks/use-auto-pull.js'
import { makeComment, makeThread, requestUrl } from '../../test/wire.js'
import { DiffPage } from './diff-page.js'

vi.mock('../../hooks/use-highlighter.js', () => ({
  useHighlighter: () => ({ highlight: () => null, ready: false }),
}))

const RAW_DIFF = `diff --git a/src/greeter.ts b/src/greeter.ts
index 1111111..2222222 100644
--- a/src/greeter.ts
+++ b/src/greeter.ts
@@ -1,3 +1,3 @@
 export function greet() {
-  return 'hello';
+  return 'hello, reviewer';
 }
`

const diff: DiffResponse = { ...parseDiff(RAW_DIFF), suppressed: null }

const details: GitHubDetails = {
  prNumber: 7,
  prTitle: 'Greet the reviewer',
  prUrl: 'https://github.com/acme/widgets/pull/7',
  prCreatedAt: '2026-12-01T00:00:00Z',
  headSha: 'abc',
  commentCount: 0,
  prAuthor: 'someone',
  viewerDidAuthor: false,
  prBody: 'Says hello to whoever reads it.',
  reviews: [],
}

const walkthrough: Tour = {
  id: 'tour',
  sessionId: 's1',
  topic: 'Walkthrough',
  body: '',
  status: 'ready',
  createdAt: '2026-12-01T00:00:00Z',
  steps: [
    {
      id: 'd1',
      tourId: 'tour',
      sortOrder: 1,
      filePath: 'src/greeter.ts',
      startLine: 2,
      endLine: 2,
      body: '',
      annotation: 'greet names the reader',
      kind: 'decision',
      createdAt: '',
    },
  ],
}

function finding(index: number): CommentThread {
  return makeThread({
    id: `f${index}`,
    sessionId: 's1',
    filePath: 'src/greeter.ts',
    startLine: 2,
    endLine: 2,
    comments: [makeComment({ id: `c${index}`, body: `P2: Secret finding number ${index}` })],
  })
}

let review: ReviewRun
let threads: CommentThread[]
let tours: Tour[]
let pullRequest: boolean
let routine: boolean
let callFailedAt: string | null
let retries = 0
let queryClient: QueryClient

function run(state: ReviewState): ReviewRun {
  return { state, queuedAt: new Date().toISOString(), startedAt: null, doneAt: null, note: '' }
}

async function stubbedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = requestUrl(input)
  const { pathname } = new URL(url, 'http://localhost')
  if (pathname === '/api/review-request' && init?.method === 'POST') {
    review = run('queued')
  }
  if (pathname === '/api/live/retry' && init?.method === 'POST') {
    retries++
  }
  const live: LiveStatusResponse = {
    listening: false,
    lastPollAt: null,
    working: 0,
    calledAt: null,
    callFailedAt,
    routine,
  }
  const info: RepoInfoResponse = {
    name: 'acme/widgets',
    branch: 'feature',
    root: 'github.com/acme/widgets',
    description: 'Greet the reviewer',
    sessionId: 's1',
    review,
    github: pullRequest ? { owner: 'acme', repo: 'widgets' } : null,
    severities: ['P1', 'P2', 'P3'],
  }
  const answers: Record<string, unknown> = {
    '/api/info': info,
    '/api/diff': diff,
    '/api/threads': threads,
    '/api/tours': tours,
    '/api/github/details': details,
    '/api/live/status': live,
    '/api/review-request': { sessionId: 's1', ...review },
    '/api/live/retry': { ...live, callFailedAt: null },
    '/api/github/pull-comments': {
      pulled: 0,
      resolved: 0,
      skipped: 0,
      resolutionUnavailable: false,
      unmapped: 0,
    },
  }
  if (!(pathname in answers)) {
    return Response.json({ error: `unstubbed: ${pathname}` }, { status: 404 })
  }
  return Response.json(answers[pathname], {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

class InertResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
  vi.stubGlobal('fetch', stubbedFetch)
  vi.stubGlobal('ResizeObserver', InertResizeObserver)
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(800)
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1200)
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue({
    width: 1200,
    height: 800,
    top: 0,
    left: 0,
    bottom: 800,
    right: 1200,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  })
  review = run('queued')
  threads = []
  tours = []
  pullRequest = true
  routine = false
  callFailedAt = null
})

afterEach(() => {
  cleanup()
  queryClient?.clear()
  localStorage.clear()
  forgetAutoPulls()
})

afterAll(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function mountPage(url = '/diff') {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const router = createMemoryRouter(
    [
      {
        path: '/diff',
        loader: () => ({ ref: 'work', theme: 'light', view: 'unified' }),
        Component: DiffPage,
      },
    ],
    { initialEntries: [url] },
  )
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
  return router
}

async function refetchInfo() {
  await act(async () => {
    await queryClient.refetchQueries({ queryKey: ['repo-info'] })
  })
}

describe('the review page while the agent reviews', () => {
  it('shows the waiting screen in place of the pull request panel and the diff', async () => {
    mountPage()

    const waiting = await screen.findByTestId('review-waiting', undefined, { timeout: 4000 })
    expect(within(waiting).getByRole('status').textContent).toContain('Queued for your agent')
    const link = await within(waiting).findByRole('link', {
      name: 'Open the pull request on GitHub',
    })
    expect(link.getAttribute('href')).toBe(details.prUrl)
    expect(link.getAttribute('target')).toBe('_blank')

    expect(screen.queryByRole('button', { name: /Pull request/ })).toBeNull()
    expect(document.body.textContent).not.toContain('hello, reviewer')
    expect(screen.queryByTestId('review-flow')).toBeNull()
    expect(screen.queryByTestId('review-banner')).toBeNull()
    expect(screen.getByRole('button', { name: 'Flow' })).toBeTruthy()
  })

  it('leaves the link out for a session without a pull request', async () => {
    pullRequest = false
    mountPage()

    const waiting = await screen.findByTestId('review-waiting', undefined, { timeout: 4000 })
    expect(within(waiting).queryByRole('link')).toBeNull()
  })

  it('shows today’s page in Diff mode, with the banner', async () => {
    mountPage('/diff?mode=diff')

    await waitFor(() => expect(document.body.textContent).toContain('hello, reviewer'), {
      timeout: 4000,
    })
    expect(screen.getByTestId('review-banner').dataset['state']).toBe('queued')
    expect(await screen.findByRole('button', { name: /Pull request/ })).toBeTruthy()
    expect(screen.queryByTestId('review-waiting')).toBeNull()
  })

  it('switches to the diff from the screen, and remembers it', async () => {
    mountPage()

    fireEvent.click(await screen.findByRole('button', { name: 'Open the diff' }, { timeout: 4000 }))

    await waitFor(() => expect(document.body.textContent).toContain('hello, reviewer'), {
      timeout: 4000,
    })
    expect(screen.queryByTestId('review-waiting')).toBeNull()
    expect(screen.getByTestId('review-banner').dataset['state']).toBe('queued')
    expect(localStorage.getItem('diffity:mode:s1')).toBe('diff')
  })

  it('builds up one bar per finding the agent wrote so far, up to twelve, and shows none of them', async () => {
    review = { ...run('reviewing'), startedAt: new Date().toISOString() }
    threads = [
      finding(1),
      finding(2),
      finding(3),
      { ...finding(4), githubCommentId: 44 },
      makeThread({
        id: 'mine',
        sessionId: 's1',
        filePath: 'src/greeter.ts',
        startLine: 2,
        endLine: 2,
        comments: [
          makeComment({
            body: 'P2: Secret finding of my own',
            author: { name: 'Me', type: 'user' },
          }),
        ],
      }),
    ]
    mountPage('/diff?mode=flow')

    const buildUp = await screen.findByTestId('review-build-up', undefined, { timeout: 4000 })
    await waitFor(() =>
      expect(within(buildUp).getAllByTestId('review-build-up-finding')).toHaveLength(3),
    )
    expect(buildUp.getAttribute('aria-hidden')).toBe('true')
    expect(screen.getByRole('status').textContent).toContain('3 findings so far')
    expect(document.body.textContent).not.toContain('Secret finding')

    threads = Array.from({ length: 15 }, (_, index) => finding(index))
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: ['threads'] })
    })
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toContain('15 findings so far'),
    )
    expect(
      within(screen.getByTestId('review-build-up')).getAllByTestId('review-build-up-finding'),
    ).toHaveLength(12)
    expect(document.body.textContent).not.toContain('Secret finding')
  })

  it('says nobody picked up a stale review, without a build-up or an offer to ask nobody again', async () => {
    review = run('stale')
    mountPage('/diff?mode=flow')

    const waiting = await screen.findByTestId('review-waiting', undefined, { timeout: 4000 })
    expect(within(waiting).getByRole('status').textContent).toContain('No agent picked this up')
    expect(screen.queryByTestId('review-build-up')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Ask again' })).toBeNull()
  })

  it('asks again for a stale review when diffity has a routine to call, and waits for it queued', async () => {
    review = run('stale')
    routine = true
    mountPage('/diff?mode=flow')

    fireEvent.click(await screen.findByRole('button', { name: 'Ask again' }, { timeout: 4000 }))

    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toContain('Queued for your agent'),
    )
    expect(screen.getByTestId('review-build-up')).toBeTruthy()
  })

  it('says the routine could not be called, what to check, and offers to ask again', async () => {
    routine = true
    callFailedAt = new Date().toISOString()
    mountPage('/diff?mode=flow')

    const waiting = await screen.findByTestId('review-waiting', undefined, { timeout: 4000 })
    await waitFor(() =>
      expect(within(waiting).getByRole('alert').textContent).toContain(
        'Diffity could not call your routine',
      ),
    )
    expect(waiting.textContent).toContain('Check the routine URL and API key')
    expect(screen.queryByTestId('review-build-up')).toBeNull()
    expect(within(waiting).getByRole('button', { name: 'Ask again' })).toBeTruthy()
  })

  it('shows a failed call for a question on a reviewed session, and calls the routine again from it', async () => {
    review = {
      ...run('done'),
      startedAt: new Date().toISOString(),
      doneAt: new Date().toISOString(),
    }
    routine = true
    callFailedAt = new Date().toISOString()
    threads = [
      makeThread({
        id: 'q',
        sessionId: 's1',
        filePath: 'src/greeter.ts',
        startLine: 2,
        endLine: 2,
        comments: [
          makeComment({
            id: 'cq',
            body: 'Why this?',
            kind: 'aside',
            ask: 'pending',
            author: { name: 'Me', type: 'user' },
          }),
        ],
      }),
    ]
    const before = retries
    mountPage('/diff?mode=diff')

    const note = await screen.findByTestId('routine-call-failed', undefined, { timeout: 4000 })
    expect(note.textContent).toContain('Diffity could not call your routine')
    fireEvent.click(within(note).getByRole('button', { name: 'Call the routine again' }))
    await waitFor(() => expect(retries).toBe(before + 1))
    await waitFor(() => expect(screen.queryByTestId('routine-call-failed')).toBeNull())
  })

  it('goes on to the brief by itself when the review finishes, with what it wrote', async () => {
    review = run('reviewing')
    mountPage()
    await screen.findByTestId('review-waiting', undefined, { timeout: 4000 })

    tours = [walkthrough]
    review = { ...run('done'), doneAt: new Date().toISOString() }
    await refetchInfo()

    const flow = await screen.findByTestId('review-flow', undefined, { timeout: 4000 })
    await waitFor(
      () => expect(within(flow).getByRole('button', { name: /^Step 1 ?1 decision/ })).toBeTruthy(),
      { timeout: 4000 },
    )
    expect(screen.queryByTestId('review-waiting')).toBeNull()
    expect(screen.queryByTestId('review-banner')).toBeNull()
  })

  it('opens the brief when the review finishes, whichever flow screen the URL named, in place of that entry', async () => {
    review = run('reviewing')
    const router = mountPage('/diff?mode=flow&at=post')
    await screen.findByTestId('review-waiting', undefined, { timeout: 4000 })

    review = { ...run('done'), doneAt: new Date().toISOString() }
    await refetchInfo()

    const flow = await screen.findByTestId('review-flow', undefined, { timeout: 4000 })
    await waitFor(() =>
      expect(within(flow).getByText('Brief', { selector: '[aria-current="page"]' })).toBeTruthy(),
    )
    expect(Object.fromEntries(new URLSearchParams(router.state.location.search))).toEqual({
      mode: 'flow',
    })
    expect(router.state.historyAction).toBe('REPLACE')
  })

  it('shows the brief, not the diff, when the finished review left nothing to walk through', async () => {
    mountPage()
    await screen.findByTestId('review-waiting', undefined, { timeout: 4000 })

    review = { ...run('done'), doneAt: new Date().toISOString() }
    await refetchInfo()

    const flow = await screen.findByTestId('review-flow', undefined, { timeout: 4000 })
    expect(within(flow).getByText('0 findings')).toBeTruthy()
    expect(document.body.textContent).not.toContain('hello, reviewer')
  })

  it('waits in Diff mode for the reader to open the finished review, which shows its brief', async () => {
    review = run('reviewing')
    mountPage('/diff?mode=diff')
    await waitFor(
      () => expect(screen.getByTestId('review-banner').dataset['state']).toBe('reviewing'),
      { timeout: 4000 },
    )

    tours = [walkthrough]
    review = { ...run('done'), doneAt: new Date().toISOString() }
    await refetchInfo()

    await waitFor(() => expect(screen.getByTestId('review-banner').dataset['state']).toBe('ready'))
    expect(document.body.textContent).toContain('hello, reviewer')
    fireEvent.click(screen.getByRole('button', { name: 'Open the review' }))

    const flow = await screen.findByTestId('review-flow', undefined, { timeout: 4000 })
    await waitFor(
      () => expect(within(flow).getByRole('button', { name: /^Step 1 ?1 decision/ })).toBeTruthy(),
      { timeout: 4000 },
    )
    expect(within(flow).getByText('Brief', { selector: '[aria-current="page"]' })).toBeTruthy()
    expect(screen.queryByTestId('review-banner')).toBeNull()
  })
})
