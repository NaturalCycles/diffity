import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, cleanup, screen, waitFor, within, act, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { Toaster } from 'sonner'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { GENERAL_THREAD_FILE_PATH } from '../../../shared/api/index.js'
import type {
  CommentThread,
  DecisionsUpdate,
  DiffResponse,
  GitHubDetails,
  PostedReview,
  PostedReviewEvent,
  RepoInfoResponse,
  ReviewResult,
  Tour,
  TourStep,
} from '../../../shared/api/index.js'
import { parseDiff } from '../../../shared/parser/index.js'
import { useCommentActions } from '../../hooks/use-comment-actions.js'
import { useDecisions } from '../../hooks/use-decisions.js'
import { useFlowReview } from '../../hooks/use-flow-review.js'
import type { DiffTarget } from '../../hooks/use-flow.js'
import { useReviewQueue } from '../../hooks/use-review-queue.js'
import { useUnreadAnswers } from '../../hooks/use-unread-answers.js'
import { AgentReachableContext } from '../../lib/agent-listening.js'
import type * as BaseModule from '../../lib/base.js'
import type * as ClampModule from '../../lib/clamp.js'
import { saveDecided } from '../../lib/flow-progress.js'
import { ReadOnlyContext } from '../../lib/read-only.js'
import type { ReviewMode } from '../../lib/review-mode.js'
import { sessionDecisions } from '../../lib/session-decisions.js'
import { hasReviewDraft, saveReviewDraft } from '../../lib/session-head.js'
import { makeComment, makeThread, requestUrl, bodyText } from '../../test/wire.js'
import { FlowPage } from './flow-page.js'

// Shiki loads a wasm highlighter in an effect; the excerpt renders plain tokens while it is null.
vi.mock('../../hooks/use-highlighter.js', () => ({
  useHighlighter: () => ({ highlight: () => null, ready: false }),
}))

// jsdom lays nothing out, so a test says which comments are taller than the post screen's clamp.
const clamp = vi.hoisted(() => ({ exceeds: (_content: HTMLElement): boolean => false }))
vi.mock('../../lib/clamp.js', async importOriginal => ({
  ...(await importOriginal<typeof ClampModule>()),
  exceedsClamp: (content: HTMLElement) => clamp.exceeds(content),
}))

// The hosted server serves each session under its own path; a test sets one where it needs to.
const served = vi.hoisted(() => ({ base: '' }))
vi.mock('../../lib/base.js', async importOriginal => ({
  ...(await importOriginal<typeof BaseModule>()),
  appBase: () => served.base,
}))

const RAW_DIFF = `diff --git a/src/core.ts b/src/core.ts
index 1111111..2222222 100644
--- a/src/core.ts
+++ b/src/core.ts
@@ -1,6 +1,6 @@
 export function run() {
   const a = 1;
-  return a;
+  return a + 1;
 }
 const b = 2;
 const c = 3;
diff --git a/src/view.ts b/src/view.ts
index 3333333..4444444 100644
--- a/src/view.ts
+++ b/src/view.ts
@@ -1,3 +1,4 @@
 export const view = 1;
+export const shown = true;
 const x = 1;
 const y = 2;
diff --git a/tests/core.test.ts b/tests/core.test.ts
index 5555555..6666666 100644
--- a/tests/core.test.ts
+++ b/tests/core.test.ts
@@ -1,2 +1,3 @@
 import { run } from '../../core';
+run();
 export {};
`

const diff: DiffResponse = { ...parseDiff(RAW_DIFF), suppressed: null }

const info: RepoInfoResponse = {
  name: 'acme/widgets',
  branch: 'feature',
  root: 'github.com/acme/widgets',
  description: 'Make run return more',
  sessionId: 's1',
  review: null,
  github: null,
  severities: ['P1', 'P2', 'P3'],
  fileGroups: null,
}

function finding(id: string, filePath: string, line: number, body: string): CommentThread {
  return makeThread({
    id,
    sessionId: 's1',
    filePath,
    startLine: line,
    endLine: line,
    comments: [makeComment({ id: `c-${id}`, body })],
  })
}

function step(id: string, sortOrder: number, kind: TourStep['kind'], annotation: string): TourStep {
  return {
    id,
    tourId: 'tour',
    sortOrder,
    filePath: 'src/core.ts',
    startLine: 3,
    endLine: 4,
    body: 'Users get one more.',
    annotation,
    kind,
    createdAt: '',
  }
}

const tours: Tour[] = [
  {
    id: 'tour',
    sessionId: 's1',
    topic: 'Walkthrough',
    body: '',
    status: 'ready',
    createdAt: '2026-12-01T00:00:00Z',
    steps: [
      step('d1', 1, 'decision', 'run returns one more'),
      step('stop', 2, 'stop', 'the change'),
    ],
  },
]

const threads = [
  finding('minor', 'src/core.ts', 1, 'P3: The name is vague. Rename it.'),
  finding('major', 'src/view.ts', 2, 'P1: The flag is always true.'),
]

interface Request {
  method: string
  path: string
  body: unknown
}

let requests: Request[]
let queryClient: QueryClient
/** Answers a request in place of the stub, for a test that needs a write to fail or wait. */
let answer: ((method: string, path: string) => Promise<Response> | undefined) | null

/** The decisions the server holds of the reader on the session; null when it has none. */
let serverDecided: string[] | null
/** What the page sent about the reader's decisions; `requests` holds every other request. */
let decisionUpdates: DecisionsUpdate[]
/** The elements the page scrolled into view. jsdom has no scrolling of its own. */
let scrolledTo: Element[]
const scrollIntoView = Element.prototype.scrollIntoView

async function failure(status = 500): Promise<Response> {
  return Response.json(
    { error: 'The server is down' },
    { status, headers: { 'Content-Type': 'application/json' } },
  )
}

async function stubbedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = requestUrl(input)
  const { pathname } = new URL(url, 'http://localhost')
  const method = (init?.method ?? 'GET').toUpperCase()
  if (pathname !== '/api/decisions') {
    requests.push({ method, path: pathname, body: init?.body ? JSON.parse(bodyText(init)) : null })
  }
  const answered = answer?.(method, pathname)
  if (answered) {
    return answered
  }

  async function json(value: unknown) {
    return Response.json(value, { status: 200, headers: { 'Content-Type': 'application/json' } })
  }

  if (pathname === '/api/decisions') {
    if (method === 'PATCH') {
      const update = JSON.parse(bodyText(init)) as DecisionsUpdate
      decisionUpdates.push(update)
      serverDecided = [...new Set([...(serverDecided ?? []), ...(update.add ?? [])])].filter(
        key => !update.remove?.includes(key),
      )
    }
    return json({ decided: serverDecided })
  }
  if (pathname.startsWith('/api/file/') && pathname.includes('view.ts')) {
    return json({
      path: pathname,
      content: ['export const view = 1;', 'const x = 1;', 'const y = 2;'],
    })
  }
  if (pathname.startsWith('/api/file/')) {
    return json({
      path: pathname,
      content: [
        'export function run() {',
        '  const a = 1;',
        '  return a;',
        '}',
        'const b = 2;',
        'const c = 3;',
      ],
    })
  }
  if (method === 'POST' && pathname === '/api/threads') {
    return json(makeThread({ id: 'new-thread' }))
  }
  if (pathname === '/api/threads') {
    return json(threads)
  }
  return json({})
}

interface HarnessProps {
  threads: CommentThread[]
  tours?: Tour[]
  groups?: RepoInfoResponse['fileGroups']
  details?: GitHubDetails
  /** Whether the session is on a pull request; by default, whether `details` are given. */
  github?: boolean
  /** The request for the details has not ended yet. */
  detailsLoading?: boolean
  /** Whether an agent can be asked; by default one can. */
  agentReachable?: boolean
  /** The page's mode at mount, null while it is not known yet; the flow by default. */
  mode?: ReviewMode | null
  /** The last review posted from the session; none by default. */
  posted?: PostedReview
  /** The page is moving to the pull request's current head. */
  leaving?: boolean
  /** Fields of the session's info that a test sets, such as the review and its update. */
  infoExtra?: Partial<RepoInfoResponse>
  /** The files the reader marked Viewed; none by default. */
  viewed?: ReadonlySet<string>
  onOpenInDiff?: (target: DiffTarget) => void
  onOpenDiff?: () => void
  onOpenNotShown?: () => void
  onRequestReview?: () => void
  /** The reader sees another user's session through its link. */
  readOnly?: boolean
}

const NO_FILES: ReadonlySet<string> = new Set()

let setPageMode: (mode: ReviewMode | null) => void = () => {}

/** The flow as the page shows it: the review held above it, and the flow shown only in its mode. */
function Harness(props: HarnessProps) {
  const commentActions = useCommentActions('s1', true)
  const github = props.github ?? !!props.details
  const [mode, setMode] = useState<ReviewMode | null>(
    props.mode === undefined ? 'flow' : props.mode,
  )
  setPageMode = setMode
  const shownInfo: RepoInfoResponse = {
    ...info,
    fileGroups: props.groups ?? null,
    github: github ? { owner: 'acme', repo: 'widgets' } : null,
    postedReview: props.posted ?? null,
    ...props.infoExtra,
  }
  const viewedFiles = props.viewed ?? NO_FILES
  const { decided } = useDecisions('s1', shownInfo.earlierSessions, shownInfo.viewerId)
  const queue = useReviewQueue({
    diff,
    info: shownInfo,
    threads: props.threads,
    tours: props.tours,
    arriving: false,
    decided,
    viewedFiles,
  })
  const unreadAnswers = useUnreadAnswers(props.threads)
  const flowReview = useFlowReview({
    details: props.details ?? null,
    threads: props.threads,
    sessionId: 's1',
    reviewInProgress: false,
    mode,
    onPosted: vi.fn<(result: ReviewResult, event: PostedReviewEvent) => void>(),
  })
  if (mode !== 'flow') {
    return null
  }
  return (
    <ReadOnlyContext.Provider value={props.readOnly ?? false}>
      <AgentReachableContext.Provider value={props.agentReachable ?? true}>
        <FlowPage
          diff={diff}
          info={shownInfo}
          sessionId="s1"
          threads={props.threads}
          unreadAnswers={unreadAnswers}
          tours={props.tours}
          queue={queue}
          viewedFiles={viewedFiles}
          githubDetails={props.details ?? null}
          githubDetailsLoading={props.detailsLoading ?? false}
          theme="light"
          commentActions={commentActions}
          reviewInProgress={false}
          leaving={props.leaving ?? false}
          pullNote={null}
          onOpenInDiff={props.onOpenInDiff ?? vi.fn<(target: DiffTarget) => void>()}
          onOpenDiff={props.onOpenDiff ?? vi.fn<() => void>()}
          onOpenNotShown={props.onOpenNotShown ?? vi.fn<() => void>()}
          onRequestReview={props.onRequestReview}
          flowReview={flowReview}
        />
      </AgentReachableContext.Provider>
    </ReadOnlyContext.Provider>
  )
}

let setShownThreads: (threads: CommentThread[]) => void = () => {}
let setShownDetails: (details: GitHubDetails | undefined) => void = () => {}

/** The harness with threads and pull request details a test changes while the page is open. */
function Changing(props: Omit<HarnessProps, 'tours' | 'groups'>) {
  const [shown, setShown] = useState(props.threads)
  const [details, setDetails] = useState(props.details)
  setShownThreads = setShown
  setShownDetails = setDetails
  return (
    <Harness
      threads={shown}
      details={details}
      github={props.github}
      detailsLoading={props.detailsLoading}
    />
  )
}

function mountChanging(
  threadsAtStart: CommentThread[],
  url: string,
  options: Omit<HarnessProps, 'threads' | 'tours' | 'groups'> = {},
) {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const router = createMemoryRouter(
    [{ path: '/diff', element: <Changing threads={threadsAtStart} {...options} /> }],
    { initialEntries: [url] },
  )
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
      <Toaster />
    </QueryClientProvider>,
  )
  return router
}

function mount(props: Parameters<typeof Harness>[0], url = '/diff?mode=flow') {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const router = createMemoryRouter([{ path: '/diff', element: <Harness {...props} /> }], {
    initialEntries: [url],
  })
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
      <Toaster />
    </QueryClientProvider>,
  )
  return router
}

/** What an entry in the contents says once its item is decided. */
const ANSWERED = /^(agreed|you asked the author|kept|decided)$/

/** The lines of each entry card of the brief, without its description. */
function cards(): string[] {
  return screen.getAllByText(/^Step \d$/).map(element => {
    const card = element.closest('.rounded-lg')
    return [...(card?.querySelectorAll('span') ?? [])]
      .filter(line => line.children.length === 0 || line.textContent === 'All decided')
      .map(line => line.textContent ?? '')
      .filter(text => !text.endsWith('.'))
      .join('|')
  })
}

function rail() {
  return within(screen.getByRole('navigation', { name: 'Review steps' }))
}

function scroller(): HTMLElement {
  return screen.getByTestId('review-flow')
}

function current(): string {
  return (
    screen.getByRole('navigation', { name: 'Review steps' }).querySelector('[aria-current="step"]')
      ?.textContent ?? ''
  )
}

beforeEach(() => {
  requests = []
  answer = null
  serverDecided = null
  decisionUpdates = []
  scrolledTo = []
  Element.prototype.scrollIntoView = function record(this: Element) {
    scrolledTo.push(this)
  }
  const store = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  })
  vi.stubGlobal('fetch', stubbedFetch)
})

afterEach(() => {
  cleanup()
  queryClient?.clear()
  vi.unstubAllGlobals()
  served.base = ''
  Element.prototype.scrollIntoView = scrollIntoView
})

describe('the findings', () => {
  it('are queued by severity, and Keep marks one decided and moves to the next', async () => {
    const user = userEvent.setup({ delay: null })
    mount({ threads })

    const buttons = rail()
      .getAllByRole('button')
      .map(button => button.textContent)
    expect(buttons.slice(0, 3)).toEqual([
      'Brief',
      'P1The flag is always true.',
      'P3The name is vague.',
    ])

    await user.click(screen.getByRole('button', { name: /Start here/ }))
    expect(screen.getByText('Finding 1 of 2')).toBeTruthy()
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('The flag is always true.')

    await user.click(screen.getByRole('button', { name: /Keep for the PR/ }))
    expect(screen.getByText('Finding 2 of 2')).toBeTruthy()
    expect(current()).toBe('P3The name is vague.')
    expect(
      rail()
        .getAllByRole('button')
        .map(button => button.textContent),
    ).toContain('P1The flag is always true.kept')
    expect(JSON.parse(localStorage.getItem('diffity-flow') ?? '{}').entries.s1.decided).toEqual([
      'finding:major',
      'kept:finding:major',
    ])
  })

  it('dismisses through the thread status endpoint on Not a problem, and moves on', async () => {
    const user = userEvent.setup({ delay: null })
    mount({ threads })

    await user.click(screen.getByRole('button', { name: /Start here/ }))
    await user.click(screen.getByRole('button', { name: /Not a problem/ }))

    await waitFor(() => expect(requests.some(request => request.method === 'PATCH')).toBe(true))
    expect(requests.find(request => request.method === 'PATCH')).toEqual({
      method: 'PATCH',
      path: '/api/threads/major/status',
      body: { status: 'dismissed' },
    })
    expect(await screen.findByText('Finding 2 of 2')).toBeTruthy()
  })

  it('stays on a finding whose dismissal failed', async () => {
    const user = userEvent.setup({ delay: null })
    answer = (method, path) =>
      method === 'PATCH' && path === '/api/threads/major/status' ? failure() : undefined
    mount({ threads })

    await user.click(screen.getByRole('button', { name: /Start here/ }))
    await user.click(screen.getByRole('button', { name: /Not a problem/ }))

    expect(await screen.findByText('Could not dismiss the finding')).toBeTruthy()
    expect(screen.getByText('Finding 1 of 2')).toBeTruthy()
    expect(rail().queryByText(ANSWERED)).toBeNull()
  })

  it('goes on to posting from the last finding still to decide, past the decided ones after it', async () => {
    const user = userEvent.setup({ delay: null })
    const third = finding('third', 'src/view.ts', 3, 'P3: Another one. More.')
    saveDecided('s1', ['finding:third'])
    mount({ threads: [...threads, third] }, '/diff?mode=flow&at=finding%3Aminor')
    expect(screen.getByText('Finding 2 of 3')).toBeTruthy()

    await user.click(screen.getByRole('button', { name: /Not a problem/ }))
    await waitFor(() => expect(current()).toBe('Post'))
    cleanup()

    saveDecided('s1', ['finding:minor'])
    mount({ threads }, '/diff?mode=flow&at=finding%3Amajor')
    await user.click(screen.getByRole('button', { name: /Keep for the PR/ }))
    expect(current()).toBe('Post')
  })

  it('leaves no place in the history for a dismissed finding, so Back goes to the screen before it', async () => {
    const user = userEvent.setup({ delay: null })
    const router = mount({ threads })

    await user.click(screen.getByRole('button', { name: /Start here/ }))
    await user.keyboard('j')
    expect(screen.getByText('Finding 2 of 2')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: /Not a problem/ }))
    await waitFor(() => expect(current()).toBe('Post'))
    expect(router.state.historyAction).toBe('REPLACE')

    await act(() => router.navigate(-1))
    expect(screen.getByText('Finding 1 of 2')).toBeTruthy()
  })

  it('goes on to posting from the last finding to decide when the threads without it arrive before the dismissal settles', async () => {
    const user = userEvent.setup({ delay: null })
    const third = finding('third', 'src/view.ts', 3, 'P3: Another one. More.')
    saveDecided('s1', ['finding:third'])
    let settle: () => void = () => {}
    answer = (method, path) =>
      method === 'PATCH' && path === '/api/threads/minor/status'
        ? new Promise<Response>(resolve => {
            settle = () =>
              resolve(
                new Response('{}', {
                  status: 200,
                  headers: { 'Content-Type': 'application/json' },
                }),
              )
          })
        : undefined
    const router = mountChanging([...threads, third], '/diff?mode=flow&at=finding%3Aminor')

    await user.click(screen.getByRole('button', { name: /Not a problem/ }))
    await waitFor(() => expect(requests.some(request => request.method === 'PATCH')).toBe(true))
    act(() => setShownThreads([threads[1], third]))
    expect(current()).toBe('Post')

    await act(async () => settle())
    await waitFor(() =>
      expect(new URLSearchParams(router.state.location.search).get('at')).toBe('post'),
    )
    expect(current()).toBe('Post')
  })

  it('leaves the reader where they went while a dismissal was still under way', async () => {
    const user = userEvent.setup({ delay: null })
    let settle: () => void = () => {}
    answer = (method, path) =>
      method === 'PATCH' && path === '/api/threads/major/status'
        ? new Promise<Response>(resolve => {
            settle = () =>
              resolve(
                new Response('{}', {
                  status: 200,
                  headers: { 'Content-Type': 'application/json' },
                }),
              )
          })
        : undefined
    const router = mount({ threads }, '/diff?mode=flow&at=finding%3Amajor')

    await user.click(screen.getByRole('button', { name: /Not a problem/ }))
    await waitFor(() => expect(requests.some(request => request.method === 'PATCH')).toBe(true))
    await user.keyboard('j')
    expect(screen.getByText('Finding 2 of 2')).toBeTruthy()
    await user.keyboard('k')
    expect(current()).toBe('Post')

    await act(async () => settle())
    await waitFor(() =>
      expect(JSON.parse(localStorage.getItem('diffity-flow') ?? '{}').entries.s1.decided).toContain(
        'finding:major',
      ),
    )
    expect(new URLSearchParams(router.state.location.search).get('at')).toBe('post')
    expect(current()).toBe('Post')
  })

  it('answers the keys: j moves on without deciding, k keeps, p goes back', async () => {
    const user = userEvent.setup({ delay: null })
    mount({ threads })

    await user.keyboard('j')
    expect(screen.getByText('Finding 1 of 2')).toBeTruthy()
    await user.keyboard('j')
    expect(screen.getByText('Finding 2 of 2')).toBeTruthy()
    expect(rail().queryByText(ANSWERED)).toBeNull()
    await user.keyboard('p')
    expect(screen.getByText('Finding 1 of 2')).toBeTruthy()
    await user.keyboard('k')
    expect(screen.getByText('Finding 2 of 2')).toBeTruthy()
    expect(rail().getByText('kept')).toBeTruthy()
  })

  it('should dismiss the finding shown with x, and move on', async () => {
    const user = userEvent.setup({ delay: null })
    mount({ threads })

    await user.keyboard('j')
    expect(screen.getByText('Finding 1 of 2')).toBeTruthy()
    await user.keyboard('x')

    await waitFor(() =>
      expect(requests).toContainEqual({
        method: 'PATCH',
        path: '/api/threads/major/status',
        body: { status: 'dismissed' },
      }),
    )
    expect(await screen.findByText('Finding 2 of 2')).toBeTruthy()
  })

  it('ignores the keys while a text field has focus', async () => {
    const user = userEvent.setup({ delay: null })
    mount({ threads })

    await user.keyboard('j')
    await user.click(screen.getByRole('textbox'))
    await user.keyboard('k')
    expect(screen.getByText('Finding 1 of 2')).toBeTruthy()
  })

  it('edits the finding in place through the comment endpoint', async () => {
    const user = userEvent.setup({ delay: null })
    mount({ threads })

    await user.keyboard('j')
    const box = screen.getByRole('textbox', { name: /Comment as it will appear on line 2/ })
    await user.clear(box)
    await user.type(box, 'P1: The flag never turns off.')
    await user.click(screen.getByRole('button', { name: 'Save comment' }))

    await waitFor(() => expect(requests.some(request => request.method === 'PATCH')).toBe(true))
    expect(requests.find(request => request.method === 'PATCH')).toMatchObject({
      path: '/api/comments/c-major',
      body: { body: 'P1: The flag never turns off.' },
    })
  })

  it('keeps a finding as the reader last worded it, saved or not', async () => {
    const user = userEvent.setup({ delay: null })
    mount({ threads })

    await user.keyboard('j')
    const box = screen.getByRole('textbox', { name: /Comment as it will appear on line 2/ })
    await user.clear(box)
    await user.type(box, 'P1: The flag never turns off.')
    await user.click(screen.getByRole('button', { name: /Keep for the PR/ }))

    await waitFor(() =>
      expect(requests.find(request => request.method === 'PATCH')).toMatchObject({
        path: '/api/comments/c-major',
        body: { body: 'P1: The flag never turns off.' },
      }),
    )
    expect(await screen.findByText('Finding 2 of 2')).toBeTruthy()
  })

  it('stays on a finding whose edit failed to save, with the reader’s wording kept', async () => {
    const user = userEvent.setup({ delay: null })
    answer = (method, path) =>
      method === 'PATCH' && path === '/api/comments/c-major' ? failure() : undefined
    mount({ threads })

    await user.keyboard('j')
    const box = screen.getByRole('textbox', { name: /Comment as it will appear on line 2/ })
    await user.clear(box)
    await user.type(box, 'P1: The flag never turns off.')
    await user.click(screen.getByRole('button', { name: /Keep for the PR/ }))

    expect(await screen.findByText('Could not save the comment')).toBeTruthy()
    expect(screen.getByText('Finding 1 of 2')).toBeTruthy()
    expect(
      screen.getByRole<HTMLTextAreaElement>('textbox', {
        name: /Comment as it will appear on line 2/,
      }).value,
    ).toBe('P1: The flag never turns off.')
    expect(rail().queryByText(ANSWERED)).toBeNull()
  })

  it('saves an edit once when Keep is pressed again while it saves', async () => {
    const user = userEvent.setup({ delay: null })
    // oxlint-disable-next-line func-style -- reassigned once the real function exists
    let release = () => {}
    const held = new Promise<Response>(resolve => {
      release = () => resolve(new Response(null, { status: 204 }))
    })
    answer = (method, path) =>
      method === 'PATCH' && path === '/api/comments/c-major' ? held : undefined
    mount({ threads })

    await user.keyboard('j')
    const box = screen.getByRole('textbox', { name: /Comment as it will appear on line 2/ })
    await user.clear(box)
    await user.type(box, 'P1: The flag never turns off.')
    const keep = screen.getByRole('button', { name: /Keep for the PR/ })
    await user.click(keep)
    await user.click(keep)
    expect(screen.getByText('Finding 1 of 2')).toBeTruthy()

    release()
    expect(await screen.findByText('Finding 2 of 2')).toBeTruthy()
    expect(requests.filter(request => request.method === 'PATCH')).toHaveLength(1)
    expect(JSON.parse(localStorage.getItem('diffity-flow') ?? '{}').entries.s1.decided).toEqual([
      'finding:major',
      'kept:finding:major',
    ])
  })

  it('keeps the question to the agent open with its text when the reply fails to save', async () => {
    const user = userEvent.setup({ delay: null })
    answer = (method, path) =>
      method === 'POST' && path === '/api/threads/major/reply' ? failure() : undefined
    mount({ threads })

    await user.keyboard('j')
    await user.click(screen.getByRole('button', { name: /Ask the agent/ }))
    await user.type(screen.getByPlaceholderText('What do you want to know?'), 'Is it ever false?')
    expect(screen.queryByRole('button', { name: 'Reply' })).toBeNull()
    // The card's own Ask the agent button is disabled while the form is open; the form's button sends.
    const send = screen
      .getAllByRole<HTMLButtonElement>('button', { name: 'Ask the agent' })
      .find(button => !button.disabled)
    if (!send) {
      throw new Error('no enabled Ask the agent button')
    }
    await user.click(send)

    expect(await screen.findByText('Could not save the reply')).toBeTruthy()
    expect(
      screen.getByPlaceholderText<HTMLTextAreaElement>('What do you want to know?').value,
    ).toBe('Is it ever false?')
  })

  it('shows only the lines the finding needs, with its own lines highlighted', async () => {
    const user = userEvent.setup({ delay: null })
    mount({ threads })

    await user.keyboard('j')
    const code = screen.getByRole('region', { name: 'Code' })
    const rows = [...code.querySelectorAll('tr')]
    expect(
      rows.map(row =>
        [...row.querySelectorAll('td')].map(cell => cell.textContent?.trim()).filter(Boolean),
      ),
    ).toEqual([
      ['1', '1', 'export const view = 1;'],
      ['2', '+', 'export const shown = true;'],
      ['2', '3', 'const x = 1;'],
      ['3', '4', 'const y = 2;'],
    ])
    expect(rows[1].querySelector('.bg-diff-comment-bg')).not.toBeNull()
    expect(rows[0].querySelector('.bg-diff-comment-bg')).toBeNull()
  })
})

