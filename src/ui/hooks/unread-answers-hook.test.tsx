import { act, renderHook } from '@testing-library/react'
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import type { CommentThread } from '../components/comments/types.js'
import { makeComment, makeThread } from '../test/wire.js'
import { useUnreadAnswers } from './use-unread-answers.js'

const onScreen = vi.hoisted(() => ({ ids: new Set<string>() }))
vi.mock('../lib/answer-alerts.js', () => ({
  isAnswerOnScreen: (commentId: string) => onScreen.ids.has(commentId),
}))

const asked: CommentThread[] = [thread('asked', ['q'], null)]
const answered: CommentThread[] = [thread('asked', ['q', 'a'], null)]
const answeredAndSeen: CommentThread[] = [thread('asked', ['q', 'a'], 'a')]

/** The comments start with the reader's question; the agent wrote the others. */
function thread(id: string, comments: string[], seenCommentId: string | null): CommentThread {
  return makeThread({
    id,
    seenCommentId,
    comments: comments.map((commentId, index) =>
      makeComment({
        id: commentId,
        kind: 'aside',
        author: index === 0 ? { name: 'You', type: 'user' } : { name: 'Agent', type: 'agent' },
      }),
    ),
  })
}

interface Mark {
  path: string
  body: string
}

let visibility: DocumentVisibilityState
let marks: Mark[]
let status: number

beforeEach(() => {
  vi.useFakeTimers()
  onScreen.ids = new Set()
  visibility = 'visible'
  marks = []
  status = 200
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility)
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    marks.push({ path, body: init.body as string })
    return Response.json({}, { status })
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const MARK: Mark = { path: '/api/threads/asked/seen', body: '{"commentId":"a"}' }

function setup(threads: CommentThread[] | undefined) {
  return renderHook(
    (props: { threads: CommentThread[] | undefined }) => useUnreadAnswers(props.threads),
    { initialProps: { threads } },
  )
}

async function pass(ms: number) {
  await act(() => vi.advanceTimersByTimeAsync(ms))
}

describe('useUnreadAnswers', () => {
  it('should keep an answer unread until it is on the screen, and then tell the server once', async () => {
    const { result, rerender } = setup(answered)
    await pass(5000)
    expect([...result.current]).toEqual(['a'])
    expect(marks).toEqual([])

    onScreen.ids.add('a')
    act(() => void document.dispatchEvent(new Event('scroll')))
    await pass(50)
    expect([...result.current]).toEqual([])
    expect(marks).toEqual([MARK])

    onScreen.ids.clear()
    rerender({ threads: [...answered] })
    await pass(1500)
    rerender({ threads: answeredAndSeen })
    await pass(60_000)
    expect([...result.current]).toEqual([])
    expect(marks).toEqual([MARK])
  })

  it('should call an answer unread at first when the page opens at it', async () => {
    onScreen.ids.add('a')
    const { result } = setup(answered)
    expect([...result.current]).toEqual(['a'])
    await pass(1100)
    expect([...result.current]).toEqual([])
    expect(marks).toEqual([MARK])
  })

  it('should never call an answer unread that arrives in front of the reader', () => {
    onScreen.ids.add('a')
    const { result, rerender } = setup(asked)
    rerender({ threads: answered })
    expect([...result.current]).toEqual([])
    expect(marks).toEqual([MARK])
  })

  it('should wait for the reader to come back to the tab', async () => {
    visibility = 'hidden'
    onScreen.ids.add('a')
    const { result, rerender } = setup(asked)
    rerender({ threads: answered })
    await pass(5000)
    expect([...result.current]).toEqual(['a'])
    expect(marks).toEqual([])

    visibility = 'visible'
    act(() => void document.dispatchEvent(new Event('visibilitychange')))
    await pass(50)
    expect([...result.current]).toEqual([])
    expect(marks).toEqual([MARK])
  })

  it('should send the mark again later while the server still lacks it', async () => {
    status = 503
    onScreen.ids.add('a')
    const { result } = setup(answered)
    await pass(5000)
    expect(marks).toHaveLength(1)

    status = 200
    await pass(7000)
    expect(marks).toEqual([MARK, MARK])
    expect([...result.current]).toEqual([])
  })

  it.each([
    { name: 'before the threads are loaded, and for a guest', threads: undefined },
    { name: 'without an answer', threads: asked },
    { name: 'when the server knows the answer as seen', threads: answeredAndSeen },
  ])('should have nothing unread $name', async ({ threads }) => {
    onScreen.ids.add('a')
    const { result } = setup(threads)
    await pass(5000)
    expect([...result.current]).toEqual([])
    expect(marks).toEqual([])
  })
})
