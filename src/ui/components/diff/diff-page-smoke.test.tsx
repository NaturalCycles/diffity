import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, cleanup, screen, waitFor, fireEvent, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { describe, it, expect, beforeEach, afterAll, afterEach, vi } from 'vitest'
import type {
  CommentThread,
  DiffResponse,
  GitHubDetails,
  RepoInfoResponse,
  ReviewRun,
  Tour,
} from '../../../shared/api/index.js'
import { parseDiff } from '../../../shared/parser/index.js'
import { loadDecided, saveDecided } from '../../lib/flow-progress.js'
import { bodyText, makeThread, makeComment, requestUrl } from '../../test/wire.js'
import { DiffPage } from './diff-page.js'

// Shiki loads a wasm highlighter in an effect; the page renders plain tokens while it is null,
// which is the state this smoke test pins anyway.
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

const info: RepoInfoResponse = {
  name: 'repo',
  branch: 'main',
  root: '/tmp/repo',
  description: 'Unstaged changes',
  sessionId: 's1',
  review: null,
  github: null,
  severities: ['P1', 'P2', 'P3'],
}

const diff: DiffResponse = { ...parseDiff(RAW_DIFF), suppressed: null }

const threads: CommentThread[] = [
  makeThread({
    sessionId: 's1',
    filePath: 'src/greeter.ts',
    startLine: 2,
    endLine: 2,
    comments: [makeComment({ body: 'P2: greet the reviewer by name' })],
  }),
]

const tours: Tour[] = []