describe('a decision', () => {
  it('opens the comment form on Question the author, and saves a thread on the step’s range before moving on', async () => {
    const user = userEvent.setup({ delay: null })
    mount({ threads: [], tours })

    await user.click(screen.getByRole('button', { name: /Start here/ }))
    expect(screen.getByText('Decision 1 of 1')).toBeTruthy()
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('run returns one more')

    await user.keyboard('q')
    await user.type(screen.getByPlaceholderText(/What should the author explain/), 'Why one more?')
    await user.click(screen.getByRole('button', { name: 'Comment' }))

    await waitFor(() => expect(current()).toBe('Post'))
    const created = requests.find(
      request => request.method === 'POST' && request.path === '/api/threads',
    )
    expect(created?.body).toMatchObject({
      sessionId: 's1',
      filePath: 'src/core.ts',
      side: 'new',
      startLine: 3,
      endLine: 4,
      body: 'Why one more?',
      author: { type: 'user' },
      anchorContent: '  return a + 1;\n}',
      stepId: 'd1',
    })
    expect(rail().getByText('you asked the author')).toBeTruthy()
  })

  it('keeps the question with its text, on the decision, when it fails to save', async () => {
    const user = userEvent.setup({ delay: null })
    answer = (method, path) =>
      method === 'POST' && path === '/api/threads' ? failure() : undefined
    mount({ threads: [], tours })

    await user.click(screen.getByRole('button', { name: /Start here/ }))
    await user.keyboard('q')
    await user.type(screen.getByPlaceholderText(/What should the author explain/), 'Why one more?')
    await user.click(screen.getByRole('button', { name: 'Comment' }))

    expect(await screen.findByText('Could not save the question')).toBeTruthy()
    expect(
      screen.getByPlaceholderText<HTMLTextAreaElement>(/What should the author explain/).value,
    ).toBe('Why one more?')
    expect(screen.getByText('Decision 1 of 1')).toBeTruthy()
    expect(rail().queryByText(ANSWERED)).toBeNull()
  })

  it('cannot ask about a step when no agent can be reached', async () => {
    const user = userEvent.setup({ delay: null })
    mount({ threads: [], tours, agentReachable: false })

    await user.click(screen.getByRole('button', { name: /Start here/ }))
    // The card's own Ask the agent button is disabled while the form is open; the form's button sends.
    const send = screen
      .getAllByRole<HTMLButtonElement>('button', { name: 'Ask the agent' })
      .find(button => !button.disabled)
    if (!send) {
      throw new Error('no enabled Ask the agent button')
    }
    await user.click(send)
    await user.type(
      screen.getByPlaceholderText('What do you want to know?'),
      'Why one more?{Control>}{Enter}{/Control}',
    )

    expect(sendToAgent()).toHaveProperty('disabled', true)
    expect(screen.getByTestId('ask-note').textContent).toContain(
      'No agent is listening on this review',
    )
    expect(
      requests.some(request => request.method === 'POST' && request.path === '/api/threads'),
    ).toBe(false)
  })

  it('asks the agent about the step on its lines, and stays on it undecided', async () => {
    const user = userEvent.setup({ delay: null })
    mount({ threads: [], tours })

    await user.click(screen.getByRole('button', { name: /Start here/ }))
    // The card's own Ask the agent button is disabled while the form is open; the form's button sends.
    const send = screen
      .getAllByRole<HTMLButtonElement>('button', { name: 'Ask the agent' })
      .find(button => !button.disabled)
    if (!send) {
      throw new Error('no enabled Ask the agent button')
    }
    await user.click(send)
    expect(screen.queryByPlaceholderText(/What should the author explain/)).toBeNull()
    expect(sendToAgent()).toBeTruthy()
    await user.type(screen.getByPlaceholderText('What do you want to know?'), 'Why one more?')
    await user.click(sendToAgent())

    await waitFor(() =>
      expect(
        requests.some(request => request.method === 'POST' && request.path === '/api/threads'),
      ).toBe(true),
    )
    expect(
      requests.find(request => request.method === 'POST' && request.path === '/api/threads')?.body,
    ).toMatchObject({
      sessionId: 's1',
      filePath: 'src/core.ts',
      side: 'new',
      startLine: 3,
      endLine: 4,
      body: 'Why one more?',
      author: { type: 'user' },
      anchorContent: '  return a + 1;\n}',
      ask: true,
      stepId: 'd1',
    })
    await waitFor(() =>
      expect(screen.queryByPlaceholderText('What do you want to know?')).toBeNull(),
    )
    expect(screen.getByText('Decision 1 of 1')).toBeTruthy()
    expect(rail().queryByText(ANSWERED)).toBeNull()
  })

  it('shows the conversation with the agent asked on the step', () => {
    const aside = makeThread({
      id: 'aside',
      sessionId: 's1',
      filePath: 'src/core.ts',
      startLine: 3,
      endLine: 4,
      stepId: 'd1',
      comments: [
        makeComment({
          id: 'c-asked',
          kind: 'aside',
          body: 'Why one more?',
          author: { name: 'You', type: 'user' },
        }),
        makeComment({ id: 'c-answer', kind: 'aside', body: 'Callers count from one.' }),
      ],
    })
    const elsewhere = makeThread({
      id: 'elsewhere',
      sessionId: 's1',
      filePath: 'src/view.ts',
      startLine: 3,
      endLine: 3,
      comments: [makeComment({ id: 'c-elsewhere', kind: 'aside', body: 'Another file.' })],
    })
    mount({ threads: [aside, elsewhere], tours }, '/diff?mode=flow&at=step%3Ad1')

    const conversation = within(screen.getByRole('region', { name: 'Conversation with the agent' }))
    expect(conversation.getByText('Why one more?')).toBeTruthy()
    expect(conversation.getByText('Callers count from one.')).toBeTruthy()
    expect(conversation.queryByText('Another file.')).toBeNull()
    // The marker the unread answer alerts look for, so an answer read here counts as seen.
    expect(document.querySelector('[data-thread-id="aside"]')?.textContent).toContain(
      'Callers count from one.',
    )
  })

  it("marks a finding's replies with their thread, so an answer read in the flow counts as seen", () => {
    const asked = makeThread({
      id: 'asked',
      sessionId: 's1',
      filePath: 'src/core.ts',
      startLine: 3,
      endLine: 3,
      comments: [
        makeComment({ id: 'c-finding', kind: 'review', body: 'P2: Check the sum.' }),
        makeComment({
          id: 'c-why',
          kind: 'aside',
          body: 'Why is it wrong?',
          author: { name: 'You', type: 'user' },
        }),
        makeComment({ id: 'c-because', kind: 'aside', body: 'It is off by one.' }),
      ],
    })
    mount({ threads: [asked], tours }, '/diff?mode=flow&at=finding%3Aasked')

    expect(document.querySelector('[data-thread-id="asked"]')?.textContent).toContain(
      'It is off by one.',
    )
  })

  it("does not show a finding on the step's lines as a conversation", () => {
    mount(
      { threads: [finding('review', 'src/core.ts', 3, 'P2: Check the sum.')], tours },
      '/diff?mode=flow&at=step%3Ad1',
    )

    expect(screen.getByText('Decision 1 of 1')).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Conversation with the agent' })).toBeNull()
  })

  it('leaves reading stops out of the flow', () => {
    mount({ threads: [], tours })

    expect(rail().queryByText('the change')).toBeNull()
    expect(rail().getByText('run returns one more')).toBeTruthy()
  })
})

