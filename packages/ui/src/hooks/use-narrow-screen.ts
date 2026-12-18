import { useSyncExternalStore } from 'react';
import type { ViewMode } from '../lib/diff-utils';

/** Below Tailwind's `md`: a phone, where a split diff and an open file list do not fit beside each other. */
const NARROW_QUERY = '(max-width: 767px)';

export function useNarrowScreen(): boolean {
  return useSyncExternalStore(subscribe, isNarrowScreen, () => false);
}

/** The view the diff shows: unified on a narrow screen, whatever the reader chose, without changing that choice. */
export function shownViewMode(chosen: ViewMode, narrow: boolean): ViewMode {
  return narrow ? 'unified' : chosen;
}

export function isNarrowScreen(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia?.(NARROW_QUERY).matches;
}

function subscribe(onChange: () => void): () => void {
  if (typeof window === 'undefined' || !window.matchMedia) {
    return () => {};
  }
  const query = window.matchMedia(NARROW_QUERY);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
}