/** One answer per route, so a page whose wiring breaks names the surface that stopped asking. */
async function stubbedFetch(input: RequestInfo | URL): Promise<Response> {
  const url = requestUrl(input)
  const { pathname } = new URL(url, 'http://localhost')

  const answers: Record<string, unknown> = {
    '/api/info': info,
    '/api/diff': diff,
    '/api/threads': threads,
    '/api/tours': tours,
  }
  // Unknown paths fail loudly with their name: a surface added later must extend the fixture,
  // not pass on an accidental {}.
  if (!(pathname in answers)) {
    return Response.json({ error: `unstubbed: ${pathname}` }, { status: 404 })
  }
  return Response.json(answers[pathname], {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

// jsdom lays nothing out: every element is 0×0, so the virtualized file list would see a
// 0-height viewport and render no files at all. A fixed 800px world is enough for every surface
// asserted here — @tanstack/virtual-core reads offsetWidth/offsetHeight, hence the properties.
class InertResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

let queryClient: QueryClient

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
})

afterEach(() => {
  cleanup()
  queryClient?.clear()
  localStorage.clear()
})

afterAll(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function mountDiffPage(url = '/diff?mode=diff', view: 'unified' | 'split' = 'unified') {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const router = createMemoryRouter(
    [
      {
        path: '/diff',
        loader: () => ({ ref: 'work', theme: 'light', view }),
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

// The page orchestrates threads, live status, tours, presence and the diff itself; a wiring
// mistake in any of them is exactly what a stubbed-fetch mount catches.
describe('the diff page, mounted whole', () => {
  it('renders every main surface from one stubbed fetch', async () => {
    mountDiffPage()

    // Asserted on the page's text as one retried block: the queries land in no fixed order, the
    // sidebar renders paths as directory + name, and word-diff splits a changed line into token
    // spans no single-node matcher can see.
    await waitFor(
      () => {
        const text = document.body.textContent ?? ''
        expect(text).toContain('greeter.ts')
        expect(text).toContain('hello, reviewer')
        expect(text).toContain('General comments')
        expect(text).toContain('P2: greet the reviewer by name')
      },
      { timeout: 4000 },
    )

    // The toolbar's view switch, and the thread really anchored — an unanchorable one would
    // render its body in the orphan fallback instead.
    expect(screen.getByRole('button', { name: 'Unified' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Split' })).toBeTruthy()
    expect(screen.queryByTestId('threads-without-file')).toBeNull()
    expect(screen.getByRole('heading', { level: 1 }).textContent).toMatch(/^Unstaged changes/)
    expect(screen.getByRole('navigation', { name: 'Changed files' }).textContent).toContain(
      'greeter.ts',
    )
  })

  it('says when the diff has nothing to show, under the toolbar', async () => {
    const empty: DiffResponse = { ...parseDiff(''), suppressed: null }
    vi.stubGlobal('fetch', (input: RequestInfo | URL) => {
      const url = requestUrl(input)
      if (new URL(url, 'http://localhost').pathname === '/api/diff') {
        return Promise.resolve(Response.json(empty, { status: 200 }))
      }
      return stubbedFetch(input)
    })
    try {
      mountDiffPage()

      await screen.findByText(/no changes|nothing to/i, undefined, { timeout: 4000 })
      expect(screen.getByRole('heading', { level: 1 }).textContent).toMatch(/^Unstaged changes/)
      expect(screen.getByTitle('More options')).toBeTruthy()
      expect(screen.queryByRole('button', { name: 'Flow' })).toBeNull()
      expect(screen.queryByRole('button', { name: 'Split' })).toBeNull()
    } finally {
      vi.stubGlobal('fetch', stubbedFetch)
    }
  })
})

describe('the diff on a phone', () => {
  it('starts with the file list closed and shows the diff unified, keeping the split the reader chose', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(width < 48rem)',
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }))
    try {
      mountDiffPage('/diff?mode=diff', 'split')

      await waitFor(() => expect(document.body.textContent).toContain('hello, reviewer'), {
        timeout: 4000,
      })
      expect(screen.queryByRole('navigation', { name: 'Changed files' })).toBeNull()
      expect(screen.getByRole('button', { name: 'Split' }).getAttribute('aria-pressed')).toBe(
        'true',
      )
      expect(document.querySelector('table.code-table col.w-5')).not.toBeNull()

      fireEvent.click(screen.getByTitle('Show sidebar'))
      expect(screen.getByRole('navigation', { name: 'Changed files' }).textContent).toContain(
        'greeter.ts',
      )
    } finally {
      vi.stubGlobal('matchMedia', undefined)
    }
  })
})

describe('a session no agent has reviewed', () => {
  it('opens in the flow on its brief, which says so, with the diff one click away', async () => {
    const none: ReviewRun = {
      state: 'none',
      queuedAt: null,
      startedAt: null,
      doneAt: null,
      note: '',
    }
    vi.stubGlobal('fetch', (input: RequestInfo | URL) => {
      const url = requestUrl(input)
      const { pathname } = new URL(url, 'http://localhost')
      if (pathname === '/api/info') {
        return Promise.resolve(Response.json({ ...info, review: none }))
      }
      if (pathname === '/api/threads') {
        return Promise.resolve(Response.json([]))
      }
      return stubbedFetch(input)
    })
    try {
      mountDiffPage('/diff')

      await screen.findByTestId('review-flow', undefined, { timeout: 4000 })
      expect(screen.getByTestId('not-reviewed').textContent).toBe(
        'No agent has reviewed this change yet.',
      )

      fireEvent.click(screen.getByRole('button', { name: 'Diff' }))

      await waitFor(
        () => {
          expect(screen.queryByTestId('review-flow')).toBeNull()
          expect(document.body.textContent).toContain('hello, reviewer')
        },
        { timeout: 4000 },
      )
    } finally {
      vi.stubGlobal('fetch', stubbedFetch)
    }
  })
})

describe('a review updated for a newer head', () => {
  it('should open on "What changed" by itself from an address without a mode, once only', async () => {
    const updated: RepoInfoResponse = {
      ...info,
      headSha: 'b'.repeat(40),
      review: { state: 'done', queuedAt: null, startedAt: null, doneAt: null, note: '' },
      update: {
        previousHead: 'a'.repeat(40),
        commits: [{ sha: 'c'.repeat(40), subject: 'Greet by name' }],
        moreCommits: 0,
        rewritten: false,
        stepsRemoved: 0,
      },
    }
    vi.stubGlobal('fetch', (input: RequestInfo | URL) =>
      new URL(requestUrl(input), 'http://localhost').pathname === '/api/info'
        ? Promise.resolve(Response.json(updated))
        : stubbedFetch(input),
    )
    try {
      const router = mountDiffPage('/diff')

      await screen.findByTestId('changes-screen', undefined, { timeout: 4000 })
      expect(router.state.location.search).toBe('?mode=flow&at=changes')

      fireEvent.click(screen.getByRole('button', { name: 'Go to the brief' }))
      await waitFor(() => expect(screen.queryByTestId('changes-screen')).toBeNull())
      cleanup()

      const again = mountDiffPage('/diff')
      await screen.findByTestId('review-flow', undefined, { timeout: 4000 })
      await waitFor(() => expect(again.state.location.search).toBe('?mode=flow'))
      expect(screen.queryByTestId('changes-screen')).toBeNull()
    } finally {
      vi.stubGlobal('fetch', stubbedFetch)
    }
  })
})

describe('the browser tab title', () => {
  it('names the session and follows the review from running to done to posted', async () => {
    const review: ReviewRun = {
      state: 'reviewing',
      queuedAt: null,
      startedAt: null,
      doneAt: null,
      note: '',
    }
    let current: RepoInfoResponse = { ...info, review }
    vi.stubGlobal('fetch', (input: RequestInfo | URL) => {
      const url = requestUrl(input)
      if (new URL(url, 'http://localhost').pathname === '/api/info') {
        return Promise.resolve(Response.json(current, { status: 200 }))
      }
      return stubbedFetch(input)
    })
    try {
      document.title = 'diffity'
      mountDiffPage()

      await waitFor(() => expect(document.title).toBe('◌ Unstaged changes · repo'), {
        timeout: 4000,
      })

      current = { ...info, review: { ...review, state: 'done' } }
      await queryClient.invalidateQueries({ queryKey: ['repo-info'] })

      await waitFor(() => expect(document.title).toBe('● Unstaged changes · repo'), {
        timeout: 4000,
      })

      current = {
        ...current,
        postedReview: { url: null, event: 'COMMENT', at: '2026-12-10T10:00:00.000Z' },
      }
      await queryClient.invalidateQueries({ queryKey: ['repo-info'] })

      await waitFor(() => expect(document.title).toBe('✓ Unstaged changes · repo'), {
        timeout: 4000,
      })

      cleanup()
      expect(document.title).toBe('diffity')
    } finally {
      vi.stubGlobal('fetch', stubbedFetch)
    }
  })
})

describe('the tab title while the agent answers a question', () => {
  it('should keep the finished review’s symbol, and leave the working sign to the toolbar', async () => {
    const review: ReviewRun = {
      state: 'done',
      queuedAt: null,
      startedAt: null,
      doneAt: null,
      note: '',
    }
    vi.stubGlobal('fetch', (input: RequestInfo | URL) => {
      const { pathname } = new URL(requestUrl(input), 'http://localhost')
      if (pathname === '/api/info') {
        return Promise.resolve(Response.json({ ...info, review }, { status: 200 }))
      }
      if (pathname === '/api/live/status') {
        return Promise.resolve(Response.json({ listening: true, working: 1, calledAt: null }))
      }
      return stubbedFetch(input)
    })
    try {
      mountDiffPage()

      await waitFor(() => expect(screen.getByText('Agent working')).toBeTruthy(), {
        timeout: 4000,
      })
      expect(document.title).toBe('● Unstaged changes · repo')
    } finally {
      vi.stubGlobal('fetch', stubbedFetch)
    }
  })
})

describe('coming back from GitHub', () => {
  it('asks GitHub again while a review sent from the session is pending there', async () => {
    const pending: RepoInfoResponse = {
      ...info,
      github: { owner: 'acme', repo: 'widgets' },
      postedReview: {
        url: 'https://github.com/acme/widgets/pull/1/files',
        event: 'PENDING',
        at: '2026-12-10T10:00:00.000Z',
      },
    }
    let detailsAsked = 0
    vi.stubGlobal('fetch', (input: RequestInfo | URL) => {
      const url = requestUrl(input)
      const { pathname } = new URL(url, 'http://localhost')
      if (pathname === '/api/info') {
        return Promise.resolve(Response.json(pending, { status: 200 }))
      }
      if (pathname === '/api/github/details') {
        detailsAsked++
        return Promise.resolve(new Response('null', { status: 200 }))
      }
      return stubbedFetch(input)
    })
    try {
      mountDiffPage()
      await waitFor(() => expect(detailsAsked).toBe(1), { timeout: 4000 })

      document.dispatchEvent(new Event('visibilitychange'))

      await waitFor(() => expect(detailsAsked).toBe(2), { timeout: 4000 })
    } finally {
      vi.stubGlobal('fetch', stubbedFetch)
    }
  })

  it('should keep the description on the brief when asking GitHub again fails', async () => {
    let detailsAsked = 0
    let threadsAsked = 0
    vi.stubGlobal('fetch', (input: RequestInfo | URL) => {
      const { pathname } = new URL(requestUrl(input), 'http://localhost')
      if (pathname === '/api/info') {
        return Promise.resolve(
          Response.json({
            ...info,
            github: { owner: 'acme', repo: 'widgets' },
            postedReview: { url: null, event: 'PENDING', at: '2026-12-10T10:00:00.000Z' },
          } satisfies RepoInfoResponse),
        )
      }
      if (pathname === '/api/github/details') {
        detailsAsked++
        return Promise.resolve(
          detailsAsked === 1
            ? Response.json({
                prNumber: 7,
                prTitle: 'Greet the reviewer',
                prUrl: 'https://github.com/acme/widgets/pull/7',
                prCreatedAt: '2026-12-01T00:00:00Z',
                headSha: 'abc1234567',
                commentCount: 0,
                prAuthor: 'octo-author',
                viewerDidAuthor: false,
                prBody: 'Greets whoever reviews.',
                reviews: [],
              } satisfies GitHubDetails)
            : Response.json({ error: 'down' }, { status: 502 }),
        )
      }
      if (pathname === '/api/threads') {
        threadsAsked++
      }
      return stubbedFetch(input)
    })
    try {
      mountDiffPage('/diff?mode=flow')
      expect(
        await screen.findByText('Greets whoever reviews.', undefined, { timeout: 4000 }),
      ).toBeTruthy()

      const threadsBefore = threadsAsked
      document.dispatchEvent(new Event('visibilitychange'))
      // The page asks for the threads again once the details were answered.
      await waitFor(() => expect(threadsAsked).toBeGreaterThan(threadsBefore), { timeout: 4000 })
      expect(detailsAsked).toBe(2)
      expect(screen.getByText('Greets whoever reviews.')).toBeTruthy()
    } finally {
      vi.stubGlobal('fetch', stubbedFetch)
    }
  })
})

describe('posting from the flow', () => {
  it('turns the title to posted and shows the posted review on the post screen at once', async () => {
    const reviewUrl = 'https://github.com/acme/widgets/pull/7#pullrequestreview-9'
    const details: GitHubDetails = {
      prNumber: 7,
      prTitle: 'Greet the reviewer',
      prUrl: 'https://github.com/acme/widgets/pull/7',
      prCreatedAt: '2026-12-01T00:00:00Z',
      headSha: 'abc1234567',
      commentCount: 0,
      prAuthor: 'octo-author',
      viewerDidAuthor: false,
      prBody: '',
      reviews: [],
    }
    const done: ReviewRun = {
      state: 'done',
      queuedAt: null,
      startedAt: null,
      doneAt: '2026-12-10T10:00:00.000Z',
      note: '',
    }
    let onPr: RepoInfoResponse = {
      ...info,
      review: done,
      github: { owner: 'acme', repo: 'widgets' },
    }
    let infoRequests = 0
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input)
      const { pathname } = new URL(url, 'http://localhost')

      async function json(value: unknown) {
        return Response.json(value)
      }

      if (pathname === '/api/info') {
        infoRequests++
        return json(onPr)
      }
      if (pathname === '/api/github/details') {
        return json(details)
      }
      if (pathname === '/api/github/pull-comments') {
        return json({
          pulled: 0,
          resolved: 0,
          skipped: 0,
          resolutionUnavailable: false,
          unmapped: 0,
        })
      }
      if (init?.method === 'POST' && pathname === '/api/github/create-review') {
        // As the server does: the session holds the posted review from now on.
        onPr = {
          ...onPr,
          postedReview: { url: reviewUrl, event: 'COMMENT', at: '2026-12-10T10:05:00.000Z' },
        }
        return json({
          submitted: 1,
          submittedThreadIds: [threads[0].id],
          commentIds: [],
          skipped: 0,
          failed: 0,
          errors: [],
          accepted: true,
          reviewUrl,
          commitSha: details.headSha,
        })
      }
      return stubbedFetch(input)
    })
    try {
      document.title = 'diffity'
      // Kept in the flow, so the post screen checks it.
      saveDecided('s1', ['finding:t1'])
      mountDiffPage('/diff?mode=flow&at=post')
      const post = await screen.findByRole('button', { name: 'Post 1 comment' }, { timeout: 4000 })
      await waitFor(() => expect(document.title).toBe('● Greet the reviewer · acme/widgets#7'), {
        timeout: 4000,
      })
      expect(screen.queryByTestId('posted-review')).toBeNull()
      const before = infoRequests

      fireEvent.click(post)

      const note = await screen.findByTestId('posted-review', undefined, { timeout: 4000 })
      expect(note.textContent).toContain('Comments posted on GitHub')
      expect(
        within(note).getByRole('link', { name: 'View the review on GitHub' }).getAttribute('href'),
      ).toBe(reviewUrl)
      expect(document.title).toBe('✓ Greet the reviewer · acme/widgets#7')
      await waitFor(() => expect(infoRequests).toBeGreaterThan(before))
    } finally {
      vi.stubGlobal('fetch', stubbedFetch)
      localStorage.clear()
    }
  })
})

describe('posting from the diff', () => {
  it('should ask GitHub again after a post, and show its own comment count and the earlier session’s decisions', async () => {
    let commentCount = 3
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
      const { pathname } = new URL(requestUrl(input), 'http://localhost')
      if (pathname === '/api/info') {
        return Promise.resolve(
          Response.json({
            ...info,
            github: { owner: 'acme', repo: 'widgets' },
            earlierSessions: ['older'],
          }),
        )
      }
      if (pathname === '/api/github/details') {
        return Promise.resolve(
          Response.json({
            prNumber: 7,
            prTitle: 'Greet the reviewer',
            prUrl: 'https://github.com/acme/widgets/pull/7',
            prCreatedAt: '2026-12-01T00:00:00Z',
            headSha: 'abc1234567',
            commentCount,
            prAuthor: 'octo-author',
            viewerDidAuthor: false,
            prBody: '',
            reviews: [],
          } satisfies GitHubDetails),
        )
      }
      if (init?.method === 'POST' && pathname === '/api/github/create-review') {
        // Someone else replied twice meanwhile, which only GitHub knows.
        commentCount = 6
        return Promise.resolve(
          Response.json({
            submitted: 1,
            submittedThreadIds: [threads[0].id],
            commentIds: [],
            skipped: 0,
            failed: 0,
            errors: [],
            accepted: true,
            reviewUrl: null,
            commitSha: 'abc1234567',
          }),
        )
      }
      return stubbedFetch(input)
    })
    try {
      saveDecided('older', ['finding:t1'])
      mountDiffPage()
      fireEvent.click(
        await screen.findByRole('button', { name: 'Post review…' }, { timeout: 4000 }),
      )
      expect(screen.getByText('3 comments on GitHub')).toBeTruthy()

      fireEvent.click(screen.getByRole('button', { name: 'Post 1 comment' }))
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
      fireEvent.click(screen.getByRole('button', { name: 'Post review…' }))
      expect(await screen.findByText('6 comments on GitHub')).toBeTruthy()
    } finally {
      vi.stubGlobal('fetch', stubbedFetch)
      localStorage.clear()
    }
  })
})