describe('the order of the sections', () => {
  const walkthrough: Tour[] = [
    {
      ...tours[0],
      steps: [
        step('d1', 1, 'decision', 'run returns one more'),
        step('i1', 2, 'interface', 'run is exported'),
      ],
    },
  ]

  function sections(): string[] {
    return screen
      .getAllByTestId(/^flow-section-/)
      .map(section => section.dataset['testid']?.replace('flow-section-', '') ?? '')
  }

  function dataTransfer() {
    return {
      setData: vi.fn<(format: string, data: string) => void>(),
      effectAllowed: 'all',
      dropEffect: 'none',
    }
  }

  it('moves a section with the arrow keys on its handle, keeps the focus on it, and says where it went', async () => {
    const user = userEvent.setup({ delay: null })
    mount({ threads, tours: walkthrough })
    expect(sections()).toEqual(['decision', 'interface', 'finding'])

    const handle = rail().getByRole('button', { name: 'Reorder Decisions' })
    act(() => handle.focus())
    await user.keyboard('{ArrowDown}')
    expect(sections()).toEqual(['interface', 'decision', 'finding'])
    expect(document.activeElement).toBe(rail().getByRole('button', { name: 'Reorder Decisions' }))
    expect(screen.getByText('Decisions moved to position 2 of 3').getAttribute('aria-live')).toBe(
      'polite',
    )

    await user.keyboard('{ArrowDown}{ArrowDown}')
    expect(sections()).toEqual(['interface', 'finding', 'decision'])
    expect(screen.getByText('Decisions moved to position 3 of 3')).toBeTruthy()
    await user.keyboard('{ArrowUp}')
    expect(sections()).toEqual(['interface', 'decision', 'finding'])

    expect(localStorage.getItem('diffity-flow-section-order')).toBe(
      '["interface","decision","finding"]',
    )
    await waitFor(() =>
      expect(
        requests.findLast(
          request => request.method === 'PATCH' && request.path === '/api/preferences',
        )?.body,
      ).toEqual({ flowSectionOrder: ['interface', 'decision', 'finding'] }),
    )
    expect(
      screen.getAllByText(/^Step \d$/).map(element => element.closest('button')?.textContent),
    ).toEqual([
      expect.stringContaining('1 interface change'),
      expect.stringContaining('1 decision'),
      expect.stringContaining('2 findings'),
    ])
  })

  it('moves a section from a menu on its handle, for readers who cannot drag or use the arrow keys', async () => {
    const user = userEvent.setup({ delay: null })
    mount({ threads, tours: walkthrough })

    const handle = rail().getByRole('button', { name: 'Reorder Decisions' })
    expect(handle.getAttribute('aria-expanded')).toBe('false')
    await user.click(handle)
    expect(handle.getAttribute('aria-expanded')).toBe('true')
    const menu = within(screen.getByRole('menu', { name: 'Move Decisions' }))
    expect(menu.getByRole<HTMLButtonElement>('menuitem', { name: 'Move up' }).disabled).toBe(true)
    expect(menu.getByRole<HTMLButtonElement>('menuitem', { name: 'Move down' }).disabled).toBe(
      false,
    )
    expect(document.activeElement).toBe(menu.getByRole('menuitem', { name: 'Move down' }))

    await user.click(menu.getByRole('menuitem', { name: 'Move down' }))
    expect(sections()).toEqual(['interface', 'decision', 'finding'])
    expect(screen.getByText('Decisions moved to position 2 of 3')).toBeTruthy()
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(rail().getByRole('button', { name: 'Reorder Decisions' }))

    await user.click(rail().getByRole('button', { name: 'Reorder Findings' }))
    const last = within(screen.getByRole('menu', { name: 'Move Findings' }))
    expect(last.getByRole<HTMLButtonElement>('menuitem', { name: 'Move up' }).disabled).toBe(false)
    expect(last.getByRole<HTMLButtonElement>('menuitem', { name: 'Move down' }).disabled).toBe(true)
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(rail().getByRole('button', { name: 'Reorder Findings' }))
    expect(sections()).toEqual(['interface', 'decision', 'finding'])

    await user.keyboard('{Enter}')
    expect(screen.getByRole('menu', { name: 'Move Findings' })).toBeTruthy()
    await user.click(screen.getByText('Brief', { selector: 'button' }))
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('closes the menu when Tab moves the focus out of it, and leaves the focus there', async () => {
    const user = userEvent.setup({ delay: null })
    mount({ threads, tours: walkthrough })
    await user.click(rail().getByRole('button', { name: 'Reorder Decisions' }))
    expect(screen.getByRole('menu', { name: 'Move Decisions' })).toBeTruthy()

    await user.tab()
    await user.tab()
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).not.toBe(
      rail().getByRole('button', { name: 'Reorder Decisions' }),
    )
  })

  it("moves between the menu's items with the arrow keys, without moving the section", async () => {
    const user = userEvent.setup({ delay: null })
    mount({ threads, tours: walkthrough })
    await user.click(rail().getByRole('button', { name: 'Reorder Interface changes' }))
    const menu = within(screen.getByRole('menu', { name: 'Move Interface changes' }))
    const before = sections()
    expect(document.activeElement).toBe(menu.getByRole('menuitem', { name: 'Move up' }))

    await user.keyboard('{ArrowDown}')
    expect(document.activeElement).toBe(menu.getByRole('menuitem', { name: 'Move down' }))
    await user.keyboard('{ArrowDown}')
    expect(document.activeElement).toBe(menu.getByRole('menuitem', { name: 'Move up' }))
    await user.keyboard('{ArrowUp}')
    expect(document.activeElement).toBe(menu.getByRole('menuitem', { name: 'Move down' }))
    expect(sections()).toEqual(before)
  })

  it('does not open the menu for the click that ends a drag', () => {
    mount({ threads, tours: walkthrough })
    const handle = rail().getByRole('button', { name: 'Reorder Findings' })
    const transfer = dataTransfer()
    fireEvent.dragStart(handle, { dataTransfer: transfer })
    fireEvent.dragEnd(handle, { dataTransfer: transfer })
    fireEvent.click(handle)
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('moves a section dropped on another into its place, with a line where it lands while dragged', () => {
    mount({ threads, tours: walkthrough })
    const transfer = dataTransfer()

    fireEvent.dragStart(rail().getByRole('button', { name: 'Reorder Findings' }), {
      dataTransfer: transfer,
    })
    expect(transfer.setData).toHaveBeenCalled()
    fireEvent.dragOver(screen.getByTestId('flow-section-decision'), { dataTransfer: transfer })
    expect(
      within(screen.getByTestId('flow-section-decision')).getByTestId('flow-section-drop-line')
        .className,
    ).toContain('-top-px')
    fireEvent.drop(screen.getByTestId('flow-section-decision'), { dataTransfer: transfer })

    expect(sections()).toEqual(['finding', 'decision', 'interface'])
    expect(screen.queryByTestId('flow-section-drop-line')).toBeNull()
    expect(screen.getByText('Findings moved to position 1 of 3')).toBeTruthy()
    expect(localStorage.getItem('diffity-flow-section-order')).toBe(
      '["finding","decision","interface"]',
    )
  })

  it('keeps the open item open, and walks the queue in the new order', async () => {
    const user = userEvent.setup({ delay: null })
    mount({ threads, tours: walkthrough }, '/diff?mode=flow&at=finding%3Amajor')
    expect(screen.getByText('Finding 1 of 2')).toBeTruthy()

    const transfer = dataTransfer()
    fireEvent.dragStart(rail().getByRole('button', { name: 'Reorder Interface changes' }), {
      dataTransfer: transfer,
    })
    fireEvent.dragOver(screen.getByTestId('flow-section-finding'), { dataTransfer: transfer })
    fireEvent.drop(screen.getByTestId('flow-section-finding'), { dataTransfer: transfer })

    expect(sections()).toEqual(['decision', 'finding', 'interface'])
    expect(screen.getByText('Finding 1 of 2')).toBeTruthy()
    expect(current()).toBe('P1The flag is always true.')
    await user.keyboard('p')
    expect(screen.getByText('Decision 1 of 1')).toBeTruthy()
    await user.keyboard('j')
    await user.keyboard('j')
    expect(screen.getByText('Finding 2 of 2')).toBeTruthy()
    await user.keyboard('j')
    expect(screen.getByText('Interface change 1 of 1')).toBeTruthy()
  })

  it('is kept for the next page, and has no handles with one section only', () => {
    mount({ threads, tours: walkthrough })
    const transfer = dataTransfer()
    fireEvent.dragStart(rail().getByRole('button', { name: 'Reorder Decisions' }), {
      dataTransfer: transfer,
    })
    fireEvent.dragOver(screen.getByTestId('flow-section-finding'), { dataTransfer: transfer })
    fireEvent.drop(screen.getByTestId('flow-section-finding'), { dataTransfer: transfer })
    cleanup()

    mount({ threads, tours: walkthrough })
    expect(sections()).toEqual(['interface', 'finding', 'decision'])
    cleanup()

    mount({ threads })
    expect(sections()).toEqual(['finding'])
    expect(rail().queryByRole('button', { name: /^Reorder/ })).toBeNull()
  })

  it('keeps a section this review has none of in its place when the others move', async () => {
    const user = userEvent.setup({ delay: null })
    mount({
      threads,
      tours: [{ ...tours[0], steps: [step('i1', 1, 'interface', 'run is exported')] }],
    })
    expect(sections()).toEqual(['interface', 'finding'])

    act(() => rail().getByRole('button', { name: 'Reorder Findings' }).focus())
    await user.keyboard('{ArrowUp}')
    expect(sections()).toEqual(['finding', 'interface'])
    expect(screen.getByText('Findings moved to position 1 of 2')).toBeTruthy()
    expect(localStorage.getItem('diffity-flow-section-order')).toBe(
      '["decision","finding","interface"]',
    )
  })
})

describe('the brief', () => {
  it('opens only the groups holding a finding, and mutes a part with nothing in it', async () => {
    const user = userEvent.setup({ delay: null })
    mount({ threads: [finding('one', 'src/view.ts', 2, 'P2: Check this.')] })

    const groups = within(screen.getByRole('list', { name: 'Groups' }))
    const src = groups.getAllByRole('button', { expanded: true })[0]
    expect(src.textContent).toMatch(/^src/)
    const tests = groups.getByRole('button', { name: /^Tests/ })
    expect(src.getAttribute('aria-expanded')).toBe('true')
    expect(tests.getAttribute('aria-expanded')).toBe('false')
    expect(groups.getByText('view.ts')).toBeTruthy()
    expect(groups.queryByText('core.test.ts')).toBeNull()
    expect(tests.textContent).toContain('No findings')

    await user.click(tests)
    expect(groups.getByText('core.test.ts')).toBeTruthy()

    expect(screen.getByText('0 decisions').closest('button')).toBeNull()
    expect(screen.getByText('1 finding').closest('button')).not.toBeNull()
  })

  it('uses the agent’s groups, with what they leave out under Other', () => {
    mount({
      threads: [],
      groups: [{ title: 'Running', files: ['src/core.ts', 'tests/core.test.ts'] }],
    })

    const groups = within(screen.getByRole('list', { name: 'Groups' }))
    expect(
      groups.getAllByRole('button').map(button => button.textContent?.replace(/No findings.*/, '')),
    ).toEqual(['Running', 'Other'])
  })

  it('says the review of the session is on GitHub, with a link to it', () => {
    const details: GitHubDetails = {
      prNumber: 7,
      prTitle: 'Make run return more',
      prUrl: 'https://github.com/acme/widgets/pull/7',
      prCreatedAt: '2026-12-01T00:00:00Z',
      headSha: 'abc1234567',
      commentCount: 0,
      prAuthor: 'octo-author',
      viewerDidAuthor: false,
      prBody: '',
      reviews: [],
    }
    const review = 'https://github.com/acme/widgets/pull/7#pullrequestreview-9'
    mount({
      threads,
      details,
      posted: { url: review, event: 'APPROVE', at: '2026-12-10T00:00:00Z' },
    })

    const line = screen.getByTestId('brief-posted')
    expect(line.textContent).toContain('Approved on GitHub.')
    expect(
      within(line).getByRole('link', { name: 'View the review on GitHub' }).getAttribute('href'),
    ).toBe(review)
    cleanup()

    mount({ threads, details, posted: { url: null, event: 'COMMENT', at: '2026-12-10T00:00:00Z' } })
    expect(screen.getByTestId('brief-posted').textContent).toContain('Comments posted on GitHub.')
    expect(
      screen.getByRole('link', { name: 'View the pull request on GitHub' }).getAttribute('href'),
    ).toBe(details.prUrl)
    cleanup()

    mount({ threads, details })
    expect(screen.queryByTestId('brief-posted')).toBeNull()
  })
})

describe('the pull request on the brief', () => {
  const details: GitHubDetails = {
    prNumber: 7,
    prTitle: 'Make run return more',
    prUrl: 'https://github.com/acme/widgets/pull/7',
    prCreatedAt: '2026-12-01T00:00:00Z',
    headSha: 'abc1234567',
    commentCount: 0,
    prAuthor: 'octo-author',
    viewerDidAuthor: false,
    prBody: 'One more is **needed**.\n\nSee the second paragraph.',
    reviews: [],
  }

  const BLOCK = { name: 'Pull request' }

  function block() {
    return screen.getByRole('region', BLOCK)
  }

  it('should keep its place while the details load, and then show the whole description', () => {
    mountChanging(threads, '/diff?mode=flow', { github: true, detailsLoading: true })
    expect(block().getAttribute('aria-busy')).toBe('true')

    act(() => setShownDetails(details))
    expect(block().getAttribute('aria-busy')).toBeNull()
    expect(block().textContent).toContain('octo-author writes:')
    expect(within(block()).getByText('needed').tagName).toBe('STRONG')
    expect(block().textContent).toContain('See the second paragraph.')
  })

  it('should say so when the details could not be loaded, and leave the rest of the brief as it is', () => {
    mount({ threads, github: true })
    expect(block().textContent).toMatch(/could not be loaded/)
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Make run return more')
    expect(screen.getByText('2 findings')).toBeTruthy()
  })

  it('should not be there on a session without a pull request', () => {
    mount({ threads })
    expect(screen.queryByRole('region', BLOCK)).toBeNull()
    expect(document.body.textContent).not.toMatch(/no description|No other reviews/)
  })
})

describe('the agent’s general comments', () => {
  function general(id: string, body: string, overrides: Partial<CommentThread> = {}) {
    return makeThread({
      id,
      sessionId: 's1',
      filePath: GENERAL_THREAD_FILE_PATH,
      startLine: 0,
      endLine: 0,
      comments: [makeComment({ id: `c-${id}`, body })],
      ...overrides,
    })
  }

  it('should show on the brief under the heading of the cards, in the order written', () => {
    const own = [
      makeComment({ id: 'c-own', body: 'Mine.', author: { name: 'Alice', type: 'user' } }),
    ]
    mount({
      threads: [
        ...threads,
        general('first', 'The change is **sound**.'),
        general('own', '', { comments: own }),
        general('closed', 'Taken back.', { status: 'dismissed' }),
        general('second', 'No issues in the tests.'),
      ],
    })

    const summary = screen.getByRole('region', { name: 'The agent’s summary' })
    expect(summary.textContent).toBe(
      'The agent’s summaryThe change is sound.No issues in the tests.',
    )
    const page = document.body.textContent
    const places = ['Look at these first', 'The agent’s summary', 'Start here'].map(text =>
      page.indexOf(text),
    )
    expect(places).toEqual(places.toSorted((a, b) => a - b))
    expect(places).not.toContain(-1)
  })

  it('should leave no trace on the brief when the agent wrote none', () => {
    mount({ threads })
    expect(screen.queryByText('The agent’s summary')).toBeNull()
  })
})

describe('the brief before an agent has reviewed the change', () => {
  const none = { state: 'none', queuedAt: null, startedAt: null, doneAt: null, note: '' } as const

  it('says so, shows no counts, and does not call a group clean', async () => {
    const user = userEvent.setup({ delay: null })
    mount({ threads: [], infoExtra: { review: none } })

    expect(screen.getByTestId('not-reviewed').textContent).toBe(
      'No agent has reviewed this change yet.',
    )
    expect(screen.queryByText('Look at these first')).toBeNull()
    expect(screen.queryByText('0 findings')).toBeNull()
    expect(screen.queryByText('0 decisions')).toBeNull()
    expect(screen.queryByText('0 interface changes')).toBeNull()
    const groups = within(screen.getByRole('list', { name: 'Groups' }))
    expect(groups.queryByText('No findings')).toBeNull()

    await user.click(groups.getByRole('button', { name: /^src/ }))
    expect(groups.getByRole('button', { name: 'src/core.ts' })).toBeTruthy()
  })

  it('offers to ask the agent diffity can reach, and the plain diff', async () => {
    const user = userEvent.setup({ delay: null })
    const onRequestReview = vi.fn<() => void>()
    const onOpenDiff = vi.fn<() => void>()
    mount({ threads: [], infoExtra: { review: none }, onRequestReview, onOpenDiff })

    const next = within(screen.getByTestId('review-next-step'))
    await user.click(next.getByRole('button', { name: 'Ask your agent to review' }))
    await user.click(next.getByRole('button', { name: 'Read the plain diff' }))
    expect(onRequestReview).toHaveBeenCalledTimes(1)
    expect(onOpenDiff).toHaveBeenCalledTimes(1)
  })

  it('says how to get a review when no agent can be asked', () => {
    mount({
      threads: [],
      agentReachable: false,
      infoExtra: { review: none },
      onRequestReview: vi.fn<() => void>(),
    })

    const next = screen.getByTestId('review-next-step')
    expect(within(next).queryByRole('button', { name: 'Ask your agent to review' })).toBeNull()
    expect(next.textContent).toContain(
      'ask an agent that has the diffity connector, in a chat: “Review this change with diffity”',
    )
    expect(within(next).getByRole('button', { name: 'Read the plain diff' })).toBeTruthy()
  })

  it('names the session to review when it has no pull request and the server hosts it', () => {
    served.base = '/s/s1'
    try {
      mount({
        threads: [],
        agentReachable: false,
        infoExtra: { review: none },
        onRequestReview: vi.fn<() => void>(),
      })
      expect(screen.getByTestId('review-next-step').textContent).toContain(
        `“Review ${globalThis.location.origin}/s/s1/diff?mode=flow with diffity”`,
      )
    } finally {
      served.base = ''
    }
  })

  it('shows the counts once an agent has left a finding', () => {
    mount({
      threads: [finding('one', 'src/view.ts', 2, 'P2: Check this.')],
      infoExtra: { review: none },
    })

    expect(screen.queryByTestId('not-reviewed')).toBeNull()
    expect(screen.getByText('1 finding')).toBeTruthy()
  })

  it("keeps saying so next to the count of the reader's own comment", () => {
    const own = makeThread({
      id: 'own',
      sessionId: 's1',
      filePath: 'src/view.ts',
      startLine: 2,
      endLine: 2,
      comments: [
        makeComment({ id: 'c-own', body: 'Why this?', author: { name: 'Me', type: 'user' } }),
      ],
    })
    mount({ threads: [own], infoExtra: { review: none } })

    expect(screen.getByTestId('not-reviewed')).toBeTruthy()
    expect(screen.getByText('0 findings · 1 of your comments')).toBeTruthy()
    expect(
      within(screen.getByRole('list', { name: 'Groups' })).queryByText('No findings'),
    ).toBeNull()
  })

  it('counts a dismissed finding of an agent as a review', () => {
    mount({
      threads: [{ ...finding('one', 'src/view.ts', 2, 'P2: Check this.'), status: 'dismissed' }],
      infoExtra: { review: none },
    })

    expect(screen.queryByTestId('not-reviewed')).toBeNull()
    expect(screen.getByText('1 finding')).toBeTruthy()
  })

  it('shows the counts for a review carried from an older head', () => {
    const update = {
      previousHead: 'a'.repeat(40),
      commits: [],
      moreCommits: 0,
      rewritten: false,
      stepsRemoved: 0,
    }
    mount({
      threads: [],
      infoExtra: { review: { ...none, update: { previousHead: update.previousHead } }, update },
    })

    expect(screen.queryByTestId('not-reviewed')).toBeNull()
    expect(screen.getByText('0 findings')).toBeTruthy()
  })

  it('shows the counts of a finished review that found nothing', () => {
    mount({ threads: [], infoExtra: { review: { ...none, state: 'done' } } })

    expect(screen.queryByTestId('not-reviewed')).toBeNull()
    expect(screen.getByText('0 findings')).toBeTruthy()
    expect(
      within(screen.getByRole('list', { name: 'Groups' })).getAllByText('No findings').length,
    ).toBeGreaterThan(0)
  })
})

function cells(row: Element): string[] {
  return [...row.querySelectorAll('td')].map(cell => cell.textContent?.trim() ?? '').filter(Boolean)
}

describe('the place in the flow', () => {
  it.each([
    { screen: 'the brief', url: '/diff?mode=flow', where: 'Brief' },
    { screen: 'an item', url: '/diff?mode=flow&at=step:d1', where: 'Decision 1 of 1' },
    { screen: 'the Post screen', url: '/diff?mode=flow&at=post', where: 'Post' },
  ])('should lead back to Sessions from $screen', ({ url, where }) => {
    mount({ threads, tours }, url)
    const nav = within(screen.getByRole('navigation', { name: 'Where you are' }))
    expect(nav.getByRole('link', { name: 'Sessions' }).getAttribute('href')).toBe('/')
    expect(nav.getByText(where).getAttribute('aria-current')).toBe('page')
  })

  it('is in the URL, so Back steps through the screens', async () => {
    const user = userEvent.setup({ delay: null })
    const router = mount({ threads }, '/diff?mode=flow&ref=work')

    await user.click(screen.getByRole('button', { name: /Start here/ }))
    await user.keyboard('j')
    expect(screen.getByText('Finding 2 of 2')).toBeTruthy()
    expect(Object.fromEntries(new URLSearchParams(router.state.location.search))).toEqual({
      mode: 'flow',
      ref: 'work',
      at: 'finding:minor',
    })

    await act(() => router.navigate(-1))
    expect(screen.getByText('Finding 1 of 2')).toBeTruthy()
    await act(() => router.navigate(-1))
    expect(current()).toBe('Brief')
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Make run return more')
  })

  it('opens a link to an item on that item, and one to an item no longer there on the brief', () => {
    mount({ threads }, '/diff?mode=flow&at=finding%3Aminor')
    expect(screen.getByText('Finding 2 of 2')).toBeTruthy()
    cleanup()

    mount({ threads }, '/diff?mode=flow&at=finding%3Agone')
    expect(current()).toBe('Brief')
  })

  it('names the item that took the place of one that left the queue, so coming back finds it', async () => {
    const router = mountChanging(threads, '/diff?mode=flow&at=finding%3Amajor')
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('The flag is always true.')

    act(() => setShownThreads([threads[0]]))
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('The name is vague.')
    await waitFor(() =>
      expect(new URLSearchParams(router.state.location.search).get('at')).toBe('finding:minor'),
    )
    expect(router.state.historyAction).toBe('REPLACE')

    const left = `${router.state.location.pathname}${router.state.location.search}`
    cleanup()
    mount({ threads: [threads[0]] }, left)
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('The name is vague.')
  })

  it('names the post screen when the last item left the queue while shown', async () => {
    const router = mountChanging([threads[1]], '/diff?mode=flow&at=finding%3Amajor')
    act(() => setShownThreads([]))
    expect(current()).toBe('Post')
    await waitFor(() =>
      expect(new URLSearchParams(router.state.location.search).get('at')).toBe('post'),
    )
  })

  it('goes on to posting, not back to the item before, when the last of several items left the queue', async () => {
    const router = mountChanging(threads, '/diff?mode=flow&at=finding%3Aminor')
    expect(screen.getByText('Finding 2 of 2')).toBeTruthy()

    act(() => setShownThreads([threads[1]]))
    expect(current()).toBe('Post')
    await waitFor(() =>
      expect(new URLSearchParams(router.state.location.search).get('at')).toBe('post'),
    )
  })

  it('shows the item after the one that left when an earlier item left with it', async () => {
    const third = finding('third', 'src/view.ts', 3, 'P3: Another one. More.')
    const router = mountChanging([...threads, third], '/diff?mode=flow&at=finding%3Aminor')
    expect(screen.getByText('Finding 2 of 3')).toBeTruthy()

    act(() => setShownThreads([third]))
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Another one.')
    await waitFor(() =>
      expect(new URLSearchParams(router.state.location.search).get('at')).toBe('finding:third'),
    )
  })

  it('goes on to posting, past the decided items after it, when the shown item left the queue', async () => {
    const third = finding('third', 'src/view.ts', 3, 'P3: Another one. More.')
    saveDecided('s1', ['finding:third'])
    const router = mountChanging([...threads, third], '/diff?mode=flow&at=finding%3Aminor')
    expect(screen.getByText('Finding 2 of 3')).toBeTruthy()

    act(() => setShownThreads([threads[1], third]))
    expect(current()).toBe('Post')
    await waitFor(() =>
      expect(new URLSearchParams(router.state.location.search).get('at')).toBe('post'),
    )
  })

  it('opens the post screen from the URL', () => {
    mount({ threads }, '/diff?mode=flow&at=post')
    expect(current()).toBe('Post')
  })
})

describe('the scroll position of the flow', () => {
  it('should start at the top on every screen', async () => {
    const user = userEvent.setup({ delay: null })
    const onPr = { ...finding('sent', 'src/core.ts', 1, 'P3: Sent.'), submittedAt: '2026-12-02' }
    const router = mount({ threads: [...threads, onPr], tours })

    // Two findings, the decision, posting, and the threads on the pull request, then back to the brief.
    for (const go of [
      () => user.keyboard('j'),
      () => user.keyboard('j'),
      () => user.keyboard('k'),
      () => user.keyboard('j'),
      () => user.click(rail().getByRole('button', { name: /Already on the PR/ })),
      () => user.click(rail().getByRole('button', { name: /^Brief/ })),
    ]) {
      const before = router.state.location.search
      scroller().scrollTop = 500
      await go()
      expect(router.state.location.search).not.toBe(before)
      expect(scroller().scrollTop).toBe(0)
    }
  })

  it('should stay when the shown item is fetched again, and when a form opens', async () => {
    const user = userEvent.setup({ delay: null })
    mountChanging(threads, '/diff?mode=flow&at=finding%3Amajor')
    scroller().scrollTop = 500

    act(() => setShownThreads(threads.map(thread => ({ ...thread }))))
    expect(scroller().scrollTop).toBe(500)

    await user.keyboard('q')
    expect(screen.getByPlaceholderText('What do you want to know?')).toBeTruthy()
    expect(scroller().scrollTop).toBe(500)
  })

  it('should go to the top when the next item takes the place of one that left the queue, and not again once the address names it', async () => {
    const router = mountChanging(threads, '/diff?mode=flow&at=finding%3Amajor')
    const written: { top: number; at: string | null }[] = []
    Object.defineProperty(scroller(), 'scrollTop', {
      set: (top: number) => {
        written.push({ top, at: at() })
      },
    })

    function at(): string | null {
      return new URLSearchParams(router.state.location.search).get('at')
    }

    act(() => setShownThreads([threads[0]]))
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('The name is vague.')
    await waitFor(() => expect(at()).toBe('finding:minor'))
    expect(written).toEqual([{ top: 0, at: 'finding:major' }])
  })

  it('should start at the top of an item the reader left with a form open, with the form closed', async () => {
    const user = userEvent.setup({ delay: null })
    mount({ threads }, '/diff?mode=flow&at=finding%3Amajor')
    await user.keyboard('q')
    await user.click(screen.getByRole('button', { name: /Decide later/ }))

    await user.keyboard('p')
    expect(screen.getByText('Finding 1 of 2')).toBeTruthy()
    expect(screen.queryByPlaceholderText('What do you want to know?')).toBeNull()
  })
})

describe('the buttons of an item', () => {
  it.each([
    {
      name: 'a finding',
      at: 'finding%3Amajor',
      buttons: ['Keep for the PR', 'Not a problem', 'Ask the agent', 'Decide later'],
    },
    {
      name: 'a decision',
      at: 'step%3Ad1',
      buttons: ['Agree', 'Question the author', 'Ask the agent', 'Decide later'],
    },
  ])('should stay at the bottom of the view for $name', ({ at, buttons }) => {
    mount({ threads, tours }, `/diff?mode=flow&at=${at}`)

    const bar = screen.getByTestId('item-actions')
    expect(
      within(bar)
        .getAllByRole('button')
        .map(button => button.firstChild?.textContent),
    ).toEqual(buttons)
    expect([...bar.classList]).toEqual(expect.arrayContaining(['sticky', 'bottom-0']))
  })

  it.each([
    { button: 'Question the author', send: 'Comment' },
    { button: 'Ask the agent', send: 'Ask the agent' },
  ])(
    'should bring the form of $button into view with its send button',
    async ({ button, send }) => {
      const user = userEvent.setup({ delay: null })
      mount({ threads: [], tours }, '/diff?mode=flow&at=step%3Ad1')

      await user.click(
        within(screen.getByTestId('item-actions')).getByRole('button', { name: button }),
      )

      expect(scrolledTo).toHaveLength(1)
      const [form] = scrolledTo
      expect(form.contains(document.activeElement)).toBe(true)
      expect(form.textContent).toContain(send)
    },
  )
})

describe('a group in the brief', () => {
  it('lists its findings with their detail, and goes to one', async () => {
    const user = userEvent.setup({ delay: null })
    mount({
      threads: [finding('one', 'src/view.ts', 2, 'P2: Check this. The flag never turns **off**.')],
    })

    const list = within(screen.getByRole('list', { name: 'Findings in src/view.ts' }))
    expect(list.getByText('Check this.')).toBeTruthy()
    expect(list.getByText('off').tagName).toBe('STRONG')
    await user.click(list.getByRole('button', { name: /Review this finding/ }))

    expect(screen.getByText('Finding 1 of 1')).toBeTruthy()
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Check this.')
  })

  it('names the findings behind each severity chip, also once collapsed', async () => {
    const user = userEvent.setup({ delay: null })
    mount({
      threads: [
        finding('a', 'src/view.ts', 2, 'P1: The flag is always true.'),
        finding('b', 'src/core.ts', 1, 'P1: The name is vague.'),
        finding('c', 'src/core.ts', 3, 'P3: A nit.'),
      ],
    })

    const groups = within(screen.getByRole('list', { name: 'Groups' }))
    const header = groups.getAllByRole('button', { expanded: true })[0]
    await user.click(header)
    expect(header.getAttribute('aria-expanded')).toBe('false')
    expect(
      [...header.querySelectorAll('[title]')].map(chip => [
        chip.textContent,
        chip.getAttribute('title'),
      ]),
    ).toEqual([
      ['P1', 'The name is vague.\nThe flag is always true.'],
      ['P3', 'A nit.'],
    ])
  })

  it('should count what is on the pull request, dismissed, decided and changed in it, and say No findings only when it has none at all', () => {
    const sent = { submittedAt: '2026-12-02T00:00:00Z' }
    mount({
      tours: [
        {
          ...tours[0],
          steps: [
            step('d1', 1, 'decision', 'run returns one more'),
            step('d2', 2, 'decision', 'run adds after the return'),
            { ...step('i1', 3, 'interface', 'shown is exported'), filePath: 'src/view.ts' },
            { ...step('stop', 4, 'stop', 'the test'), filePath: 'tests/core.test.ts' },
          ],
        },
      ],
      threads: [
        { ...finding('sent', 'src/core.ts', 1, 'P1: Sent.'), ...sent },
        { ...finding('also-sent', 'src/view.ts', 1, 'P2: Sent too.'), ...sent },
        { ...finding('sent-last', 'src/view.ts', 3, 'P3: Sent last.'), ...sent },
        finding('open', 'src/view.ts', 2, 'P1: The flag is always true.'),
      ],
      groups: [
        { title: 'Sent', files: ['src/core.ts'] },
        { title: 'Both', files: ['src/view.ts'] },
        { title: 'Neither', files: ['tests/core.test.ts'] },
      ],
    })

    const groups = within(screen.getByRole('list', { name: 'Groups' }))
    const headers = ['Sent', 'Both', 'Neither'].map(title =>
      [...groups.getByRole('button', { name: new RegExp(`^${title}`) }).querySelectorAll('span')]
        .map(part => part.textContent)
        .slice(1),
    )
    expect(headers).toEqual([
      ['1 on the PR', '2 decisions', '2 lines · 1 file'],
      ['P1', '2 on the PR', '1 interface change', '1 line · 1 file'],
      ['No findings', '1 line · 1 file', '1 file not shown'],
    ])
  })

  it('should say how many findings were dismissed when it has no other', () => {
    mount({
      threads: [
        { ...finding('gone', 'src/core.ts', 1, 'P2: Not so.'), status: 'dismissed' },
        { ...finding('also-gone', 'src/view.ts', 1, 'P2: Nor this.'), status: 'dismissed' },
        finding('open', 'src/view.ts', 2, 'P1: The flag is always true.'),
      ],
      groups: [
        { title: 'Dismissed', files: ['src/core.ts'] },
        { title: 'Open', files: ['src/view.ts'] },
      ],
    })

    const groups = within(screen.getByRole('list', { name: 'Groups' }))
    const dismissed = groups.getByRole('button', { name: /^Dismissed/ })
    expect(dismissed.textContent).toContain('1 dismissed')
    expect(dismissed.textContent).not.toContain('No findings')
    const open = groups.getByRole('button', { name: /^Open/ })
    expect(open.textContent).not.toMatch(/dismissed|No findings/)
  })

  it("shows a small file's change in place, and can open it in the diff", async () => {
    const user = userEvent.setup({ delay: null })
    mount({ threads: [] })

    const groups = within(screen.getByRole('list', { name: 'Groups' }))
    await user.click(groups.getByRole('button', { name: /^src/ }))
    const row = groups.getByRole('button', { name: 'src/view.ts' })
    expect(row.getAttribute('aria-expanded')).toBe('false')
    await user.click(row)

    const change = screen.getByRole('region', { name: 'Change in src/view.ts' })
    expect(row.getAttribute('aria-expanded')).toBe('true')
    expect([...change.querySelectorAll('tr')].map(cells)).toEqual([
      ['1', '1', 'export const view = 1;'],
      ['2', '+', 'export const shown = true;'],
      ['2', '3', 'const x = 1;'],
      ['3', '4', 'const y = 2;'],
    ])
    expect(within(change).getByRole('button', { name: 'Open in the diff' })).toBeTruthy()
  })

  it("shows the agent's note and example without being opened", () => {
    mount({
      threads: [],
      groups: [
        {
          title: 'Running',
          files: ['src/core.ts', 'tests/core.test.ts'],
          note: 'run returns one more.',
          example: { file: 'src/core.ts', line: 3 },
        },
        { title: 'View', files: ['src/view.ts'], example: { file: 'src/view.ts', line: 30 } },
      ],
    })

    const groups = screen.getByRole('list', { name: 'Groups' })
    expect(within(groups).queryAllByRole('button', { expanded: true })).toHaveLength(0)
    expect(within(groups).getByText('run returns one more.')).toBeTruthy()
    const examples = groups.querySelectorAll('figure')
    expect(examples).toHaveLength(1)
    expect(examples[0].querySelector('figcaption')?.textContent).toBe('For example, in core.ts')
    expect([...examples[0].querySelectorAll('tr')].map(cells)).toEqual([
      ['3', '-', 'return a;'],
      ['3', '+', 'return a + 1;'],
    ])
  })
})

describe('the files the steps do not show', () => {
  const groups = [
    { title: 'Running', files: ['src/core.ts', 'src/view.ts'] },
    { title: 'Around it', files: ['tests/core.test.ts'] },
  ]
  const walkthrough: Tour[] = [
    {
      ...tours[0],
      steps: [
        step('d1', 1, 'decision', 'run returns one more'),
        { ...step('i1', 2, 'interface', 'run is public'), sortOrder: 2 },
        {
          ...step('stop', 3, 'stop', 'Calls run once.'),
          filePath: 'tests/core.test.ts',
          startLine: 1,
          endLine: 2,
        },
      ],
    },
  ]
  const onCore = [finding('minor', 'src/core.ts', 1, 'P3: The name is vague. Rename it.')]
  const details: GitHubDetails = {
    prNumber: 7,
    prTitle: 'Make run return more',
    prUrl: 'https://github.com/acme/widgets/pull/7',
    prCreatedAt: '2026-12-01T00:00:00Z',
    headSha: 'abc1234567',
    commentCount: 0,
    prAuthor: 'octo-author',
    viewerDidAuthor: false,
    prBody: '',
    reviews: [],
  }
  const everyFile = new Set(['src/core.ts', 'src/view.ts', 'tests/core.test.ts'])

  async function approved(): Promise<Response> {
    return Response.json({
      submitted: 0,
      submittedThreadIds: [],
      commentIds: [],
      skipped: 0,
      failed: 0,
      errors: [],
      commitSha: details.headSha,
    })
  }

  function groupHeader(title: string): string {
    return (
      within(screen.getByRole('list', { name: 'Groups' })).getByRole('button', {
        name: new RegExp(`^${title}`),
      }).textContent ?? ''
    )
  }

  it('should be counted on the brief and in each group, marked in an opened one, and reached from a link', async () => {
    const user = userEvent.setup({ delay: null })
    const onOpenNotShown = vi.fn<() => void>()
    mount({ threads: onCore, tours: walkthrough, groups, onOpenNotShown })

    expect(screen.getByTestId('coverage').textContent).toBe(
      'The steps show parts of 1 of 3 files. See the other 2 →',
    )
    expect(groupHeader('Running')).toMatch(/2 files1 file not shown$/)
    expect(groupHeader('Around it')).toMatch(/1 file1 file not shown$/)
    const row = screen.getByRole('button', { name: 'src/view.ts' }).closest('li')
    expect(row?.textContent).toBe('src/view.tsnot shown')
    expect(screen.getByRole('button', { name: 'src/core.ts' }).closest('li')?.textContent).toMatch(
      /^src\/core\.ts(?!not shown|viewed)/,
    )

    await user.click(screen.getByRole('button', { name: 'See the other 2 →' }))
    expect(onOpenNotShown).toHaveBeenCalledOnce()
  })

  it('should drop from every count of the brief once marked viewed', () => {
    mount({ threads: onCore, tours: walkthrough, groups, viewed: new Set(['src/view.ts']) })
    expect(screen.getByTestId('coverage').textContent).toBe(
      'The steps show parts of 1 of 3 files, and you marked 1 more viewed. See the other 1 →',
    )
    expect(groupHeader('Running')).toMatch(/2 files$/)
    expect(screen.getByRole('button', { name: 'src/view.ts' }).closest('li')?.textContent).toBe(
      'src/view.tsviewed',
    )
    cleanup()

    mount({ threads: onCore, tours: walkthrough, groups, viewed: everyFile })
    expect(screen.getByTestId('coverage').textContent).toBe(
      'All 3 files are covered by a step or marked viewed.',
    )
    expect(document.body.textContent).not.toContain('not shown')
  })

  it.each(['none', 'reviewing'] as const)(
    'should not be mentioned while the review is %s',
    state => {
      mount({
        threads: [],
        tours: [],
        infoExtra: {
          review: { state, queuedAt: null, startedAt: null, doneAt: null, note: '' },
        },
      })
      expect(screen.getByRole('list', { name: 'Groups' })).toBeTruthy()
      expect(screen.queryByTestId('coverage')).toBeNull()
      expect(document.body.textContent).not.toContain('not shown')
    },
  )

  it('should be listed on the post screen by group once asked for, each opening the diff there', async () => {
    const user = userEvent.setup({ delay: null })
    const onOpenInDiff = vi.fn<(target: DiffTarget) => void>()
    mount({ threads: onCore, tours: walkthrough, groups, onOpenInDiff }, '/diff?mode=flow&at=post')

    const open = within(screen.getByRole('region', { name: 'Still open' }))
    expect(open.getByText('2 files not shown')).toBeTruthy()
    expect(open.queryByRole('list', { name: 'Files not shown' })).toBeNull()

    const toggle = open.getByRole('button', { name: 'Show them →' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    await user.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    // In the review order, which starts with the file of the walkthrough's reading stop.
    const list = open.getByRole('list', { name: 'Files not shown' })
    expect([...list.children].map(group => group.textContent)).toEqual([
      'Around ittests/core.test.tsCalls run once.',
      'Runningsrc/view.ts',
    ])

    await user.click(open.getByRole('button', { name: 'src/view.ts' }))
    expect(onOpenInDiff).toHaveBeenCalledExactlyOnceWith({ filePath: 'src/view.ts' })
    await user.click(toggle)
    expect(open.queryByRole('list', { name: 'Files not shown' })).toBeNull()
  })

  it('should list the undecided decisions and interface changes on the post screen, each opening its item', async () => {
    saveDecided('s1', ['step:i1'])
    const user = userEvent.setup({ delay: null })
    mount({ threads, tours: walkthrough, viewed: everyFile }, '/diff?mode=flow&at=post')

    expect(
      screen.getByText(
        'You decided 0 of 2 findings, 0 of 1 decision, and 1 of 1 interface change.',
      ),
    ).toBeTruthy()
    const open = within(screen.getByRole('region', { name: 'Still open' }))
    expect(open.getAllByRole('listitem').map(entry => entry.textContent)).toEqual([
      'Decisionrun returns one more',
      '2 findings, listed below',
    ])
    await user.click(open.getByRole('button', { name: 'run returns one more' }))
    expect(current()).toContain('run returns one more')
  })

  it('should say what an approval leaves open, and approve with one click all the same', async () => {
    answer = (method, path) =>
      method === 'POST' && path === '/api/github/create-review' ? approved() : undefined
    const user = userEvent.setup({ delay: null })
    mount({ threads: onCore, tours: walkthrough, details }, '/diff?mode=flow&at=post')

    const note = screen.getByTestId('approve-note')
    expect(note.getAttribute('aria-live')).toBe('polite')
    expect(note.textContent).toBe('')
    const reviewType = within(screen.getByRole('group', { name: 'Review type' }))
    await user.click(reviewType.getByRole('button', { name: 'Approve' }))
    expect(note.textContent).toBe(
      'You approve with 1 finding, 1 decision, and 1 interface change undecided, and 2 files not shown.',
    )

    const approve = screen.getAllByRole<HTMLButtonElement>('button', { name: 'Approve' })[1]
    expect(approve.disabled).toBe(false)
    await user.click(approve)
    await waitFor(() =>
      expect(requests).toContainEqual(
        expect.objectContaining({
          path: '/api/github/create-review',
          body: expect.objectContaining({ event: 'APPROVE' }),
        }),
      ),
    )
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('should leave nothing to say on the post screen once everything is decided and every file is viewed', async () => {
    saveDecided('s1', ['step:d1', 'step:i1', 'finding:minor'])
    const user = userEvent.setup({ delay: null })
    mount(
      { threads: onCore, tours: walkthrough, details, viewed: everyFile },
      '/diff?mode=flow&at=post',
    )

    expect(
      screen.getByText('You decided 1 of 1 finding, 1 of 1 decision, and 1 of 1 interface change.'),
    ).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Still open' })).toBeNull()
    await user.click(
      within(screen.getByRole('group', { name: 'Review type' })).getByRole('button', {
        name: 'Approve',
      }),
    )
    expect(document.body.textContent).not.toContain('You approve with')
  })
})

describe('threads already on the pull request', () => {
  const details: GitHubDetails = {
    prNumber: 7,
    prTitle: 'Make run return more',
    prUrl: 'https://github.com/acme/widgets/pull/7',
    prCreatedAt: '2026-12-01T00:00:00Z',
    headSha: 'abc',
    commentCount: 3,
    prAuthor: 'Octo-Author',
    viewerDidAuthor: false,
    prBody: '',
    reviews: [],
  }

  function fromGitHub(
    id: string,
    filePath: string,
    line: number,
    body: string,
    author: string,
  ): CommentThread {
    return {
      ...makeThread({
        id,
        sessionId: 's1',
        filePath,
        startLine: line,
        endLine: line,
        comments: [makeComment({ id: `c-${id}`, body, author: { name: author, type: 'user' } })],
      }),
      githubCommentId: 100,
    }
  }

  const copilot = fromGitHub(
    'copilot',
    'src/view.ts',
    2,
    'P2: Copilot says the flag never turns off. Consider a toggle.',
    'Copilot',
  )
  const plain = fromGitHub('plain', 'src/view.ts', 3, 'Nice change.', 'reviewer')
  const authorsReply = fromGitHub(
    'reply',
    'src/core.ts',
    3,
    'Fixed in the next commit.',
    'octo-author',
  )
  const posted = {
    ...finding('posted', 'src/core.ts', 1, 'P3: Mine, sent already.'),
    submittedAt: '2026-12-02T00:00:00Z',
  }
  const all = [...threads, copilot, plain, authorsReply, posted]

  it('should count the agent’s findings in the brief, with chips for the ones to decide on only, and lead to the rest from one line', async () => {
    const user = userEvent.setup({ delay: null })
    const router = mount({ threads: all, details })

    const card = screen.getByText('3 findings').closest('button')
    expect(
      [...(card?.querySelectorAll('.rounded-full') ?? [])].map(chip => chip.textContent),
    ).toEqual(['1 P1', '1 P3'])
    expect(card?.textContent).toContain('1 on the PR')

    await user.click(
      screen.getByRole('button', {
        name: '4 comments already on the pull request, 1 by the author',
      }),
    )
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
      'Already on the pull request',
    )
    expect(new URLSearchParams(router.state.location.search).get('at')).toBe('on-pr')
  })

  it('keeps them out of the queue, behind one rail entry that is read once opened', async () => {
    const user = userEvent.setup({ delay: null })
    mount({ threads: all, details })

    expect(
      rail()
        .getAllByRole('button')
        .map(button => button.textContent),
    ).toEqual([
      'Brief',
      'P1The flag is always true.',
      'P3The name is vague.',
      'Already on the PR · 4',
      'Post',
    ])
    await user.click(rail().getByRole('button', { name: /Already on the PR/ }))
    expect(rail().getByRole('button', { name: /Already on the PR/ }).textContent).toBe(
      'Already on the PR · 4read',
    )
    expect(
      JSON.parse(localStorage.getItem('diffity-flow') ?? '{}').entries.s1.decided.toSorted(),
    ).toEqual(['on-pr:copilot:1', 'on-pr:plain:1', 'on-pr:reply:1'])

    cleanup()
    mount({
      threads: [...all, fromGitHub('later', 'src/view.ts', 1, 'One more.', 'reviewer')],
      details,
    })
    expect(rail().getByRole('button', { name: /Already on the PR/ }).textContent).toBe(
      'Already on the PR · 5',
    )
  })

  it('should not tell a guest that they posted what the owner of the review did', () => {
    mount({ threads: all, details, readOnly: true }, '/diff?mode=flow&at=on-pr')

    const [posted] = screen.getAllByRole('article')
    expect(within(posted).getByText('posted from this review')).toBeTruthy()
    expect(screen.queryByText('posted by you')).toBeNull()
    expect(JSON.parse(localStorage.getItem('diffity-flow') ?? '{}').entries.s1.decided).toContain(
      'on-pr:posted:1',
    )
  })

  it('lists them by file in diff order, with who wrote them, and only reads them', async () => {
    const user = userEvent.setup({ delay: null })
    mount({ threads: all, details }, '/diff?mode=flow&at=on-pr')

    expect(
      screen.getByText(
        'Comments the author, other reviewers, and you have posted. Nothing here is posted again.',
      ),
    ).toBeTruthy()
    const files = screen
      .getAllByRole('region')
      .filter(region => region.tagName === 'SECTION' && region.querySelector('h2'))
    expect(files.map(region => region.getAttribute('aria-label'))).toEqual([
      'src/core.ts',
      'src/view.ts',
    ])
    const blocks = screen.getAllByRole('article')
    expect(blocks.map(block => block.getAttribute('aria-label'))).toEqual([
      'src/core.ts:1',
      'src/core.ts:3',
      'src/view.ts:2',
      'src/view.ts:3',
    ])
    expect(within(blocks[0]).getByText('posted by you')).toBeTruthy()
    expect(within(blocks[1]).getByText('by octo-author, the author')).toBeTruthy()
    expect(within(blocks[1]).getByText('Fixed in the next commit.')).toBeTruthy()
    expect(within(blocks[2]).getByText('by Copilot')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Keep for the PR|Seen|Not a problem/ })).toBeNull()
    expect(rail().queryByText('decided')).toBeNull()

    const showCode = within(blocks[2]).getByRole('button', { name: 'Show the code' })
    expect(within(blocks[2]).queryByRole('region', { name: 'Code' })).toBeNull()
    await user.click(showCode)
    expect(showCode.getAttribute('aria-expanded')).toBe('true')
    expect(within(blocks[2]).getByRole('region', { name: 'Code' }).textContent).toContain(
      'export const shown = true;',
    )

    await user.click(within(blocks[2]).getByRole('button', { name: 'Ask the agent' }))
    expect(within(blocks[2]).getByPlaceholderText('What do you want to know?')).toBeTruthy()
  })

  it('is skipped by j and p, and counts only findings in the queue and on the post screen', async () => {
    const user = userEvent.setup({ delay: null })
    mount({ threads: all, details }, '/diff?mode=flow&at=finding%3Aminor')

    expect(screen.getByText('Finding 2 of 2')).toBeTruthy()
    await user.keyboard('k')
    expect(current()).toBe('Post')
    // One of the two findings in the queue, and the agent's finding that was posted.
    expect(screen.getByText('You decided 2 of 3 findings.')).toBeTruthy()
    await user.keyboard('p')
    expect(screen.getByText('Finding 2 of 2')).toBeTruthy()
  })

  it('are not rows on the post screen, which leads to them from one line', async () => {
    saveDecided('s1', ['finding:minor', 'finding:major'])
    const user = userEvent.setup({ delay: null })
    mount({ threads: all, details }, '/diff?mode=flow&at=post')

    const list = within(screen.getByRole('list', { name: 'Findings' }))
    const rows = list.getAllByRole('listitem')
    expect(rows.map(row => row.textContent)).toEqual([
      expect.stringContaining('The flag is always true.'),
      expect.stringContaining('The name is vague.'),
    ])
    // The screen offers Continue on GitHub; the rows say nothing of GitHub.
    expect(list.queryByText(/on GitHub|already posted|Copilot says/)).toBeNull()
    expect(screen.queryByText(/already posted|Copilot says/)).toBeNull()
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
      '2 comments ready for the PR',
    )
    expect(screen.queryByText(/in the next step/)).toBeNull()

    await user.click(
      screen.getByRole('button', {
        name: '4 comments already on the pull request, 1 by the author',
      }),
    )
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
      'Already on the pull request',
    )
  })

  it('keeps posting open with nothing new to post, as for an approval', async () => {
    const user = userEvent.setup({ delay: null })
    mount({ threads: [copilot], details }, '/diff?mode=flow&at=post')

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('No new comments for the PR')
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Post summary' }).disabled).toBe(
      true,
    )
    await user.click(
      within(screen.getByRole('group', { name: 'Review type' })).getByRole('button', {
        name: 'Approve',
      }),
    )
    expect(screen.getAllByRole<HTMLButtonElement>('button', { name: 'Approve' })[1].disabled).toBe(
      false,
    )
    expect(screen.queryByRole('list', { name: 'Findings' })).toBeNull()
    expect(
      screen.getByRole('button', { name: '1 comment already on the pull request' }),
    ).toBeTruthy()
  })

  function withReply(id: string): CommentThread[] {
    const reply = makeComment({
      id: 'c-reply',
      body: 'Agreed.',
      createdAt: '2026-12-04T00:00:00Z',
    })
    return all.map(thread =>
      thread.id === id ? { ...thread, comments: [...thread.comments, reply] } : thread,
    )
  }

  it.each([
    { change: 'a reply to another reviewer', next: withReply('copilot'), count: 4 },
    { change: 'a reply to the author', next: withReply('reply'), count: 4 },
    { change: 'a reply to what the reader posted', next: withReply('posted'), count: 4 },
    {
      change: 'a new thread by the author',
      next: [...all, { ...authorsReply, id: 'reply-2', startLine: 1, endLine: 1 }],
      count: 5,
    },
  ])('should be unread again after $change', async ({ next, count }) => {
    const user = userEvent.setup({ delay: null })
    mountChanging(all, '/diff?mode=flow&at=on-pr', { details })
    expect(rail().getByRole('button', { name: /Already on the PR/ }).textContent).toBe(
      'Already on the PR · 4read',
    )

    await user.click(rail().getByRole('button', { name: 'Brief' }))
    act(() => setShownThreads(next))
    expect(rail().getByRole('button', { name: /Already on the PR/ }).textContent).toBe(
      `Already on the PR · ${count}`,
    )
  })

  it('should stay read when one of them is resolved on GitHub or the reader posts another', async () => {
    const user = userEvent.setup({ delay: null })
    mountChanging(all, '/diff?mode=flow&at=on-pr', { details })
    await user.click(rail().getByRole('button', { name: 'Brief' }))

    const another = {
      ...finding('another', 'src/view.ts', 1, 'P3: Mine as well.'),
      submittedAt: '2026-12-03T00:00:00Z',
    }
    act(() => setShownThreads([...all.filter(thread => thread.id !== 'plain'), another]))
    expect(rail().getByRole('button', { name: /Already on the PR/ }).textContent).toBe(
      'Already on the PR · 4read',
    )
  })

  it('should never ask the reader to decide on what the author wrote on GitHub', () => {
    mount({ threads: [authorsReply], details })

    expect(
      rail()
        .getAllByRole('button')
        .map(button => button.textContent),
    ).toEqual(['Brief', 'Already on the PR · 1', 'Post'])
    expect(screen.getByText('0 findings')).toBeTruthy()
  })

  it('should say that a comment is by the reader when they wrote it on GitHub, also as the author', () => {
    mount(
      { threads: all, details: { ...details, viewerLogin: 'Octo-Author', viewerDidAuthor: true } },
      '/diff?mode=flow&at=on-pr',
    )
    const reply = within(screen.getByRole('article', { name: 'src/core.ts:3' }))
    expect(reply.getByText('by you')).toBeTruthy()

    fireEvent.click(rail().getByRole('button', { name: 'Brief' }))
    expect(
      screen.getByRole('button', { name: '4 comments already on the pull request' }),
    ).toBeTruthy()
  })

  it('counts a kept finding that was posted since on the post screen', () => {
    saveDecided('s1', ['finding:posted'])
    mount({ threads: [posted] }, '/diff?mode=flow&at=post')
    expect(screen.getByText('You decided 1 of 1 finding.')).toBeTruthy()
  })

  it("should be listed before the pull request's details arrive, which then name the author", () => {
    mountChanging([copilot, authorsReply], '/diff?mode=flow&at=on-pr', {
      github: true,
      detailsLoading: true,
    })
    expect(screen.getByText('by Copilot')).toBeTruthy()
    expect(screen.getByText('by octo-author')).toBeTruthy()

    act(() => setShownDetails(details))
    expect(screen.getByText('by octo-author, the author')).toBeTruthy()
  })

  it('goes on to posting with j, and back to the last item with p', async () => {
    const user = userEvent.setup({ delay: null })
    mount({ threads: all, details }, '/diff?mode=flow&at=on-pr')

    await user.keyboard('j')
    expect(current()).toBe('Post')
    await user.click(rail().getByRole('button', { name: /Already on the PR/ }))
    await user.keyboard('p')
    expect(screen.getByText('Finding 2 of 2')).toBeTruthy()
    cleanup()

    mount({ threads: [copilot], details }, '/diff?mode=flow&at=on-pr')
    await user.keyboard('p')
    expect(current()).toBe('Brief')
  })

  it('shows them for an old link to one of them as a finding', () => {
    mount({ threads: all, details }, '/diff?mode=flow&at=finding%3Acopilot')
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
      'Already on the pull request',
    )
  })

  it("lists them under their file in an open group, chipped only when labelled, outside the group's counts", () => {
    mount({ threads: all, details })

    const groups = within(screen.getByRole('list', { name: 'Groups' }))
    const header = groups.getAllByRole('button', { expanded: true })[0]
    expect([...header.querySelectorAll('[title]')].map(chip => chip.textContent)).toEqual([
      'P1',
      'P3',
    ])
    const listed = within(
      groups.getByRole('list', { name: 'Already on the pull request in src/view.ts' }),
    )
    expect(
      listed
        .getAllByRole('listitem')
        .map(item => item.querySelector('.rounded-full')?.textContent ?? null),
    ).toEqual(['P2', null])
    expect(listed.getByText('by Copilot')).toBeTruthy()
    expect(listed.getByText('by reviewer')).toBeTruthy()
    const inCore = within(
      groups.getByRole('list', { name: 'Already on the pull request in src/core.ts' }),
    )
    expect(inCore.getByText('by octo-author, the author')).toBeTruthy()
  })
})

