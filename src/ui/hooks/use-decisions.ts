import { useSyncExternalStore } from 'react'
import { sessionDecisions } from '../lib/session-decisions.js'
import type { DecisionChange } from '../lib/session-decisions.js'

const NONE: ReadonlySet<string> = new Set()
const NO_SESSION = {
  subscribe: () => () => {},
  snapshot: () => NONE,
  change: () => {},
  changeAll: () => {},
}

export interface ReaderDecisions {
  decided: ReadonlySet<string>
  changeDecision: (key: string, isDecided: boolean) => void
  /** As `changeDecision`, for keys that change together. */
  changeDecisions: (changes: readonly DecisionChange[]) => void
}

/**
 * The keys of the review flow items the reader has decided on in the session, and how to change
 * them. Every component of the page gets the same ones; see `SessionDecisions`. Without a session
 * there are none. `viewerId` is the signed-in user, whose copy in this browser is used.
 */
export function useDecisions(
  sessionId: string | null,
  earlierSessions: readonly string[] = [],
  viewerId: string | null = null,
): ReaderDecisions {
  const store =
    sessionId === null ? NO_SESSION : sessionDecisions(sessionId, earlierSessions, viewerId)
  const decided = useSyncExternalStore(store.subscribe, store.snapshot)
  return { decided, changeDecision: store.change, changeDecisions: store.changeAll }
}
