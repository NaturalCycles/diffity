import { render, cleanup, screen } from '@testing-library/react'
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import type { GitHubDetails } from '../../lib/api.js'
import { saveDecided } from '../../lib/flow-progress.js'
import { isSubmittable, threadToPayload } from '../../lib/review-submission.js'
import { makeComment, makeThread } from '../../test/wire.js'
import type { CommentThread } from '../comments/types.js'
import { GitHubDialog } from './github-dialog.js'

const details: GitHubDetails = {
  prNumber: 14378,
  prTitle: 'feat: Apple Watch raw data mapping A2',
  prUrl: 'https://github.com/o/r/pull/14378',
  prCreatedAt: '2026-08-21T10:00:00.000Z',
  headSha: 'abc123',
  commentCount: 2,
  prAuthor: 'octocat',
  viewerDidAuthor: false,
  prBody: '',
  reviews: [],
}

function thread(id: string, body: string, submittedAt: string | null = null): CommentThread {
  return {
    ...makeThread({ id }),
    submittedAt,
    comments: [makeComment({ id: `c-${id}`, body })],
  }
}

function renderDialog(threads: CommentThread[]) {
  return render(
    <GitHubDialog
      details={details}
      threads={threads}
      sessionId="s1"
      onPulled={vi.fn<() => void>()}
      onClose={vi.fn<() => void>()}
    />,
  )
}

function submitButton(): HTMLButtonElement {
  return screen
    .getAllByRole('button')
    .find(
      b =>
        b.getAttribute('aria-pressed') === null &&
        /^(post|approve|request changes)/i.test((b.textContent ?? '').trim()),
    ) as HTMLButtonElement
}

// The reader kept the finding in the flow, so it is checked as before.
beforeEach(() => saveDecided('s1', ['finding:t1']))

afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('a finding already sent to the forge', () => {
  it('says so, rather than looking identical to an unsent one', () => {
    renderDialog([thread('t1', 'P2: already sent', '2026-08-21 16:01:10')])

    expect(screen.getByText(/already on the pull request/i)).toBeTruthy()
  })

  it('is not selected, so submitting again is a deliberate act', () => {
    renderDialog([thread('t1', 'P2: already sent', '2026-08-21 16:01:10')])

    const boxes = screen.getAllByRole<HTMLInputElement>('checkbox')
    expect(boxes.every(box => !box.checked)).toBe(true)
    // Nothing selected and no summary, so a plain comment review has nothing to say.
    expect(submitButton().disabled).toBe(true)
  })

  it('leaves an unsent finding selected', () => {
    renderDialog([thread('t1', 'P2: not sent', null)])

    const boxes = screen.getAllByRole<HTMLInputElement>('checkbox')
    expect(boxes.some(box => box.checked)).toBe(true)
    expect(submitButton().disabled).toBe(false)
  })
})

describe('the payload', () => {
  it('carries the finding id, so the forge reply can mark it', () => {
    expect(threadToPayload(thread('t9', 'P1: x')).threadId).toBe('t9')
  })

  it('still offers an already-sent finding, in case it must go again', () => {
    // Excluded from the default selection, not from the list: a reviewer may resend deliberately.
    expect(isSubmittable(thread('t1', 'x', '2026-08-21 16:01:10'))).toBe(true)
  })
})