describe('posting from the last screen', () => {
  const details: GitHubDetails = {
    prNumber: 7,
    prTitle: 'Make run return more',
    prUrl: 'https://github.com/acme/widgets/pull/7',
    prCreatedAt: '2026-12-01T00:00:00Z',
    headSha: 'abc1234567',
    commentCount: 0,
    prAuthor: 'octo-author',
    viewerDidAuthor: false,
    prBody: '',
    reviews: [],
  }
  const MOVED = 'def7654321'

  async function posted(): Promise<Response> {
    return Response.json({
      submitted: 2,
      submittedThreadIds: [],
      commentIds: [],
      skipped: 0,
      failed: 0,
      errors: [],
      commitSha: details.headSha,
    })
  }

  async function movedOn(): Promise<Response> {
    return Response.json(
      {
        error: 'The pull request has moved on',
        code: 'moved_on',
        headSha: MOVED,
        sessionHeadSha: details.headSha,
      },
      { status: 409 },
    )
  }

  /** The reviews sent to the pull request, in order. */
  function sent(): {
    event: string
    body: string
    comments: { threadId: string }[]
    allowOutdated?: boolean
  }[] {
    return requests
      .filter(request => request.method === 'POST' && request.path === '/api/github/create-review')
      .map(request => request.body as ReturnType<typeof sent>[number])
  }

  function reviewType() {
    return within(screen.getByRole('group', { name: 'Review type' }))
  }

  beforeEach(() => {
    answer = (method, path) =>
      method === 'POST' && path === '/api/github/create-review' ? posted() : undefined
    saveDecided('s1', ['finding:minor', 'finding:major'])
  })

  afterEach(() => sessionStorage.clear())

  it('leaves the findings passed with Decide later unchecked, and checks one once it is kept', async () => {
    saveDecided('s1', ['step:d1'])
    const user = userEvent.setup({ delay: null })
    mount({ threads, details })

    await user.keyboard('jj')
    expect(screen.getByText('Finding 2 of 2')).toBeTruthy()
    await user.keyboard('k')
    expect(current()).toBe('Post')
    expect(
      screen.getByRole<HTMLInputElement>('checkbox', { name: 'Include src/view.ts:2' }).checked,
    ).toBe(false)
    expect(
      screen.getByRole<HTMLInputElement>('checkbox', { name: 'Include src/core.ts:1' }).checked,
    ).toBe(true)
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('1 comment ready for the PR')
  })

  it('approves with the chosen comments in place, and stays on the screen', async () => {
    const user = userEvent.setup({ delay: null })
    mount({ threads, details }, '/diff?mode=flow&at=post')

    expect(reviewType().getByRole('button', { name: 'Comment' }).getAttribute('aria-pressed')).toBe(
      'true',
    )
    await user.click(reviewType().getByRole('button', { name: 'Approve' }))
    expect(reviewType().getByRole('button', { name: 'Approve' }).getAttribute('aria-pressed')).toBe(
      'true',
    )
    await user.click(screen.getByRole('button', { name: 'Approve with 2 comments' }))

    await waitFor(() => expect(sent()).toHaveLength(1))
    expect(sent()[0]).toMatchObject({ event: 'APPROVE', body: '' })
    expect(
      sent()[0]
        .comments.map(comment => comment.threadId)
        .sort(),
    ).toEqual(['major', 'minor'])
    expect(await screen.findByText('Submitted 2 comments as one review')).toBeTruthy()
    expect(current()).toBe('Post')
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('should go to the top, where the confirmation is, once a review was posted and not before', async () => {
    const user = userEvent.setup({ delay: null })
    answer = (method, path) =>
      method === 'POST' && path === '/api/github/create-review' ? movedOn() : undefined
    mount({ threads, details }, '/diff?mode=flow&at=post')
    scroller().scrollTop = 500

    await user.click(screen.getByRole('button', { name: 'Post 2 comments' }))
    const confirm = within(await screen.findByTestId('moved-on-confirm'))
    expect(scroller().scrollTop).toBe(500)

    answer = (method, path) =>
      method === 'POST' && path === '/api/github/create-review'
        ? posted().then(async response =>
            Response.json({ ...(await response.json()), accepted: true }),
          )
        : undefined
    await user.click(confirm.getByRole('button', { name: 'Post to abc1234 anyway' }))
    await waitFor(() => expect(scroller().scrollTop).toBe(0))
  })

  it('should say Summary posted when a review sent only its summary', async () => {
    answer = (method, path) =>
      method === 'POST' && path === '/api/github/create-review'
        ? Promise.resolve(
            Response.json({
              submitted: 0,
              submittedThreadIds: [],
              commentIds: [],
              skipped: 0,
              failed: 0,
              errors: [],
              accepted: true,
              commitSha: details.headSha,
            }),
          )
        : undefined
    const user = userEvent.setup({ delay: null })
    mount({ threads, details }, '/diff?mode=flow&at=post')

    await user.click(screen.getByRole('checkbox', { name: 'Include src/core.ts:1' }))
    await user.click(screen.getByRole('checkbox', { name: 'Include src/view.ts:2' }))
    await user.click(screen.getByRole('button', { name: 'Write a summary' }))
    await user.type(screen.getByRole('textbox', { name: 'Summary' }), 'Looks right.')
    await user.click(screen.getByRole('button', { name: 'Post summary' }))

    expect(await screen.findByText('Summary posted')).toBeTruthy()
  })

  it('leaves out a comment the reader unchecks', async () => {
    const user = userEvent.setup({ delay: null })
    mount({ threads, details }, '/diff?mode=flow&at=post')

    await user.click(screen.getByRole('checkbox', { name: 'Include src/core.ts:1' }))
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('1 comment ready for the PR')
    await user.click(screen.getByRole('button', { name: 'Post 1 comment' }))

    await waitFor(() => expect(sent()).toHaveLength(1))
    expect(sent()[0].comments.map(comment => comment.threadId)).toEqual(['major'])
  })

  it('sends a summary only once asked for, and the flow keys stay out of it', async () => {
    const user = userEvent.setup({ delay: null })
    mount({ threads, details }, '/diff?mode=flow&at=post')

    expect(screen.queryByRole('textbox', { name: 'Summary' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Write a summary' }))
    const box = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Summary' })
    await user.type(box, 'Fine. kjxp')
    expect(box.value).toBe('Fine. kjxp')
    expect(current()).toBe('Post')

    await user.click(screen.getByRole('button', { name: 'Post 2 comments and summary' }))
    await waitFor(() => expect(sent()).toHaveLength(1))
    expect(sent()[0]).toMatchObject({ event: 'COMMENT', body: 'Fine. kjxp' })
  })

  it('asks first when the pull request moved on, and posts to the reviewed commit when told to', async () => {
    let refuse = true
    answer = (method, path) => {
      if (method !== 'POST' || path !== '/api/github/create-review') {
        return undefined
      }
      return refuse ? movedOn() : posted()
    }
    const user = userEvent.setup({ delay: null })
    mount({ threads, details }, '/diff?mode=flow&at=post')

    await user.click(screen.getByRole('button', { name: 'Post 2 comments' }))
    const confirm = await screen.findByTestId('moved-on-confirm')
    expect(
      within(confirm).getByRole('button', { name: `Update to ${MOVED.slice(0, 7)}` }),
    ).toBeTruthy()
    expect(sent()[0].allowOutdated).toBeUndefined()

    refuse = false
    await user.click(
      within(confirm).getByRole('button', {
        name: `Post to ${details.headSha.slice(0, 7)} anyway`,
      }),
    )
    await waitFor(() => expect(sent()).toHaveLength(2))
    expect(sent()[1]).toMatchObject({ event: 'COMMENT', allowOutdated: true })
    await waitFor(() => expect(screen.queryByTestId('moved-on-confirm')).toBeNull())
  })

  it('reads as nothing new once the posted findings are on the pull request', async () => {
    const user = userEvent.setup({ delay: null })
    mountChanging(threads, '/diff?mode=flow&at=post', { details })

    await user.click(screen.getByRole('button', { name: 'Post 2 comments' }))
    await waitFor(() => expect(sent()).toHaveLength(1))
    act(() =>
      setShownThreads(threads.map(thread => ({ ...thread, submittedAt: '2026-12-10T00:00:00Z' }))),
    )
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('No new comments for the PR')
    expect(current()).toBe('Post')
  })

  it('shows a posted review above the rest with a prominent link to it once nothing is left to post', () => {
    const review = 'https://github.com/acme/widgets/pull/7#pullrequestreview-9'
    const onPr = threads.map(thread => ({ ...thread, submittedAt: '2026-12-10T00:00:00Z' }))
    mount(
      {
        threads: onPr,
        details,
        posted: { url: review, event: 'APPROVE', at: '2026-12-10T00:00:00Z' },
      },
      '/diff?mode=flow&at=post',
    )

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Review posted')
    const note = screen.getByTestId('posted-review')
    expect(note.textContent).toContain('Approved on GitHub')
    const link = within(note).getByRole('link', { name: 'View the review on GitHub' })
    expect(link.getAttribute('href')).toBe(review)
    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.getAttribute('rel')).toBe('noreferrer')
    expect(link.className).toContain('bg-button')
    expect(comesBefore(note, screen.getByRole('heading', { level: 1 }))).toBe(true)
  })

  it('checks a comment the reader wrote, although they did not decide it', () => {
    const own = makeThread({
      id: 'own',
      sessionId: 's1',
      filePath: 'src/view.ts',
      startLine: 7,
      endLine: 7,
      comments: [
        makeComment({
          id: 'c-own',
          body: 'Why this name?',
          author: { name: 'Reader', type: 'user' },
        }),
      ],
    })
    mount({ threads: [own], details }, '/diff?mode=flow&at=post')

    const row = screen.getByRole<HTMLInputElement>('checkbox', { name: 'Include src/view.ts:7' })
    expect(row.checked).toBe(true)
    expect(row.closest('li')?.textContent).not.toContain('not decided')
  })

  it('leaves a finding not decided yet unchecked and says so, and sends it once the reader checks it', async () => {
    saveDecided('s1', ['finding:major'])
    const user = userEvent.setup({ delay: null })
    mount({ threads, details }, '/diff?mode=flow&at=post')

    const undecided = screen.getByRole<HTMLInputElement>('checkbox', {
      name: 'Include src/core.ts:1',
    })
    expect(undecided.checked).toBe(false)
    expect(undecided.closest('li')?.textContent).toContain('not decided')
    const kept = screen.getByRole<HTMLInputElement>('checkbox', { name: 'Include src/view.ts:2' })
    expect(kept.checked).toBe(true)
    expect(kept.closest('li')?.textContent).not.toContain('not decided')
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('1 comment ready for the PR')

    await user.click(undecided)
    expect(undecided.checked).toBe(true)
    await user.click(screen.getByRole('button', { name: 'Post 2 comments' }))

    await waitFor(() => expect(sent()).toHaveLength(1))
    expect(
      sent()[0]
        .comments.map(comment => comment.threadId)
        .sort(),
    ).toEqual(['major', 'minor'])
  })

  it('links to the pull request when GitHub gave no review link, and keeps the heading while there are new comments', () => {
    mount(
      {
        threads,
        details,
        posted: { url: null, event: 'REQUEST_CHANGES', at: '2026-12-10T00:00:00Z' },
      },
      '/diff?mode=flow&at=post',
    )

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
      '2 comments ready for the PR',
    )
    const note = screen.getByTestId('posted-review')
    expect(note.textContent).toContain('Changes requested on GitHub')
    const link = within(note).getByRole('link', { name: 'View the pull request on GitHub' })
    expect(link.getAttribute('href')).toBe(details.prUrl)
    expect(link.className).not.toContain('bg-button')
  })

  it.each([
    { name: 'a review was posted', posted: true, readOnly: false, asked: true },
    { name: 'none was posted yet', posted: false, readOnly: false, asked: false },
    { name: 'the owner of a shared session posted it', posted: true, readOnly: true, asked: false },
  ])(
    'should ask for the next pull request to review only once the reader posted: $name',
    async ({ posted, readOnly, asked }) => {
      answer = (_method, path) =>
        path === '/api/next-pull'
          ? Promise.resolve(Response.json({ next: null, more: 0, agentReachable: true }))
          : undefined
      mount(
        {
          threads,
          tours,
          details,
          readOnly,
          posted: posted ? { url: null, event: 'COMMENT', at: '2026-12-10T00:00:00Z' } : undefined,
        },
        '/diff?mode=flow&at=post',
      )

      if (asked) {
        expect(await screen.findByText('Nothing else is waiting for your review.')).toBeTruthy()
        expect(
          comesBefore(
            screen.getByTestId('posted-review'),
            screen.getByRole('region', { name: 'Next review' }),
          ),
        ).toBe(true)
        expect(screen.getByRole('region', { name: 'Still open' })).toBeTruthy()
      } else {
        expect(screen.queryByRole('region', { name: 'Next review' })).toBeNull()
      }
      expect(requests.some(({ path }) => path === '/api/next-pull')).toBe(asked)
    },
  )

  it('shows no posted review before one was posted', () => {
    mount(
      {
        threads: threads.map(thread => ({ ...thread, submittedAt: '2026-12-10T00:00:00Z' })),
        details,
      },
      '/diff?mode=flow&at=post',
    )

    expect(screen.queryByTestId('posted-review')).toBeNull()
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('No new comments for the PR')
  })

  it('neither counts nor sends a chosen comment that reached the pull request meanwhile', async () => {
    const user = userEvent.setup({ delay: null })
    mountChanging(threads, '/diff?mode=flow&at=post', { details })
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
      '2 comments ready for the PR',
    )

    act(() =>
      setShownThreads(
        threads.map(thread =>
          thread.id === 'minor' ? { ...thread, submittedAt: '2026-12-10T00:00:00Z' } : thread,
        ),
      ),
    )
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('1 comment ready for the PR')
    await user.click(screen.getByRole('button', { name: 'Post 1 comment' }))

    await waitFor(() => expect(sent()).toHaveLength(1))
    expect(sent()[0].comments.map(comment => comment.threadId)).toEqual(['major'])
  })

  it('keeps the review type, the unchecked comments and the summary while the reader looks elsewhere', async () => {
    const user = userEvent.setup({ delay: null })
    mount({ threads, details }, '/diff?mode=flow&at=post')

    await user.click(reviewType().getByRole('button', { name: 'Request changes' }))
    await user.click(screen.getByRole('checkbox', { name: 'Include src/core.ts:1' }))
    await user.click(screen.getByRole('button', { name: 'Write a summary' }))
    await user.type(screen.getByRole('textbox', { name: 'Summary' }), 'Needs a second look.')

    function expectKept() {
      expect(current()).toBe('Post')
      expect(
        reviewType().getByRole('button', { name: 'Request changes' }).getAttribute('aria-pressed'),
      ).toBe('true')
      expect(
        screen.getByRole<HTMLInputElement>('checkbox', { name: 'Include src/core.ts:1' }).checked,
      ).toBe(false)
      expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Summary' }).value).toBe(
        'Needs a second look.',
      )
      expect(
        screen.getByRole('button', { name: 'Request changes with 1 comment and summary' }),
      ).toBeTruthy()
    }

    await user.click(screen.getByRole('button', { name: 'Back' }))
    expect(current()).not.toBe('Post')
    await user.click(rail().getByRole('button', { name: 'Post' }))
    expectKept()

    await user.click(rail().getByRole('button', { name: 'Brief' }))
    await user.click(rail().getByRole('button', { name: 'Post' }))
    expectKept()
  })

  it('sends nothing while the page is moving to a newer head', () => {
    mount({ threads, details, leaving: true }, '/diff?mode=flow&at=post')

    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Post 2 comments' }).disabled,
    ).toBe(true)
  })

  it('takes up a draft from an update to a newer head on its post screen', () => {
    saveReviewDraft('s1', {
      summary: 'Carried over.',
      event: 'APPROVE',
      deselected: ['minor'],
      included: [],
    })
    mount({ threads, details }, '/diff?mode=flow')

    expect(current()).toBe('Post')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(hasReviewDraft('s1')).toBe(false)
    expect(reviewType().getByRole('button', { name: 'Approve' }).getAttribute('aria-pressed')).toBe(
      'true',
    )
    expect(
      screen.getByRole<HTMLInputElement>('checkbox', { name: 'Include src/core.ts:1' }).checked,
    ).toBe(false)
    expect(
      screen.getByRole<HTMLInputElement>('checkbox', { name: 'Include src/view.ts:2' }).checked,
    ).toBe(true)
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Summary' }).value).toBe(
      'Carried over.',
    )
  })

  it('keeps the review across a switch to the diff and back, without going to Post by itself', async () => {
    const user = userEvent.setup({ delay: null })
    mount({ threads, details }, '/diff?mode=flow&at=post')

    await user.click(reviewType().getByRole('button', { name: 'Approve' }))
    await user.click(screen.getByRole('checkbox', { name: 'Include src/core.ts:1' }))
    await user.click(screen.getByRole('button', { name: 'Write a summary' }))
    await user.type(screen.getByRole('textbox', { name: 'Summary' }), 'Good to go.')
    await user.click(rail().getByRole('button', { name: 'Brief' }))

    act(() => setPageMode('diff'))
    expect(screen.queryByTestId('review-flow')).toBeNull()
    act(() => setPageMode('flow'))
    expect(current()).toBe('Brief')

    await user.click(rail().getByRole('button', { name: 'Post' }))
    expect(reviewType().getByRole('button', { name: 'Approve' }).getAttribute('aria-pressed')).toBe(
      'true',
    )
    expect(
      screen.getByRole<HTMLInputElement>('checkbox', { name: 'Include src/core.ts:1' }).checked,
    ).toBe(false)
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Summary' }).value).toBe(
      'Good to go.',
    )
  })

  it('shows a taken-up draft on Post once, not again after a switch to the diff and back', async () => {
    const user = userEvent.setup({ delay: null })
    saveReviewDraft('s1', { summary: null, event: 'REQUEST_CHANGES', deselected: [], included: [] })
    mount({ threads, details }, '/diff?mode=flow')
    expect(current()).toBe('Post')

    await user.click(rail().getByRole('button', { name: 'Brief' }))
    act(() => setPageMode('diff'))
    act(() => setPageMode('flow'))
    expect(current()).toBe('Brief')
  })

  it('takes up a draft once the page settles on the flow, and leaves it to the dialog in the diff', () => {
    saveReviewDraft('s1', {
      summary: 'Carried over.',
      event: 'APPROVE',
      deselected: ['minor'],
      included: [],
    })
    mount({ threads, details, mode: 'diff' }, '/diff?mode=flow')
    act(() => setPageMode('flow'))
    expect(current()).not.toBe('Post')
    expect(hasReviewDraft('s1')).toBe(true)
    cleanup()

    mount({ threads, details, mode: null }, '/diff?mode=flow')
    expect(hasReviewDraft('s1')).toBe(true)
    act(() => setPageMode('flow'))
    expect(hasReviewDraft('s1')).toBe(false)
    expect(current()).toBe('Post')
    expect(reviewType().getByRole('button', { name: 'Approve' }).getAttribute('aria-pressed')).toBe(
      'true',
    )
    expect(
      screen.getByRole<HTMLInputElement>('checkbox', { name: 'Include src/core.ts:1' }).checked,
    ).toBe(false)
    expect(
      screen.getByRole<HTMLInputElement>('checkbox', { name: 'Include src/view.ts:2' }).checked,
    ).toBe(true)
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Summary' }).value).toBe(
      'Carried over.',
    )
  })

  it('says why it cannot post without a pull request', () => {
    mount({ threads }, '/diff?mode=flow&at=post')

    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Post 2 comments' }).disabled,
    ).toBe(true)
    expect(screen.getByText('Posting needs a pull request session.')).toBeTruthy()
    expect(screen.queryByRole('group', { name: 'Review type' })).toBeNull()
  })
})

