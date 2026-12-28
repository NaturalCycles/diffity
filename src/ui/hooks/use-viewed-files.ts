import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  loadViewedFiles,
  pickFingerprints,
  reconcileViewed,
  saveViewedFiles,
  unsentViewedFiles,
  viewedKey,
} from '../lib/viewed-storage.js'
import type { ViewedFiles } from '../lib/viewed-storage.js'
import type { ReaderDecisions } from './use-decisions.js'

interface ViewedFilesInput {
  sessionId: string | null
  /** The reader's older sessions of the same pull request, whose marks the server carries over. */
  earlierSessions?: readonly string[]
  /** The signed-in user's id. */
  viewerId?: string
  decisions: ReaderDecisions
  repoRoot: string | null
  branch: string
  /** Every file of the diff, by path; see `fingerprintFiles`. */
  fingerprints: ViewedFiles
}

/** No path can have it. */
const SEPARATOR = '\0'

/**
 * The files of the diff the reader marked Viewed. In a session the marks are kept with the reader's decisions, under
 * `viewedKey`, so they follow the reader between browsers. This browser keeps a copy per repository and branch, which
 * holds the marks alone when there is no session.
 */
export function useViewedFiles(input: ViewedFilesInput) {
  const { sessionId, earlierSessions, viewerId, decisions, repoRoot, branch, fingerprints } = input
  const { decided, changeDecisions } = decisions
  const [withoutSession, setWithoutSession] = useState<Set<string>>(() => new Set())
  // As text, so that a decision that marks no file keeps the set, and what depends on it does not run again.
  const marked = useMemo(
    () => viewedPaths(fingerprints, decided).join(SEPARATOR),
    [fingerprints, decided],
  )
  const viewedFiles = useMemo(
    () =>
      sessionId === null ? withoutSession : new Set(marked === '' ? [] : marked.split(SEPARATOR)),
    [sessionId, withoutSession, marked],
  )
  /** The diff the marks were restored for; the browser's copy must not be written before it was read. */
  const restoredFor = useRef<ViewedFiles | null>(null)

  /**
   * Reads the browser's copy for the diff shown, and returns every file marked. A mark that only the browser has is
   * handed over once, so a file unmarked in another browser afterwards stays unmarked.
   */
  const restore = useCallback((): ReadonlySet<string> => {
    restoredFor.current = fingerprints
    if (!repoRoot) {
      return new Set()
    }
    if (sessionId === null) {
      const inBrowser = reconcileViewed(loadViewedFiles(repoRoot, branch), fingerprints)
      setWithoutSession(inBrowser)
      return inBrowser
    }
    const unsent = reconcileViewed(
      unsentViewedFiles(repoRoot, branch, viewerId, [sessionId, ...(earlierSessions ?? [])]),
      fingerprints,
    )
    const known = viewedPaths(fingerprints, decided)
    const restored = new Set([...known, ...unsent])
    changeDecisions(
      [...unsent]
        .map(path => viewedKey(fingerprints[path]))
        .filter(key => !decided.has(key))
        .map(key => [key, true]),
    )
    saveViewedFiles(repoRoot, branch, pickFingerprints(fingerprints, restored), {
      sessionId,
      viewerId,
    })
    return restored
  }, [
    sessionId,
    earlierSessions,
    viewerId,
    decided,
    changeDecisions,
    repoRoot,
    branch,
    fingerprints,
  ])

  useEffect(() => {
    if (repoRoot && restoredFor.current === fingerprints) {
      const sentTo = sessionId === null ? null : { sessionId, viewerId }
      saveViewedFiles(repoRoot, branch, pickFingerprints(fingerprints, viewedFiles), sentTo)
    }
  }, [viewedFiles, fingerprints, repoRoot, branch, sessionId, viewerId])

  const setViewed = useCallback(
    (path: string, viewed: boolean) => {
      if (sessionId !== null) {
        changeDecisions([[viewedKey(fingerprints[path]), viewed]])
        return
      }
      setWithoutSession(prev => {
        const next = new Set(prev)
        if (viewed) {
          next.add(path)
        } else {
          next.delete(path)
        }
        return next
      })
    },
    [sessionId, changeDecisions, fingerprints],
  )

  return { viewedFiles, restore, setViewed }
}

function viewedPaths(fingerprints: ViewedFiles, decided: ReadonlySet<string>): string[] {
  return Object.entries(fingerprints)
    .filter(([, fingerprint]) => decided.has(viewedKey(fingerprint)))
    .map(([path]) => path)
}
