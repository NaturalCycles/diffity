import { act, cleanup, render, screen } from '@testing-library/react'
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { SignedOutBanner } from './components/layout/signed-out-banner.js'
import { useFlowReview } from './hooks/use-flow-review.js'
import { apiRequest } from './lib/request.js'
import {
  isSignedOut,
  markSignedOut,
  readPageState,
  reloadIfSafe,
  resetSignInForTests,
  shouldAutoReload,
} from './lib/sign-in.js'
import { makeComment, makeThread } from './test/wire.js'

beforeEach(() => {
  resetSignInForTests()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})

const CLEAN = { visible: true, hasDraft: false, editing: false, unsavedWrite: false }

describe('the request helper', () => {
  it('asks not to follow redirects and passes a normal response through', async () => {
    const response = new Response('{}', { status: 200 })
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(response)
    vi.stubGlobal('fetch', fetchMock)

    expect(await apiRequest('/api/info', { method: 'POST' })).toBe(response)
    expect(fetchMock).toHaveBeenCalledWith('/api/info', { method: 'POST', redirect: 'manual' })
    expect(isSignedOut()).toBe(false)
  })

  it('passes an error response through for the caller to handle', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 500 })),
    )

    expect((await apiRequest('/api/info')).status).toBe(500)
    expect(isSignedOut()).toBe(false)
  })

  it('marks the page signed out and rejects on a redirect', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn<() => Promise<Pick<Response, 'type' | 'status' | 'ok'>>>()
        .mockResolvedValue({ type: 'opaqueredirect', status: 0, ok: false }),
    )

    await expect(apiRequest('/api/info')).rejects.toThrow('Signed out')
    expect(isSignedOut()).toBe(true)
    expect(readPageState().unsavedWrite).toBe(false)
  })

  it('marks the page signed out on a 401, and never reloads it on its own after a failed write', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockResolvedValue(new Response('', { status: 401 })),
    )

    await expect(apiRequest('/api/threads/1', { method: 'PATCH' })).rejects.toThrow('Signed out')
    expect(isSignedOut()).toBe(true)
    expect(readPageState().unsavedWrite).toBe(true)
    expect(reloadIfSafe(vi.fn<() => void>())).toBe(false)
  })

  it('does not reload on its own while a write is still under way', async () => {
    let answer!: (res: Response) => void
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockReturnValueOnce(
        new Promise<Response>(resolve => {
          answer = resolve
        }),
      ),
    )

    const save = apiRequest('/api/threads/1', { method: 'PATCH' })
    expect(readPageState().unsavedWrite).toBe(true)
    markSignedOut()
    expect(reloadIfSafe(vi.fn<() => void>())).toBe(false)

    answer(new Response('{}', { status: 200 }))
    await save
    expect(readPageState().unsavedWrite).toBe(false)
  })
})

describe('reloading after the sign-in expired', () => {
  it('reloads a visible page with nothing typed', () => {
    expect(shouldAutoReload(CLEAN, false)).toBe(true)
  })

  it('leaves a page with a draft, a focused field or a hidden tab alone', () => {
    expect(shouldAutoReload({ ...CLEAN, hasDraft: true }, false)).toBe(false)
    expect(shouldAutoReload({ ...CLEAN, editing: true }, false)).toBe(false)
    expect(shouldAutoReload({ ...CLEAN, visible: false }, false)).toBe(false)
    expect(shouldAutoReload({ ...CLEAN, unsavedWrite: true }, false)).toBe(false)
  })

  it('reloads only once', () => {
    const reload = vi.fn<() => void>()
    expect(reloadIfSafe(reload, CLEAN)).toBe(true)
    expect(reloadIfSafe(reload, CLEAN)).toBe(false)
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('counts typed text as a draft, and a focused field as editing', () => {
    const textarea = document.createElement('textarea')
    const checkbox = document.createElement('input')
    checkbox.type = 'checkbox'
    document.body.append(textarea, checkbox)
    expect(readPageState()).toMatchObject({ hasDraft: false, editing: false })

    textarea.value = 'half a comment'
    expect(readPageState().hasDraft).toBe(true)

    textarea.value = ''
    textarea.focus()
    expect(readPageState().editing).toBe(true)
  })
})

describe('the signed-out banner', () => {
  it('shows nothing while signed in', () => {
    render(<SignedOutBanner />)
    expect(screen.queryByTestId('signed-out-banner')).toBeNull()
  })

  it('offers a reload instead of reloading over a draft', () => {
    const textarea = document.createElement('textarea')
    textarea.value = 'unsent'
    document.body.append(textarea)
    render(<SignedOutBanner />)

    act(() => markSignedOut())

    expect(screen.getByTestId('signed-out-banner').textContent).toContain(
      'Your sign-in expired. Reload to sign in again.',
    )
    expect(screen.getByRole('button', { name: 'Reload' })).toBeTruthy()
  })
})

const flowThreads = [
  makeThread({ id: 't1', comments: [makeComment({ id: 'c1', body: 'P2: something' })] }),
]

/** The page with the flow's review held in memory, and no post screen showing it. */
function HeldReview() {
  const { review } = useFlowReview({
    details: null,
    threads: flowThreads,
    sessionId: null,
    reviewInProgress: false,
    mode: 'flow',
    onPosted: () => {},
  })
  return <button onClick={() => review.setEvent('APPROVE')}>Choose approve</button>
}

describe('a review held off the post screen', () => {
  it('keeps the signed-out page from reloading once changed, and is released on leaving', () => {
    const reload = vi.fn<() => void>()
    render(<HeldReview />)
    expect(readPageState().hasDraft).toBe(false)

    act(() => screen.getByRole('button', { name: 'Choose approve' }).click())
    expect(readPageState().hasDraft).toBe(true)
    expect(reloadIfSafe(reload)).toBe(false)
    expect(reload).not.toHaveBeenCalled()

    cleanup()
    expect(reloadIfSafe(reload)).toBe(true)
    expect(reload).toHaveBeenCalledOnce()
  })
})