describe('continuing the review on GitHub', () => {
  const details: GitHubDetails = {
    prNumber: 7,
    prTitle: 'Make run return more',
    prUrl: 'https://github.com/acme/widgets/pull/7',
    prCreatedAt: '2026-12-01T00:00:00Z',
    headSha: 'abc1234567',
    commentCount: 0,
    prAuthor: 'octo-author',
    viewerDidAuthor: false,
    prBody: '',
    reviews: [],
  }
  const files = `${details.prUrl}/files`
  let tab: { opener: unknown; location: { href: string }; close: ReturnType<typeof vi.fn> }
  let open: ReturnType<typeof vi.fn>

  async function started(): Promise<Response> {
    return Response.json({
      submitted: 2,
      submittedThreadIds: ['minor', 'major'],
      commentIds: [],
      skipped: 0,
      failed: 0,
      errors: [],
      accepted: true,
      reviewUrl: files,
      commitSha: details.headSha,
    })
  }

  function sent(): { event: string; body: string; comments: { threadId: string }[] }[] {
    return requests
      .filter(request => request.method === 'POST' && request.path === '/api/github/create-review')
      .map(request => request.body as ReturnType<typeof sent>[number])
  }

  function continueButton() {
    return screen.getByRole<HTMLButtonElement>('button', { name: 'Continue on GitHub' })
  }

  beforeEach(() => {
    answer = (method, path) =>
      method === 'POST' && path === '/api/github/create-review' ? started() : undefined
    saveDecided('s1', ['finding:minor', 'finding:major'])
    tab = { opener: globalThis, location: { href: 'about:blank' }, close: vi.fn<() => void>() }
    open = vi.fn<() => typeof tab>(() => tab)
    vi.stubGlobal('open', open)
  })

  afterEach(() => sessionStorage.clear())

  it('is offered beside the post, needs a comment or a summary, and leaves the review type to GitHub', async () => {
    const user = userEvent.setup({ delay: null })
    mount({ threads, details }, '/diff?mode=flow&at=post')

    expect(continueButton().disabled).toBe(false)
    expect(continueButton().title).toBe(
      'Add these comments to a review on GitHub without submitting it, and open the pull request there to finish.',
    )
    expect(
      screen.getByText('You choose Comment, Approve or Request changes on GitHub.'),
    ).toBeTruthy()
    const post = screen.getByRole('button', { name: 'Post 2 comments' })
    expect(comesBefore(post, continueButton())).toBe(true)

    await user.click(screen.getByRole('checkbox', { name: 'Include src/core.ts:1' }))
    await user.click(screen.getByRole('checkbox', { name: 'Include src/view.ts:2' }))
    expect(continueButton().disabled).toBe(true)
    await user.click(
      within(screen.getByRole('group', { name: 'Review type' })).getByRole('button', {
        name: 'Approve',
      }),
    )
    const approve = screen
      .getAllByRole<HTMLButtonElement>('button', { name: 'Approve' })
      .find(button => !button.closest('[role="group"]'))
    expect(approve?.disabled).toBe(false)
    expect(continueButton().disabled).toBe(true)

    await user.click(screen.getByRole('button', { name: 'Write a summary' }))
    await user.type(screen.getByRole('textbox', { name: 'Summary' }), 'Looks right.')
    expect(continueButton().disabled).toBe(false)
  })

  it('is not offered to a read-only reader', () => {
    mount({ threads, details, readOnly: true }, '/diff?mode=flow&at=post')

    expect(screen.queryByRole('button', { name: 'Continue on GitHub' })).toBeNull()
  })

  it('sends a pending review, opens the files page on GitHub, and counts the comments as posted', async () => {
    const user = userEvent.setup({ delay: null })
    mount({ threads, details }, '/diff?mode=flow&at=post')

    await user.click(continueButton())

    expect(open).toHaveBeenCalledWith('about:blank', '_blank')
    await waitFor(() => expect(sent()).toHaveLength(1))
    expect(sent()[0]).toMatchObject({ event: 'PENDING', body: '' })
    expect(
      sent()[0]
        .comments.map(comment => comment.threadId)
        .sort(),
    ).toEqual(['major', 'minor'])
    await waitFor(() => expect(tab.location.href).toBe(files))
    expect(tab.opener).toBeNull()
    expect(tab.close).not.toHaveBeenCalled()
    expect(await screen.findByText('Started a review on GitHub with 2 comments')).toBeTruthy()
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('No new comments for the PR')
  })

  it('closes the tab and says why when GitHub refuses', async () => {
    answer = (method, path) =>
      method === 'POST' && path === '/api/github/create-review'
        ? Promise.resolve(Response.json({ error: 'GitHub is down' }, { status: 500 }))
        : undefined
    const user = userEvent.setup({ delay: null })
    mount({ threads, details }, '/diff?mode=flow&at=post')

    await user.click(continueButton())

    await waitFor(() => expect(tab.close).toHaveBeenCalled())
    expect(await screen.findByText('Failed to start the review on GitHub')).toBeTruthy()
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
      '2 comments ready for the PR',
    )
  })

  it('says a review is already in progress on GitHub, with a link to it, and keeps the comments', async () => {
    answer = (method, path) =>
      method === 'POST' && path === '/api/github/create-review'
        ? Promise.resolve(
            Response.json(
              {
                error: 'You already have a review in progress on GitHub.',
                code: 'pending_exists',
                url: files,
              },
              { status: 409 },
            ),
          )
        : undefined
    const user = userEvent.setup({ delay: null })
    mount({ threads, details }, '/diff?mode=flow&at=post')

    await user.click(continueButton())

    const note = await screen.findByTestId('pending-exists')
    expect(note.textContent).toContain(
      'You already have a review in progress on GitHub. Submit or discard it there, then try again.',
    )
    expect(
      within(note)
        .getByRole('link', { name: 'Open the pull request on GitHub' })
        .getAttribute('href'),
    ).toBe(files)
    expect(tab.close).toHaveBeenCalled()
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
      '2 comments ready for the PR',
    )
  })

  it('asks first when the pull request moved on, and continues on GitHub with the reviewed commit when told to', async () => {
    let refuse = true
    answer = (method, path) => {
      if (method !== 'POST' || path !== '/api/github/create-review') {
        return undefined
      }
      if (!refuse) {
        return started()
      }
      return Promise.resolve(
        Response.json(
          {
            error: 'The pull request has moved on',
            code: 'moved_on',
            headSha: 'def7654321',
            sessionHeadSha: details.headSha,
          },
          { status: 409 },
        ),
      )
    }
    const user = userEvent.setup({ delay: null })
    mount({ threads, details }, '/diff?mode=flow&at=post')

    await user.click(continueButton())
    const confirm = await screen.findByTestId('moved-on-confirm')
    expect(tab.close).toHaveBeenCalled()

    refuse = false
    await user.click(
      within(confirm).getByRole('button', {
        name: `Continue on GitHub with ${details.headSha.slice(0, 7)}`,
      }),
    )
    await waitFor(() => expect(sent()).toHaveLength(2))
    expect(sent()[1]).toMatchObject({ event: 'PENDING', allowOutdated: true })
    expect(open).toHaveBeenCalledTimes(2)
  })

  it('offers the link when the browser blocked the tab', async () => {
    open.mockReturnValue(null)
    const user = userEvent.setup({ delay: null })
    mount({ threads, details }, '/diff?mode=flow&at=post')

    await user.click(continueButton())

    // A click, not the user's pointer: the toast captures the pointer, which jsdom lacks.
    fireEvent.click(await screen.findByRole('button', { name: 'Open on GitHub' }))
    expect(open).toHaveBeenLastCalledWith(files, '_blank', 'noopener')
  })

  it('reads as comments sent to a review, on the post screen and the brief, linking to the files page', () => {
    const posted: PostedReview = { url: files, event: 'PENDING', at: '2026-12-10T00:00:00Z' }
    const onPr = threads.map(thread => ({ ...thread, submittedAt: '2026-12-10T00:00:00Z' }))
    mount({ threads: onPr, details, posted }, '/diff?mode=flow&at=post')

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Sent to a review on GitHub')
    const note = screen.getByTestId('posted-review')
    expect(note.textContent).toContain('Comments sent to a review on GitHub')
    expect(
      within(note)
        .getByRole('link', { name: 'Open the pull request on GitHub' })
        .getAttribute('href'),
    ).toBe(files)
    cleanup()

    mount({ threads, details, posted: { ...posted, url: null } })
    const line = screen.getByTestId('brief-posted')
    expect(line.textContent).toContain('Comments sent to a review on GitHub.')
    expect(
      within(line)
        .getByRole('link', { name: 'Open the pull request on GitHub' })
        .getAttribute('href'),
    ).toBe(files)
  })
})

