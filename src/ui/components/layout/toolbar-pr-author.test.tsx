import { render, cleanup, screen, fireEvent } from '@testing-library/react'
import { describe, it, expect, afterEach } from 'vitest'
import type { GitHubDetails } from '../../lib/api.js'
import { Toolbar } from './toolbar.js'

afterEach(cleanup)

const details: GitHubDetails = {
  prNumber: 14390,
  prTitle: 'fix: no longer pregnant fix for never pregnant user',
  prAuthor: 'nc-felicia',
  prUrl: 'https://github.com/NaturalCycles/NCBackend3/pull/14390',
  prCreatedAt: '2026-08-25T08:00:00Z',
  headSha: 'abc123',
  commentCount: 0,
  viewerDidAuthor: false,
  prBody: '',
  reviews: [],
}

function show(githubDetails: GitHubDetails | null, mode: 'flow' | 'diff' = 'diff') {
  render(
    <Toolbar
      viewMode="split"
      onViewModeChange={() => {}}
      hideWhitespace={false}
      onHideWhitespaceChange={() => {}}
      theme="dark"
      onToggleTheme={() => {}}
      wrapLines={false}
      onToggleWrapLines={() => {}}
      onShowHelp={() => {}}
      threads={[]}
      onDeleteAllComments={() => {}}
      onScrollToThread={() => {}}
      repoName="NCBackend3"
      branch="DEV-13465-no-longer-preg"
      description="Changes from master"
      githubDetails={githubDetails}
      mode={mode}
      onModeChange={() => {}}
      sessionId="s1"
    />,
  )
}

describe('the toolbar says whose pull request this is', () => {
  it('names the author beside the number', () => {
    show(details)

    expect(screen.getByText('#14390')).toBeTruthy()
    expect(screen.getByText('by nc-felicia')).toBeTruthy()
  })

  // An author is not always known — a detached session, or gh returning nothing useful.
  it('shows the number alone when it is not', () => {
    show({ ...details, prAuthor: '' })

    expect(screen.getByText('#14390')).toBeTruthy()
    expect(screen.queryByText(/^by /)).toBeNull()
  })
})

describe('posting from the diff', () => {
  it('should link the pull request number to the pull request on GitHub', () => {
    show(details)

    const chip = screen.getByRole('link', { name: /#14390/ })
    expect(chip.getAttribute('href')).toBe(details.prUrl)
    expect(chip.getAttribute('title')).toBe('Open pull request #14390 on GitHub')
  })

  it('should open the post dialog from a Post review… button in the diff, and offer none in the flow', () => {
    show(details)

    fireEvent.click(screen.getByRole('button', { name: 'Post review…' }))
    expect(screen.getByRole('dialog', { name: 'Post to GitHub' })).toBeTruthy()

    cleanup()
    show(details, 'flow')
    expect(screen.queryByRole('button', { name: 'Post review…' })).toBeNull()
  })
})