describe('the decisions in the flow and in the post dialog', () => {
  it('should be the same ones, also after another browser changed them', async () => {
    let decided: string[] = []
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
      const { pathname } = new URL(requestUrl(input), 'http://localhost')
      if (pathname === '/api/decisions') {
        if (init?.method === 'PATCH') {
          decided = [...decided, ...(JSON.parse(bodyText(init)) as { add: string[] }).add]
        }
        return Promise.resolve(Response.json({ decided }))
      }
      if (pathname === '/api/info') {
        return Promise.resolve(
          Response.json({
            ...info,
            github: { owner: 'acme', repo: 'widgets' },
            viewerId: 'reader',
          }),
        )
      }
      if (pathname === '/api/github/details') {
        return Promise.resolve(
          Response.json({
            prNumber: 7,
            prTitle: 'Greet the reviewer',
            prUrl: 'https://github.com/acme/widgets/pull/7',
            prCreatedAt: '2026-12-01T00:00:00Z',
            headSha: 'abc1234567',
            commentCount: 0,
            prAuthor: 'octo-author',
            viewerDidAuthor: false,
            prBody: '',
            reviews: [],
          } satisfies GitHubDetails),
        )
      }
      return stubbedFetch(input)
    })
    try {
      mountDiffPage('/diff?mode=flow&at=finding%3At1')
      fireEvent.click(
        await screen.findByRole('button', { name: /Keep for the PR/ }, { timeout: 4000 }),
      )
      await waitFor(() => expect(decided).toEqual(['finding:t1', 'kept:finding:t1']))
      expect(loadDecided('reader/s1')).toEqual(new Set(['finding:t1', 'kept:finding:t1']))
      expect(loadDecided('s1')).toEqual(new Set())

      fireEvent.click(screen.getByRole('button', { name: 'Diff' }))
      fireEvent.click(await screen.findByRole('button', { name: 'Post review…' }))
      const dialog = within(screen.getByRole('dialog'))
      expect(
        dialog.getByRole<HTMLInputElement>('checkbox', { name: /^Include src\/greeter\.ts/ })
          .checked,
      ).toBe(true)

      decided = []
      fireEvent.focus(globalThis as unknown as Window)
      expect(await dialog.findByText('not decided')).toBeTruthy()
    } finally {
      vi.stubGlobal('fetch', stubbedFetch)
      localStorage.clear()
    }
  })
})

