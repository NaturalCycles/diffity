import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, renderHook } from '@testing-library/react';
import { useReviewSubmission } from '../src/hooks/use-review-submission';
import { saveReviewDraft, takeReviewDraft } from '../src/lib/session-head';

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  window.localStorage.clear();
});

describe('a restored review whose threads are not loaded', () => {
  it('counts its unchecked comments as changes and keeps them when saved again', () => {
    saveReviewDraft('s1', { summary: null, event: 'COMMENT', deselected: ['minor'] });
    const { result } = renderHook(() => useReviewSubmission({ details: null, threads: [], sessionId: 's1', onSubmitted: vi.fn() }));

    expect(result.current.dirty).toBe(true);

    result.current.saveDraft('s2');
    expect(takeReviewDraft('s2')).toEqual({ summary: null, event: 'COMMENT', deselected: ['minor'] });
  });

  it('is unchanged without a draft', () => {
    const { result } = renderHook(() => useReviewSubmission({ details: null, threads: [], sessionId: 's1', onSubmitted: vi.fn() }));

    expect(result.current.dirty).toBe(false);
  });
});
