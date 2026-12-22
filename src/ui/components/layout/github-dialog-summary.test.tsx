import { render, cleanup, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, it, expect, afterEach, vi } from 'vitest'
import { GENERAL_THREAD_FILE_PATH } from '../../../shared/api/index.js'
import type { GitHubDetails } from '../../lib/api.js'
import { saveDecided } from '../../lib/flow-progress.js'
import { saveReviewDraft } from '../../lib/session-head.js'
import { makeComment, makeThread } from '../../test/wire.js'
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

const threads = [
  makeThread({
    id: 'line',
    comments: [makeComment({ id: 'c-line', body: 'P2: The range resets.' })],
  }),
  makeThread({
    id: 'general',
    filePath: GENERAL_THREAD_FILE_PATH,
    startLine: 0,
    endLine: 0,
    comments: [makeComment({ id: 'c-general', body: 'The migration has no rollback.' })],
  }),
]

function renderDialog(shown = threads, earlierSessions?: string[]) {
  return render(
    <GitHubDialog
      details={details}
      threads={shown}
      sessionId="s1"
      earlierSessions={earlierSessions}
      reviewInProgress={false}
      onPulled={vi.fn<() => void>()}
      onClose={vi.fn<() => void>()}
    />,
  )
}

afterEach(() => {
  cleanup()
  sessionStorage.clear()
  localStorage.clear()
})

describe('the review summary', () => {
  it('is hidden and empty until the reviewer asks for one', () => {
    renderDialog()

    expect(screen.queryByRole('textbox', { name: 'Summary' })).toBeNull()
    expect(screen.getByText('No summary. Each comment stands on its line.')).toBeTruthy()
  })

  it('starts from the general comments when the reviewer writes one', async () => {
    const user = userEvent.setup({ delay: null })
    renderDialog()

    await user.click(screen.getByRole('button', { name: 'Write a summary' }))

    const box = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Summary' })
    expect(box.value).toBe('The migration has no rollback.')
  })

  it('comes back open with the edited text from a draft', () => {
    saveReviewDraft('s1', {
      summary: 'Edited before the update.',
      event: 'COMMENT',
      deselected: [],
      included: [],
    })
    renderDialog()

    const box = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Summary' })
    expect(box.value).toBe('Edited before the update.')
  })

  it('stays hidden when the draft had none', () => {
    saveReviewDraft('s1', { summary: null, event: 'COMMENT', deselected: [], included: [] })
    renderDialog()

    expect(screen.queryByRole('textbox', { name: 'Summary' })).toBeNull()
  })
})

describe('the comments to post', () => {
  it('leave out a thread brought in from GitHub until the reviewer picks it', () => {
    const imported = makeThread({
      id: 'imported',
      filePath: 'src/b.ts',
      githubCommentId: 77,
      comments: [
        makeComment({
          id: 'c-imported',
          body: 'P2: Theirs.',
          author: { name: 'octocat', type: 'user' },
        }),
      ],
    })
    saveDecided('s1', ['finding:line'])
    renderDialog([...threads, imported])

    expect(
      screen.getByRole<HTMLInputElement>('checkbox', { name: 'Include src/a.ts:10' }).checked,
    ).toBe(true)
    expect(
      screen.getByRole<HTMLInputElement>('checkbox', { name: 'Include src/b.ts:10' }).checked,
    ).toBe(false)
  })

  it('should leave an agent finding the reader has not kept unchecked, marked not decided', () => {
    renderDialog()

    const box = screen.getByRole<HTMLInputElement>('checkbox', { name: 'Include src/a.ts:10' })
    expect(box.checked).toBe(false)
    expect(screen.getByText('not decided')).toBeTruthy()
    expect(
      screen.getByText(
        'Findings you have not kept are not checked. Your decisions are saved in this browser only.',
      ),
    ).toBeTruthy()
  })

  it('should check an agent finding the reader kept in an earlier session of the pull request', () => {
    saveDecided('older', ['finding:line'])
    renderDialog(threads, ['older'])

    expect(
      screen.getByRole<HTMLInputElement>('checkbox', { name: 'Include src/a.ts:10' }).checked,
    ).toBe(true)
    expect(screen.queryByText('not decided')).toBeNull()
  })

  it('should check an agent finding the reader kept in the flow, and the reader’s own comment', () => {
    saveDecided('s1', ['finding:line'])
    const own = makeThread({
      id: 'own',
      filePath: 'src/c.ts',
      comments: [
        makeComment({ id: 'c-own', body: 'Why here?', author: { name: 'me', type: 'user' } }),
      ],
    })
    renderDialog([...threads, own])

    expect(
      screen.getByRole<HTMLInputElement>('checkbox', { name: 'Include src/a.ts:10' }).checked,
    ).toBe(true)
    expect(
      screen.getByRole<HTMLInputElement>('checkbox', { name: 'Include src/c.ts:10' }).checked,
    ).toBe(true)
    expect(screen.getByText('your comment')).toBeTruthy()
    expect(screen.queryByText('not decided')).toBeNull()
  })
})