describe('the toolbar comment navigation in the flow', () => {
  it('opens the diff at the comment it moves to', async () => {
    // jsdom has no scrolling, and the diff scrolls the thread into view once it is there.
    const scrollIntoView = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = () => {}
    try {
      mountDiffPage('/diff?mode=flow')
      await screen.findByTestId('review-flow', undefined, { timeout: 4000 })

      fireEvent.click(screen.getByTitle('Next comment'))

      await waitFor(
        () => {
          expect(screen.queryByTestId('review-flow')).toBeNull()
          expect(
            document
              .querySelector(`[data-thread-id="${threads[0].id}"]`)
              ?.classList.contains('flash-thread'),
          ).toBe(true)
        },
        { timeout: 4000 },
      )
    } finally {
      Element.prototype.scrollIntoView = scrollIntoView
    }
  })
})

describe('reading the diff', () => {
  it('should fold a file away from its header and open it again', async () => {
    mountDiffPage()
    await waitFor(() => expect(document.body.textContent).toContain('hello, reviewer'), {
      timeout: 4000,
    })

    fireEvent.click(fileHeader('src/greeter.ts').getByTitle('Collapse'))
    expect(document.body.textContent).not.toContain('hello, reviewer')

    fireEvent.click(fileHeader('src/greeter.ts').getByTitle('Expand'))
    expect(document.body.textContent).toContain('hello, reviewer')
  })

  it('should fold a file the reader marks viewed', async () => {
    mountDiffPage()
    await waitFor(() => expect(document.body.textContent).toContain('hello, reviewer'), {
      timeout: 4000,
    })

    const viewed = fileHeader('src/greeter.ts').getByRole<HTMLInputElement>('checkbox', {
      name: 'Viewed',
    })
    fireEvent.click(viewed)

    expect(viewed.checked).toBe(true)
    expect(document.body.textContent).not.toContain('hello, reviewer')
    localStorage.clear()
  })

  it('should fold and open every file with Shift+X and switch the layout with u and s', async () => {
    const user = userEvent.setup()
    mountDiffPage('/diff?mode=diff', 'split')
    await waitFor(() => expect(document.body.textContent).toContain('hello, reviewer'), {
      timeout: 4000,
    })

    await user.keyboard('u')
    expect(screen.getByRole('button', { name: 'Unified' }).getAttribute('aria-pressed')).toBe(
      'true',
    )
    await user.keyboard('s')
    expect(screen.getByRole('button', { name: 'Split' }).getAttribute('aria-pressed')).toBe('true')

    await user.keyboard('{Shift>}X{/Shift}')
    expect(document.body.textContent).not.toContain('hello, reviewer')
    await user.keyboard('{Shift>}X{/Shift}')
    expect(document.body.textContent).toContain('hello, reviewer')
  })

  it('should open the keyboard shortcuts with ? and close them with Escape', async () => {
    const user = userEvent.setup()
    const { showModal, close } = HTMLDialogElement.prototype
    HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
      this.open = true
    }
    HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
      this.open = false
    }
    try {
      mountDiffPage()
      await waitFor(() => expect(document.body.textContent).toContain('hello, reviewer'), {
        timeout: 4000,
      })

      await user.keyboard('?')
      expect(screen.getByRole('heading', { level: 3, name: 'Diff · Navigation' })).toBeTruthy()

      await user.keyboard('{Escape}')
      expect(screen.queryByRole('heading', { level: 3, name: 'Diff · Navigation' })).toBeNull()
    } finally {
      HTMLDialogElement.prototype.showModal = showModal
      HTMLDialogElement.prototype.close = close
    }
  })

  it('should move focus to the file filter with /', async () => {
    const user = userEvent.setup()
    mountDiffPage()
    await waitFor(() => expect(document.body.textContent).toContain('hello, reviewer'), {
      timeout: 4000,
    })

    await user.keyboard('/')

    expect(document.activeElement).toBe(screen.getByPlaceholderText('Filter files...'))
  })

  it('should say how many files and lines the hidden whitespace takes out', async () => {
    withDiff({ ...diff, suppressed: { files: 1, lines: 3 } })
    try {
      mountDiffPage()

      await waitFor(
        () =>
          expect(screen.getByTestId('whitespace-note').textContent).toBe(
            'Whitespace hidden: 1 file, 3 lines left out',
          ),
        { timeout: 4000 },
      )
      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Unstaged changes')
    } finally {
      vi.stubGlobal('fetch', stubbedFetch)
    }
  })

  it('should hold back a large diff until the reader loads it', async () => {
    const added = Array.from({ length: 210 }, (_, i) => `+export const line${i} = ${i};`).join('\n')
    withDiff({
      ...parseDiff(`${RAW_DIFF}diff --git a/src/big.ts b/src/big.ts
new file mode 100644
index 0000000..3333333
--- /dev/null
+++ b/src/big.ts
@@ -0,0 +1,210 @@
${added}
`),
      suppressed: null,
    })
    try {
      mountDiffPage()

      const notice = await screen.findByText('Large diff not rendered — 210 lines', undefined, {
        timeout: 4000,
      })
      expect(document.body.textContent).not.toContain('export const line209 = 209;')

      fireEvent.click(
        within(notice.parentElement ?? document.body).getByRole('button', { name: 'Load diff' }),
      )
      await waitFor(() =>
        expect(document.body.textContent).toContain('export const line209 = 209;'),
      )
    } finally {
      vi.stubGlobal('fetch', stubbedFetch)
    }
  })

  it('should say that a binary file is not shown', async () => {
    withDiff({
      ...parseDiff(`${RAW_DIFF}diff --git a/logo.png b/logo.png
index 1111111..2222222 100644
Binary files a/logo.png and b/logo.png differ
`),
      suppressed: null,
    })
    try {
      mountDiffPage()

      await screen.findByText('Binary file not shown', undefined, { timeout: 4000 })
      expect(fileHeader('logo.png').getByText('Binary')).toBeTruthy()
    } finally {
      vi.stubGlobal('fetch', stubbedFetch)
    }
  })

  it('should copy a file’s path from its header', async () => {
    const writeText = vi.fn<() => Promise<void>>(() => Promise.resolve())
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    mountDiffPage()
    await waitFor(() => expect(document.body.textContent).toContain('hello, reviewer'), {
      timeout: 4000,
    })

    fireEvent.click(fileHeader('src/greeter.ts').getByTitle('Copy file path'))

    expect(writeText).toHaveBeenCalledWith('src/greeter.ts')
  })

  it('should copy the open comments with their place from the toolbar', async () => {
    const writeText = vi.fn<(_text: string) => Promise<void>>((_text: string) => Promise.resolve())
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    mountDiffPage()
    await waitFor(
      () => expect(document.body.textContent).toContain('P2: greet the reviewer by name'),
      { timeout: 4000 },
    )

    fireEvent.click(screen.getByTitle('Copy unresolved comments to clipboard'))

    expect(writeText).toHaveBeenCalledTimes(1)
    const copied = writeText.mock.calls[0]?.[0] ?? ''
    expect(copied).toContain('src/greeter.ts')
    expect(copied).toContain('P2: greet the reviewer by name')
  })
})

