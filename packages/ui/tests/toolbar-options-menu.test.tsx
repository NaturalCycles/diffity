import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, cleanup, screen, fireEvent } from '@testing-library/react';
import { Toolbar } from '../src/components/layout/toolbar';

const served = vi.hoisted(() => ({ base: '' }));
vi.mock('../src/lib/base', async original => ({
  ...await original<typeof import('../src/lib/base')>(),
  appBase: () => served.base,
}));

afterEach(() => {
  cleanup();
  served.base = '';
});

function openMenu(props: { hideWhitespace?: boolean; onHideWhitespaceChange?: (hide: boolean) => void } = {}) {
  render(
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
      threads={[]}
      onDeleteAllComments={() => {}}
      onScrollToThread={() => {}}
      repoName="widgets"
      branch="main"
      description={null}
    />,
  );
  fireEvent.click(screen.getByTitle('More options'));
}

describe('the options menu', () => {
  it('names the whitespace setting by what it does, checked while whitespace changes are hidden', () => {
    const onChange = vi.fn();
    openMenu({ hideWhitespace: true, onHideWhitespaceChange: onChange });

    const item = screen.getByRole('menuitemcheckbox', { name: 'Hide whitespace changes' });
    expect(item.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(item);
    expect(onChange).toHaveBeenCalledWith(false);
  });

  it('shows the whitespace setting unchecked while whitespace changes are shown', () => {
    const onChange = vi.fn();
    openMenu({ hideWhitespace: false, onHideWhitespaceChange: onChange });

    const item = screen.getByRole('menuitemcheckbox', { name: 'Hide whitespace changes' });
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
});
