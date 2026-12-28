import { describe, it, expect } from 'vitest'
import {
  parseCreateThreadRequest,
  parseReplyRequest,
  parseUpdateThreadStatusRequest,
  parseDeleteThreadsRequest,
  parseEditCommentRequest,
  parsePullCommentsRequest,
  parseReviewSubmission,
  parseSeenAnswerRequest,
} from './index.js'

const goodThread = {
  sessionId: 's1',
  filePath: 'src/a.ts',
  side: 'new',
  startLine: 3,
  endLine: 5,
  body: 'looks wrong',
  author: { name: 'You', type: 'user' },
}

function errorOf(result: { ok: boolean; error?: string }): string {
  expect(result.ok).toBe(false)
  return (result as { ok: false; error: string }).error
}

describe('a thread request', () => {
  it('passes with exactly the fields it sent', () => {
    const result = parseCreateThreadRequest({ ...goodThread, kind: 'aside' })

    expect(result).toEqual({
      ok: true,
      value: {
        ...goodThread,
        anchorContent: undefined,
        kind: 'aside',
        author: { name: 'You', type: 'user', avatarUrl: undefined },
      },
    })
  })

  it('is built from the fields it names, so extras never reach storage', () => {
    const result = parseCreateThreadRequest({
      ...goodThread,
      author: { name: 'You', type: 'user', role: 'admin' },
      extra: 'field',
    })

    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.value).not.toHaveProperty('extra')
      expect(result.value.author).not.toHaveProperty('role')
    }
  })

  it.each([
    [{ ...goodThread, author: { name: 1, type: 'user' } }, 'author.name'],
    [
      { ...goodThread, author: { name: 'You', type: 'robot' } },
      'author.type must be one of: user, agent',
    ],
    [{ ...goodThread, author: 'You' }, 'author must be an object'],
    [{ ...goodThread, side: 'sideways' }, 'side must be one of: old, new'],
    [{ ...goodThread, startLine: 1.5 }, 'startLine must be an integer >= 0'],
    [{ ...goodThread, startLine: -1 }, 'startLine'],
    [{ ...goodThread, endLine: '5' }, 'endLine'],
    [{ ...goodThread, body: '' }, 'body must be a non-empty string'],
    [{ ...goodThread, kind: 'weird' }, 'kind must be one of: review, aside'],
    [{ ...goodThread, sessionId: undefined }, 'sessionId'],
  ])('rejects %j naming the field', (body, expected) => {
    expect(errorOf(parseCreateThreadRequest(body))).toContain(expected)
  })

  it('rejects a body that is not an object', () => {
    expect(errorOf(parseCreateThreadRequest(null))).toContain('Request body must be an object')
    expect(errorOf(parseCreateThreadRequest([goodThread]))).toContain('Request body')
    expect(errorOf(parseCreateThreadRequest('{}'))).toContain('Request body')
  })

  it('rejects a range that ends before it starts', () => {
    expect(errorOf(parseCreateThreadRequest({ ...goodThread, startLine: 5, endLine: 2 }))).toBe(
      'endLine must not be before startLine',
    )
  })

  it('allows line 0, where general comments live', () => {
    expect(parseCreateThreadRequest({ ...goodThread, startLine: 0, endLine: 0 }).ok).toBe(true)
  })

  it('carries ask only as a boolean', () => {
    expect(parseCreateThreadRequest({ ...goodThread, ask: true })).toMatchObject({
      ok: true,
      value: { ask: true },
    })
    expect(
      parseReplyRequest({ body: 'hi', author: { name: 'A', type: 'user' }, ask: false }),
    ).toMatchObject({ ok: true, value: { ask: false } })
    expect(errorOf(parseCreateThreadRequest({ ...goodThread, ask: 'yes' }))).toBe(
      'ask must be a boolean',
    )
  })
})

