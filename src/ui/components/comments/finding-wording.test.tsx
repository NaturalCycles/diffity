import { render, cleanup, screen } from '@testing-library/react'
import { describe, it, expect, afterEach } from 'vitest'
import { makeComment, makeThread } from '../../test/wire.js'
import { ThreadBadge } from '../ui/thread-badge.js'
import { CommentBubble } from './comment-bubble.js'
import { ThreadCard } from './thread-card.js'

afterEach(cleanup)

describe('the diff ties its words for a finding to the flow', () => {
  it('says a dismissed thread was marked not a problem and is not posted', () => {
    render(<ThreadBadge variant="dismissed" />)
    expect(screen.getByText('Dismissed').getAttribute('title')).toBe(
      'Marked not a problem. Diffity does not post it.',
    )
  })

  it('explains Resolve on an agent finding as closing it without posting, as Not a problem does', () => {
    card(makeComment({ body: 'P2: x' }))
    expect(screen.getByRole('button', { name: 'Resolve' }).getAttribute('title')).toBe(
      'Close this finding, as Not a problem does in the flow. Diffity does not post a closed finding.',
    )
  })

  it('adds nothing to Resolve on a thread the reader started', () => {
    card(makeComment({ body: 'mine', author: { name: 'You', type: 'user' } }))
    expect(screen.getByRole('button', { name: 'Resolve' }).getAttribute('title')).toBeNull()
  })
})

describe('the badges on a comment', () => {
  it('each say in a sentence what they mean', () => {
    render(<CommentBubble comment={makeComment({ body: 'x', kind: 'aside', ask: 'pending' })} />)
    expect(screen.getByText('agent').getAttribute('title')).toBe('Written by an agent.')
    expect(screen.getByText('not posted').getAttribute('title')).toBe(
      'A question to the agent or its answer. It is never sent to the pull request.',
    )
    expect(screen.getByText('asked').getAttribute('title')).toBe(
      'Sent to the agent; not picked up yet.',
    )
    cleanup()

    render(<CommentBubble comment={makeComment({ body: 'x', ask: 'answered' })} />)
    expect(screen.getByText('answered').getAttribute('title')).toBe(
      'The agent has answered in this thread.',
    )
  })
})

function card(first: ReturnType<typeof makeComment>) {
  render(
    <ThreadCard
      thread={makeThread({ comments: [first] })}
      onResolve={() => {}}
      onUnresolve={() => {}}
      onEditComment={() => {}}
      onDeleteComment={() => {}}
      onDeleteThread={() => {}}
    />,
  )
}
