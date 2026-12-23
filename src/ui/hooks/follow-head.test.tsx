import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { act, render, cleanup, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { describe, it, expect, afterEach, vi } from 'vitest'
import { GitHubDialog } from '../components/layout/github-dialog.js'
import { MovedOnBanner } from '../components/layout/moved-on-banner.js'
import type { GitHubDetails, MovedOn } from '../lib/api.js'
import { saveDecided } from '../lib/flow-progress.js'
import type { ReviewMode } from '../lib/review-mode.js'
import {
  hasReviewDraft,
  navigation,
  saveReviewDraft,
  sessionHref,
  takeReviewDraft,
} from '../lib/session-head.js'
import { repoInfoOptions } from '../queries/info.js'
import { makeComment, makeThread, bodyText, requestUrl } from '../test/wire.js'
import { useFlowReview } from './use-flow-review.js'
import { useFollowHead } from './use-follow-head.js'
import { useRequestReview } from './use-info.js'

const OLD = 'a'.repeat(40)
const NEW = 'b'.repeat(40)

interface Call {
  url: string
  method: string
  body: unknown
}

function stubServer(answers: Record<string, (body: unknown) => Response>): Call[] {
  const calls: Call[] = []
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = requestUrl(input)
    const body = init?.body ? JSON.parse(bodyText(init)) : undefined
    // The post dialog also reads the reader's decisions, which these tests do not count.
    if (!url.endsWith('/api/decisions')) {
      calls.push({ url, method: init?.method ?? 'GET', body })
    }
    const path = Object.keys(answers).find(key => url.endsWith(key))
    return path ? answers[path](body) : Response.json({ error: 'Not found' }, { status: 404 })
  })
  return calls
}

function stubNavigation() {
  return vi.spyOn(navigation, 'replace').mockImplementation(() => {})
}

afterEach(() => {
  cleanup()
  setVisibility('visible', false)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  sessionStorage.clear()
})

describe('the address of the same view in another session', () => {
  it('swaps the session and keeps the rest', () => {
    const location = { pathname: '/s/old/', search: '?view=unified', hash: '#src.ts' }
    expect(sessionHref('new', location, '/s/old')).toBe('/s/new/?view=unified#src.ts')
    expect(sessionHref('new', { pathname: '/s/old', search: '', hash: '' }, '/s/old')).toBe(
      '/s/new/',
    )
  })
})

function Harness({
  movedOn,
  reviewing,
  children,
}: {
  movedOn: MovedOn | null
  reviewing?: boolean
  children?: ReactNode
}) {
  const head = useFollowHead('old', movedOn, reviewing)
  return (
    <>
      {children}
      {head.movedOn ? (
        <MovedOnBanner
          headSha={head.movedOn.headSha}
          updating={head.updating}
          onUpdate={head.update}
        />
      ) : (
        <span>current</span>
      )}
    </>
  )
}

let visibility: DocumentVisibilityState = 'visible'

function setVisibility(state: DocumentVisibilityState, announce = true) {
  visibility = state
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility })
  if (announce) {
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'))
    })
  }
}

const moved: MovedOn = { headSha: NEW, sessionId: 'new' }

describe('a review page behind its pull request', () => {
  it('moves to the current head on load, without asking', async () => {
    const calls = stubServer({
      '/api/advance': () => Response.json({ sessionId: 'new', headSha: NEW }),
    })
    const replace = stubNavigation()
    render(<Harness movedOn={{ headSha: NEW, sessionId: null }} />)

    await waitFor(() => expect(replace).toHaveBeenCalledWith('/s/new/'))
    expect(calls.map(call => [call.method, call.url, call.body])).toEqual([
      ['POST', '/api/advance', { prepare: true }],
      ['POST', '/api/advance', { prepare: false }],
    ])
  })

  it('stays and offers the update while an agent is still reviewing this session', async () => {
    const calls = stubServer({
      '/api/advance': () => Response.json({ sessionId: 'new', headSha: NEW }),
    })
    const replace = stubNavigation()
    render(<Harness movedOn={{ headSha: NEW, sessionId: null }} reviewing />)

    expect(await screen.findByTestId('moved-on-banner')).toBeTruthy()
    expect(calls).toHaveLength(0)
    expect(replace).not.toHaveBeenCalled()
  })

  it('offers an update when the head moves while the page is open, and moves only when asked', async () => {
    const calls = stubServer({
      '/api/advance': () => Response.json({ sessionId: 'new', headSha: NEW }),
    })
    const replace = stubNavigation()
    const { rerender } = render(<Harness movedOn={null} />)
    expect(screen.getByText('current')).toBeTruthy()

    rerender(<Harness movedOn={{ headSha: NEW, sessionId: 'new' }} />)
    const banner = await screen.findByTestId('moved-on-banner')
    expect(banner.textContent).toContain(`moved on to ${NEW.slice(0, 7)}`)
    expect(calls).toHaveLength(0)
    expect(replace).not.toHaveBeenCalled()

    await userEvent.setup().click(screen.getByRole('button', { name: 'Update' }))
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/s/new/'))
    expect(calls.map(call => call.url)).toEqual(['/api/advance'])
  })

  it('stays when the server finds the session current after all', async () => {
    stubServer({ '/api/advance': () => Response.json({ sessionId: 'old', headSha: OLD }) })
    const replace = stubNavigation()
    render(<Harness movedOn={{ headSha: NEW, sessionId: null }} />)

    await waitFor(() => expect(screen.getByRole('button', { name: 'Update' })).toBeTruthy())
    expect(replace).not.toHaveBeenCalled()
  })
})

