import { useSyncExternalStore } from 'react'
import type { ViewMode } from '../lib/diff-utils.js'

/** Below Tailwind's `md` (48rem, the same query as its `max-md` variant): a phone, where a split diff and an open file list do not fit beside each other. */
const NARROW_QUERY = '(width < 48rem)'

export function useNarrowScreen(): boolean {
  return useSyncExternalStore(subscribe, isNarrowScreen, () => false)
}

/** The view the diff shows: unified on a narrow screen, whatever the reader chose, without changing that choice. */
export function shownViewMode(chosen: ViewMode, narrow: boolean): ViewMode {
  return narrow ? 'unified' : chosen
}

export function isNarrowScreen(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof globalThis.matchMedia === 'function' &&
    globalThis.matchMedia(NARROW_QUERY).matches
  )
}

function subscribe(onChange: () => void): () => void {
  if (typeof window === 'undefined' || !globalThis.matchMedia) {
    return () => {}
  }
  const query = globalThis.matchMedia(NARROW_QUERY)
  query.addEventListener('change', onChange)
  return () => query.removeEventListener('change', onChange)
}
