import { useSyncExternalStore } from 'react'
import { sessionDecisions } from '../lib/session-decisions.js'

const NONE: ReadonlySet<string> = new Set()
const NO_SESSION = {
  subscribe: () => () => {},
  snapshot: () => NONE,
  change: () => {},
}

/**
 * The keys of the review flow items the reader has decided on in the session, and how to change
 * them. Every component of the page gets the same ones; see `SessionDecisions`. Without a session
 * there are none.
 */
export function useDecisions(
  sessionId: string | null,
  earlierSessions: readonly string[] = [],
): {
  decided: ReadonlySet<string>
  changeDecision: (key: string, isDecided: boolean) => void
} {
  const store = sessionId === null ? NO_SESSION : sessionDecisions(sessionId, earlierSessions)
  const decided = useSyncExternalStore(store.subscribe, store.snapshot)
  return { decided, changeDecision: store.change }
}
