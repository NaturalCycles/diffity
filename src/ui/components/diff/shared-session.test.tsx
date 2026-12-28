import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, cleanup, screen, waitFor, fireEvent, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { Toaster } from 'sonner'
import { describe, it, expect, afterAll, afterEach, beforeEach, vi } from 'vitest'
import type {
  CommentThread,
  CopySessionResponse,
  DiffResponse,
  GitHubDetails,
  RepoInfoResponse,
  ReviewRun,
} from '../../../shared/api/index.js'
import { parseDiff } from '../../../shared/parser/index.js'
import { forgetAutoPulls } from '../../hooks/use-auto-pull.js'
import { READ_ONLY_TITLE } from '../../lib/read-only.js'
import { navigation } from '../../lib/session-head.js'
import { makeThread, makeComment, requestUrl } from '../../test/wire.js'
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

const done: ReviewRun = {
  state: 'done',
  queuedAt: null,
  startedAt: '2026-12-10T09:00:00.000Z',
  doneAt: '2026-12-10T10:00:00.000Z',
  note: '',
}

const ownerInfo: RepoInfoResponse = {
  name: 'acme/widgets',
  branch: 'feature',
  root: 'github.com/acme/widgets',
  description: '#7 Greet the reviewer',
  sessionId: 's1',
  review: done,
  github: { owner: 'acme', repo: 'widgets' },
  severities: ['P1', 'P2', 'P3'],
  access: 'owner',
}

const guestInfo: RepoInfoResponse = {
  ...ownerInfo,
  access: 'guest',
  sharedBy: 'Alice',
  earlierSessions: [],
  movedOn: { headSha: 'f'.repeat(40), sessionId: null },
}

const details: GitHubDetails = {
  prNumber: 7,
  prTitle: 'Greet the reviewer',
  prUrl: 'https://github.com/acme/widgets/pull/7',
  prCreatedAt: '2026-12-01T00:00:00Z',
  headSha: 'abc1234567',
  commentCount: 2,
  prAuthor: 'octo-author',
  viewerDidAuthor: false,
  prBody: '',
  reviews: [],
}

const diff: DiffResponse = { ...parseDiff(RAW_DIFF), suppressed: null }

const threads: CommentThread[] = [
  makeThread({
    id: 'finding',
    sessionId: 's1',
    filePath: 'src/greeter.ts',
    startLine: 2,
    endLine: 2,
    comments: [
      makeComment({ id: 'c1', body: 'P2: Greet the reviewer by name.' }),
      makeComment({
        id: 'c2',
        body: 'Why not by name?',
        author: { name: 'Alice', type: 'user' },
        kind: 'aside',
      }),
    ],
  }),
]

/** Longer than the page waits between two looks at the screen. */
const SCREEN_CHECK_MS = 1200

interface Request {
  method: string
  path: string
}

let requests: Request[]
let info: RepoInfoResponse
let copyAnswer: CopySessionResponse
let servedThreads: CommentThread[]
let queryClient: QueryClient

async function stubbedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = requestUrl(input)
  const { pathname } = new URL(url, 'http://localhost')
  const method = (init?.method ?? 'GET').toUpperCase()
  requests.push({ method, path: pathname })
  const answers: Record<string, unknown> = {
    '/api/info': info,
    '/api/diff': diff,
    '/api/threads': servedThreads,
    '/api/tours': [],
    '/api/github/details': details,
    '/api/live/status': {
      listening: false,
      lastPollAt: null,
      working: 0,
      calledAt: null,
      callFailedAt: null,
      routine: false,
    },
    '/api/github/pull-comments': {
      pulled: 0,
      resolved: 0,
      skipped: 0,
      resolutionUnavailable: false,
      unmapped: 0,
    },
    '/api/copy': copyAnswer,
  }
  if (!(pathname in answers)) {
    return Response.json({ error: `unstubbed: ${pathname}` }, { status: 404 })
  }
  return Response.json(answers[pathname])
}

class InertResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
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
  document.elementFromPoint = () => document.querySelector('[data-comment-id="answer"]')
  requests = []
  info = guestInfo
  servedThreads = threads
  copyAnswer = { sessionId: 's2', url: 'http://localhost/s/s2/', copied: true }
  forgetAutoPulls()
  vi.stubGlobal('fetch', stubbedFetch)
})

afterEach(() => {
  cleanup()
  queryClient?.clear()
})

afterAll(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function mountPage(url: string) {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const router = createMemoryRouter(
    [{ path: '/diff', loader: () => ({ theme: 'light', view: 'unified' }), Component: DiffPage }],
    { initialEntries: [url] },
  )
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
      <Toaster />
    </QueryClientProvider>,
  )
}

function expectLocked(element: HTMLElement) {
  expect((element as HTMLButtonElement).disabled).toBe(true)
  expect(element.getAttribute('title')).toBe(READ_ONLY_TITLE)
}

/** Lets the page's effects and polls that start on load run, so a write they make would be recorded. */
async function settle() {
  await waitFor(
    () => expect(requests.some(request => request.path === '/api/github/details')).toBe(true),
    { timeout: 4000 },
  )
  await new Promise(resolve => setTimeout(resolve, 50))
}

function writes(): Request[] {
  return requests.filter(request => request.method !== 'GET')
}

