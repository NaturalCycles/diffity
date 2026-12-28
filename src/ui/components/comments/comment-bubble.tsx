import { useState, useRef, useEffect, useContext } from 'react'
import { AgentCallFailedContext } from '../../lib/agent-listening.js'
import { clampEditHeight, MIN_EDIT_ROWS } from '../../lib/edit-box-size.js'
import { READ_ONLY_TITLE, useReadOnly } from '../../lib/read-only.js'
import { PencilIcon } from '../icons/pencil-icon.js'
import { Spinner } from '../icons/spinner.js'
import { TrashIcon } from '../icons/trash-icon.js'
import { MarkdownContent } from '../layout/markdown-content.js'
import { RoutineCallFailed } from './routine-call-failed.js'
import type { Comment } from './types.js'

type AskState = NonNullable<Comment['ask']>

const ASK_LABELS: Record<AskState, string> = {
  pending: 'asked',
  working: 'agent working…',
  answered: 'answered',
}

const ASK_TITLES: Record<AskState, string> = {
  pending: 'Sent to the agent; not picked up yet.',
  working: 'The agent has picked this up and is working on an answer.',
  answered: 'The agent has answered in this thread.',
}

interface CommentBubbleProps {
  comment: Comment
  /** Without both, the comment is read only. */
  onEdit?: (body: string) => void
  onDelete?: () => void
}

function formatRelativeTime(dateStr: string): string {
  const date = new Date(dateStr)
  const now = new Date()
  const diffMs = now.getTime() - date.getTime()
  const diffSec = Math.floor(diffMs / 1000)
  const diffMin = Math.floor(diffSec / 60)
  const diffHr = Math.floor(diffMin / 60)
  const diffDays = Math.floor(diffHr / 24)

  if (diffSec < 60) {
    return 'just now'
  }
  if (diffMin < 60) {
    return `${diffMin}m ago`
  }
  if (diffHr < 24) {
    return `${diffHr}h ago`
  }
  if (diffDays < 30) {
    return `${diffDays}d ago`
  }
  return date.toLocaleDateString()
}

function AuthorAvatar(props: { name: string; avatarUrl?: string; type: 'user' | 'agent' }) {
  const { name, avatarUrl, type } = props

  if (avatarUrl) {
    return <img src={avatarUrl} alt={name} className="w-5 h-5 rounded-full" />
  }

  const bgColor = type === 'agent' ? 'bg-button' : 'bg-neutral-500'
  const initial = name.charAt(0).toUpperCase()

  return (
    <div
      className={`w-5 h-5 rounded-full ${bgColor} flex items-center justify-center text-white text-[10px] font-medium`}
    >
      {initial}
    </div>
  )
}

export function CommentBubble(props: CommentBubbleProps) {
  const { comment, onEdit, onDelete } = props
  const readOnly = useReadOnly()
  const callFailed = useContext(AgentCallFailedContext)
  const [isEditing, setIsEditing] = useState(false)
  const [editBody, setEditBody] = useState(comment.body)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    if (isEditing && textareaRef.current) {
      textareaRef.current.focus()
      textareaRef.current.selectionStart = textareaRef.current.value.length
    }
  }, [isEditing])

  // The element knows its own wrapped height; a character count only guesses at it, and guesses
  // differently in split and unified view. Clamped, because past a point the box would push the
  // diff off screen and scrolling inside it is the lesser evil.
  useEffect(() => {
    const box = textareaRef.current
    if (!isEditing || !box) {
      return
    }
    box.style.height = 'auto'
    box.style.height = `${clampEditHeight(box.scrollHeight)}px`
  }, [isEditing, editBody])

  function handleSave() {
    const trimmed = editBody.trim()
    if (!trimmed || trimmed === comment.body) {
      setIsEditing(false)
      setEditBody(comment.body)
      return
    }
    onEdit?.(trimmed)
    setIsEditing(false)
  }

  function handleCancel() {
    setIsEditing(false)
    setEditBody(comment.body)
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault()
      handleSave()
      return
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      handleCancel()
    }
  }

  return (
    <div className="px-1.5 py-1 first:pt-1.5 last:pb-1.5 group" data-comment-id={comment.id}>
      <div className="bg-bg rounded-lg px-3 py-2.5">
        <div className="flex items-center gap-2 mb-1.5">
          <AuthorAvatar
            name={comment.author.name}
            avatarUrl={comment.author.avatarUrl}
            type={comment.author.type}
          />
          <span className="text-xs font-semibold text-text">{comment.author.name}</span>
          {comment.author.type === 'agent' && (
            <span
              className="text-[10px] px-1.5 py-0.5 rounded-full bg-accent/10 text-accent font-medium"
              title="Written by an agent."
            >
              agent
            </span>
          )}
          <span className="text-[11px] text-text-muted">
            {formatRelativeTime(comment.createdAt)}
          </span>
          {comment.kind === 'aside' && (
            <span
              className="text-[10px] px-1.5 py-0.5 rounded-full bg-bg-tertiary text-text-muted font-medium"
              title="A question to the agent or its answer. It is never sent to the pull request."
            >
              not posted
            </span>
          )}
          {comment.ask && (
            <span
              className={`inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded-full font-medium ${comment.ask === 'answered' ? 'bg-added/15 text-added' : 'bg-modified/15 text-modified'}`}
              title={ASK_TITLES[comment.ask]}
            >
              {comment.ask === 'working' && <Spinner className="w-2.5 h-2.5" />}
              {ASK_LABELS[comment.ask]}
            </span>
          )}
          {!isEditing && onEdit && onDelete && (
            <div className="ml-auto flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
              <button
                onClick={() => setIsEditing(true)}
                disabled={readOnly}
                className="text-text-muted hover:text-text cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                title={readOnly ? READ_ONLY_TITLE : 'Edit comment'}
              >
                <PencilIcon className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={onDelete}
                disabled={readOnly}
                className="text-text-muted hover:text-deleted cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                title={readOnly ? READ_ONLY_TITLE : 'Delete comment'}
              >
                <TrashIcon className="w-3.5 h-3.5" />
              </button>
            </div>
          )}
        </div>
        <div className="text-sm text-text pl-7">
          {isEditing && !readOnly ? (
            <div>
              <textarea
                ref={textareaRef}
                value={editBody}
                onChange={e => setEditBody(e.target.value)}
                onKeyDown={handleKeyDown}
                rows={MIN_EDIT_ROWS}
                className="w-full px-3 py-2 text-sm bg-bg-tertiary text-text resize-y outline-none rounded-md overflow-y-auto"
              />
              <div className="flex items-center gap-2 mt-1.5">
                <div className="flex-1" />
                <button
                  onClick={handleCancel}
                  className="px-3 py-1 text-xs font-medium rounded-md text-text-secondary hover:bg-hover transition-colors cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  onClick={handleSave}
                  disabled={!editBody.trim()}
                  className="px-3 py-1 text-xs font-medium rounded-md bg-button text-white hover:bg-button-hover transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                >
                  Save
                </button>
              </div>
            </div>
          ) : (
            <MarkdownContent content={comment.body} />
          )}
          {comment.ask === 'pending' && callFailed.failed && (
            <div className="mt-1.5">
              <RoutineCallFailed onRetry={readOnly ? undefined : callFailed.retry} />
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