describe('the file list', () => {
  it('should narrow the files to those whose path matches the filter', async () => {
    withDiff(twoFileDiff())
    try {
      mountDiffPage()
      const files = await screen.findByRole(
        'navigation',
        { name: 'Changed files' },
        { timeout: 4000 },
      )
      await waitFor(() => expect(files.textContent).toContain('notes.md'))

      fireEvent.change(screen.getByPlaceholderText('Filter files...'), {
        target: { value: 'greet' },
      })

      expect(files.textContent).toContain('greeter.ts')
      expect(files.textContent).not.toContain('notes.md')
    } finally {
      vi.stubGlobal('fetch', stubbedFetch)
    }
  })

  it('should list only the files with open comments when asked, and all of them again', async () => {
    withDiff(twoFileDiff())
    try {
      mountDiffPage()
      const files = await screen.findByRole(
        'navigation',
        { name: 'Changed files' },
        { timeout: 4000 },
      )
      await waitFor(() => expect(files.textContent).toContain('notes.md'))

      fireEvent.click(screen.getByTitle('Show only files with open comments'))
      expect(files.textContent).toContain('greeter.ts')
      expect(files.textContent).not.toContain('notes.md')

      fireEvent.click(screen.getByTitle('Show all files'))
      expect(files.textContent).toContain('notes.md')
    } finally {
      vi.stubGlobal('fetch', stubbedFetch)
    }
  })

  it('should close every folder from Collapse folders, open them from Expand folders, and hide itself from Hide sidebar', async () => {
    mountDiffPage()
    const files = await screen.findByRole(
      'navigation',
      { name: 'Changed files' },
      { timeout: 4000 },
    )
    await waitFor(() => expect(files.textContent).toContain('greeter.ts'))

    fireEvent.click(screen.getByTitle('Collapse folders'))
    expect(files.textContent).toContain('src')
    expect(files.textContent).not.toContain('greeter.ts')
    fireEvent.click(screen.getByTitle('Expand folders'))
    expect(files.textContent).toContain('greeter.ts')

    fireEvent.click(screen.getByTitle('Hide sidebar'))
    expect(screen.queryByRole('navigation', { name: 'Changed files' })).toBeNull()
    expect(screen.getByTitle('Show sidebar')).toBeTruthy()
  })
})