describe('a finding marked not a problem', () => {
  const dismissedMajor = { ...threads[1], status: 'dismissed' as const }

  it('is restored from the post screen, and is back in the flow to decide', async () => {
    const user = userEvent.setup({ delay: null })
    saveDecided('s1', ['finding:major'])
    mountChanging([threads[0], dismissedMajor], '/diff?mode=flow&at=post')
    const row = screen.getByText('marked not a problem').closest('li')
    expect(row?.textContent).toContain('The flag is always true.')

    await user.click(screen.getByRole('button', { name: 'Restore src/view.ts:2' }))

    await waitFor(() =>
      expect(
        JSON.parse(localStorage.getItem('diffity-flow') ?? '{}').entries.s1?.decided ?? [],
      ).not.toContain('finding:major'),
    )
    expect(requests.find(request => request.method === 'PATCH')).toEqual({
      method: 'PATCH',
      path: '/api/threads/major/status',
      body: { status: 'open' },
    })
    act(() => setShownThreads(threads))
    expect(screen.queryByText('marked not a problem')).toBeNull()
    expect(
      rail()
        .getAllByRole('button')
        .map(button => button.textContent),
    ).toContain('P1The flag is always true.')
    expect(
      screen.getByRole('checkbox', { name: 'Include src/view.ts:2' }).closest('li')?.textContent,
    ).toContain('not decided')
  })

  it('stays dismissed when restoring it failed', async () => {
    const user = userEvent.setup({ delay: null })
    saveDecided('s1', ['finding:major'])
    answer = (method, path) =>
      method === 'PATCH' && path === '/api/threads/major/status' ? failure() : undefined
    mount({ threads: [threads[0], dismissedMajor] }, '/diff?mode=flow&at=post')

    await user.click(screen.getByRole('button', { name: 'Restore src/view.ts:2' }))

    expect(await screen.findByText('Could not restore the finding')).toBeTruthy()
    expect(JSON.parse(localStorage.getItem('diffity-flow') ?? '{}').entries.s1.decided).toContain(
      'finding:major',
    )
  })

  it('offers no Restore to a read-only reader', () => {
    mount({ threads: [threads[0], dismissedMajor], readOnly: true }, '/diff?mode=flow&at=post')

    expect(screen.getByText('marked not a problem')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Restore/ })).toBeNull()
  })
})

