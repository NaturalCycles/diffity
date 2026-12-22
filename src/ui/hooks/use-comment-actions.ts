import { useQueryClient } from '@tanstack/react-query'
import { useCallback } from 'react'
import { toast } from 'sonner'
import type { CommentAuthor, CommentSide, CommentThread } from '../components/comments/types.js'
import * as api from '../lib/api.js'
import { localResolveNotice } from '../lib/submitted-marker.js'

export function useCommentActions(sessionId: string | null, enabled: boolean) {
  const queryClient = useQueryClient()

  const invalidateThreads = useCallback(
    () => queryClient.invalidateQueries({ queryKey: ['threads', sessionId] }),
    [queryClient, sessionId],
  )

  /** Settles once the thread is saved, for a caller that acts only after that. */
  // oxlint-disable max-params -- positional parameters predate the rule; an options object is a separate change
  const addThread = useCallback(
    (
      filePath: string,
      side: CommentSide,
      startLine: number,
      endLine: number,
      body: string,
      author: CommentAuthor,
      anchorContent?: string,
      ask?: boolean,
      stepId?: string,
    ): Promise<void> => {
      if (!enabled || !sessionId) {
        return Promise.resolve()
      }
      return api
        .createThread({
          sessionId,
          filePath,
          side,
          startLine,
          endLine,
          body,
          author,
          anchorContent,
          ...(ask ? { ask } : {}),
          ...(stepId ? { stepId } : {}),
        })
        .then(() => {
          void invalidateThreads()
        })
    },
    [enabled, sessionId, invalidateThreads],
  )
  // oxlint-enable max-params

  /** Settles once the reply is saved and the threads show it. */
  const addReply = useCallback(
    (threadId: string, body: string, author: CommentAuthor, ask?: boolean): Promise<void> => {
      if (!enabled) {
        return Promise.resolve()
      }
      return api.replyToThread(threadId, body, author, ask).then(() => invalidateThreads())
    },
    [enabled, invalidateThreads],
  )

  const resolveThread = useCallback(
    (threadId: string) => {
      if (!enabled) {
        return
      }
      const threads = queryClient.getQueryData<CommentThread[]>(['threads', sessionId])
      const notice = localResolveNotice(
        threads?.find(thread => thread.id === threadId)?.submittedAt,
      )

      void api.updateThreadStatus(threadId, 'resolved').then(() => {
        void invalidateThreads()
        if (notice) {
          toast.info(notice)
        }
      })
    },
    [enabled, invalidateThreads, queryClient, sessionId],
  )

  /** Settles once the thread is open again and the threads show it. */
  const unresolveThread = useCallback(
    (threadId: string): Promise<void> => {
      if (!enabled) {
        return Promise.resolve()
      }
      return api.updateThreadStatus(threadId, 'open').then(() => invalidateThreads())
    },
    [enabled, invalidateThreads],
  )

  /** Settles once the thread is dismissed and the threads show it. */
  const dismissThread = useCallback(
    (threadId: string): Promise<void> => {
      if (!enabled) {
        return Promise.resolve()
      }
      const threads = queryClient.getQueryData<CommentThread[]>(['threads', sessionId])
      const notice = localResolveNotice(
        threads?.find(thread => thread.id === threadId)?.submittedAt,
        'dismissed',
      )

      return api.updateThreadStatus(threadId, 'dismissed').then(() => {
        const refetched = invalidateThreads()
        if (notice) {
          toast.info(notice)
        }
        return refetched
      })
    },
    [enabled, invalidateThreads, queryClient, sessionId],
  )

  /** Settles once the edit is saved and the threads show it. */
  const editComment = useCallback(
    (commentId: string, body: string): Promise<void> => {
      if (!enabled) {
        return Promise.resolve()
      }
      return api.editComment(commentId, body).then(() => invalidateThreads())
    },
    [enabled, invalidateThreads],
  )

  const deleteComment = useCallback(
    (_threadId: string, commentId: string) => {
      if (!enabled) {
        return
      }
      void api.deleteComment(commentId).then(() => {
        void invalidateThreads()
      })
    },
    [enabled, invalidateThreads],
  )

  const deleteThread = useCallback(
    (threadId: string) => {
      if (!enabled) {
        return
      }
      void api.deleteThread(threadId).then(() => {
        void invalidateThreads()
      })
    },
    [enabled, invalidateThreads],
  )

  const deleteAllThreads = useCallback(() => {
    if (!enabled || !sessionId) {
      return
    }
    void api.deleteAllThreads(sessionId).then(() => {
      void invalidateThreads()
    })
  }, [enabled, sessionId, invalidateThreads])

  return {
    addThread,
    addReply,
    resolveThread,
    unresolveThread,
    dismissThread,
    editComment,
    deleteComment,
    deleteThread,
    deleteAllThreads,
  }
}

export type CommentActions = ReturnType<typeof useCommentActions>
