import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GitHubDetails, PostedReviewEvent, ReviewResult } from '../../shared/api/index.js'
import { saveReviewDraft, takeReviewDraft } from '../lib/session-head.js'
import { makeComment, makeThread } from '../test/wire.js'
import { useReviewSubmission } from './use-review-submission.js'

afterEach(() => {
  cleanup()
  globalThis.sessionStorage.clear()
  globalThis.localStorage.clear()
  vi.unstubAllGlobals()
})

describe('a restored review whose threads are not loaded', () => {
  it('counts its unchecked comments as changes and keeps them when saved again', () => {
    saveReviewDraft('s1', { summary: null, event: 'COMMENT', deselected: ['minor'], included: [] })
    const { result } = renderHook(() =>
      useReviewSubmission({
        details: null,
        threads: [],
        sessionId: 's1',
        onSubmitted: vi.fn<(result: ReviewResult, event: PostedReviewEvent) => void>(),
      }),
    )

    expect(result.current.dirty).toBe(true)

    result.current.saveDraft('s2')
    expect(takeReviewDraft('s2')).toEqual({
      summary: null,
      event: 'COMMENT',
      deselected: ['minor'],
      included: [],
    })
  })

  it('keeps a check on a finding not decided yet, and counts it as a change', () => {
    saveReviewDraft('s1', { summary: null, event: 'COMMENT', deselected: [], included: ['minor'] })
    const { result } = renderHook(() =>
      useReviewSubmission({
        details: null,
        threads: [],
        sessionId: 's1',
        onSubmitted: vi.fn<(result: ReviewResult, event: PostedReviewEvent) => void>(),
      }),
    )

    // Before the threads say whether the finding is decided, the restored check already counts.
    expect(result.current.dirty).toBe(true)
    act(() => result.current.setUndecided(new Set(['minor'])))
    expect(result.current.isChosen('minor')).toBe(true)

    result.current.saveDraft('s2')
    expect(takeReviewDraft('s2')).toEqual({
      summary: null,
      event: 'COMMENT',
      deselected: [],
      included: ['minor'],
    })
  })

  it('forgets a check on a finding not decided yet when the choice is reset', () => {
    saveReviewDraft('s1', { summary: null, event: 'COMMENT', deselected: [], included: ['minor'] })
    const { result } = renderHook(() =>
      useReviewSubmission({
        details: null,
        threads: [],
        sessionId: 's1',
        onSubmitted: vi.fn<(result: ReviewResult, event: PostedReviewEvent) => void>(),
      }),
    )
    act(() => result.current.setUndecided(new Set(['minor'])))
    expect(result.current.isChosen('minor')).toBe(true)

    act(() => result.current.resetChoice('minor'))
    expect(result.current.isChosen('minor')).toBe(false)
    expect(result.current.dirty).toBe(false)
  })

  it('keeps the same set of undecided findings when handed an equal one', () => {
    const { result } = renderHook(() =>
      useReviewSubmission({
        details: null,
        threads: [],
        sessionId: 's1',
        onSubmitted: vi.fn<(result: ReviewResult, event: PostedReviewEvent) => void>(),
      }),
    )
    act(() => result.current.setUndecided(new Set(['minor'])))
    const first = result.current.undecided
    act(() => result.current.setUndecided(new Set(['minor'])))
    expect(result.current.undecided).toBe(first)
  })

  it('is unchanged without a draft', () => {
    const { result } = renderHook(() =>
      useReviewSubmission({
        details: null,
        threads: [],
        sessionId: 's1',
        onSubmitted: vi.fn<(result: ReviewResult, event: PostedReviewEvent) => void>(),
      }),
    )

    expect(result.current.dirty).toBe(false)
  })
})

describe('a review GitHub took while some comments were held back', () => {
  const threads = [
    makeThread({ id: 'placed', comments: [makeComment({ id: 'c1', kind: 'review' })] }),
    makeThread({ id: 'outside', comments: [makeComment({ id: 'c2', kind: 'review' })] }),
  ]
  const details = {
    headSha: 'abc1234',
    prUrl: 'https://github.com/acme/widgets/pull/1',
    viewerDidAuthor: false,
  } as GitHubDetails

  function answer(result: Partial<ReviewResult>) {
    return vi.stubGlobal(
      'fetch',
      vi.fn<() => Promise<Response>>(async () =>
        Response.json(
          {
            submitted: 1,
            submittedThreadIds: ['placed'],
            commentIds: [],
            skipped: 0,
            failed: 1,
            errors: ['outside the diff'],
            accepted: true,
            reviewUrl: null,
            commitSha: 'abc1234',
            ...result,
          },
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      ),
    )
  }

  it('counts as posted, and keeps the held-back comment chosen', async () => {
    answer({})
    const onSubmitted = vi.fn<(result: ReviewResult, event: PostedReviewEvent) => void>()
    const { result } = renderHook(() =>
      useReviewSubmission({ details, threads, sessionId: 's1', onSubmitted }),
    )
    await waitFor(() => expect(result.current.chosen).toHaveLength(2))

    await act(() => result.current.submit())

    expect(onSubmitted).toHaveBeenCalledTimes(1)
    expect(result.current.isChosen('placed')).toBe(false)
    expect(result.current.isChosen('outside')).toBe(true)
  })

  it('is not posted when GitHub took nothing', async () => {
    answer({ accepted: false, submitted: 0, submittedThreadIds: [] })
    const onSubmitted = vi.fn<(result: ReviewResult, event: PostedReviewEvent) => void>()
    const { result } = renderHook(() =>
      useReviewSubmission({ details, threads, sessionId: 's1', onSubmitted }),
    )
    await waitFor(() => expect(result.current.chosen).toHaveLength(2))

    await act(() => result.current.submit())

    expect(onSubmitted).not.toHaveBeenCalled()
    expect(result.current.isChosen('placed')).toBe(true)
  })

  it('is not posted when GitHub refused a review without comments', async () => {
    answer({
      accepted: false,
      submitted: 0,
      submittedThreadIds: [],
      failed: 0,
      errors: ['Can not approve your own pull request'],
    })
    const onSubmitted = vi.fn<(result: ReviewResult, event: PostedReviewEvent) => void>()
    const { result } = renderHook(() =>
      useReviewSubmission({ details, threads, sessionId: 's1', onSubmitted }),
    )
    await waitFor(() => expect(result.current.chosen).toHaveLength(2))
    act(() => result.current.setEvent('APPROVE'))

    await act(() => result.current.submit())

    expect(onSubmitted).not.toHaveBeenCalled()
    expect(result.current.event).toBe('APPROVE')
  })
})
