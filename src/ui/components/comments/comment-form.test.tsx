import { describe, it, expect, afterEach } from 'vitest';
import { render, cleanup, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CommentForm } from './comment-form.js';

afterEach(cleanup);

function box(): HTMLTextAreaElement {
  return screen.getByPlaceholderText<HTMLTextAreaElement>('Leave a comment');
}

function submit(): HTMLButtonElement {
  return screen.getByRole<HTMLButtonElement>('button', { name: 'Comment' });
}

describe('the comment box', () => {
  it('empties at once when the save does not report back', async () => {
    const user = userEvent.setup({ delay: null });
    render(<CommentForm onSubmit={() => {}} onCancel={() => {}} />);

    await user.type(box(), 'Rename it.');
    await user.click(submit());

    expect(box().value).toBe('');
  });

  it('keeps the text, and can send again, when the save fails', async () => {
    const user = userEvent.setup({ delay: null });
    render(<CommentForm onSubmit={() => Promise.reject(new Error('down'))} onCancel={() => {}} />);

    await user.type(box(), 'Rename it.');
    await user.click(submit());

    await waitFor(() => expect(submit().disabled).toBe(false));
    expect(box().value).toBe('Rename it.');
  });

  it('holds the text while the save is under way, and empties once it is saved', async () => {
    const user = userEvent.setup({ delay: null });
    // oxlint-disable-next-line func-style -- reassigned once the real function exists
    let release = () => {};
    const saves: string[] = [];
    render(
      <CommentForm
        onSubmit={body => {
          saves.push(body);
          return new Promise<void>(resolve => {
            release = resolve;
          });
        }}
        onCancel={() => {}}
      />,
    );

    await user.type(box(), 'Rename it.');
    await user.click(submit());
    await user.keyboard('{Control>}{Enter}{/Control}');

    expect(box().value).toBe('Rename it.');
    expect(submit().disabled).toBe(true);
    expect(saves).toEqual(['Rename it.']);

    release();
    await waitFor(() => expect(box().value).toBe(''));
  });
});
