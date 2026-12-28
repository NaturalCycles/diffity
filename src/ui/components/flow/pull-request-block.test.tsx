import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GitHubDetails, PrReview } from '../../../shared/api/index.js'
import type * as ClampModule from '../../lib/clamp.js'
import { PullRequestBlock } from './pull-request-block.js'

// jsdom lays nothing out, so a test says whether the description is taller than the clamp.
const clamp = vi.hoisted(() => ({ exceeds: false }))
vi.mock('../../lib/clamp.js', async importOriginal => ({
  ...(await importOriginal<typeof ClampModule>()),
  exceedsClamp: () => clamp.exceeds,
}))

function show(overrides: Partial<GitHubDetails> = {}) {
  const details: GitHubDetails = {
    prNumber: 7,
    prTitle: 'Make run return more',
    prUrl: 'https://github.com/acme/widgets/pull/7',
    prCreatedAt: '2026-12-01T00:00:00Z',
    headSha: 'abc1234567',
    commentCount: 0,
    prAuthor: 'dana-k',
    viewerDidAuthor: false,
    viewerLogin: 'regular',
    prBody: 'What the change is for.',
    reviews: [],
    ...overrides,
  }
  render(<PullRequestBlock details={details} loading={false} />)
}

function review(author: string, state: string, overrides: Partial<PrReview> = {}): PrReview {
  const submittedAt = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString()
  return { author, isBot: false, state, body: '', submittedAt, ...overrides }
}

function lines(): (string | null)[] {
  return screen.getAllByRole('listitem').map(item => item.textContent)
}

afterEach(() => {
  clamp.exceeds = false
  cleanup()
})

describe('the pull request block', () => {
  it('should cut a long description to six lines, and show the whole of it on request', async () => {
    clamp.exceeds = true
    const user = userEvent.setup({ delay: null })
    show()

    expect(screen.getByText('dana-k writes:')).toBeTruthy()
    const region = screen.getByTestId('post-comment-body')
    expect(region.style.maxHeight).toBe('120px')
    await user.click(screen.getByRole('button', { name: 'Show the whole description' }))
    expect(region.style.maxHeight).toBe('')
    await user.click(screen.getByRole('button', { name: 'Show less' }))
    expect(region.style.maxHeight).toBe('120px')
  })

  it('should show a short description whole, and say when there is none', () => {
    show()
    expect(screen.queryByRole('button')).toBeNull()
    cleanup()

    show({ prBody: '<!-- Say what the change is for. -->\n' })
    expect(screen.getByText('The pull request has no description.')).toBeTruthy()
    expect(screen.queryByText('dana-k writes:')).toBeNull()
  })

  it('should say in words what each reviewer did, which of them is a bot, and what the reader did', () => {
    show({
      reviews: [
        review('carol', 'APPROVED'),
        review('sam', 'CHANGES_REQUESTED'),
        review('lee', 'DISMISSED'),
        review('copilot[bot]', 'COMMENTED', { isBot: true }),
        review('regular', 'APPROVED'),
      ],
    })
    expect(lines().map(line => line?.replaceAll(/\s+/g, ' ').trim())).toEqual([
      'carol approved 3 hours ago',
      'sam requested changes 3 hours ago',
      'lee had a review dismissed 3 hours ago',
      'copilot[bot] bot commented 3 hours ago',
      'You approved 3 hours ago',
    ])
    expect(screen.queryByText('No other reviews yet.')).toBeNull()
  })

  it('should show the text of a review only when the reader opens it', async () => {
    const user = userEvent.setup({ delay: null })
    show({ reviews: [review('sam', 'CHANGES_REQUESTED', { body: 'Please add a **test**.' })] })

    expect(screen.queryByText('test')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Show text: sam' }))
    expect(screen.getByText('test').tagName).toBe('STRONG')
    await user.click(screen.getByRole('button', { name: 'Hide text: sam' }))
    expect(screen.queryByText('test')).toBeNull()
  })

  it.each([
    { name: 'nobody reviewed', reviews: [], text: 'No other reviews yet.' },
    {
      name: 'only the reader reviewed',
      reviews: [review('regular', 'APPROVED')],
      text: 'No other reviews yet.',
    },
    {
      name: 'GitHub could not be read, though the stored description shows',
      reviews: [],
      reviewsUnknown: true,
      text: 'Diffity could not read the reviews from GitHub.',
    },
  ])('should say when $name', ({ reviews, reviewsUnknown, text }) => {
    show({ reviews, reviewsUnknown })
    expect(screen.getByText(text)).toBeTruthy()
    expect(screen.queryAllByText(/No other reviews|could not read/)).toHaveLength(1)
    expect(screen.getByText('What the change is for.')).toBeTruthy()
  })

  it('should link to the checks and the pull request, and to nothing on the example, which has no address', () => {
    show()
    expect(
      screen.getAllByRole('link').map(link => [link.textContent, link.getAttribute('href')]),
    ).toEqual([
      ['Checks on GitHub ↗', 'https://github.com/acme/widgets/pull/7/checks'],
      ['Open on GitHub ↗', 'https://github.com/acme/widgets/pull/7'],
    ])
    cleanup()

    show({ prUrl: '' })
    expect(screen.queryByRole('link')).toBeNull()
  })
})