describe('a session shared with a guest', () => {
  it('shows the banner and the finding with its actions greyed out, and sends nothing', async () => {
    const user = userEvent.setup({ delay: null })
    mountPage('/diff?mode=flow')

    const banner = await screen.findByTestId('shared-banner', undefined, { timeout: 4000 })
    expect(banner.textContent).toContain('Shared by Alice · read-only')
    expect(banner.textContent).toContain(
      'Copy it to decide on the findings, ask your own agent and post a review.',
    )
    expect(within(banner).getByRole('button', { name: 'Copy session' })).toBeTruthy()
    expectLocked(
      within(screen.getByTestId('moved-on-banner')).getByRole('button', { name: 'Update' }),
    )

    await screen.findByTestId('review-flow')
    await user.keyboard('j')
    expect(await screen.findByText('Finding 1 of 1')).toBeTruthy()
    expectLocked(screen.getByRole('button', { name: /Keep for the PR/ }))
    expectLocked(screen.getByRole('button', { name: /Not a problem/ }))
    expectLocked(screen.getByRole('button', { name: /Ask the agent/ }))
    expect(screen.getByRole<HTMLButtonElement>('button', { name: /Decide later/ }).disabled).toBe(
      false,
    )
    expect(screen.getByRole<HTMLTextAreaElement>('textbox').readOnly).toBe(true)
    // The agent discussion shows, with its edit and delete greyed out.
    expect(screen.getByText('Why not by name?')).toBeTruthy()
    const lockedIcon = screen
      .getAllByTitle(READ_ONLY_TITLE)
      .find(element => element.querySelector('svg'))
    if (!lockedIcon) {
      throw new Error('No read-only control with an icon')
    }
    expectLocked(lockedIcon)

    await user.keyboard('k')
    await user.keyboard('x')
    await user.keyboard('q')
    expect(screen.getByText('Finding 1 of 1')).toBeTruthy()
    expect(screen.queryByPlaceholderText('What do you want to know?')).toBeNull()

    await settle()
    expect(writes()).toEqual([])
  })

  it('opens a shared link on the finding it names, with its discussion', async () => {
    mountPage('/diff?mode=flow&at=finding%3Afinding')

    expect(await screen.findByText('Finding 1 of 1', undefined, { timeout: 4000 })).toBeTruthy()
    expect(screen.getByText('Why not by name?')).toBeTruthy()
    await settle()
    expect(screen.getByText('Finding 1 of 1')).toBeTruthy()
    expect(writes()).toEqual([])
  })

  it('greys out the post button on the post screen', async () => {
    mountPage('/diff?mode=flow&at=post')

    const post = await screen.findByRole('button', { name: 'Post 1 comment' }, { timeout: 4000 })
    expectLocked(post)
    expect(
      within(screen.getByRole('list', { name: 'Findings' })).getByText(
        'P2: Greet the reviewer by name.',
      ),
    ).toBeTruthy()
    expectLocked(screen.getByRole('checkbox', { name: /^Include / }))
    await settle()
    expect(writes()).toEqual([])
  })

  it('greys out new comments, replies and resolving in the diff', async () => {
    mountPage('/diff?mode=diff')

    await waitFor(
      () => expect(document.body.textContent).toContain('P2: Greet the reviewer by name.'),
      { timeout: 4000 },
    )
    expectLocked(screen.getByRole('button', { name: 'Add comment' }))
    for (const button of screen
      .getAllByTitle(READ_ONLY_TITLE)
      .filter(element => element.textContent === '' && element.tagName === 'BUTTON')) {
      expect((button as HTMLButtonElement).disabled).toBe(true)
    }
    const thread = document.querySelector<HTMLElement>('[data-thread-id="finding"]')
    if (!thread) {
      throw new Error('No thread "finding"')
    }
    expectLocked(within(thread).getByRole('button', { name: 'Reply' }))
    expectLocked(within(thread).getByRole('button', { name: 'Resolve' }))

    // Pressing a line number selects nothing for a comment.
    const lineNumber = [...document.querySelectorAll('td')].find(
      cell => cell.textContent === '2' && cell.querySelector('button'),
    )
    expect(lineNumber).toBeTruthy()
    expectLocked(lineNumber?.querySelector('button') as HTMLElement)
    fireEvent.mouseDown(lineNumber as HTMLElement)
    fireEvent.mouseUp(lineNumber as HTMLElement)
    expect(screen.queryByPlaceholderText('Leave a comment')).toBeNull()

    await settle()
    expect(writes()).toEqual([])
  })

  describe('with an answer the owner has not seen', () => {
    const [asked] = threads
    const answered: CommentThread = {
      ...asked,
      comments: [
        ...asked.comments,
        makeComment({ id: 'answer', kind: 'aside', body: 'The name is not known here.' }),
      ],
    }

    // The mocked layout puts the answer on top wherever the page looks.
    it.each([{ mode: 'flow&at=finding%3Afinding' }, { mode: 'diff' }])(
      'should not mark it seen for a guest who has it on the screen in $mode, nor say that it is unread',
      async ({ mode }) => {
        servedThreads = [answered]
        mountPage(`/diff?mode=${mode}`)
        await screen.findByText('The name is not known here.', undefined, { timeout: 4000 })
        await settle()
        await new Promise(resolve => setTimeout(resolve, SCREEN_CHECK_MS))
        expect(writes()).toEqual([])
        expect(screen.queryByText(/^The agent answered your question/)).toBeNull()
      },
    )

    it.each([{ mode: 'flow&at=finding%3Afinding' }, { mode: 'diff' }])(
      'should mark it seen for the owner who has it on the screen in $mode',
      async ({ mode }) => {
        info = { ...guestInfo, access: 'owner', sharedBy: undefined, movedOn: undefined }
        servedThreads = [{ ...answered, seenCommentId: null }]
        mountPage(`/diff?mode=${mode}`)
        await screen.findByText('The name is not known here.', undefined, { timeout: 4000 })
        await waitFor(
          () =>
            expect(writes()).toContainEqual({ method: 'PATCH', path: '/api/threads/finding/seen' }),
          { timeout: 2 * SCREEN_CHECK_MS },
        )
      },
    )

    it('should not mark it seen for the owner who is on the brief', async () => {
      info = { ...guestInfo, access: 'owner', sharedBy: undefined, movedOn: undefined }
      servedThreads = [{ ...answered, seenCommentId: null }]
      mountPage('/diff?mode=flow')
      await screen.findByRole('button', { name: '1 answer from the agent →' }, { timeout: 4000 })
      await new Promise(resolve => setTimeout(resolve, SCREEN_CHECK_MS))
      expect(writes().filter(request => request.path.endsWith('/seen'))).toEqual([])
    })
  })

  it('copies the session and opens the copy', async () => {
    const assign = vi.spyOn(navigation, 'assign').mockImplementation(() => {})
    try {
      mountPage('/diff?mode=flow')
      fireEvent.click(
        await screen.findByRole('button', { name: 'Copy session' }, { timeout: 4000 }),
      )

      await waitFor(() => expect(assign).toHaveBeenCalledWith('http://localhost/s/s2/'))
      expect(writes()).toEqual([{ method: 'POST', path: '/api/copy' }])
    } finally {
      assign.mockRestore()
    }
  })

  it('says so when the guest already has a session of the change, then opens it', async () => {
    copyAnswer = { sessionId: 's3', url: 'http://localhost/s/s3/', copied: false }
    const assign = vi.spyOn(navigation, 'assign').mockImplementation(() => {})
    try {
      mountPage('/diff?mode=flow')
      fireEvent.click(
        await screen.findByRole('button', { name: 'Copy session' }, { timeout: 4000 }),
      )

      expect(
        await screen.findByText('You already have a session of this change; opening it.'),
      ).toBeTruthy()
      await waitFor(() => expect(assign).toHaveBeenCalledWith('http://localhost/s/s3/'), {
        timeout: 3000,
      })
    } finally {
      assign.mockRestore()
    }
  })

  it('has no share link in the menu', async () => {
    mountPage('/diff?mode=flow')
    await screen.findByTestId('shared-banner', undefined, { timeout: 4000 })
    fireEvent.click(screen.getByTitle('More options'))
    expect(screen.queryByRole('button', { name: 'Copy link to share' })).toBeNull()
  })
})