describe('a link to the session in the posted review', () => {
  const details: GitHubDetails = {
    prNumber: 7,
    prTitle: 'Make run return more',
    prUrl: 'https://github.com/acme/widgets/pull/7',
    prCreatedAt: '2026-12-01T00:00:00Z',
    headSha: 'abc1234567',
    commentCount: 0,
    prAuthor: 'octo-author',
    viewerDidAuthor: false,
    prBody: '',
    reviews: [],
  }
  const LABEL = 'Add a link to this review in diffity'

  function linkLine(): string {
    return `Walkthrough and discussion in diffity: ${globalThis.location.origin}/s/s1/diff?mode=flow`
  }

  async function posted(): Promise<Response> {
    return Response.json({
      submitted: 2,
      submittedThreadIds: [],
      commentIds: [],
      skipped: 0,
      failed: 0,
      errors: [],
      commitSha: details.headSha,
    })
  }

  function sentBodies(): string[] {
    return requests
      .filter(request => request.method === 'POST' && request.path === '/api/github/create-review')
      .map(request => (request.body as { body: string }).body)
  }

  function savedPreferences(): unknown[] {
    return requests
      .filter(request => request.method === 'PATCH' && request.path === '/api/preferences')
      .map(request => request.body)
  }

  beforeEach(() => {
    served.base = '/s/s1'
    answer = (method, path) =>
      method === 'POST' && path === '/api/github/create-review' ? posted() : undefined
    saveDecided('s1', ['finding:minor', 'finding:major'])
  })

  afterEach(() => sessionStorage.clear())

  it('is not offered where the page is not served by the hosted server', () => {
    served.base = ''
    mount({ threads, details }, '/diff?mode=flow&at=post')
    expect(screen.queryByRole('checkbox', { name: LABEL })).toBeNull()
  })

  it('lets a review with no comments and no summary be posted once the link is added', async () => {
    const user = userEvent.setup({ delay: null })
    mount({ threads: [], details }, '/diff?mode=flow&at=post')

    function post() {
      const buttons = screen.getAllByRole<HTMLButtonElement>('button', { name: /^Post/ })
      return buttons[buttons.length - 1]
    }

    expect(post().disabled).toBe(true)

    await user.click(screen.getByRole('checkbox', { name: LABEL }))
    await waitFor(() => expect(post().disabled).toBe(false))
    await user.click(post())
    await waitFor(() => expect(sentBodies()).toEqual([linkLine()]))
  })

  it("is not offered to a reader who sees another user's session", () => {
    mount({ threads, details, readOnly: true }, '/diff?mode=flow&at=post')
    expect(screen.queryByRole('checkbox', { name: LABEL })).toBeNull()
  })

  it('is off by default, shows the line it adds once checked, and keeps the choice', async () => {
    const user = userEvent.setup({ delay: null })
    mount({ threads, details }, '/diff?mode=flow&at=post')

    const box = screen.getByRole<HTMLInputElement>('checkbox', { name: LABEL })
    expect(box.checked).toBe(false)
    expect(
      screen.getByText(
        'Anyone signed in to diffity who can read acme/widgets can open it read-only.',
      ),
    ).toBeTruthy()
    expect(screen.queryByTestId('review-link-line')).toBeNull()

    await user.click(box)
    expect(box.checked).toBe(true)
    expect(screen.getByTestId('review-link-line').textContent).toBe(`Adds: ${linkLine()}`)
    await waitFor(() => expect(savedPreferences()).toContainEqual({ linkInReview: true }))

    await user.click(screen.getByRole('button', { name: 'Post 2 comments' }))
    await waitFor(() => expect(sentBodies()).toEqual([linkLine()]))
  })

  it("is checked from the reader's saved choice, and follows their summary after a blank line", async () => {
    answer = (method, path) => {
      if (method === 'GET' && path === '/api/preferences') {
        return Promise.resolve(Response.json({ linkInReview: true }))
      }
      return method === 'POST' && path === '/api/github/create-review' ? posted() : undefined
    }
    const user = userEvent.setup({ delay: null })
    mount({ threads, details }, '/diff?mode=flow&at=post')

    await waitFor(() =>
      expect(screen.getByRole<HTMLInputElement>('checkbox', { name: LABEL }).checked).toBe(true),
    )
    await user.click(screen.getByRole('button', { name: 'Write a summary' }))
    await user.type(screen.getByRole('textbox', { name: 'Summary' }), 'Fine.')
    await user.click(screen.getByRole('button', { name: 'Post 2 comments and summary' }))

    await waitFor(() => expect(sentBodies()).toEqual([`Fine.\n\n${linkLine()}`]))
  })

  it('adds the link once when the reader posts again after a failure', async () => {
    let fail = true
    answer = (method, path) => {
      if (method !== 'POST' || path !== '/api/github/create-review') {
        return undefined
      }
      return fail ? failure() : posted()
    }
    const user = userEvent.setup({ delay: null })
    mount({ threads, details }, '/diff?mode=flow&at=post')

    await user.click(screen.getByRole('checkbox', { name: LABEL }))
    await user.click(screen.getByRole('button', { name: 'Write a summary' }))
    await user.type(screen.getByRole('textbox', { name: 'Summary' }), 'Fine.')
    await user.click(screen.getByRole('button', { name: 'Post 2 comments and summary' }))
    await waitFor(() => expect(sentBodies()).toHaveLength(1))
    expect(await screen.findByText('Failed to submit review')).toBeTruthy()

    fail = false
    await user.click(screen.getByRole('button', { name: 'Post 2 comments and summary' }))
    await waitFor(() => expect(sentBodies()).toHaveLength(2))
    expect(sentBodies()).toEqual([`Fine.\n\n${linkLine()}`, `Fine.\n\n${linkLine()}`])
  })
})

describe('a review updated for a newer head', () => {
  const HEAD = 'b'.repeat(40)
  const PREVIOUS = 'a'.repeat(40)
  const update = {
    previousHead: PREVIOUS,
    commits: [{ sha: 'c'.repeat(40), subject: 'Fix the flag' }],
    moreCommits: 2,
    rewritten: false,
    stepsRemoved: 0,
  }

  function updated(done = true, fields: Partial<typeof update> = {}): Partial<RepoInfoResponse> {
    return {
      headSha: HEAD,
      update: { ...update, ...fields },
      review: {
        state: done ? 'done' : 'none',
        queuedAt: null,
        startedAt: null,
        doneAt: null,
        note: '',
        update: { previousHead: PREVIOUS },
      },
    }
  }

  const carriedThreads = [
    makeThread({
      id: 'kept',
      sessionId: 's1',
      filePath: 'src/core.ts',
      startLine: 1,
      endLine: 1,
      carried: true,
      recheck: { verdict: 'kept', note: null, previousBody: null },
      comments: [makeComment({ id: 'c-kept', body: 'P3: The name is vague.' })],
    }),
    makeThread({
      id: 'reworded',
      sessionId: 's1',
      filePath: 'src/view.ts',
      startLine: 2,
      endLine: 2,
      carried: true,
      revision: HEAD,
      recheck: { verdict: 'changed', note: null, previousBody: 'P1: The flag is set twice.' },
      comments: [makeComment({ id: 'c-reworded', body: 'P1: The flag is always true.' })],
    }),
    makeThread({
      id: 'gone',
      sessionId: 's1',
      filePath: 'src/core.ts',
      startLine: 3,
      endLine: 3,
      status: 'resolved',
      carried: true,
      recheck: { verdict: 'fixed', note: 'run returns a + 1 now', previousBody: null },
      comments: [makeComment({ id: 'c-gone', body: 'P2: run returns a.' })],
    }),
    finding('added', 'tests/core.test.ts', 2, 'P2: The test asserts nothing.'),
  ]

  const updatedTours: Tour[] = [
    {
      ...tours[0],
      steps: [
        { ...step('d1', 1, 'decision', 'run returns one more'), change: 'changed', revision: HEAD },
        step('stop', 2, 'stop', 'the change'),
      ],
    },
  ]

  it('opens on the "What changed" screen once, with fixed, changed and new apart', async () => {
    const user = userEvent.setup({ delay: null })
    const router = mount({ threads: carriedThreads, tours: updatedTours, infoExtra: updated() })

    const shown = within(screen.getByTestId('changes-screen'))
    expect(shown.getByRole('heading', { level: 1 }).textContent).toBe('Review updated for bbbbbbb')
    expect(shown.getByText('from')).toBeTruthy()
    expect(shown.getByRole('list', { name: 'New commits' }).textContent).toContain('Fix the flag')
    expect(shown.getByText('and 2 more commits')).toBeTruthy()
    const fixed = within(shown.getByRole('region', { name: 'Fixed' }))
    expect(fixed.getByText('run returns a.')).toBeTruthy()
    expect(fixed.getByText('run returns a + 1 now')).toBeTruthy()
    const changed = within(shown.getByRole('region', { name: 'Changed' }))
    expect(changed.getByText('The flag is set twice.', { exact: false })).toBeTruthy()
    const added = within(shown.getByRole('region', { name: 'New' }))
    expect(added.getByText('The test asserts nothing.')).toBeTruthy()
    expect(added.getByText('run returns one more')).toBeTruthy()
    expect(shown.getByText('Still valid: 1')).toBeTruthy()
    expect(router.state.location.search).toContain('at=changes')

    await user.click(shown.getByRole('button', { name: 'Go to the brief' }))
    expect(current()).toContain('Brief')
    cleanup()

    mount({ threads: carriedThreads, tours: updatedTours, infoExtra: updated() })
    expect(screen.queryByTestId('changes-screen')).toBeNull()
    expect(rail().getByText('What changed')).toBeTruthy()
  })

  it('should lead from "What changed" to comments on the pull request the reader has not read, until they have', async () => {
    const link = { name: /^Comments on the pull request you have not read/ }
    const fromAuthor = { ...finding('reply', 'src/core.ts', 3, 'Fixed.'), githubCommentId: 5 }
    const user = userEvent.setup({ delay: null })
    mount({ threads: carriedThreads, infoExtra: updated() })
    expect(screen.queryByRole('button', link)).toBeNull()
    cleanup()

    mount(
      { threads: [...carriedThreads, fromAuthor], infoExtra: updated() },
      '/diff?mode=flow&at=changes',
    )
    await user.click(screen.getByRole('button', link))
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
      'Already on the pull request',
    )

    await user.click(rail().getByRole('button', { name: 'What changed' }))
    expect(screen.getByTestId('changes-screen')).toBeTruthy()
    expect(screen.queryByRole('button', link)).toBeNull()
  })

  it('badges the new and changed items in the rail, and asks again about a changed one decided earlier', () => {
    saveDecided('s1', ['finding:kept', 'finding:reworded', 'step:d1'])
    mount({ threads: carriedThreads, tours: updatedTours, infoExtra: updated() })

    const badges = rail()
      .getAllByTestId('change-badge')
      .map(badge => badge.textContent)
    expect(badges.sort()).toEqual(['changed', 'changed', 'new'])
    const reworded = rail().getByText('The flag is always true.').closest('button')
    expect(reworded?.textContent).not.toContain('decided')
    const kept = rail().getByText('The name is vague.').closest('button')
    expect(kept?.textContent).toContain('decided')
  })

  it('says there was nothing to change when the update kept every finding', () => {
    mount({ threads: [carriedThreads[0]], infoExtra: updated() })
    expect(
      screen.getByText('The new commits did not change any finding or walkthrough step.'),
    ).toBeTruthy()
  })

  it('counts the removed walkthrough steps, and then does not say that nothing changed', () => {
    mount({ threads: [carriedThreads[0]], infoExtra: updated(true, { stepsRemoved: 2 }) })
    expect(screen.getByText('2 walkthrough steps removed')).toBeTruthy()
    expect(
      screen.queryByText('The new commits did not change any finding or walkthrough step.'),
    ).toBeNull()
  })

  it('does not say that nothing changed while a carried finding has no verdict', () => {
    mount({ threads: [{ ...carriedThreads[0], recheck: null }], infoExtra: updated() })
    expect(screen.getByText('Not rechecked: 1')).toBeTruthy()
    expect(
      screen.queryByText('The new commits did not change any finding or walkthrough step.'),
    ).toBeNull()
  })

  it('takes the decisions of the newest earlier session on a first visit', () => {
    saveDecided('older', ['finding:kept'])
    mount(
      { threads: carriedThreads, infoExtra: { ...updated(), earlierSessions: ['older'] } },
      '/diff?mode=flow&at=brief',
    )
    const kept = rail().getByText('The name is vague.').closest('button')
    expect(kept?.textContent).toContain('decided')
  })

  it('should stay on the brief when the server already knows the "What changed" screen was seen', async () => {
    serverDecided = ['changes:bbbbbbb', 'finding:kept']
    // As on the page: the decisions are asked for before the threads and walkthroughs let the flow show.
    const leave = sessionDecisions('s1', [], null).subscribe(() => {})
    try {
      await waitFor(() => expect(sessionDecisions('s1', [], null).snapshot().size).toBe(2))
      const router = mount({ threads: carriedThreads, infoExtra: updated() })

      expect(current()).toBe('Brief')
      expect(router.state.location.search).not.toContain('at=')
    } finally {
      leave()
    }
  })

  it('should not leave the "What changed" screen when the server’s answer comes after it opened', async () => {
    serverDecided = ['changes:bbbbbbb', 'finding:kept']
    const router = mount({ threads: carriedThreads, infoExtra: updated() })
    expect(screen.getByTestId('changes-screen')).toBeTruthy()

    await waitFor(() =>
      expect(rail().getByText('The name is vague.').closest('button')?.textContent).toContain(
        'decided',
      ),
    )
    expect(screen.getByTestId('changes-screen')).toBeTruthy()
    expect(router.state.location.search).toContain('at=changes')
  })

  it('should not leave the brief when the server does not know that "What changed" was seen', async () => {
    saveDecided('s1', ['changes:bbbbbbb'], { synced: true })
    serverDecided = ['finding:kept']
    mount({ threads: carriedThreads, infoExtra: updated() })
    expect(current()).toBe('Brief')

    await waitFor(() =>
      expect(rail().getByText('The name is vague.').closest('button')?.textContent).toContain(
        'decided',
      ),
    )
    expect(current()).toBe('Brief')
  })

  it('says on the brief that carried findings are not checked yet before the update', () => {
    // Before the update no verdict is at this head, so the server sends none.
    const notChecked = carriedThreads
      .filter(thread => thread.status === 'open')
      .map(thread => ({ ...thread, recheck: null }))
    mount({ threads: notChecked, infoExtra: updated(false) })
    expect(screen.queryByTestId('changes-screen')).toBeNull()
    expect(screen.queryByTestId('change-badge')).toBeNull()
    expect(screen.getByTestId('carried-from').textContent).toBe(
      'Findings carried from aaaaaaa. They are not checked against the new commits yet.',
    )
  })
})

describe('the comments on the post screen', () => {
  const long = finding(
    'long',
    'src/core.ts',
    1,
    'P2: `isReversal` checks only the sign.\n\nConsider also requiring `Math.abs(difference)`, and add a test for this case.',
  )
  const short = finding('short', 'src/view.ts', 2, 'P3: The name is vague.')

  beforeEach(() => {
    saveDecided('s1', ['finding:long', 'finding:short'])
  })

  afterEach(() => {
    clamp.exceeds = () => false
  })

  it('shows each comment in full, as markdown, with no toggle when it fits', () => {
    mount({ threads: [long, short] }, '/diff?mode=flow&at=post')

    const rows = within(screen.getByRole('list', { name: 'Findings' })).getAllByRole('listitem')
    expect(rows[0].textContent).toContain(
      'Consider also requiring Math.abs(difference), and add a test for this case.',
    )
    expect(within(rows[0]).getByText('Math.abs(difference)').tagName).toBe('CODE')
    expect(within(rows[0]).getAllByRole('paragraph')).toHaveLength(2)
    expect(rows[1].textContent).toContain('P3: The name is vague.')
    expect(screen.queryByRole('button', { name: /Show (more|less)/ })).toBeNull()
  })

  it('clamps a long comment behind a toggle that does not change whether it is posted', async () => {
    clamp.exceeds = content => (content.textContent ?? '').includes('Consider also')
    const user = userEvent.setup({ delay: null })
    mount({ threads: [long, short] }, '/diff?mode=flow&at=post')

    const rows = within(screen.getByRole('list', { name: 'Findings' })).getAllByRole('listitem')
    const more = within(rows[0]).getByRole('button', { name: 'Show more' })
    expect(more.getAttribute('aria-expanded')).toBe('false')
    expect(within(rows[0]).getByTestId('post-comment-body').style.maxHeight).not.toBe('')
    expect(within(rows[1]).queryByRole('button', { name: /Show/ })).toBeNull()

    await user.click(more)
    const less = within(rows[0]).getByRole('button', { name: 'Show less' })
    expect(less.getAttribute('aria-expanded')).toBe('true')
    expect(within(rows[0]).getByTestId('post-comment-body').style.maxHeight).toBe('')
    expect(
      screen.getByRole<HTMLInputElement>('checkbox', { name: 'Include src/core.ts:1' }).checked,
    ).toBe(true)
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
      '2 comments ready for the PR',
    )

    await user.click(less)
    expect(
      within(rows[0]).getByRole('button', { name: 'Show more' }).getAttribute('aria-expanded'),
    ).toBe('false')
    expect(
      screen.getByRole<HTMLInputElement>('checkbox', { name: 'Include src/core.ts:1' }).checked,
    ).toBe(true)
  })

  it('still checks and unchecks a row from its file and line', async () => {
    const user = userEvent.setup({ delay: null })
    mount({ threads: [long, short] }, '/diff?mode=flow&at=post')

    await user.click(screen.getByText('src/core.ts:1'))
    expect(
      screen.getByRole<HTMLInputElement>('checkbox', { name: 'Include src/core.ts:1' }).checked,
    ).toBe(false)
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('1 comment ready for the PR')
  })
})

describe('the comment editor of a finding', () => {
  afterEach(() => {
    Reflect.deleteProperty(HTMLTextAreaElement.prototype, 'scrollHeight')
  })

  // Three fixed rows hid the second paragraph of a finding below a scroll, though it is posted.
  it('grows to the whole comment that will be posted', async () => {
    Object.defineProperty(HTMLTextAreaElement.prototype, 'scrollHeight', {
      configurable: true,
      get: () => 200,
    })
    const user = userEvent.setup({ delay: null })
    mount({
      threads: [
        finding('long', 'src/view.ts', 2, 'P1: The flag is always true.\n\nConsider a test.'),
      ],
    })

    await user.keyboard('j')
    const box = screen.getByRole<HTMLTextAreaElement>('textbox', {
      name: /Comment as it will appear on line 2/,
    })
    expect(box.value).toBe('P1: The flag is always true.\n\nConsider a test.')
    expect(box.style.height).toBe('200px')
  })
})

/** The question form's own button: it comes before the card's button that opened the form, which shares its name. */
function sendToAgent(): HTMLElement {
  return screen.getAllByRole('button', { name: 'Ask the agent' })[0]
}