describe('a review page nobody is looking at', () => {
  it('follows a head that moves while the tab is hidden', async () => {
    const calls = stubServer({
      '/api/advance': () => Response.json({ sessionId: 'new', headSha: NEW }),
    })
    const replace = stubNavigation()
    const { rerender } = render(<Harness movedOn={null} />)
    setVisibility('hidden', false)

    rerender(<Harness movedOn={moved} />)
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/s/new/'))
    expect(calls.map(call => call.body)).toEqual([{ prepare: true }, { prepare: false }])
  })

  it('follows when the reader leaves the tab, or comes back to it, with the update still on offer', async () => {
    const calls = stubServer({
      '/api/advance': () => Response.json({ sessionId: 'new', headSha: NEW }),
    })
    const replace = stubNavigation()
    const { rerender } = render(<Harness movedOn={null} />)
    rerender(<Harness movedOn={moved} />)
    expect(await screen.findByTestId('moved-on-banner')).toBeTruthy()
    expect(calls).toHaveLength(0)

    setVisibility('hidden')
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/s/new/'))
    expect(calls).toHaveLength(2)
  })

  it('stays when the reader starts writing while the new head is being fetched', async () => {
    let answer!: () => void
    const answered = new Promise<void>(resolve => {
      answer = resolve
    })
    const calls = stubServer({
      '/api/advance': () => Response.json({ sessionId: 'new', headSha: NEW }),
    })
    const fetchNow = globalThis.fetch
    vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
      await answered
      return fetchNow(...args)
    })
    const replace = stubNavigation()
    const { rerender } = render(
      <Harness movedOn={null}>
        <input aria-label="Reply" />
      </Harness>,
    )
    setVisibility('hidden', false)
    rerender(
      <Harness movedOn={moved}>
        <input aria-label="Reply" />
      </Harness>,
    )

    screen.getByRole('textbox', { name: 'Reply' }).focus()
    answer()
    await waitFor(() => expect(calls).toHaveLength(1))
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(calls.map(call => call.body)).toEqual([{ prepare: true }])
    expect(replace).not.toHaveBeenCalled()
    expect(screen.getByTestId('moved-on-banner')).toBeTruthy()
  })

  it('stays when a review is asked for while the new head is being fetched', async () => {
    let answer!: () => void
    const answered = new Promise<void>(resolve => {
      answer = resolve
    })
    const calls = stubServer({
      '/api/advance': () => Response.json({ sessionId: 'new', headSha: NEW }),
    })
    const fetchNow = globalThis.fetch
    vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
      await answered
      return fetchNow(...args)
    })
    const replace = stubNavigation()
    const { rerender } = render(<Harness movedOn={null} />)
    setVisibility('hidden', false)
    rerender(<Harness movedOn={moved} />)

    rerender(<Harness movedOn={moved} reviewing />)
    answer()
    await waitFor(() => expect(calls).toHaveLength(1))
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(replace).not.toHaveBeenCalled()
  })

  it('stays while the reader is on the page', async () => {
    const calls = stubServer({
      '/api/advance': () => Response.json({ sessionId: 'new', headSha: NEW }),
    })
    const replace = stubNavigation()
    const { rerender } = render(<Harness movedOn={null} />)
    rerender(<Harness movedOn={moved} />)
    expect(await screen.findByTestId('moved-on-banner')).toBeTruthy()
    rerender(<Harness movedOn={{ ...moved }} />)
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(calls).toHaveLength(0)
    expect(replace).not.toHaveBeenCalled()
  })

  const blockers: [string, () => ReactNode, () => void][] = [
    ['a draft in a field', () => <textarea defaultValue="Half a thought" />, () => {}],
    [
      'a field being edited',
      () => <input aria-label="Reply" />,
      () => screen.getByRole('textbox', { name: 'Reply' }).focus(),
    ],
    ['the post dialog open', () => <div data-post-dialog />, () => {}],
  ]

  it.each(blockers)('stays and offers the update with %s', async (_name, extra, prepare) => {
    const calls = stubServer({
      '/api/advance': () => Response.json({ sessionId: 'new', headSha: NEW }),
    })
    const replace = stubNavigation()
    const { rerender } = render(<Harness movedOn={null}>{extra()}</Harness>)
    prepare()
    setVisibility('hidden', false)

    rerender(<Harness movedOn={moved}>{extra()}</Harness>)
    expect(await screen.findByTestId('moved-on-banner')).toBeTruthy()
    setVisibility('visible')
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(calls).toHaveLength(0)
    expect(replace).not.toHaveBeenCalled()
  })

  it('stays while an agent is reviewing this session, even hidden', async () => {
    const calls = stubServer({
      '/api/advance': () => Response.json({ sessionId: 'new', headSha: NEW }),
    })
    const { rerender } = render(<Harness movedOn={null} reviewing />)
    setVisibility('hidden', false)
    rerender(<Harness movedOn={moved} reviewing />)
    expect(await screen.findByTestId('moved-on-banner')).toBeTruthy()
    setVisibility('visible')
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(calls).toHaveLength(0)
  })
})

