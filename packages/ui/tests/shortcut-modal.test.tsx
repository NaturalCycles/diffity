import { describe, it, expect, afterEach, beforeAll, vi } from 'vitest';
import { render, cleanup, screen, fireEvent } from '@testing-library/react';
import { ShortcutModal } from '../src/components/layout/shortcut-modal';

// jsdom has no modal dialogs; the modal only needs them to open and close.
beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) {
    this.open = false;
  };
});

afterEach(cleanup);

function groupTitles(): string[] {
  return screen.getAllByRole('heading', { level: 3 }).map(heading => heading.textContent ?? '');
}

describe('the keyboard shortcuts', () => {
  it('list the flow keys first in the flow, each group named by its mode', () => {
    render(<ShortcutModal mode="flow" onClose={() => {}} />);

    expect(groupTitles()).toEqual(['Flow', 'Diff · Navigation', 'Diff · View', 'Both modes']);
  });

  it('list the diff keys first in the diff', () => {
    render(<ShortcutModal mode="diff" onClose={() => {}} />);

    expect(groupTitles()).toEqual(['Diff · Navigation', 'Diff · View', 'Flow', 'Both modes']);
  });

  it('close from a button named Close', () => {
    const onClose = vi.fn();
    render(<ShortcutModal mode="diff" onClose={onClose} />);

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