/** Whether `node` comes before `other` in the document. */
function comesBefore(node: Node, other: Node): boolean {
  // oxlint-disable-next-line no-bitwise -- compareDocumentPosition answers with a bit mask
  return (node.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
}

describe('taking back Not a problem', () => {
  it('should offer Undo in a toast, and z opens the finding again', async () => {
    const user = userEvent.setup({ delay: null })
    mount({ threads })

    await user.click(screen.getByRole('button', { name: /Start here/ }))
    await user.click(screen.getByRole('button', { name: /Not a problem/ }))
    expect(await screen.findByText('Marked not a problem')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Undo (z)' })).toBeTruthy()

    await user.keyboard('z')
    await waitFor(() =>
      expect(requests.filter(request => request.method === 'PATCH').map(r => r.body)).toEqual([
        { status: 'dismissed' },
        { status: 'open' },
      ]),
    )
    await waitFor(() => expect(current()).toBe('P1The flag is always true.'))
  })

  it.each([
    ['the button', 'Finding 1 of 1'],
    ['z', 'Finding 1 of 1'],
    ['the button', 'Post'],
    ['z', 'Post'],
  ])(
    'should return from the next screen to the restored finding: %s, from %s',
    async (by, from) => {
      const user = userEvent.setup({ delay: null })
      let shown = from === 'Post' ? [threads[1]] : threads
      answer = (method, path) => {
        if (method === 'PATCH' && path === '/api/threads/major/status') {
          const { status } = requests[requests.length - 1].body as {
            status: CommentThread['status']
          }
          shown = shown.map(thread => (thread.id === 'major' ? { ...thread, status } : thread))
        }
        return undefined
      }
      mountChanging(shown, '/diff?mode=flow&at=finding:major')
      await user.click(screen.getByRole('button', { name: /Not a problem/ }))
      act(() => setShownThreads(shown))
      const where = from === 'Post' ? () => current() : () => screen.queryByText(from)?.textContent
      await waitFor(() => expect(where()).toBe(from))

      if (by === 'z') {
        await user.keyboard('z')
      } else {
        // jsdom has no pointer capture, which the toast takes on a pointer press.
        fireEvent.click(await screen.findByRole('button', { name: 'Undo (z)' }))
      }
      await waitFor(() => expect(requests.at(-1)?.body).toEqual({ status: 'open' }))
      act(() => setShownThreads(shown))

      await waitFor(() => expect(current()).toBe('P1The flag is always true.'))
      expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('The flag is always true.')
    },
  )

  it('should list a dismissed finding struck through in the contents, and open it again on a click', async () => {
    const user = userEvent.setup({ delay: null })
    mount({ threads: [threads[0], { ...threads[1], status: 'dismissed' }] })

    const entry = rail().getByRole('button', { name: /dismissed · reopen/ })
    expect(entry.textContent).toBe('P1The flag is always true.dismissed · reopen')
    expect(entry.querySelector('.line-through')?.textContent).toBe('The flag is always true.')

    await user.click(entry)
    await waitFor(() =>
      expect(requests.find(request => request.method === 'PATCH')).toEqual({
        method: 'PATCH',
        path: '/api/threads/major/status',
        body: { status: 'open' },
      }),
    )
  })
})

describe('the reader’s own comments', () => {
  const own = makeThread({
    id: 'own',
    sessionId: 's1',
    filePath: 'src/core.ts',
    startLine: 2,
    endLine: 2,
    comments: [
      makeComment({ id: 'c-own', body: 'Why one?', author: { name: 'Me', type: 'user' } }),
    ],
  })

  it('should not count as something to decide', async () => {
    const user = userEvent.setup({ delay: null })
    saveDecided('s1', ['finding:major', 'finding:minor'])
    mount({ threads: [...threads, own] })

    expect(screen.getByRole('heading', { name: 'You have decided everything.' })).toBeTruthy()
    expect(screen.getByText('All decided')).toBeTruthy()
    await user.keyboard('j')
    expect(current()).toBe('Post')
  })

  it('should come after the agent’s findings under their own heading, and count apart', async () => {
    const user = userEvent.setup({ delay: null })
    mount({ threads: [...threads, own] })

    expect(screen.getByText('2 findings · 1 of your comments')).toBeTruthy()
    const entries = rail()
      .getAllByRole('button')
      .map(button => button.textContent)
    expect(entries.slice(1, 4)).toEqual([
      'P1The flag is always true.',
      'P3The name is vague.',
      'Why one?',
    ])
    expect(rail().getByText('Your comments')).toBeTruthy()

    await user.click(rail().getByRole('button', { name: 'Why one?' }))
    expect(screen.getByText('Your comment 1 of 1')).toBeTruthy()
  })

  it('should come after a dismissed finding of the agent in the contents', () => {
    mount({ threads: [threads[0], { ...threads[1], status: 'dismissed' }, own] })

    const text = screen.getByRole('navigation', { name: 'Review steps' }).textContent ?? ''
    expect(text.indexOf('dismissed · reopen')).toBeGreaterThan(-1)
    expect(text.indexOf('dismissed · reopen')).toBeLessThan(text.indexOf('Your comments'))
    expect(text.indexOf('Your comments')).toBeLessThan(text.indexOf('Why one?'))
  })

  it('should be labelled your comment on the post screen', () => {
    mount({ threads: [...threads, own] }, '/diff?mode=flow&at=post')

    expect(
      screen.getByRole('checkbox', { name: 'Include src/core.ts:2' }).closest('li')?.textContent,
    ).toContain('your comment')
  })
})

describe('the decisions kept on the server', () => {
  it('should be sent one by one as the reader decides and reads', async () => {
    const user = userEvent.setup({ delay: null })
    const posted = { ...finding('posted', 'src/core.ts', 5, 'P2: Theirs.'), githubCommentId: 7 }
    mount({ threads: [...threads, posted] }, '/diff?mode=flow&at=finding%3Amajor')

    await user.click(screen.getByRole('button', { name: /Keep for the PR/ }))
    await user.click(rail().getByRole('button', { name: /Already on the PR/ }))
    await waitFor(() =>
      expect(decisionUpdates).toEqual([
        {
          add: ['finding:major', 'kept:finding:major'],
          remove: ['agreed:finding:major', 'questioned:finding:major'],
        },
        { add: [expect.stringMatching(/^on-pr:/)], remove: [] },
      ]),
    )
  })

  it('should be taken back there when the reader undoes a dismissal', async () => {
    const user = userEvent.setup({ delay: null })
    mountChanging(threads, '/diff?mode=flow&at=finding%3Amajor')
    await user.click(screen.getByRole('button', { name: /Not a problem/ }))
    await waitFor(() => expect(serverDecided).toEqual(['finding:major']))

    fireEvent.click(await screen.findByRole('button', { name: 'Undo (z)' }))
    await waitFor(() => expect(serverDecided).toEqual([]))
    expect(decisionUpdates.at(-1)?.remove).toContain('finding:major')
  })

  it('should show in the contents what was decided in another browser once the window gets the focus, on the same screen', async () => {
    serverDecided = ['finding:minor']
    mount({ threads }, '/diff?mode=flow&at=finding%3Amajor')
    await waitFor(() => expect(rail().getAllByText('decided')).toHaveLength(1))

    serverDecided = ['finding:major', 'finding:minor']
    act(() => void globalThis.dispatchEvent(new Event('focus')))
    await waitFor(() => expect(rail().getAllByText('decided')).toHaveLength(2))
    expect(current()).toContain('The flag is always true.')
    expect(screen.getByText('Finding 1 of 2')).toBeTruthy()
  })
})

describe('the contents on a narrow screen', () => {
  it('should fold into one Contents button with the number of entries, opened on a click', async () => {
    const user = userEvent.setup({ delay: null })
    mount({ threads })

    const toggle = screen.getByRole('button', { name: /^Contents \(2\)/ })
    const nav = screen.getByRole('navigation', { name: 'Review steps' })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(nav.classList.contains('hidden')).toBe(true)

    await user.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(nav.classList.contains('hidden')).toBe(false)
  })
})

describe('a guest pressing a key that decides', () => {
  it('should be told that the session is read-only', async () => {
    const user = userEvent.setup({ delay: null })
    mount({ threads, readOnly: true })

    await user.click(screen.getByRole('button', { name: /Start here/ }))
    await user.keyboard('k')
    expect(
      await screen.findByText('Read-only. Copy the session to decide on findings.'),
    ).toBeTruthy()
    expect(requests.some(request => request.method === 'PATCH')).toBe(false)
  })
})

describe('the brief’s entry cards', () => {
  it('should say Start here on the first card only, and name the part on the others', () => {
    mount({ threads, tours })

    // Decisions come first by default, so their card starts the review.
    expect(screen.getAllByText('Start here →')).toHaveLength(1)
    expect(screen.getByText('Go to findings →')).toBeTruthy()
    expect(screen.queryByText(/ decided$/)).toBeNull()
  })

  it('should keep counting the agent’s findings that were posted or dismissed', () => {
    const sent = { submittedAt: '2026-12-02T00:00:00Z' }
    const readersOwn = makeThread({
      id: 'own',
      sessionId: 's1',
      filePath: 'src/core.ts',
      startLine: 2,
      endLine: 2,
      comments: [makeComment({ id: 'c-own', body: 'Why?', author: { name: 'Me', type: 'user' } })],
    })
    mount({
      threads: [
        { ...threads[0], ...sent },
        { ...threads[1], ...sent },
        { ...finding('gone', 'src/core.ts', 2, 'P2: Not so.'), status: 'dismissed' },
        { ...readersOwn, ...sent },
        { ...finding('theirs', 'src/core.ts', 5, 'P2: From GitHub.'), githubCommentId: 7 },
      ],
      posted: { url: null, event: 'COMMENT', at: '2026-12-10T00:00:00Z' },
    })

    expect(cards()).toEqual([
      'Step 1|0 decisions',
      'Step 2|0 interface changes',
      'Step 3|All decided|3 findings|2 on the PR, 1 dismissed',
    ])
    expect(screen.getByText('3 findings').closest('button')).toBeNull()
  })
})

describe('a review the reader comes back to', () => {
  const walkthrough: Tour[] = [
    {
      ...tours[0],
      steps: [
        step('d1', 1, 'decision', 'run returns one more'),
        step('d2', 2, 'decision', 'run adds after the return'),
        step('i1', 3, 'interface', 'run is exported'),
      ],
    },
  ]
  const all = ['step:d1', 'step:d2', 'step:i1', 'finding:major', 'finding:minor']

  it.each(['the link of the first unfinished part', 'j'])(
    'should go on at the first item still to decide with %s',
    async way => {
      const user = userEvent.setup({ delay: null })
      saveDecided('s1', ['step:d1', 'step:i1', 'finding:major'])
      mount({ threads, tours: walkthrough })

      expect(cards()).toEqual([
        'Step 1|1 of 2 decided|2 decisions|Continue →',
        'Step 2|All decided|1 interface change|Go to interface changes →',
        'Step 3|1 of 2 decided|2 findings|1 P1|1 P3|Go to findings →',
      ])
      await (way === 'j' ? user.keyboard('j') : user.click(screen.getByText('Continue →')))
      expect(screen.getByText('Decision 2 of 2')).toBeTruthy()
    },
  )

  it('should open another part at its first item still to decide, or at its first item when all are decided', async () => {
    const user = userEvent.setup({ delay: null })
    saveDecided('s1', ['step:d1', 'step:d2', 'finding:major'])
    mount({ threads, tours: walkthrough })
    expect(screen.getByText('Continue →').closest('button')?.textContent).toContain(
      '1 interface change',
    )

    await user.click(screen.getByText('Go to findings →'))
    expect(screen.getByText('Finding 2 of 2')).toBeTruthy()
    await user.click(rail().getByRole('button', { name: 'Brief' }))
    await user.click(screen.getByText('Go to decisions →'))
    expect(screen.getByText('Decision 1 of 2')).toBeTruthy()
  })

  it('should go on in the reader’s own order of the parts', async () => {
    const user = userEvent.setup({ delay: null })
    localStorage.setItem('diffity-flow-section-order', '["finding","decision","interface"]')
    saveDecided('s1', ['finding:major', 'step:d1'])
    mount({ threads, tours: walkthrough })

    expect(screen.getByText('Continue →').closest('button')?.textContent).toContain('2 findings')
    await user.keyboard('j')
    expect(screen.getByText('Finding 2 of 2')).toBeTruthy()
  })

  it('should say that everything is decided, and go on to Post with the button and with j', async () => {
    const user = userEvent.setup({ delay: null })
    saveDecided('s1', all)
    mount({ threads, tours: walkthrough })

    expect(screen.getByRole('heading', { name: 'You have decided everything.' })).toBeTruthy()
    expect(screen.queryByText(/^(Continue|Start here) →$/)).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Go to Post →' }))
    expect(current()).toBe('Post')

    await user.click(rail().getByRole('button', { name: 'Brief' }))
    await user.keyboard('j')
    expect(current()).toBe('Post')
  })

  it('should not say that everything is decided after a post, nor when there was nothing to decide', () => {
    saveDecided('s1', all)
    mount({
      threads,
      tours: walkthrough,
      posted: { url: null, event: 'APPROVE', at: '2026-12-10T00:00:00Z' },
    })
    expect(screen.queryByText('You have decided everything.')).toBeNull()
    cleanup()

    mount({ threads: [] })
    expect(screen.queryByText('You have decided everything.')).toBeNull()
  })
})

describe('the answer the reader gave on an item', () => {
  const question = makeThread({
    id: 'question',
    sessionId: 's1',
    filePath: 'src/core.ts',
    startLine: 3,
    endLine: 4,
    comments: [
      makeComment({
        id: 'c-question',
        body: 'Why one more?',
        author: { name: 'Me', type: 'user' },
      }),
    ],
  })

  function decision(): string | undefined {
    return screen.queryByTestId('item-decision')?.textContent
  }

  it.each([
    ['agreed', ['step:d1', 'agreed:step:d1'], 'step:d1', 'You agreed to this.'],
    [
      'you asked the author',
      ['step:d1', 'questioned:step:d1'],
      'step:d1',
      'You questioned the author about this.',
    ],
    ['kept', ['finding:major', 'kept:finding:major'], 'finding:major', 'You kept this for the PR.'],
    ['decided', ['step:d1'], 'step:d1', 'You decided on this.'],
  ])('should be named in the contents and on the item: %s', (label, keys, at, sentence) => {
    saveDecided('s1', keys)
    mount({ threads, tours }, `/diff?mode=flow&at=${encodeURIComponent(at)}`)

    expect(
      rail()
        .getAllByText(ANSWERED)
        .map(entry => entry.textContent),
    ).toEqual([label])
    expect(decision()).toBe(`${sentence}Undo`)
  })

  it('should show the question while its comment is still to go to the author', () => {
    saveDecided('s1', ['step:d1', 'questioned:step:d1'])
    mount({ threads: [question], tours }, '/diff?mode=flow&at=step%3Ad1')
    expect(decision()).toBe('You questioned the author about this.UndoWhy one more?')
    cleanup()

    mount(
      { threads: [{ ...question, status: 'dismissed' }], tours },
      '/diff?mode=flow&at=step%3Ad1',
    )
    expect(decision()).toBe('You questioned the author about this.Undo')
  })

  it('should replace the answer given before', async () => {
    const user = userEvent.setup({ delay: null })
    serverDecided = ['step:d1', 'questioned:step:d1']
    mount({ threads, tours }, '/diff?mode=flow&at=step%3Ad1')
    await waitFor(() => expect(rail().getByText('you asked the author')).toBeTruthy())

    await user.keyboard('k')
    expect(
      rail()
        .getAllByText(ANSWERED)
        .map(entry => entry.textContent),
    ).toEqual(['agreed'])
    await waitFor(() => expect(serverDecided).toEqual(['step:d1', 'agreed:step:d1']))
  })

  it.each([
    ['a step', 'step:d1', 'agreed:step:d1', 'Decision 1 of 1'],
    ['a finding', 'finding:major', 'kept:finding:major', 'Finding 1 of 2'],
  ])(
    'should be taken back with Undo, which stays on the item: %s',
    async (_case, key, answerKey, place) => {
      const user = userEvent.setup({ delay: null })
      serverDecided = [key, answerKey]
      mount({ threads, tours }, `/diff?mode=flow&at=${encodeURIComponent(key)}`)

      await user.click(await screen.findByRole('button', { name: 'Undo' }))
      expect(decision()).toBeUndefined()
      expect(rail().queryByText(ANSWERED)).toBeNull()
      expect(screen.getByText(place)).toBeTruthy()
      await waitFor(() => expect(serverDecided).toEqual([]))
    },
  )

  it('should leave a finding unchecked on Post after Undo, also one the reader had checked there', async () => {
    const user = userEvent.setup({ delay: null })
    mount({ threads }, '/diff?mode=flow&at=post')
    await user.click(screen.getByRole('checkbox', { name: 'Include src/view.ts:2' }))
    await user.click(rail().getByRole('button', { name: /The flag is always true/ }))
    await user.keyboard('kp')
    await user.click(screen.getByRole('button', { name: 'Undo' }))

    await user.click(rail().getByRole('button', { name: 'Post' }))
    const row = screen.getByRole<HTMLInputElement>('checkbox', { name: 'Include src/view.ts:2' })
    expect(row.checked).toBe(false)
    expect(row.closest('li')?.textContent).toContain('not decided')
  })

  it('should let a guest take back an agreement', async () => {
    const user = userEvent.setup({ delay: null })
    mount({ threads: [], tours, readOnly: true }, '/diff?mode=flow&at=step%3Ad1')
    await user.keyboard('k')
    await user.click(rail().getByRole('button', { name: /run returns one more/ }))
    await user.click(screen.getByRole('button', { name: 'Undo' }))
    expect(rail().queryByText(ANSWERED)).toBeNull()
  })

  it('should read decided on the reader’s own comment', () => {
    saveDecided('s1', ['finding:question', 'kept:finding:question'])
    mount({ threads: [question] })
    expect(
      rail()
        .getAllByText(ANSWERED)
        .map(entry => entry.textContent),
    ).toEqual(['decided'])
  })
})

describe('an answer of the agent the reader has not seen', () => {
  const FINDING_URL = '/diff?mode=flow&at=finding%3Amajor'
  const STEP_URL = '/diff?mode=flow&at=step%3Ad1'
  const CARD_LINK = { name: /^The agent answered your question/ }

  /** The reader's question and the agent's answer, as the comments `<id>-q` and `<id>-a`. */
  function questioned(id: string, overrides: Partial<CommentThread> = {}): CommentThread {
    return makeThread({
      id,
      sessionId: 's1',
      filePath: 'src/core.ts',
      startLine: 5,
      endLine: 5,
      seenCommentId: null,
      ...overrides,
      comments: [
        ...(overrides.comments ?? []),
        makeComment({
          id: `${id}-q`,
          kind: 'aside',
          body: 'Why?',
          author: { name: 'You', type: 'user' },
        }),
        makeComment({ id: `${id}-a`, kind: 'aside', body: `Because of ${id}.` }),
      ],
    })
  }

  const onFinding = questioned('major', { ...threads[1], seenCommentId: null })
  const onStep = questioned('asked', { stepId: 'd1' })
  const elsewhere = questioned('elsewhere')

  function answerElement(commentId: string): HTMLElement {
    const element = document.querySelector<HTMLElement>(`[data-comment-id="${commentId}"]`)
    if (!element) {
      throw new Error(`No comment ${commentId} is shown`)
    }
    return element
  }

  /** The labels under each entry of the rail that has any. */
  function railLabels(): string[] {
    return rail()
      .getAllByRole('button')
      .flatMap(entry => {
        const labels = [...entry.querySelectorAll('.flex-wrap > span')].map(
          label => label.textContent,
        )
        return labels.length > 0 ? [labels.join(', ')] : []
      })
  }

  it('should be marked in the contents, before what the reader answered on the item', () => {
    saveDecided('s1', ['step:d1', 'agreed:step:d1'])
    const seen = { ...onFinding, seenCommentId: 'major-a' }
    mount({ threads: [threads[0], seen, onStep], tours })
    expect(railLabels()).toEqual(['answered, agreed'])
  })

  it.each([
    {
      name: 'the only one',
      threads: [threads[0], onFinding],
      label: '1 answer from the agent →',
      shown: 'The flag is always true.',
    },
    {
      name: 'the first one in the order of the flow',
      threads: [elsewhere, onStep, onFinding],
      label: '3 answers from the agent →',
      shown: 'run returns one more',
    },
  ])('should open from the brief: $name', async ({ threads: shownThreads, label, shown }) => {
    const user = userEvent.setup({ delay: null })
    mount({ threads: shownThreads, tours })
    await user.click(screen.getByRole('button', { name: label }))
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(shown)
  })

  it('should open in the diff from the brief when it belongs to no item', async () => {
    const user = userEvent.setup({ delay: null })
    const onOpenInDiff = vi.fn<(target: DiffTarget) => void>()
    mount({ threads: [threads[0], elsewhere], tours, onOpenInDiff })
    await user.click(screen.getByRole('button', { name: '1 answer from the agent →' }))
    expect(onOpenInDiff).toHaveBeenCalledExactlyOnceWith({
      filePath: 'src/core.ts',
      line: 5,
      threadId: 'elsewhere',
    })
    expect(railLabels()).toEqual([])
  })

  it('should open from the brief of a change that no agent has reviewed', () => {
    mount({
      threads: [elsewhere],
      infoExtra: {
        review: { state: 'none', queuedAt: null, startedAt: null, doneAt: null, note: '' },
      },
    })
    expect(screen.getByTestId('not-reviewed')).toBeTruthy()
    expect(screen.getByRole('button', { name: '1 answer from the agent →' })).toBeTruthy()
  })

  it.each([
    { name: 'a finding', url: FINDING_URL, threads: [onFinding], answerId: 'major-a' },
    { name: 'a step', url: STEP_URL, threads: [onStep], answerId: 'asked-a' },
    {
      name: 'a question that the answer made a finding',
      url: '/diff?mode=flow&at=finding%3Aodd',
      threads: [
        {
          ...questioned('odd'),
          comments: questioned('odd').comments.map(comment => ({
            ...comment,
            kind: comment.author.type === 'agent' ? ('review' as const) : comment.kind,
          })),
        },
      ],
      answerId: 'odd-a',
    },
  ])(
    'should have a link at the top of $name that leads to it',
    async ({ url, threads: shownThreads, answerId }) => {
      const user = userEvent.setup({ delay: null })
      mount({ threads: shownThreads, tours }, url)
      const answer = answerElement(answerId)
      await user.click(screen.getByRole('button', CARD_LINK))
      expect(scrolledTo.at(-1)).toBe(answer)
      expect(document.activeElement).toBe(answer)
    },
  )

  it('should keep its marks while the reader reads it on the item, and lose them when they leave', async () => {
    const user = userEvent.setup({ delay: null })
    mount({ threads: [onStep, threads[0]], tours }, STEP_URL)
    expect(railLabels()).toEqual(['answered'])

    vi.spyOn(answerElement('asked-a'), 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 100, 400, 80),
    )
    vi.spyOn(screen.getByTestId('item-actions'), 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 600, 400, 70),
    )
    act(() => void document.dispatchEvent(new Event('scroll')))
    await waitFor(() =>
      expect(requests).toContainEqual({
        method: 'PATCH',
        path: '/api/threads/asked/seen',
        body: { commentId: 'asked-a' },
      }),
    )
    expect(railLabels()).toEqual(['answered'])
    expect(screen.getByRole('button', CARD_LINK)).toBeTruthy()

    await user.keyboard('j')
    expect(railLabels()).toEqual([])
    await user.click(rail().getByRole('button', { name: /run returns one more/ }))
    expect(screen.queryByRole('button', CARD_LINK)).toBeNull()
    await user.click(rail().getByRole('button', { name: 'Brief' }))
    expect(screen.queryByRole('button', { name: /from the agent →$/ })).toBeNull()
  })

  it('should not be announced on an item whose answer the reader has seen', () => {
    mount({ threads: [{ ...onStep, seenCommentId: 'asked-a' }], tours }, STEP_URL)
    expect(screen.getByText('Because of asked.')).toBeTruthy()
    expect(screen.queryByRole('button', CARD_LINK)).toBeNull()
    expect(railLabels()).toEqual([])
  })
})

describe('the key hints on the finding buttons', () => {
  it('should show each key in lowercase, as it is pressed, and name it for assistive technology', async () => {
    const user = userEvent.setup({ delay: null })
    mount({ threads })

    await user.keyboard('j')
    const keep = screen.getByRole('button', { name: 'Keep for the PR' })
    expect(keep.querySelector('kbd')?.textContent).toBe('k')
    expect(keep.getAttribute('aria-keyshortcuts')).toBe('k')
    expect(
      screen.getByRole('button', { name: 'Not a problem' }).getAttribute('aria-keyshortcuts'),
    ).toBe('x')
  })
})