const details: GitHubDetails = {
  prNumber: 7,
  prTitle: 'Change line ten',
  prUrl: 'https://github.com/o/r/pull/7',
  prCreatedAt: '2026-08-21T10:00:00.000Z',
  headSha: OLD,
  commentCount: 0,
  viewerDidAuthor: false,
  prAuthor: 'octocat',
  prBody: '',
  reviews: [],
}

const threads = [
  makeThread({ id: 't1', comments: [makeComment({ id: 'c1', body: 'P2: one' })] }),
  makeThread({ id: 't2', comments: [makeComment({ id: 'c2', body: 'P2: two' })] }),
]

function renderDialog(sessionId: string) {
  // The reader kept both findings in the flow, so both are checked.
  saveDecided(sessionId, ['finding:t1', 'finding:t2'])
  return render(
    <GitHubDialog
      details={details}
      threads={threads}
      sessionId={sessionId}
      onPulled={vi.fn<() => void>()}
      onClose={vi.fn<() => void>()}
    />,
  )
}

function movedOn() {
  return Response.json(
    { error: 'The pull request has moved on', code: 'moved_on', headSha: NEW, sessionHeadSha: OLD },
    { status: 409 },
  )
}

function posted() {
  return Response.json({
    submitted: 2,
    submittedThreadIds: ['t1', 't2'],
    commentIds: [],
    skipped: 0,
    failed: 0,
    errors: [],
    accepted: true,
    reviewUrl: 'u',
    commitSha: OLD,
  })
}

