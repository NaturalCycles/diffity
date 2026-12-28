import { useEffect, useRef } from 'react'
import { toast } from 'sonner'
import type { DiffFile } from '../../../shared/parser/index.js'
import type { CommentActions } from '../../hooks/use-comment-actions.js'
import { MIN_EDIT_HEIGHT, MIN_EDIT_ROWS } from '../../lib/edit-box-size.js'
import { useAskLockedTitle } from '../../lib/example.js'
import type { FlowItem, KnownAnswer } from '../../lib/flow-items.js'
import { READ_ONLY_TITLE, useReadOnly } from '../../lib/read-only.js'
import { CommentBubble } from '../comments/comment-bubble.js'
import { CommentForm } from '../comments/comment-form.js'
import { DEFAULT_AUTHOR } from '../comments/types.js'
import { MarkdownContent } from '../layout/markdown-content.js'
import { AnswerLink } from './answer-link.js'
import { ChangeBadge } from './change-badge.js'
import { EarlierWording } from './changes-screen.js'
import { CodeExcerpt } from './code-excerpt.js'
import { FlowButton } from './flow-button.js'
import { ItemActions, ItemDecision, ItemForm } from './item-actions.js'
import { SeverityChip } from './severity-chip.js'

interface FindingCardProps {
  item: FlowItem
  file: DiffFile | undefined
  theme: 'light' | 'dark'
  commentActions: CommentActions
  /** The reader's unsaved wording of the comment, or null while it reads as saved. */
  draft: string | null
  onDraftChange: (body: string | null) => void
  onSaveDraft: () => void
  asking: boolean
  onAskingChange: (asking: boolean) => void
  /** The agent's answer in the thread to lead the reader to, by comment id, or null. */
  agentAnswer: string | null
  /** What the reader answered on the finding, or null while it is still to decide. */
  answer: KnownAnswer | null
  onUndo: () => void
  onKeep: () => void
  onNotAProblem: () => void
  onLater: () => void
  onOpenInDiff: () => void
}

export function FindingCard(props: FindingCardProps) {
  const {
    item,
    file,
    theme,
    commentActions,
    draft,
    onDraftChange,
    onSaveDraft,
    asking,
    onAskingChange,
    agentAnswer,
    answer,
    onUndo,
    onKeep,
    onNotAProblem,
    onLater,
    onOpenInDiff,
  } = props
  const readOnly = useReadOnly()
  const askLocked = useAskLockedTitle()
  const finding = item.finding
  if (!finding) {
    return null
  }
  const { thread } = finding
  const first = thread.comments.find(comment => comment.kind === 'review')
  const rest = thread.comments.filter(comment => comment !== first)
  const lines =
    thread.startLine === thread.endLine
      ? `line ${thread.endLine}`
      : `lines ${thread.startLine}–${thread.endLine}`

  async function replied(saved: Promise<void>) {
    return saved.then(
      () => onAskingChange(false),
      (err: unknown) => {
        toast.error('Could not save the reply', {
          description: err instanceof Error ? err.message : 'Unknown error',
        })
        throw err
      },
    )
  }

  return (
    <article className="flex flex-col gap-6" aria-label="Finding">
      <header className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <SeverityChip severity={finding.severity} rank={finding.rank} />
          {item.change && <ChangeBadge change={item.change} />}
          <span className="font-mono text-xs text-text-secondary break-all">{thread.filePath}</span>
          {agentAnswer !== null && <AnswerLink commentId={agentAnswer} />}
        </div>
        <h1 className="text-2xl font-bold leading-tight text-text">
          {finding.title || thread.filePath}
        </h1>
        {finding.detail && (
          <div className="text-text-secondary max-w-[66ch]">
            <MarkdownContent content={finding.detail} />
          </div>
        )}
        {item.change === 'changed' && (
          <EarlierWording body={thread.recheck?.previousBody ?? null} />
        )}
      </header>

      <CodeExcerpt
        file={file}
        filePath={thread.filePath}
        side={thread.side}
        startLine={thread.startLine}
        endLine={thread.endLine}
        theme={theme}
        caption="The lines this is about"
        onOpenInDiff={onOpenInDiff}
      />

      {first && (
        <CommentEditor
          label={`Comment as it will appear on ${lines}`}
          commentId={first.id}
          body={first.body}
          draft={draft}
          onDraftChange={onDraftChange}
          onSave={onSaveDraft}
        />
      )}

      {rest.length > 0 && (
        <section
          className="flex flex-col gap-1 max-w-4xl rounded-lg bg-bg-secondary"
          aria-label="Replies"
          data-thread-id={thread.id}
        >
          {rest.map(comment => (
            <CommentBubble
              key={comment.id}
              comment={comment}
              onEdit={body => commentActions.editComment(comment.id, body)}
              onDelete={() => commentActions.deleteComment(thread.id, comment.id)}
            />
          ))}
        </section>
      )}

      {asking && !readOnly && (
        <ItemForm>
          <CommentForm
            lineLabel="Ask the agent about this finding; it answers in the thread"
            placeholder="What do you want to know?"
            onAsk={body => replied(commentActions.addReply(thread.id, body, DEFAULT_AUTHOR, true))}
            onCancel={() => onAskingChange(false)}
          />
        </ItemForm>
      )}

      {answer && (
        <ItemDecision
          answer={answer}
          lockedTitle={readOnly ? READ_ONLY_TITLE : undefined}
          onUndo={onUndo}
        />
      )}

      <ItemActions onLater={onLater}>
        <FlowButton
          variant="primary"
          shortcut="k"
          onClick={onKeep}
          disabled={readOnly}
          title={readOnly ? READ_ONLY_TITLE : undefined}
        >
          Keep for the PR
        </FlowButton>
        <FlowButton
          shortcut="x"
          onClick={onNotAProblem}
          disabled={readOnly}
          title={readOnly ? READ_ONLY_TITLE : undefined}
        >
          Not a problem
        </FlowButton>
        <FlowButton
          shortcut="q"
          onClick={() => onAskingChange(true)}
          disabled={asking || !!askLocked}
          title={askLocked}
        >
          Ask the agent
        </FlowButton>
      </ItemActions>
    </article>
  )
}

