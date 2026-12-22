import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, cleanup, screen, fireEvent, within } from '@testing-library/react';
import { Toolbar } from './toolbar.js';
import { ReadOnlyContext } from '../../lib/read-only.js';
import type { CommentThread } from '../comments/types.js';
import type { ReviewMode } from '../../lib/review-mode.js';
import { makeComment, makeThread } from '../../test/wire.js';
import type * as BaseModule from '../../lib/base.js';

const served = vi.hoisted(() => ({ base: '' }));
vi.mock('../../lib/base.js', async original => ({
  ...await original<typeof BaseModule>(),
  appBase: () => served.base,
}));

afterEach(() => {
  cleanup();
  served.base = '';
});

interface MenuProps {
  hideWhitespace?: boolean;
  onHideWhitespaceChange?: (hide: boolean) => void;
  threads?: CommentThread[];
  onDeleteAllComments?: () => void;
  readOnly?: boolean;
  mode?: ReviewMode;
  description?: string | null;
}

function openMenu(props: MenuProps = {}) {
  renderToolbar(props);
  fireEvent.click(screen.getByTitle('More options'));
}

function renderToolbar(props: MenuProps = {}) {
  render(
    <ReadOnlyContext.Provider value={props.readOnly ?? false}>
    <Toolbar
      viewMode="split"
      onViewModeChange={() => {}}
      hideWhitespace={props.hideWhitespace ?? true}
      onHideWhitespaceChange={props.onHideWhitespaceChange ?? (() => {})}
      theme="dark"
      onToggleTheme={() => {}}
      wrapLines={false}
      onToggleWrapLines={() => {}}
      onShowHelp={() => {}}
      threads={props.threads ?? []}
      onDeleteAllComments={props.onDeleteAllComments ?? (() => {})}
      onScrollToThread={() => {}}
      repoName="widgets"
      branch="main"
      description={props.description ?? null}
      mode={props.mode}
      onModeChange={() => {}}
    />
    </ReadOnlyContext.Provider>,
  );
}

describe('the options menu', () => {
  it('names the whitespace setting by what it does, checked while whitespace changes are hidden', () => {
    const onChange = vi.fn<(hide: boolean) => void>();
    openMenu({ hideWhitespace: true, onHideWhitespaceChange: onChange });

    const item = screen.getByRole('checkbox', { name: 'Hide whitespace changes' });
    expect(item.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(item);
    expect(onChange).toHaveBeenCalledWith(false);
  });

  it('shows the whitespace setting unchecked while whitespace changes are shown', () => {
    const onChange = vi.fn<(hide: boolean) => void>();
    openMenu({ hideWhitespace: false, onHideWhitespaceChange: onChange });

    const item = screen.getByRole('checkbox', { name: 'Hide whitespace changes' });
    expect(item.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(item);
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it('links to the Sessions and Settings pages on the hosted server', () => {
    served.base = '/s/abc';
    openMenu();

    expect(screen.getByRole('link', { name: 'Sessions' }).getAttribute('href')).toBe('/');
    expect(screen.getByRole('link', { name: 'Settings' }).getAttribute('href')).toBe('/settings');
  });

  it('has no Sessions or Settings links where the page is not served by the hosted server', () => {
    openMenu();

    expect(screen.queryByRole('link', { name: 'Sessions' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Settings' })).toBeNull();
  });

  it('says that its GitHub link opens diffity\'s repository', () => {
    openMenu();

    const link = screen.getByRole('link', { name: 'diffity on GitHub' });
    expect(link.getAttribute('href')).toBe('https://github.com/NaturalCycles/diffity');
  });

  it('ends with Delete all comments, which asks before it deletes the whole review', () => {
    const onDelete = vi.fn<() => void>();
    openMenu({ threads: [thread()], onDeleteAllComments: onDelete });

    const items = screen.getByTitle('More options').parentElement?.querySelectorAll('button, a') ?? [];
    expect(items[items.length - 1]?.textContent).toBe('Delete all comments');
    fireEvent.click(screen.getByRole('button', { name: 'Delete all comments' }));
    expect(onDelete).not.toHaveBeenCalled();

    fireEvent.click(within(screen.getByRole('dialog', { name: 'Delete all comments' })).getByRole('button', { name: 'Delete all' }));
    expect(onDelete).toHaveBeenCalledTimes(1);
  });

  it('offers Delete all comments in both modes, and not in the toolbar itself', () => {
    for (const mode of ['flow', 'diff'] as const) {
      renderToolbar({ threads: [thread()], mode });
      expect(screen.queryByTitle('Delete all comments')).toBeNull();
      fireEvent.click(screen.getByTitle('More options'));
      expect(screen.getByRole('button', { name: 'Delete all comments' })).toBeTruthy();
      cleanup();
    }
  });

  it('has no Delete all comments for a read-only reader, or with no comments', () => {
    openMenu({ threads: [thread()], readOnly: true });
    expect(screen.queryByRole('button', { name: 'Delete all comments' })).toBeNull();
    cleanup();

    openMenu();
    expect(screen.queryByRole('button', { name: 'Delete all comments' })).toBeNull();
  });
});

describe('the session title', () => {
  it('is the page heading in the diff', () => {
    renderToolbar({ mode: 'diff', description: '#7 Greet the reviewer' });

    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('#7 Greet the reviewer');
  });

  it('is no heading in the flow, whose screens have their own', () => {
    renderToolbar({ mode: 'flow', description: '#7 Greet the reviewer' });

    expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
    expect(screen.getByText('#7 Greet the reviewer')).toBeTruthy();
  });
});

function thread(): CommentThread {
  return makeThread({ id: 't1', comments: [makeComment({ body: 'P2: Check this.' })] });
}