describe('posting after the pull request moved on', () => {
  it('asks first, and posts to the reviewed commit when told to', async () => {
    let refuse = true
    const calls = stubServer({ '/api/github/create-review': () => (refuse ? movedOn() : posted()) })
    const user = userEvent.setup()
    renderDialog('old')

    await user.click(screen.getByRole('button', { name: 'Post 2 comments' }))
    const confirm = await screen.findByTestId('moved-on-confirm')
    expect(confirm.textContent).toContain(NEW.slice(0, 7))
    expect(screen.getByRole('button', { name: `Update to ${NEW.slice(0, 7)}` })).toBeTruthy()
    expect((calls[0].body as { allowOutdated?: boolean }).allowOutdated).toBeUndefined()

    refuse = false
    await user.click(screen.getByRole('button', { name: `Post to ${OLD.slice(0, 7)} anyway` }))
    await waitFor(() => expect(calls).toHaveLength(2))
    expect(calls[1].body).toMatchObject({ event: 'COMMENT', allowOutdated: true })
  })

  it('does not post to the reviewed commit once there is nothing to post', async () => {
    stubServer({ '/api/github/create-review': movedOn })
    const user = userEvent.setup()
    renderDialog('old')

    await user.click(screen.getByRole('button', { name: 'Post 2 comments' }))
    const anyway = await screen.findByRole('button', { name: `Post to ${OLD.slice(0, 7)} anyway` })
    expect((anyway as HTMLButtonElement).disabled).toBe(false)
    await user.click(screen.getByRole('button', { name: 'Deselect all' }))
    expect((anyway as HTMLButtonElement).disabled).toBe(true)
  })

  it('updates to the new head, and the draft comes along', async () => {
    const calls = stubServer({
      '/api/github/create-review': movedOn,
      '/api/advance': () => Response.json({ sessionId: 'new', headSha: NEW }),
    })
    const replace = stubNavigation()
    const user = userEvent.setup()
    renderDialog('old')

    await user.click(screen.getAllByRole('checkbox')[0])
    await user.click(screen.getByRole('button', { name: 'Write a summary' }))
    await user.type(screen.getByRole('textbox', { name: 'Summary' }), 'Looks right')
    await user.click(screen.getByRole('button', { name: /^request changes$/i }))
    await user.click(
      screen.getByRole('button', { name: 'Request changes with 1 comment and summary' }),
    )
    await user.click(await screen.findByRole('button', { name: `Update to ${NEW.slice(0, 7)}` }))
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/s/new/'))
    expect(calls.map(call => call.url)).toEqual(['/api/github/create-review', '/api/advance'])

    cleanup()
    renderDialog('new')
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Summary' }).value).toBe(
      'Looks right',
    )
    expect(
      screen.getByRole('button', { name: /^request changes$/i }).getAttribute('aria-pressed'),
    ).toBe('true')
    expect(
      screen.getByRole('button', { name: 'Request changes with 1 comment and summary' }),
    ).toBeTruthy()

    cleanup()
    renderDialog('new')
    expect(screen.queryByRole('textbox', { name: 'Summary' })).toBeNull()
  })
})

function RequestHarness() {
  const { data } = useQuery(repoInfoOptions())
  const request = useRequestReview()
  return data ? <button onClick={() => request.mutate()}>Ask</button> : null
}

describe('asking for a review after the pull request moved on', () => {
  it('goes to the session the review was asked for on', async () => {
    const run = { state: 'queued', queuedAt: null, startedAt: null, doneAt: null, note: '' }
    stubServer({
      '/api/info': () => Response.json({ sessionId: 'old', review: { ...run, state: 'none' } }),
      '/api/review-request': () => Response.json({ ...run, sessionId: 'new' }),
    })
    const replace = stubNavigation()
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <RequestHarness />
      </QueryClientProvider>,
    )

    await userEvent.setup().click(await screen.findByRole('button', { name: 'Ask' }))
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/s/new/'))
    expect(client.getQueryData(repoInfoOptions().queryKey)?.review?.state).toBe('none')
    client.clear()
  })
})

const flowThreads = [
  makeThread({ id: 't1', comments: [makeComment({ id: 'c1', body: 'P2: something' })] }),
]

/** The page with the flow's review held above its screens, none of them the post screen. */
function FlowReviewHarness({
  movedOn,
  mode = 'flow',
}: {
  movedOn: MovedOn | null
  mode?: ReviewMode | null
}) {
  const { review } = useFlowReview({
    details: null,
    threads: flowThreads,
    sessionId: 'old',
    reviewInProgress: false,
    mode,
    onPosted: () => {},
  })
  const head = useFollowHead('old', movedOn, false, review)
  return (
    <>
      <button onClick={() => review.setEvent('APPROVE')}>Choose approve</button>
      <button onClick={() => review.toggle('t1')}>Uncheck</button>
      {head.movedOn ? (
        <MovedOnBanner
          headSha={head.movedOn.headSha}
          updating={head.updating}
          onUpdate={head.update}
        />
      ) : (
        <span>current</span>
      )}
    </>
  )
}