describe('the options menu on the page', () => {
  it('should switch to dark mode and back', async () => {
    try {
      mountDiffPage()
      await waitFor(() => expect(document.body.textContent).toContain('hello, reviewer'), {
        timeout: 4000,
      })
      expect(document.documentElement.dataset['theme']).toBe('light')

      fireEvent.click(screen.getByTitle('More options'))
      fireEvent.click(screen.getByRole('button', { name: 'Dark mode' }))
      expect(document.documentElement.dataset['theme']).toBe('dark')

      fireEvent.click(screen.getByTitle('More options'))
      fireEvent.click(screen.getByRole('button', { name: 'Light mode' }))
      expect(document.documentElement.dataset['theme']).toBe('light')
    } finally {
      localStorage.clear()
    }
  })

  it('should turn line wrapping off and on', async () => {
    try {
      mountDiffPage()
      await waitFor(() => expect(document.body.textContent).toContain('hello, reviewer'), {
        timeout: 4000,
      })
      expect(document.documentElement.dataset['wrapLines']).toBe('true')

      fireEvent.click(screen.getByTitle('More options'))
      fireEvent.click(screen.getByRole('checkbox', { name: /^Wrap lines/ }))
      expect(document.documentElement.dataset['wrapLines']).toBe('false')

      fireEvent.click(screen.getByTitle('More options'))
      fireEvent.click(screen.getByRole('checkbox', { name: /^Wrap lines/ }))
      expect(document.documentElement.dataset['wrapLines']).toBe('true')
    } finally {
      localStorage.clear()
    }
  })
})

