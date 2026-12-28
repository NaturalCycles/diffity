import { render, cleanup, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, it, expect, afterEach, vi } from 'vitest'
import { GENERAL_THREAD_FILE_PATH } from '../../../shared/api/index.js'
import type { GitHubDetails } from '../../lib/api.js'
import type { ReviewProgress } from '../../lib/flow-items.js'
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

function renderDialog(
  shown = threads,
  earlierSessions?: string[],
  progress?: ReviewProgress,
  filesNotShown?: number,
) {
  return render(
    <GitHubDialog
      details={details}
      threads={shown}
      sessionId="s1"
      earlierSessions={earlierSessions}
      progress={progress}
      filesNotShown={filesNotShown}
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

describe('what is decided and what is still open', () => {
  const none = { total: 0, decided: 0 }

  it('should be said in the dialog, with what an approval leaves open only once Approve is chosen', async () => {
    const user = userEvent.setup({ delay: null })
    renderDialog(
      threads,
      undefined,
      { finding: { total: 2, decided: 0 }, decision: { total: 5, decided: 2 }, interface: none },
      24,
    )

    expect(screen.getByText('You decided 0 of 2 findings and 2 of 5 decisions.')).toBeTruthy()
    const note = screen.getByTestId('approve-note')
    expect(note.textContent).toBe('')
    const reviewType = within(screen.getByRole('group', { name: 'Review type' }))
    await user.click(reviewType.getByRole('button', { name: 'Approve' }))
    expect(note.textContent).toBe(
      'You approve with 2 findings and 3 decisions undecided, and 24 files not shown.',
    )
    expect(screen.queryByText('Still open')).toBeNull()

    await user.click(reviewType.getByRole('button', { name: 'Comment' }))
    expect(note.textContent).toBe('')
  })

  it('should leave the approval without a note when nothing is open', async () => {
    const user = userEvent.setup({ delay: null })
    renderDialog(
      threads,
      undefined,
      { finding: { total: 2, decided: 2 }, decision: none, interface: none },
      0,
    )

    await user.click(
      within(screen.getByRole('group', { name: 'Review type' })).getByRole('button', {
        name: 'Approve',
      }),
    )
    expect(screen.getByText('You decided 2 of 2 findings.')).toBeTruthy()
    expect(document.body.textContent).not.toContain('You approve with')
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
    expect(screen.getByText('Findings you have not kept are not checked.')).toBeTruthy()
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
