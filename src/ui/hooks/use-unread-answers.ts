import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { unreadAnswer } from '../../shared/review-items.js'
import type { CommentThread } from '../components/comments/types.js'
import { isAnswerOnScreen } from '../lib/answer-alerts.js'
import { markAnswerSeen } from '../lib/api.js'
import { tabHidden, useScreenCheck } from './use-screen-check.js'

/** An answer the server still calls unread this long after it was told, as when the request was lost, is sent again. */
const RESEND_MS = 10_000

const NONE: ReadonlySet<string> = new Set()

/**
 * The agent's answers the reader has not seen, by comment id. One that is on the screen counts as
 * seen from then on, and the server is told. `threads` is undefined until the first load, and for a
 * guest, who has none.
 */
export function useUnreadAnswers(threads: CommentThread[] | undefined): ReadonlySet<string> {
  const [unread, setUnread] = useState(NONE)
  /** The answers seen on this page, with when the server was last told. */
  const seen = useRef(new Map<string, number>())
  const answers = useMemo(
    () =>
      threads?.flatMap(thread => {
        const answer = unreadAnswer(thread)
        return answer ? [{ threadId: thread.id, commentId: answer.id }] : []
      }),
    [threads],
  )

  const update = useCallback(
    (isOnScreen: (commentId: string) => boolean) => {
      const left = new Set<string>()
      for (const { threadId, commentId } of answers ?? []) {
        const toldAt = seen.current.get(commentId)
        if (toldAt === undefined && !isOnScreen(commentId)) {
          left.add(commentId)
        } else if (toldAt === undefined || Date.now() - toldAt >= RESEND_MS) {
          seen.current.set(commentId, Date.now())
          markAnswerSeen(threadId, commentId).catch(() => {})
        }
      }
      setUnread(previous => (isSameSet(previous, left) ? previous : left))
    },
    [answers],
  )

  // Before the first paint with a new answer: one that arrives in front of the reader is never called unread. What
  // waits when the page opens is, though the page may open at it.
  const loaded = useRef(false)
  useLayoutEffect(() => {
    if (answers) {
      update(loaded.current && !tabHidden() ? isAnswerOnScreen : nowhere)
      loaded.current = true
    }
  }, [answers, update])

  const check = useCallback(() => update(isAnswerOnScreen), [update])
  useScreenCheck(answers !== undefined && answers.length > 0, check)

  return unread
}

function nowhere(): boolean {
  return false
}

function isSameSet(one: ReadonlySet<string>, other: ReadonlySet<string>): boolean {
  return one.size === other.size && [...one].every(id => other.has(id))
}