describe('the file headers', () => {
  it('should be headings named by the path, with the filter and its clear button named too', async () => {
    const user = userEvent.setup()
    mountDiffPage()
    await waitFor(() => expect(document.body.textContent).toContain('hello, reviewer'), {
      timeout: 4000,
    })

    expect(screen.getByRole('heading', { level: 2, name: 'src/greeter.ts' })).toBeTruthy()
    await user.type(screen.getByRole('textbox', { name: 'Filter files' }), 'greet')
    expect(screen.getByRole('button', { name: 'Clear filter' })).toBeTruthy()
  })
})

describe('folding every file', () => {
  it('should fold all files from the options menu, and open them again from the same item', async () => {
    mountDiffPage()
    await waitFor(() => expect(document.body.textContent).toContain('hello, reviewer'), {
      timeout: 4000,
    })

    fireEvent.click(screen.getByTitle('More options'))
    fireEvent.click(screen.getByRole('button', { name: /^Fold all files/ }))
    await waitFor(() => expect(document.body.textContent).not.toContain('hello, reviewer'))

    fireEvent.click(screen.getByTitle('More options'))
    fireEvent.click(screen.getByRole('button', { name: /^Open all files/ }))
    await waitFor(() => expect(document.body.textContent).toContain('hello, reviewer'))
  })
})

describe('the file keys on a diff with no files', () => {
  it('should do nothing, rather than fail, when j, k, x or r is pressed', async () => {
    const user = userEvent.setup()
    withDiff({ ...parseDiff(''), suppressed: null })
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      mountDiffPage()
      await waitFor(() => expect(screen.getByText(/No changes/i)).toBeTruthy(), { timeout: 4000 })
      await user.keyboard('jkxr')
      expect(errors).not.toHaveBeenCalled()
    } finally {
      errors.mockRestore()
      vi.stubGlobal('fetch', stubbedFetch)
    }
  })
})

