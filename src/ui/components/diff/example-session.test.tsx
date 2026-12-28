import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { Toaster } from 'sonner'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  CommentThread,
  DiffResponse,
  GitHubDetails,
  RepoInfoResponse,
  Tour,
  TourStep,
} from '../../../shared/api/index.js'
import { parseDiff } from '../../../shared/parser/index.js'
import { forgetAutoPulls } from '../../hooks/use-auto-pull.js'
import type * as BaseModule from '../../lib/base.js'
import { EXAMPLE_ASK_TITLE, EXAMPLE_POST_NOTE } from '../../lib/example.js'
import { navigation } from '../../lib/session-head.js'
import { makeComment, makeThread, requestUrl } from '../../test/wire.js'
import { DiffPage } from './diff-page.js'

const served = vi.hoisted(() => ({ base: '' }))

vi.mock('../../hooks/use-highlighter.js', () => ({
  useHighlighter: () => ({ highlight: () => null, ready: false }),
}))

vi.mock('../../lib/base.js', async importOriginal => ({
  ...(await importOriginal<typeof BaseModule>()),
  appBase: () => served.base,
}))

const RAW_DIFF = `diff --git a/src/shipping.ts b/src/shipping.ts
index 1111111..2222222 100644
--- a/src/shipping.ts
+++ b/src/shipping.ts
@@ -1,3 +1,3 @@
 export function price() {
-  return 490;
+  return isFree ? 0 : 490;
 }
`

const exampleInfo: RepoInfoResponse = {
  name: 'example.diffity/shop',
  branch: 'free-shipping',
  root: 'github.com/example.diffity/shop',
  description: '#42 Free shipping',
  sessionId: 's1',
  review: {
    state: 'done',
    queuedAt: null,
    startedAt: '2026-12-10T09:00:00.000Z',
    doneAt: '2026-12-10T10:00:00.000Z',
    note: '',
  },
  github: { owner: 'example.diffity', repo: 'shop' },
  example: true,
  severities: ['P1', 'P2', 'P3'],
  access: 'owner',
}

const details: GitHubDetails = {
  prNumber: 42,
  prTitle: 'Free shipping',
  prUrl: '',
  prCreatedAt: '2026-12-01T00:00:00Z',
  headSha: 'abc1234567',
  commentCount: 1,
  prAuthor: 'alex.example',
  viewerDidAuthor: false,
  prBody: 'Shipping is free over a set order value.',
  reviews: [],
}

const threads: CommentThread[] = [
  makeThread({
    id: 'finding',
    sessionId: 's1',
    filePath: 'src/shipping.ts',
    startLine: 2,
    endLine: 2,
    comments: [makeComment({ id: 'c1', body: 'P1: Shipping is free too early.' })],
  }),
  makeThread({
    id: 'on-pr',
    sessionId: 's1',
    filePath: 'src/shipping.ts',
    startLine: 3,
    endLine: 3,
    githubCommentId: 1,
    comments: [
      makeComment({
        id: 'c2',
        body: 'Can this be a constant?',
        author: { name: 'robin.example', type: 'user' },
      }),
    ],
  }),
]

const step: TourStep = {
  id: 'd1',
  tourId: 'w1',
  sortOrder: 0,
  filePath: 'src/shipping.ts',
  startLine: 2,
  endLine: 2,
  body: 'Express shipping is never free.',
  annotation: 'Only standard shipping is free',
  kind: 'decision',
  createdAt: '',
}

const tours: Tour[] = [
  {
    id: 'w1',
    sessionId: 's1',
    topic: 'Walkthrough',
    body: '',
    status: 'ready',
    createdAt: '',
    steps: [step],
  },
]

const LOAD = { timeout: 4000 }

let info: RepoInfoResponse
let review: { threads: CommentThread[]; tours: Tour[] }
let writes: string[]
let answerExample: () => Response
let queryClient: QueryClient

async function stubbedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const { pathname } = new URL(requestUrl(input), 'http://localhost')
  const method = (init?.method ?? 'GET').toUpperCase()
  if (method !== 'GET') {
    writes.push(`${method} ${pathname}`)
  }
  if (pathname === '/example') {
    return answerExample()
  }
  const answers: Record<string, unknown> = {
    '/api/info': info,
    '/api/diff': { ...parseDiff(RAW_DIFF), suppressed: null } satisfies DiffResponse,
    '/api/threads': review.threads,
    '/api/tours': review.tours,
    '/api/decisions': {},
    '/api/github/details': details,
    '/api/live/status': {
      listening: false,
      lastPollAt: null,
      working: 0,
      calledAt: null,
      callFailedAt: null,
      routine: false,
    },
  }
  return pathname in answers
    ? Response.json(answers[pathname])
    : Response.json({ error: `unstubbed: ${pathname}` }, { status: 404 })
}

class InertResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

// jsdom has no scrolling of its own.
const scrollIntoView = Element.prototype.scrollIntoView

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', InertResizeObserver)
  Element.prototype.scrollIntoView = () => {}
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(800)
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1200)
  info = exampleInfo
  review = { threads, tours }
  writes = []
  answerExample = () => new Response(null, { status: 500 })
  served.base = '/s/s1'
  forgetAutoPulls()
  localStorage.clear()
  vi.stubGlobal('fetch', stubbedFetch)
})

afterEach(() => {
  cleanup()
  queryClient?.clear()
  vi.restoreAllMocks()
  Element.prototype.scrollIntoView = scrollIntoView
})

afterAll(() => {
  vi.unstubAllGlobals()
})

describe('the example', () => {
  it('should be marked on the brief and in the toolbar, with no link to GitHub', async () => {
    await mountFlow('')
    const heading = screen.getByRole('heading', { level: 1, name: 'Free shipping' })
    expect(within(heading.parentElement ?? heading).getByText('Example')).toBeTruthy()
    const repoName = screen.getByText('example.diffity/shop')
    expect(within(repoName.parentElement ?? repoName).getByText('Example')).toBeTruthy()

    expect(screen.getByText('by alex.example')).toBeTruthy()
    expect(screen.queryByTitle(/on GitHub/)).toBeNull()

    const pullRequest = await screen.findByRole('region', { name: 'Pull request' })
    expect(await within(pullRequest).findByText('alex.example writes:')).toBeTruthy()
    expect(within(pullRequest).queryByRole('link')).toBeNull()
  })

  it.each([
    { name: 'the brief', at: '', shows: 'Look at these first' },
    { name: 'a decision', at: 'step:d1', shows: 'Only standard shipping is free' },
    { name: 'a finding', at: 'finding:finding', shows: 'Shipping is free too early.' },
    { name: 'the comments on the pull request', at: 'on-pr', shows: 'Can this be a constant?' },
    { name: 'the Post screen', at: 'post', shows: 'No new comments for the PR' },
  ])('should show $name and send nothing', async ({ at, shows }) => {
    await mountFlow(at)
    expect((await screen.findAllByText(shows)).length).toBeGreaterThan(0)
    // A real session of the owner brings the comments in from GitHub by now.
    await new Promise(resolve => setTimeout(resolve, 100))
    expect(writes).toEqual([])
  })

  it.each([
    { name: 'a decision', at: 'step:d1' },
    { name: 'a finding', at: 'finding:finding' },
    { name: 'a comment on the pull request', at: 'on-pr' },
  ])('should say why the agent cannot be asked on $name', async ({ at }) => {
    await mountFlow(at)
    const ask = await screen.findByRole<HTMLButtonElement>('button', { name: /^Ask the agent/ })
    expect(ask.disabled).toBe(true)
    expect(ask.title).toBe(EXAMPLE_ASK_TITLE)
  })

  it('should answer the q key on a finding with the reason, and keep the question to the author', async () => {
    const user = userEvent.setup({ delay: null })
    await mountFlow('finding:finding')
    await user.keyboard('q')
    expect(await screen.findByText(EXAMPLE_ASK_TITLE)).toBeTruthy()
    expect(screen.queryByPlaceholderText('What do you want to know?')).toBeNull()

    cleanup()
    await mountFlow('step:d1')
    await user.keyboard('q')
    expect(await screen.findByText(/^Question the author on/)).toBeTruthy()
  })

  it('should show the Post screen with its buttons disabled, and the way to a real review', async () => {
    await mountFlow('post')
    const post = await screen.findByRole<HTMLButtonElement>('button', { name: /^Post / })
    expect(post.disabled).toBe(true)
    fireEvent.click(screen.getByRole('checkbox', { name: /^Include / }))
    expect(
      (await screen.findByRole<HTMLButtonElement>('button', { name: 'Post 1 comment' })).disabled,
    ).toBe(true)
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Continue on GitHub' }).disabled,
    ).toBe(true)
    expectPostNote()
    expect(screen.queryByText(/link to this review/i)).toBeNull()
  })

  it('should lead to the setup guide, and show it again to a reader who has hidden it', async () => {
    const assign = vi.spyOn(navigation, 'assign').mockImplementation(() => {
      writes.push('left the page')
    })
    await mountFlow('post')
    fireEvent.click(await screen.findByRole('button', { name: 'Set up diffity →' }))
    await waitFor(() => expect(assign).toHaveBeenCalledWith('/#getting-started'))
    expect(writes).toEqual(['POST /getting-started/show', 'left the page'])
  })

  it('should disable posting from the diff as well, and offer nothing that leads to GitHub', async () => {
    mountPage('/diff?mode=diff')
    fireEvent.click(await screen.findByRole('button', { name: 'Post review…' }, LOAD))
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Include src/shipping.ts:2' }))
    expect(
      (await screen.findByRole<HTMLButtonElement>('button', { name: 'Post 1 comment' })).disabled,
    ).toBe(true)
    expectPostNote()
    expect(screen.queryByText(/Pull from PR/)).toBeNull()
    expect(screen.queryByText(/Open on GitHub/)).toBeNull()
  })

  it('should offer no question to the agent with a comment, and no link to share', async () => {
    mountPage('/diff?mode=diff')
    fireEvent.click((await screen.findAllByRole('button', { name: 'Reply' }, LOAD))[0])
    expect(await screen.findByPlaceholderText(/reply/i)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Ask the agent' })).toBeNull()
    fireEvent.click(screen.getByTitle('More options'))
    expect(screen.getByRole('link', { name: 'Sessions' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Copy link to share' })).toBeNull()
  })
})

describe('a session that no agent has reviewed', () => {
  const LINK = { name: 'See an example of a finished review' }

  beforeEach(() => {
    info = {
      ...exampleInfo,
      name: 'acme/widgets',
      github: { owner: 'acme', repo: 'widgets' },
      example: undefined,
      review: { state: 'none', queuedAt: null, startedAt: null, doneAt: null, note: '' },
    }
    review = { threads: [], tours: [] }
  })

  it('should open the example in a tab of its own', async () => {
    const tab = { opener: {}, location: { href: 'about:blank' }, close: vi.fn<() => void>() }
    vi.spyOn(globalThis, 'open').mockReturnValue(tab as unknown as Window)
    answerExample = () => redirected('http://localhost/s/s2/')
    await mountFlow('')
    fireEvent.click(await screen.findByRole('button', LINK))
    await waitFor(() => expect(tab.location.href).toBe('http://localhost/s/s2/'))
    expect(tab.opener).toBeNull()
    expect(writes).toContain('POST /example')
  })

  it('should open it in this tab when the browser allows no new one', async () => {
    vi.spyOn(globalThis, 'open').mockReturnValue(null)
    const assign = vi.spyOn(navigation, 'assign').mockImplementation(() => {})
    answerExample = () => redirected('http://localhost/s/s2/')
    await mountFlow('')
    fireEvent.click(await screen.findByRole('button', LINK))
    await waitFor(() => expect(assign).toHaveBeenCalledWith('http://localhost/s/s2/'))
  })

  it('should close the new tab and say so when the example cannot be opened', async () => {
    const tab = { opener: {}, location: { href: 'about:blank' }, close: vi.fn<() => void>() }
    vi.spyOn(globalThis, 'open').mockReturnValue(tab as unknown as Window)
    await mountFlow('')
    fireEvent.click(await screen.findByRole('button', LINK))
    expect(await screen.findByText('Could not open the example')).toBeTruthy()
    expect(tab.close).toHaveBeenCalled()
  })

  it('should offer no example where the page is served without the hosted server', async () => {
    served.base = ''
    await mountFlow('')
    expect(await screen.findByRole('button', { name: 'Read the plain diff' })).toBeTruthy()
    expect(screen.queryByRole('button', LINK)).toBeNull()
  })
})

/** The answer that `fetch` gives after it followed the redirect to a session. */
function redirected(url: string): Response {
  return Object.defineProperty(new Response('<!DOCTYPE html>'), 'url', { value: url })
}

function expectPostNote(): void {
  const note = screen.getByTestId('example-post-note')
  expect(note.textContent).toContain(EXAMPLE_POST_NOTE)
  expect(within(note).getByRole('button', { name: 'Set up diffity →' })).toBeTruthy()
}

async function mountFlow(at: string): Promise<void> {
  mountPage(`/diff?mode=flow${at ? `&at=${encodeURIComponent(at)}` : ''}`)
  await screen.findByTestId('review-flow', undefined, LOAD)
}

function mountPage(url: string): void {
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
