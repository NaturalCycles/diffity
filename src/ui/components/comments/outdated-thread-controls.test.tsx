import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, cleanup, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { OrphanedThreads } from './orphaned-threads.js';
import type { CommentActions } from '../../hooks/use-comment-actions.js';
import { DEFAULT_AUTHOR } from './types.js';
import type { CommentAuthor, CommentThread } from './types.js';
import { makeComment, makeThread } from '../../test/wire.js';

function actions(): CommentActions {
  return {
    addThread: vi.fn<CommentActions['addThread']>(),
    addReply: vi.fn<(threadId: string, body: string, author: CommentAuthor, ask?: boolean) => Promise<void>>(),
    resolveThread: vi.fn<(threadId: string) => void>(),
    unresolveThread: vi.fn<(threadId: string) => Promise<void>>(),
    dismissThread: vi.fn<(threadId: string) => Promise<void>>(),
    editComment: vi.fn<(commentId: string, body: string) => Promise<void>>(),
    deleteComment: vi.fn<(_threadId: string, commentId: string) => void>(),
    deleteThread: vi.fn<(threadId: string) => void>(),
    deleteAllThreads: vi.fn<() => void>(),
  };
}

function outdated(over: Partial<CommentThread> = {}): CommentThread {
  return makeThread({
    id: 'gone',
    anchorContent: 'const removed = true;',
    comments: [makeComment({ id: 'c1', body: 'P2: this reads oddly' })],
    ...over,
  });
}

function renderThreads(commentActions: CommentActions, thread = outdated()) {
  return render(<OrphanedThreads threads={[thread]} commentActions={commentActions} />);
}

afterEach(cleanup);

describe('an outdated thread', () => {
  it('can be replied to', async () => {
    // Per-keystroke delays are the default and make this the slowest test in the file.
    const user = userEvent.setup({ delay: null });
    const commentActions = actions();
    renderThreads(commentActions);

    await user.click(screen.getByText('Reply'));
    await user.type(screen.getByPlaceholderText('Reply...'), 'still applies');
    await user.click(screen.getByRole('button', { name: 'Reply' }));

    expect(commentActions.addReply).toHaveBeenCalledWith('gone', 'still applies', DEFAULT_AUTHOR);
  });

  it('can be resolved', async () => {
    const user = userEvent.setup({ delay: null });
    const commentActions = actions();
    renderThreads(commentActions);

    await user.click(screen.getByText('Resolve'));

    expect(commentActions.resolveThread).toHaveBeenCalledWith('gone');
  });

  it('offers reopen once resolved, not resolve again', async () => {
    const user = userEvent.setup({ delay: null });
    const commentActions = actions();
    renderThreads(commentActions, outdated({ status: 'resolved' }));
    // Nothing here is open, so the list starts collapsed.
    await user.click(screen.getByText('1 outdated comment'));

    expect(screen.queryByText('Resolve')).toBeNull();
    await user.click(screen.getByText('Reopen'));

    expect(commentActions.unresolveThread).toHaveBeenCalledWith('gone');
  });

  it('keeps the stale anchor on show', () => {
    renderThreads(actions());

    expect(screen.getByText('const removed = true;')).toBeTruthy();
  });
});