interface CommentEditorProps {
  label: string
  commentId: string
  body: string
  draft: string | null
  onDraftChange: (body: string | null) => void
  onSave: () => void
}

function CommentEditor(props: CommentEditorProps) {
  const { label, commentId, body, draft, onDraftChange, onSave } = props
  const readOnly = useReadOnly()
  const shown = draft ?? body
  const changed = shown.trim() !== body.trim() && shown.trim() !== ''
  const boxRef = useRef<HTMLTextAreaElement>(null)

  // The box grows to the whole comment, so no part of what will be posted hides below a scroll.
  // Wrapping depends on the width, so the height is measured again when the width changes.
  useEffect(() => {
    const box = boxRef.current
    if (!box) {
      return
    }
    let width = box.clientWidth
    // oxlint-disable-next-line func-style -- an arrow keeps the narrowing of `box` above
    const fit = () => {
      box.style.height = 'auto'
      // The height is set on the border box, and `scrollHeight` leaves the borders out.
      const borders = box.offsetHeight - box.clientHeight
      box.style.height = `${Math.max(MIN_EDIT_HEIGHT, box.scrollHeight + borders)}px`
    }
    fit()
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', fit)
      return () => window.removeEventListener('resize', fit)
    }
    const observer = new ResizeObserver(() => {
      if (box.clientWidth !== width) {
        width = box.clientWidth
        fit()
      }
    })
    observer.observe(box)
    return () => observer.disconnect()
  }, [shown])

  return (
    <section className="flex flex-col gap-2 max-w-4xl" data-comment-id={commentId}>
      <label className="flex flex-col gap-2">
        <span className="text-xs font-semibold text-text-secondary">{label}</span>
        <textarea
          ref={boxRef}
          value={shown}
          onChange={e => onDraftChange(e.target.value)}
          rows={MIN_EDIT_ROWS}
          readOnly={readOnly}
          title={readOnly ? READ_ONLY_TITLE : undefined}
          className="w-full px-3.5 py-3 text-sm leading-relaxed rounded-lg border border-border bg-bg text-text resize-y outline-none focus:border-accent read-only:bg-bg-secondary read-only:text-text-secondary read-only:cursor-not-allowed"
        />
      </label>
      {changed && (
        <div className="flex items-center gap-2 justify-end">
          <button
            type="button"
            onClick={() => onDraftChange(null)}
            className="px-3 py-1.5 text-xs font-medium rounded-md text-text-secondary hover:bg-hover cursor-pointer"
          >
            Undo
          </button>
          <button
            type="button"
            onClick={onSave}
            className="px-3 py-1.5 text-xs font-medium rounded-md bg-button text-white hover:bg-button-hover cursor-pointer"
          >
            Save comment
          </button>
        </div>
      )}
    </section>
  )
}