describe('hidden lines around a hunk', () => {
  it('should load the file and show the lines above the hunk when they are expanded', async () => {
    const deepDiff: DiffResponse = {
      ...parseDiff(`diff --git a/src/deep.ts b/src/deep.ts
index 1111111..2222222 100644
--- a/src/deep.ts
+++ b/src/deep.ts
@@ -10,3 +10,3 @@
 const before = 1;
-const value = 'old';
+const value = 'new';
 const after = 2;
`),
      suppressed: null,
    }
    const fileLines = Array.from({ length: 30 }, (_, index) => `// hidden line ${index + 1}`)
    vi.stubGlobal('fetch', (input: RequestInfo | URL) => {
      const url = requestUrl(input)
      const { pathname } = new URL(url, 'http://localhost')
      if (pathname === '/api/diff') {
        return Promise.resolve(Response.json(deepDiff, { status: 200 }))
      }
      if (pathname === '/api/threads') {
        return Promise.resolve(new Response('[]', { status: 200 }))
      }
      if (pathname === `/api/file/${encodeURIComponent('src/deep.ts')}`) {
        return Promise.resolve(Response.json({ content: fileLines }, { status: 200 }))
      }
      return stubbedFetch(input)
    })
    try {
      mountDiffPage()
      await waitFor(() => expect(document.body.textContent).toContain("const value = 'new';"), {
        timeout: 4000,
      })
      expect(document.body.textContent).not.toContain('// hidden line 9')

      fireEvent.click(screen.getByTitle(/^Expand \d+ lines$/))

      await waitFor(() => expect(document.body.textContent).toContain('// hidden line 9'), {
        timeout: 4000,
      })
    } finally {
      vi.stubGlobal('fetch', stubbedFetch)
    }
  })
})

describe('a comment in the diff', () => {
  it.each(['unified', 'split'] as const)(
    'should save an edit to the comment in the %s view',
    async view => {
      const requests = recordRequests()
      try {
        mountDiffPage('/diff?mode=diff', view)
        await waitFor(
          () => expect(document.body.textContent).toContain('P2: greet the reviewer by name'),
          { timeout: 4000 },
        )

        fireEvent.click(screen.getByTitle('Edit comment'))
        fireEvent.change(screen.getByDisplayValue('P2: greet the reviewer by name'), {
          target: { value: 'P2: greet them by name' },
        })
        fireEvent.click(screen.getByRole('button', { name: 'Save' }))

        await waitFor(() =>
          expect(requests).toContainEqual({
            method: 'PATCH',
            path: '/api/comments/c1',
            body: JSON.stringify({ body: 'P2: greet them by name' }),
          }),
        )
      } finally {
        vi.stubGlobal('fetch', stubbedFetch)
      }
    },
  )

  it('should delete the comment, and the whole thread from its waste basket', async () => {
    const requests = recordRequests()
    try {
      mountDiffPage()
      await waitFor(
        () => expect(document.body.textContent).toContain('P2: greet the reviewer by name'),
        { timeout: 4000 },
      )

      fireEvent.click(screen.getByTitle('Delete comment'))
      await waitFor(() =>
        expect(requests).toContainEqual({ method: 'DELETE', path: '/api/comments/c1', body: '' }),
      )

      fireEvent.click(screen.getByTitle('Delete thread'))
      await waitFor(() =>
        expect(requests).toContainEqual({
          method: 'DELETE',
          path: `/api/threads/${threads[0].id}`,
          body: '',
        }),
      )
    } finally {
      vi.stubGlobal('fetch', stubbedFetch)
    }
  })
})

/** The header row of one file's block in the diff. */
function fileHeader(path: string) {
  const block = document.getElementById(`file-${encodeURIComponent(path)}`)
  const header = block?.querySelector<HTMLElement>('[data-file-header]')
  if (!header) {
    throw new Error(`no file block for ${path}`)
  }
  return within(header)
}

/** Answers /api/diff with this diff and every other path as the shared stub does. */
function withDiff(answer: DiffResponse): void {
  vi.stubGlobal('fetch', (input: RequestInfo | URL) => {
    const url = requestUrl(input)
    if (new URL(url, 'http://localhost').pathname === '/api/diff') {
      return Promise.resolve(Response.json(answer))
    }
    return stubbedFetch(input)
  })
}

/** The commented file and one without comments. */
function twoFileDiff(): DiffResponse {
  return {
    ...parseDiff(`${RAW_DIFF}diff --git a/docs/notes.md b/docs/notes.md
index 4444444..5555555 100644
--- a/docs/notes.md
+++ b/docs/notes.md
@@ -1 +1 @@
-old note
+new note
`),
    suppressed: null,
  }
}

/** Answers every write with 200 and keeps what was written; reads go to the shared stub. */
function recordRequests(): { method: string; path: string; body: string }[] {
  const requests: { method: string; path: string; body: string }[] = []
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    if (method === 'GET') {
      return stubbedFetch(input)
    }
    const url = requestUrl(input)
    requests.push({
      method,
      path: new URL(url, 'http://localhost').pathname,
      body: typeof init?.body === 'string' ? init.body : '',
    })
    return Promise.resolve(Response.json({}))
  })
  return requests
}
