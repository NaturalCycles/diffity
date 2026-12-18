import { describe, it, expect, afterEach } from 'vitest';
import { render, cleanup, screen } from '@testing-library/react';
import { ThreadBadge } from '../src/components/ui/thread-badge';
import { ThreadCard } from '../src/components/comments/thread-card';
import { CommentBubble } from '../src/components/comments/comment-bubble';
import { makeComment, makeThread } from './helpers/wire';

afterEach(cleanup);

describe('the diff ties its words for a finding to the flow', () => {
  it('says a dismissed thread was marked not a problem and is not posted', () => {
    render(<ThreadBadge variant="dismissed" />);
    expect(screen.getByText('Dismissed').getAttribute('title')).toBe('Marked not a problem; it is not posted to the pull request.');
  });

  it('explains Resolve on an agent finding as closing it without posting, as Not a problem does', () => {
    card(makeComment({ body: 'P2: x' }));
    expect(screen.getByRole('button', { name: 'Resolve' }).getAttribute('title'))
      .toBe('Close this finding without posting it to the pull request, as Not a problem does in the flow.');
  });

  it('adds nothing to Resolve on a thread the reader started', () => {
    card(makeComment({ body: 'mine', author: { name: 'You', type: 'user' } }));
    expect(screen.getByRole('button', { name: 'Resolve' }).getAttribute('title')).toBeNull();
  });
});

describe('the badges on a comment', () => {
  it('each say in a sentence what they mean', () => {
    render(<CommentBubble comment={makeComment({ body: 'x', kind: 'aside', ask: 'pending' })} />);
    expect(screen.getByText('bot').getAttribute('title')).toBe('Written by an agent.');
    expect(screen.getByText('aside').getAttribute('title')).toBe('Asides are never sent to the pull request.');
    expect(screen.getByText('asked').getAttribute('title')).toBe('Sent to the agent; not picked up yet.');
    cleanup();

    render(<CommentBubble comment={makeComment({ body: 'x', ask: 'answered' })} />);
    expect(screen.getByText('answered').getAttribute('title')).toBe('The agent has answered in this thread.');
  });
});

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
  );
}
