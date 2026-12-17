import { describe, it, expect, afterEach } from 'vitest';
import { render, cleanup, screen } from '@testing-library/react';
import { Toolbar } from '../src/components/layout/toolbar';
import { hasReviewDraft, saveReviewDraft } from '../src/lib/session-head';
import type { GitHubDetails } from '../src/lib/api';
import type { ReviewMode } from '../src/lib/review-mode';

const details: GitHubDetails = {
  prNumber: 7,
  prTitle: 'Make run return more',
  prAuthor: 'octo-author',
  prUrl: 'https://github.com/acme/widgets/pull/7',
  prCreatedAt: '2026-12-01T00:00:00Z',
  headSha: 'abc123',
  commentCount: 0,
  viewerDidAuthor: false,
  prBody: '',
  reviews: [],
};

afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

function show(mode: ReviewMode) {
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
      repoName="widgets"
      branch="feature"
      description="Make run return more"
      githubDetails={details}
      sessionId="s1"
      mode={mode}
      onModeChange={() => {}}
    />,
  );
}

describe('a review draft brought along from an older session', () => {
  it('reopens the post dialog in the diff', () => {
    saveReviewDraft('s1', { summary: 'Carried over.', event: 'APPROVE', deselected: [], included: [] });
    show('diff');

    expect(screen.getByRole('dialog', { name: 'Post to GitHub' })).toBeTruthy();
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Summary' }).value).toBe('Carried over.');
  });

  it('is left to the flow\'s post screen in the flow', () => {
    saveReviewDraft('s1', { summary: 'Carried over.', event: 'APPROVE', deselected: [], included: [] });
    show('flow');

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(hasReviewDraft('s1')).toBe(true);
  });
});
