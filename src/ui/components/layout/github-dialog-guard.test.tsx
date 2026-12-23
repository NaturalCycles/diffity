import { render, cleanup, screen, fireEvent, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import type { GitHubDetails } from '../../lib/api.js'
import { saveDecided } from '../../lib/flow-progress.js'
import { makeComment, makeThread, requestUrl, bodyText } from '../../test/wire.js'
import type { CommentThread } from '../comments/types.js'
import { GitHubDialog } from './github-dialog.js'

const details: GitHubDetails = {
  prNumber: 671,
  prTitle: 'fix: keep experiment date range in sync',
  prUrl: 'https://github.com/o/r/pull/671',
  prCreatedAt: '2026-08-21T10:00:00.000Z',
  headSha: 'abc123',
  commentCount: 0,
  viewerDidAuthor: false,
  prAuthor: 'octocat',
  prBody: '',
  reviews: [],
}

function thread(id: string): CommentThread {
  return makeThread({
    id,
    comments: [makeComment({ id: `c-${id}`, body: 'P2: something' })],
  })
}

function renderDialog(reviewInProgress: boolean, threads = [thread('t1')]) {
  return render(
    <GitHubDialog
      details={details}
      threads={threads}
      sessionId="s1"
      reviewInProgress={reviewInProgress}
      onPulled={vi.fn<() => void>()}
      onClose={vi.fn<() => void>()}
    />,
  )
}

function submitButton(): HTMLButtonElement {
  const found = screen
    .getAllByRole('button')
    .find(
      button =>
        button.getAttribute('aria-pressed') === null &&
        /^(post|approve|request changes)/i.test((button.textContent ?? '').trim()),
    )
  if (!found) {
    throw new Error('submit button not found')
  }
  return found as HTMLButtonElement
}

// The reader kept the finding in the flow, so it is checked as before.
beforeEach(() => saveDecided('s1', ['finding:t1']))

afterEach(() => {
  cleanup()
  localStorage.clear()
})

describe('submitting while a review is still running', () => {
  it('is refused, with the reason visible', () => {
    renderDialog(true)

    expect(submitButton().disabled).toBe(true)
    expect(screen.getByText(/still in progress/i)).toBeTruthy()
  })

  it('is allowed once the review has finished', () => {
    renderDialog(false)

    expect(submitButton().disabled).toBe(false)
    expect(screen.queryByText(/still in progress/i)).toBeNull()
  })
})

describe('approving with nothing attached', () => {
  it('is allowed once the comments are deselected', async () => {
    const user = userEvent.setup()
    renderDialog(false)

    await user.click(screen.getByRole('button', { name: /deselect all/i }))
    // A plain comment with nothing in it says nothing, so it stays refused...
    expect(submitButton().disabled).toBe(true)

    // ...but a verdict stands on its own.
    await user.click(screen.getByRole('button', { name: /^approve$/i }))
    expect(submitButton().disabled).toBe(false)
    expect(submitButton().textContent).toMatch(/approve/i)
  })

  it('is allowed with no findings at all', async () => {
    const user = userEvent.setup()
    renderDialog(false, [])

    expect(submitButton().disabled).toBe(true)
    await user.click(screen.getByRole('button', { name: /^approve$/i }))
    expect(submitButton().disabled).toBe(false)
  })
})

describe('the comments already on the pull request', () => {
  it('should pull them into the session from Pull from PR, and have the page read the session again', async () => {
    const requests: { path: string; method: string; body: string }[] = []
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(requestUrl(input), 'http://localhost').pathname
      if (path === '/api/decisions') {
        return Promise.resolve(Response.json({ decided: ['finding:t1'] }))
      }
      requests.push({
        path,
        method: init?.method ?? 'GET',
        body: bodyText(init),
      })
      return Promise.resolve(
        Response.json({
          pulled: 2,
          resolved: 0,
          skipped: 0,
          resolutionUnavailable: false,
          unmapped: 0,
        }),
      )
    })
    try {
      const user = userEvent.setup()
      const onPulled = vi.fn<() => void>()
      renderDialogWith({ commentCount: 2 }, { onPulled })

      expect(screen.getByText('2 comments on GitHub')).toBeTruthy()
      await user.click(screen.getByRole('button', { name: 'Pull from PR' }))

      await waitFor(() => expect(onPulled).toHaveBeenCalledTimes(1))
      expect(requests).toEqual([
        {
          path: '/api/github/pull-comments',
          method: 'POST',
          body: JSON.stringify({ sessionId: 's1' }),
        },
      ])
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('should offer no pull when the pull request has no comments', () => {
    renderDialogWith({ commentCount: 0 }, {})

    expect(screen.getByText('0 comments on GitHub')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Pull from PR' })).toBeNull()
  })
})

describe('closing the dialog', () => {
  it('should close on Escape and on a click beside it, and link to the pull request', () => {
    const onClose = vi.fn<() => void>()
    renderDialogWith({}, { onClose })

    expect(screen.getByRole('link', { name: 'Open on GitHub' }).getAttribute('href')).toBe(
      details.prUrl,
    )
    // oxlint-disable-next-line unicorn/prefer-global-this -- fireEvent's type takes a Window
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('dialog', { name: 'Post to GitHub' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    const backdrop = screen.getByRole('dialog', { name: 'Post to GitHub' }).parentElement
    if (!backdrop) {
      throw new Error('the dialog has no backdrop')
    }
    fireEvent.click(backdrop)
    expect(onClose).toHaveBeenCalledTimes(2)
  })
})

function renderDialogWith(
  overrides: Partial<GitHubDetails>,
  callbacks: { onPulled?: () => void; onClose?: () => void },
) {
  return render(
    <GitHubDialog
      details={{ ...details, ...overrides }}
      threads={[thread('t1')]}
      sessionId="s1"
      reviewInProgress={false}
      onPulled={callbacks.onPulled ?? vi.fn<() => void>()}
      onClose={callbacks.onClose ?? vi.fn<() => void>()}
    />,
  )
}