describe('a review put together in the flow, on another screen than posting', () => {
  it.each([
    ['its type changed', 'Choose approve'],
    ['a comment unchecked', 'Uncheck'],
  ])('keeps a hidden tab where it is with %s', async (_name, change) => {
    const calls = stubServer({
      '/api/advance': () => Response.json({ sessionId: 'new', headSha: NEW }),
    })
    const replace = stubNavigation()
    const { rerender } = render(<FlowReviewHarness movedOn={null} />)
    await userEvent.setup().click(screen.getByRole('button', { name: change }))
    setVisibility('hidden', false)

    rerender(<FlowReviewHarness movedOn={moved} />)
    expect(await screen.findByTestId('moved-on-banner')).toBeTruthy()
    setVisibility('visible')
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(calls).toHaveLength(0)
    expect(replace).not.toHaveBeenCalled()
  })

  it('lets a hidden tab follow the head while the review is untouched', async () => {
    stubServer({ '/api/advance': () => Response.json({ sessionId: 'new', headSha: NEW }) })
    const replace = stubNavigation()
    const { rerender } = render(<FlowReviewHarness movedOn={null} />)
    setVisibility('hidden', false)

    rerender(<FlowReviewHarness movedOn={moved} />)
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/s/new/'))
  })
})

describe('the update banner with a review held by the flow', () => {
  it('takes a changed review along as a draft for the new session', async () => {
    const calls = stubServer({
      '/api/advance': () => Response.json({ sessionId: 'new', headSha: NEW }),
    })
    const replace = stubNavigation()
    const user = userEvent.setup()
    const { rerender } = render(<FlowReviewHarness movedOn={null} />)
    await user.click(screen.getByRole('button', { name: 'Choose approve' }))
    await user.click(screen.getByRole('button', { name: 'Uncheck' }))

    rerender(<FlowReviewHarness movedOn={moved} />)
    await user.click(await screen.findByRole('button', { name: 'Update' }))
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/s/new/'))
    expect(calls.map(call => call.url)).toEqual(['/api/advance'])
    expect(takeReviewDraft('new')).toEqual({
      summary: null,
      event: 'APPROVE',
      deselected: ['t1'],
      included: [],
    })
  })

  it('leaves an untouched review behind', async () => {
    stubServer({ '/api/advance': () => Response.json({ sessionId: 'new', headSha: NEW }) })
    const replace = stubNavigation()
    const { rerender } = render(<FlowReviewHarness movedOn={null} />)

    rerender(<FlowReviewHarness movedOn={moved} />)
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Update' }))
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/s/new/'))
    expect(hasReviewDraft('new')).toBe(false)
  })

  it('does nothing while the review is being submitted', async () => {
    const calls = stubServer({
      '/api/advance': () => Response.json({ sessionId: 'new', headSha: NEW }),
    })
    const replace = stubNavigation()
    const saveDraft = vi.fn<(nextSessionId: string) => void>()

    function Submitting() {
      const head = useFollowHead('old', null, false, { dirty: true, submitting: true, saveDraft })
      return <button onClick={head.update}>Update</button>
    }

    render(<Submitting />)

    await userEvent.setup().click(screen.getByRole('button', { name: 'Update' }))
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(calls).toHaveLength(0)
    expect(saveDraft).not.toHaveBeenCalled()
    expect(replace).not.toHaveBeenCalled()
  })
})

describe('opening an outdated session that takes up a review draft', () => {
  it.each([
    ['known at mount', 'flow' as const],
    ['decided once the mode is known', null],
  ])('stays with the draft when its mode is %s', async (_name, mode) => {
    saveReviewDraft('old', { summary: null, event: 'APPROVE', deselected: [], included: [] })
    const calls = stubServer({
      '/api/advance': () => Response.json({ sessionId: 'new', headSha: NEW }),
    })
    const replace = stubNavigation()
    const { rerender } = render(<FlowReviewHarness movedOn={moved} mode={mode} />)
    rerender(<FlowReviewHarness movedOn={moved} mode="flow" />)

    expect(await screen.findByTestId('moved-on-banner')).toBeTruthy()
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(calls.map(call => call.body)).toEqual([{ prepare: true }])
    expect(replace).not.toHaveBeenCalled()
    expect(hasReviewDraft('old')).toBe(false)
  })

  it('moves on with a review left at its defaults', async () => {
    stubServer({ '/api/advance': () => Response.json({ sessionId: 'new', headSha: NEW }) })
    const replace = stubNavigation()
    render(<FlowReviewHarness movedOn={moved} />)

    await waitFor(() => expect(replace).toHaveBeenCalledWith('/s/new/'))
  })
})
