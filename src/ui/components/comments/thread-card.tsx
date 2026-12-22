import { useState } from 'react'
import { cn } from '../../lib/cn.js'
import { READ_ONLY_TITLE, useReadOnly } from '../../lib/read-only.js'
import { submittedLabel } from '../../lib/submitted-marker.js'
import { TrashIcon } from '../icons/trash-icon.js'
import { CommentBubble } from './comment-bubble.js'
import { CommentForm } from './comment-form.js'
import type { CommentThread as CommentThreadType } from './types.js'
import { isThreadResolved } from './types.js'

interface ThreadCardProps {
  thread: CommentThreadType
  onEditComment: (commentId: string, body: string) => void
  onDeleteComment: (commentId: string) => void
  onDeleteThread: () => void
  onReply?: (body: string) => void
  onAskReply?: (body: string) => void
  onResolve?: () => void
  onUnresolve?: () => void
  headerLeft?: React.ReactNode
  headerRight?: React.ReactNode
  className?: string
  children?: React.ReactNode
}

const RESOLVE_FINDING_TITLE =
  'Close this finding, as Not a problem does in the flow. Diffity does not post a closed finding.'

export function ThreadCard(props: ThreadCardProps) {
  const {
    thread,
    onEditComment,
    onDeleteComment,
    onDeleteThread,
    onReply,
    onAskReply,
    onResolve,
    onUnresolve,
    headerLeft,
    headerRight,
    className,
    children,
  } = props
  const readOnly = useReadOnly()
  const [showReply, setShowReply] = useState(false)
  const lockedTitle = readOnly ? READ_ONLY_TITLE : undefined
  const resolved = isThreadResolved(thread)
  const agentFinding = thread.comments[0]?.author.type === 'agent'
  const sentLabel = submittedLabel(thread.submittedAt)

  return (
    <div
      className={cn('relative rounded-lg overflow-hidden', className)}
      data-thread-id={thread.id}
    >
      <div className="flex items-center justify-between px-3 pt-2.5 pb-1.5">
        <div className="flex items-center gap-2">
          {headerLeft}
          {sentLabel && (
            <span className="text-[10px] text-text-muted shrink-0" data-testid="submitted-marker">
              {sentLabel}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          {onResolve &&
            onUnresolve &&
            (resolved ? (
              <button
                onClick={onUnresolve}
                disabled={readOnly}
                title={lockedTitle}
                className="text-[11px] text-text-muted hover:text-text-secondary transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                Reopen
              </button>
            ) : (
              <button
                onClick={onResolve}
                disabled={readOnly}
                title={lockedTitle ?? (agentFinding ? RESOLVE_FINDING_TITLE : undefined)}
                className="text-[11px] text-text-muted hover:text-text-secondary transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                Resolve
              </button>
            ))}
          {headerRight}
          <button
            onClick={onDeleteThread}
            disabled={readOnly}
            className="text-text-muted hover:text-deleted transition-colors cursor-pointer ml-1 disabled:opacity-40 disabled:cursor-not-allowed"
            title={lockedTitle ?? 'Delete thread'}
          >
            <TrashIcon className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
      {children}
      <div className="px-1.5">
        {thread.comments.map(comment => (
          <CommentBubble
            key={comment.id}
            comment={comment}
            onEdit={body => onEditComment(comment.id, body)}
            onDelete={() => onDeleteComment(comment.id)}
          />
        ))}
      </div>
      {onReply &&
        (showReply && !readOnly ? (
          <div className="px-3 pb-2">
            <CommentForm
              onSubmit={body => {
                onReply(body)
                setShowReply(false)
              }}
              onAsk={
                onAskReply &&
                (body => {
                  onAskReply(body)
                  setShowReply(false)
                })
              }
              onCancel={() => setShowReply(false)}
              placeholder="Reply..."
              submitLabel="Reply"
            />
          </div>
        ) : (
          <div className="px-4 pb-2">
            <button
              onClick={() => setShowReply(true)}
              disabled={readOnly}
              title={lockedTitle}
              className="text-xs text-accent hover:text-accent-hover transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            >
              Reply
            </button>
          </div>
        ))}
    </div>
  )
}
