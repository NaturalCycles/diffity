import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, cleanup, screen, waitFor, fireEvent, within } from '@testing-library/react'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { describe, it, expect, beforeEach, afterAll, afterEach, vi } from 'vitest'
import type {
  CommentThread,
  DecisionsUpdate,
  DiffResponse,
  RepoInfoResponse,
  Tour,
} from '../../../shared/api/index.js'
import { parseDiff } from '../../../shared/parser/index.js'
import { fingerprintFiles, saveViewedFiles, viewedKey } from '../../lib/viewed-storage.js'
import { bodyText, makeComment, makeThread, requestUrl } from '../../test/wire.js'
import { DiffPage } from './diff-page.js'

vi.mock('../../hooks/use-highlighter.js', () => ({
  useHighlighter: () => ({ highlight: () => null, ready: false }),
}))

const PATHS = ['src/alpha.ts', 'src/beta.ts', 'src/gamma.ts']

const diff: DiffResponse = {
  ...parseDiff(
    PATHS.map(
      path => `diff --git a/${path} b/${path}
index 1111111..2222222 100644
--- a/${path}
+++ b/${path}
@@ -1,2 +1,3 @@
 export {};
+// new in ${path}
 // end
`,
    ).join(''),
  ),
  suppressed: null,
}
const fingerprints = fingerprintFiles(diff.files)

const info: RepoInfoResponse = {
  name: 'acme/widgets',
  branch: 'feature',
  root: 'github.com/acme/widgets',
  description: 'Add comments',
  sessionId: 's1',
  review: { state: 'done', queuedAt: null, startedAt: null, doneAt: null, note: '' },
  github: null,
  severities: ['P1', 'P2', 'P3'],
}

/** The review's only finding, so the steps show a part of this file alone. */
const threads: CommentThread[] = [
  makeThread({
    sessionId: 's1',
    filePath: 'src/alpha.ts',
    startLine: 2,
    endLine: 2,
    comments: [makeComment({ body: 'P2: Say why.' })],
  }),
]

/** Its reading stops put gamma before the other files. */
const tours: Tour[] = [
  {
    id: 'tour',
    sessionId: 's1',
    topic: 'Walkthrough',
    body: '',
    status: 'ready',
    createdAt: '',
    steps: [
      {
        id: 'stop',
        tourId: 'tour',
        sortOrder: 1,
        filePath: 'src/gamma.ts',
        startLine: 2,
        endLine: 2,
        body: '',
        annotation: 'Read this first.',
        kind: 'stop',
        createdAt: '',
      },
    ],
  },
]

let queryClient: QueryClient
let shownInfo: Omit<RepoInfoResponse, 'sessionId'> & { sessionId?: string }
let shownTours: Tour[]
/** The keys the server holds of the reader on the session. */
let stored: string[]
let updates: DecisionsUpdate[]
/** Holds back the server's first answer about the decisions until it settles; null for none. */
let held: Promise<void> | null

async function stubbedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const { pathname } = new URL(requestUrl(input), 'http://localhost')
  if (pathname === '/api/decisions') {
    if (init?.method === 'PATCH') {
      const update = JSON.parse(bodyText(init)) as DecisionsUpdate
      updates.push(update)
      stored = [...new Set([...stored, ...(update.add ?? [])])].filter(
        key => !update.remove?.includes(key),
      )
    } else {
      await held
    }
    return Response.json({ decided: stored })
  }
  const answers: Record<string, unknown> = {
    '/api/info': shownInfo,
    '/api/diff': diff,
    '/api/threads': threads,
    '/api/tours': shownTours,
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

const { scrollIntoView } = Element.prototype

beforeEach(() => {
  shownInfo = info
  shownTours = tours
  stored = []
  updates = []
  held = null
  vi.stubGlobal('fetch', stubbedFetch)
  vi.stubGlobal('ResizeObserver', InertResizeObserver)
  // jsdom lays nothing out; the virtualized list renders its files from these sizes.
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(800)
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1200)
  Element.prototype.scrollIntoView = () => {}
})

afterEach(() => {
  cleanup()
  queryClient?.clear()
  localStorage.clear()
})