describe('the smaller bodies', () => {
  it('replies need body and author', () => {
    expect(parseReplyRequest({ body: 'hi', author: { name: 'A', type: 'agent' } }).ok).toBe(true)
    expect(errorOf(parseReplyRequest({ body: 'hi' }))).toContain('author')
    expect(
      errorOf(
        parseReplyRequest({ body: 'hi', author: { name: 'A', type: 'agent' }, kind: 'maybe' }),
      ),
    ).toContain('kind')
  })

  it('status must be a real status', () => {
    expect(parseUpdateThreadStatusRequest({ status: 'resolved', summary: 'done' }).ok).toBe(true)
    expect(errorOf(parseUpdateThreadStatusRequest({ status: 'zapped' }))).toBe(
      'status must be one of: open, resolved, dismissed',
    )
  })

  it('deleting all threads names the session', () => {
    expect(parseDeleteThreadsRequest({ sessionId: 's1' }).ok).toBe(true)
    expect(errorOf(parseDeleteThreadsRequest({}))).toContain('sessionId')
  })

  it('an edit needs its new body', () => {
    expect(parseEditCommentRequest({ body: 'new text' }).ok).toBe(true)
    expect(errorOf(parseEditCommentRequest({ body: 2 }))).toContain('body')
  })

  it('should need the comment of a seen answer', () => {
    expect(parseSeenAnswerRequest({ commentId: 'c1' })).toEqual({
      ok: true,
      value: { commentId: 'c1' },
    })
    expect(errorOf(parseSeenAnswerRequest({}))).toContain('commentId')
  })

  it('pulling comments names the session', () => {
    expect(parsePullCommentsRequest({ sessionId: 's1' }).ok).toBe(true)
    expect(errorOf(parsePullCommentsRequest({ sessionId: '' }))).toContain('sessionId')
  })
})

describe('a review submission', () => {
  const comment = {
    threadId: 't1',
    filePath: 'src/a.ts',
    side: 'RIGHT',
    startLine: null,
    endLine: 5,
    body: 'P2: rename this',
  }

  it('passes whole and defaults what may be absent', () => {
    const result = parseReviewSubmission({ event: 'COMMENT', comments: [comment] })

    expect(result).toEqual({
      ok: true,
      value: { event: 'COMMENT', body: '', comments: [{ ...comment }] },
    })
  })

  it('carries allowOutdated, and refuses one that is not a boolean', () => {
    expect(parseReviewSubmission({ event: 'APPROVE', allowOutdated: true })).toEqual({
      ok: true,
      value: { event: 'APPROVE', body: '', comments: [], allowOutdated: true },
    })
    expect(errorOf(parseReviewSubmission({ event: 'APPROVE', allowOutdated: 'yes' }))).toContain(
      'allowOutdated',
    )
  })

  it('rejects an unknown verdict instead of coercing it', () => {
    expect(errorOf(parseReviewSubmission({ event: 'SHIP_IT' }))).toBe(
      'event must be one of: COMMENT, APPROVE, REQUEST_CHANGES, PENDING',
    )
  })

  it('takes PENDING, a review left unsubmitted on GitHub', () => {
    expect(parseReviewSubmission({ event: 'PENDING', body: 'Summary' })).toEqual({
      ok: true,
      value: { event: 'PENDING', body: 'Summary', comments: [] },
    })
  })

  it('carries a real start line through, and lets the field check name a bad end line', () => {
    const ranged = parseReviewSubmission({
      event: 'COMMENT',
      comments: [{ ...comment, startLine: 3, endLine: 5 }],
    })
    expect(ranged).toEqual({
      ok: true,
      value: { event: 'COMMENT', body: '', comments: [{ ...comment, startLine: 3, endLine: 5 }] },
    })
    // A non-number end line is the field's own error, not a cross-field one.
    expect(
      errorOf(
        parseReviewSubmission({
          event: 'COMMENT',
          comments: [{ ...comment, startLine: 3, endLine: 'x' }],
        }),
      ),
    ).toBe('comments[0].endLine must be an integer >= 1')
  })

  it('names the comment that is wrong', () => {
    expect(
      errorOf(
        parseReviewSubmission({
          event: 'COMMENT',
          comments: [comment, { ...comment, side: 'left' }],
        }),
      ),
    ).toBe('comments[1].side must be one of: LEFT, RIGHT')
    expect(
      errorOf(parseReviewSubmission({ event: 'COMMENT', comments: [{ ...comment, endLine: 0 }] })),
    ).toContain('comments[0].endLine')
    expect(errorOf(parseReviewSubmission({ event: 'COMMENT', comments: 'none' }))).toBe(
      'comments must be an array',
    )
    expect(
      errorOf(
        parseReviewSubmission({
          event: 'COMMENT',
          comments: [{ ...comment, startLine: 9, endLine: 5 }],
        }),
      ),
    ).toBe('comments[0].endLine must not be before comments[0].startLine')
  })
})
