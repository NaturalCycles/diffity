import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { forgetAutoPulls, useAutoPull } from './use-auto-pull.js';
import { pullCommentsFromGitHub } from '../lib/api.js';

vi.mock('../lib/api.js', () => ({ pullCommentsFromGitHub: vi.fn<typeof pullCommentsFromGitHub>() }));

const pull = vi.mocked(pullCommentsFromGitHub);

function counts(pulled: number, skipped: number, resolved: number) {
  return { pulled, skipped, resolved, resolutionUnavailable: false, unmapped: 0 };
}

beforeEach(() => {
  forgetAutoPulls();
  pull.mockReset();
});

afterEach(() => vi.restoreAllMocks());

describe('useAutoPull', () => {
  it('waits for GitHub, then pulls once and says what it brought', async () => {
    pull.mockResolvedValue(counts(2, 0, 1));
    const onPulled = vi.fn<() => void>();
    const { result, rerender } = renderHook(
      (props: { connected: boolean }) => useAutoPull('s1', props.connected, onPulled),
      { initialProps: { connected: false } },
    );
    expect(pull).not.toHaveBeenCalled();

    rerender({ connected: true });

    await waitFor(() => expect(result.current).toBe('2 GitHub threads brought in, 1 resolved on GitHub'));
    expect(onPulled).toHaveBeenCalledTimes(1);

    rerender({ connected: true });
    expect(pull).toHaveBeenCalledTimes(1);
  });

  it('does not pull again when the page remounts, and still shows the note', async () => {
    pull.mockResolvedValue(counts(1, 0, 0));
    const first = renderHook(() => useAutoPull('s1', true, () => {}));
    await waitFor(() => expect(first.result.current).toBe('1 GitHub thread brought in'));
    first.unmount();

    const second = renderHook(() => useAutoPull('s1', true, () => {}));

    expect(second.result.current).toBe('1 GitHub thread brought in');
    expect(pull).toHaveBeenCalledTimes(1);
  });

  it('leaves the threads alone when the pull brought nothing', async () => {
    pull.mockResolvedValue(counts(0, 3, 0));
    const onPulled = vi.fn<() => void>();

    const { result } = renderHook(() => useAutoPull('s1', true, onPulled));

    await waitFor(() => expect(pull).toHaveBeenCalledTimes(1));
    expect(result.current).toBeNull();
    expect(onPulled).not.toHaveBeenCalled();
  });

  it('only warns when the pull fails', async () => {
    pull.mockRejectedValue(new Error('rate limited'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const { result } = renderHook(() => useAutoPull('s1', true, () => {}));

    await waitFor(() => expect(warn).toHaveBeenCalledWith(expect.stringContaining('rate limited')));
    expect(result.current).toBeNull();
  });
});