describe('the owner’s own session', () => {
  it('offers a link to share the step shown, and shows no banner', async () => {
    info = ownerInfo
    const writeText = vi.fn<() => Promise<void>>(() => Promise.resolve())
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const before = globalThis.location.href
    globalThis.history.replaceState(null, '', '/s/s1/diff?mode=flow&at=finding%3Afinding')
    try {
      mountPage('/diff?mode=flow&at=finding%3Afinding')
      await screen.findByTestId('review-flow', undefined, { timeout: 4000 })
      expect(screen.queryByTestId('shared-banner')).toBeNull()
      // The owner's page brings the pull request's threads in, which a guest's page never does.
      await waitFor(
        () =>
          expect(writes()).toContainEqual({ method: 'POST', path: '/api/github/pull-comments' }),
        { timeout: 4000 },
      )

      fireEvent.click(screen.getByTitle('More options'))
      fireEvent.click(screen.getByRole('button', { name: 'Copy link to share' }))

      await waitFor(() =>
        expect(writeText).toHaveBeenCalledWith(
          `${globalThis.location.origin}/s/s1/diff?mode=flow&at=finding%3Afinding`,
        ),
      )
      expect(
        await screen.findByText(
          'Link to this step copied. Anyone signed in who can read acme/widgets can open it read-only.',
        ),
      ).toBeTruthy()
    } finally {
      globalThis.history.replaceState(null, '', before)
    }
  })

  it('keeps the post screen in the link, without calling it a step', async () => {
    info = ownerInfo
    const writeText = vi.fn<() => Promise<void>>(() => Promise.resolve())
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const before = globalThis.location.href
    globalThis.history.replaceState(null, '', '/s/s1/diff?mode=flow&at=post')
    try {
      mountPage('/diff?mode=flow&at=post')
      await screen.findByTestId('review-flow', undefined, { timeout: 4000 })

      fireEvent.click(screen.getByTitle('More options'))
      fireEvent.click(screen.getByRole('button', { name: 'Copy link to share' }))

      await waitFor(() =>
        expect(writeText).toHaveBeenCalledWith(
          `${globalThis.location.origin}/s/s1/diff?mode=flow&at=post`,
        ),
      )
      expect(
        await screen.findByText(
          'Link copied. Anyone signed in who can read acme/widgets can open it read-only.',
        ),
      ).toBeTruthy()
    } finally {
      globalThis.history.replaceState(null, '', before)
    }
  })
})