afterAll(() => {
  Element.prototype.scrollIntoView = scrollIntoView
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function mountPage(url = '/diff?mode=diff') {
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
}

/** Opens the diff and waits for its files. */
async function openDiff(): Promise<void> {
  mountPage()
  await waitFor(() => expect(file('src/alpha.ts').viewed).toBeDefined(), { timeout: 4000 })
}

/** The server answers about the decisions only once released. */
function holdDecisions(): { release: () => void } {
  const hold = { release: () => {} }
  held = new Promise(resolve => {
    hold.release = resolve
  })
  return hold
}

function closeBrowser(): void {
  cleanup()
  queryClient.clear()
}

function file(path: string) {
  const block = document.getElementById(`file-${encodeURIComponent(path)}`)
  if (!block) {
    throw new Error(`no file block for ${path}`)
  }
  const box = within(block).getByRole<HTMLInputElement>('checkbox', { name: 'Viewed' })
  return {
    box,
    viewed: box.checked,
    folded: !(block.textContent ?? '').includes(`// new in ${path}`),
  }
}

function keyOf(path: string): string {
  return viewedKey(fingerprints[path])
}

function sidebar() {
  return within(screen.getByRole('navigation', { name: 'Changed files' }))
}

/** The files the sidebar lists, in its order. */
function listed(): string[] {
  const text = screen.getByRole('navigation', { name: 'Changed files' }).textContent ?? ''
  return ['alpha.ts', 'beta.ts', 'gamma.ts']
    .filter(name => text.includes(name))
    .sort((a, b) => text.indexOf(a) - text.indexOf(b))
}

function notShownFilter(): HTMLElement | null {
  return sidebar().queryByTitle('Only files the steps do not show')
}

describe('the Viewed marks in a session', () => {
  it('should follow the reader to another browser, marked and unmarked', async () => {
    await openDiff()
    fireEvent.click(file('src/beta.ts').box)
    await waitFor(() => expect(stored).toEqual([keyOf('src/beta.ts')]))

    closeBrowser()
    localStorage.clear()
    await openDiff()
    await waitFor(() => expect(file('src/beta.ts').viewed).toBe(true))
    expect(file('src/alpha.ts').viewed).toBe(false)

    fireEvent.click(file('src/beta.ts').box)
    await waitFor(() => expect(stored).toEqual([]))
    expect(file('src/beta.ts')).toMatchObject({ viewed: false, folded: false })
  })

  it('should fold no file when they arrive late, and leave the ones the reader changed meanwhile', async () => {
    stored = PATHS.slice(0, 2).map(keyOf)
    const answer = holdDecisions()
    await openDiff()
    expect(PATHS.map(path => file(path).viewed)).toEqual([false, false, false])
    // The reader marks beta and takes that back, marks gamma, and leaves alpha to the server's answer.
    fireEvent.click(file('src/beta.ts').box)
    fireEvent.click(file('src/beta.ts').box)
    fireEvent.click(file('src/gamma.ts').box)

    await act(async () => answer.release())
    await waitFor(() => expect(file('src/alpha.ts')).toMatchObject({ viewed: true, folded: false }))
    expect(file('src/beta.ts')).toMatchObject({ viewed: false, folded: false })
    expect(file('src/gamma.ts')).toMatchObject({ viewed: true, folded: true })
    await waitFor(() =>
      expect(new Set(stored)).toEqual(new Set(['src/alpha.ts', 'src/gamma.ts'].map(keyOf))),
    )
  })

  it('should not open a file with a comment that the reader folded when they arrive late', async () => {
    stored = [keyOf('src/beta.ts')]
    const answer = holdDecisions()
    await openDiff()
    const header = document.getElementById(`file-${encodeURIComponent('src/alpha.ts')}`)
    fireEvent.click(within(header ?? document.body).getByTitle('Collapse'))
    expect(file('src/alpha.ts').folded).toBe(true)

    await act(async () => answer.release())
    await waitFor(() => expect(file('src/beta.ts').viewed).toBe(true))
    expect(file('src/alpha.ts').folded).toBe(true)
  })

  it('should be folded in the diff when they arrived while the reader was in the flow', async () => {
    stored = [keyOf('src/beta.ts')]
    mountPage('/diff?mode=flow')
    await waitFor(
      () =>
        expect(screen.getByTestId('coverage').textContent).toBe(
          'The steps show parts of 1 of 3 files, and you marked 1 more viewed. See the other 1 →',
        ),
      { timeout: 4000 },
    )

    fireEvent.click(screen.getByRole('button', { name: 'Diff' }))
    await waitFor(() => expect(file('src/beta.ts')).toMatchObject({ viewed: true, folded: true }))
    expect(file('src/gamma.ts').folded).toBe(false)
  })

  it('should be sent once when only this browser has them, so one removed elsewhere stays removed', async () => {
    saveViewedFiles(info.root, info.branch, {
      'src/beta.ts': fingerprints['src/beta.ts'],
      'src/gamma.ts': 'of-an-older-change',
    })
    await openDiff()
    expect(file('src/beta.ts')).toMatchObject({ viewed: true, folded: true })
    expect(file('src/gamma.ts').viewed).toBe(false)
    await waitFor(() => expect(updates).toEqual([{ add: [keyOf('src/beta.ts')], remove: [] }]))

    closeBrowser()
    stored = []
    await openDiff()
    await waitFor(() => expect(file('src/beta.ts').viewed).toBe(false))
    expect(updates).toHaveLength(1)
    expect(stored).toEqual([])
  })

  it.each([
    { name: 'the same session', sessionId: info.sessionId },
    { name: 'a session of their own', sessionId: 'session-of-bob' },
  ])(
    'should not be given to another user who opens $name in this browser',
    async ({ sessionId }) => {
      shownInfo = { ...info, viewerId: 'alice' }
      await openDiff()
      fireEvent.click(file('src/beta.ts').box)
      await waitFor(() => expect(stored).toEqual([keyOf('src/beta.ts')]))

      closeBrowser()
      shownInfo = { ...info, viewerId: 'bob', sessionId }
      stored = []
      await openDiff()
      expect(file('src/beta.ts').viewed).toBe(false)
      fireEvent.click(file('src/gamma.ts').box)
      await waitFor(() => expect(stored).toEqual([keyOf('src/gamma.ts')]))
    },
  )

  it('should be kept for a guest too', async () => {
    shownInfo = { ...info, access: 'guest', sharedBy: 'Alice', earlierSessions: [] }
    await openDiff()
    fireEvent.click(file('src/beta.ts').box)
    await waitFor(() => expect(stored).toEqual([keyOf('src/beta.ts')]))
    expect(file('src/beta.ts')).toMatchObject({ viewed: true, folded: true })
  })
})

describe('the Viewed marks without a session', () => {
  it('should be kept in this browser and send nothing', async () => {
    shownInfo = { ...info, sessionId: undefined, review: null }
    await openDiff()
    fireEvent.click(file('src/beta.ts').box)
    expect(file('src/beta.ts')).toMatchObject({ viewed: true, folded: true })

    closeBrowser()
    await openDiff()
    await waitFor(() => expect(file('src/beta.ts')).toMatchObject({ viewed: true, folded: true }))
    expect(updates).toEqual([])
  })
})

describe('the file list limited to the files the steps do not show', () => {
  it('should open from the brief at the first of them, and lose each file marked viewed until it shows all again', async () => {
    mountPage('/diff?mode=flow')
    fireEvent.click(
      await screen.findByRole('button', { name: 'See the other 2 →' }, { timeout: 4000 }),
    )

    await waitFor(() => expect(listed()).toEqual(['gamma.ts', 'beta.ts']))
    expect(notShownFilter()?.getAttribute('aria-pressed')).toBe('true')
    expect(notShownFilter()?.textContent).toBe('2')
    // The diff itself keeps every file, as with the comments filter.
    expect(file('src/alpha.ts').folded).toBe(false)

    fireEvent.click(file('src/gamma.ts').box)
    expect(listed()).toEqual(['beta.ts'])
    expect(notShownFilter()?.textContent).toBe('1')

    fireEvent.click(file('src/beta.ts').box)
    expect(notShownFilter()).toBeNull()
    expect(listed()).toEqual(['gamma.ts', 'alpha.ts', 'beta.ts'])
  })

  it('should be off when the diff is opened another way, and take turns with the comments filter', async () => {
    await openDiff()
    expect(listed()).toEqual(['gamma.ts', 'alpha.ts', 'beta.ts'])
    expect(notShownFilter()?.getAttribute('aria-pressed')).toBe('false')

    fireEvent.click(sidebar().getByRole('button', { name: /^Only files the steps do not show/ }))
    expect(listed()).toEqual(['gamma.ts', 'beta.ts'])
    fireEvent.click(sidebar().getByTitle('Show only files with open comments'))
    expect(listed()).toEqual(['alpha.ts'])
    expect(notShownFilter()?.getAttribute('aria-pressed')).toBe('false')

    fireEvent.click(sidebar().getByRole('button', { name: /^Only files the steps do not show/ }))
    fireEvent.click(sidebar().getByRole('button', { name: /^Only files the steps do not show/ }))
    expect(listed()).toEqual(['gamma.ts', 'alpha.ts', 'beta.ts'])
  })

  it('should be open on a phone when the brief’s link asked for it, and only then', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(width < 48rem)',
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }))
    try {
      mountPage('/diff?mode=flow')
      fireEvent.click(
        await screen.findByRole('button', { name: 'See the other 2 →' }, { timeout: 4000 }),
      )
      await waitFor(() => expect(listed()).toEqual(['gamma.ts', 'beta.ts']))

      // The list covers the diff there, so it makes way for the file picked, and keeps its filter.
      fireEvent.click(sidebar().getByRole('button', { name: /beta\.ts/ }))
      expect(screen.queryByRole('navigation', { name: 'Changed files' })).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: 'Show sidebar' }))
      expect(listed()).toEqual(['gamma.ts', 'beta.ts'])

      fireEvent.click(screen.getByRole('button', { name: 'Flow' }))
      await screen.findByTestId('review-flow')
      fireEvent.click(screen.getByRole('button', { name: 'Diff' }))
      await screen.findByRole('button', { name: 'Show sidebar' })
      expect(screen.queryByRole('navigation', { name: 'Changed files' })).toBeNull()
    } finally {
      vi.stubGlobal('matchMedia', undefined)
    }
  })

  it('should not be offered before an agent has reviewed the change', async () => {
    shownInfo = {
      ...info,
      review: { state: 'reviewing', queuedAt: null, startedAt: null, doneAt: null, note: '' },
    }
    await openDiff()
    expect(notShownFilter()).toBeNull()
  })
})
