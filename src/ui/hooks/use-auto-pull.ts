import { useEffect, useState } from 'react'
import { pullCommentsFromGitHub } from '../lib/api.js'
import { autoPullNote } from '../lib/pull-outcome.js'

/** Sessions already pulled since the page loaded; a remount of the page does not pull again. */
const pulledThisLoad = new Map<string, string | null>()

/**
 * Brings the pull request's GitHub threads in once per page load, as soon as GitHub has answered
 * for the session. Quietly: a failure only warns in the console. Answers what it brought, in words,
 * or null when it brought nothing.
 */
export function useAutoPull(
  sessionId: string | null,
  githubConnected: boolean,
  onPulled: () => void,
): string | null {
  const [note, setNote] = useState<string | null>(() =>
    sessionId ? (pulledThisLoad.get(sessionId) ?? null) : null,
  )

  useEffect(() => {
    if (!sessionId || !githubConnected || pulledThisLoad.has(sessionId)) {
      return
    }
    pulledThisLoad.set(sessionId, null)
    pullCommentsFromGitHub(sessionId)
      .then(result => {
        const said = autoPullNote(result)
        pulledThisLoad.set(sessionId, said)
        setNote(said)
        if (result.pulled > 0 || result.resolved > 0) {
          onPulled()
        }
      })
      .catch(err => {
        console.warn(
          `Bringing in the pull request's GitHub threads failed: ${err instanceof Error ? err.message : String(err)}`,
        )
      })
  }, [sessionId, githubConnected, onPulled])

  return note
}

/** For tests, which load the page more than once in one module instance. */
export function forgetAutoPulls(): void {
  pulledThisLoad.clear()
}
