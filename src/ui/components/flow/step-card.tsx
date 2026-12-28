import type { DiffFile } from '../../../shared/parser/index.js'
import { useAskLockedTitle } from '../../lib/example.js'
import type { FlowItem, KnownAnswer } from '../../lib/flow-items.js'
import { READ_ONLY_TITLE, useReadOnly } from '../../lib/read-only.js'
import { CommentBubble } from '../comments/comment-bubble.js'
import { CommentForm } from '../comments/comment-form.js'
import type { CommentThread } from '../comments/types.js'
import { MarkdownContent } from '../layout/markdown-content.js'
import { AnswerLink } from './answer-link.js'
import { CodeExcerpt } from './code-excerpt.js'
import { FlowButton } from './flow-button.js'
import { ItemActions, ItemDecision, ItemForm } from './item-actions.js'

interface StepCardProps {
  item: FlowItem
  file: DiffFile | undefined
  theme: 'light' | 'dark'
  questioning: boolean
  onQuestioningChange: (questioning: boolean) => void
  /** Settles once the question is saved as a thread, and rejects when it could not be. */
  onQuestion: (body: string) => Promise<void>
  asking: boolean
  onAskingChange: (asking: boolean) => void
  /** Settles once the question is handed to the agent, and rejects when it could not be. */
  onAsk: (body: string) => Promise<void>
  /** The questions to the agent on the step's lines, with its answers. */
  conversation: CommentThread[]
  /** The agent's answer in the conversation to lead the reader to, by comment id, or null. */
  agentAnswer: string | null
  /** What the reader answered on the step, or null while it is still to decide. */
  answer: KnownAnswer | null
  /** The text of the reader's question to the author about the step, while its comment exists. */
  question: string | null
  onUndo: () => void
  onAgree: () => void
  onLater: () => void
  onOpenInDiff: () => void
}

/**
 * A decision or an interface change from the walkthrough. Asking the agent about it keeps the
 * reader on the step, where the conversation shows the answer.
 */
export function StepCard(props: StepCardProps) {
  const {
    item,
    file,
    theme,
    questioning,
    onQuestioningChange,
    onQuestion,
    asking,
    onAskingChange,
    onAsk,
    conversation,
    agentAnswer,
    answer,
    question,
    onUndo,
    onAgree,
    onLater,
    onOpenInDiff,
  } = props
  const readOnly = useReadOnly()
  const askLocked = useAskLockedTitle()
  const step = item.step
  if (!step) {
    return null
  }
  const decision = item.kind === 'decision'
  const lines =
    step.startLine === step.endLine
      ? `line ${step.endLine}`
      : `lines ${step.startLine}–${step.endLine}`

  return (
    <article
      className="flex flex-col gap-6"
      aria-label={decision ? 'Decision' : 'Interface change'}
    >
      <header className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-text-secondary">
          <span>
            {decision ? 'Decision' : 'Interface change'} ·{' '}
            <span className="font-mono break-all">{step.filePath}</span>
          </span>
          {agentAnswer !== null && <AnswerLink commentId={agentAnswer} />}
        </div>
        <h1 className="text-2xl font-bold leading-tight text-text">{item.title}</h1>
        {step.body && (
          <div className="text-text-secondary max-w-[66ch]">
            <MarkdownContent content={step.body} />
          </div>
        )}
      </header>

      <CodeExcerpt
        file={file}
        filePath={step.filePath}
        side="new"
        startLine={step.startLine}
        endLine={step.endLine}
        theme={theme}
        caption={decision ? 'Where the decision is made' : 'Where the interface changes'}
        onOpenInDiff={onOpenInDiff}
      />

      {conversation.length > 0 && (
        <section className="flex flex-col gap-3 max-w-4xl" aria-label="Conversation with the agent">
          {conversation.map(thread => (
            <div
              key={thread.id}
              className="flex flex-col gap-1 rounded-lg bg-bg-secondary"
              data-thread-id={thread.id}
            >
              {thread.comments.map(comment => (
                <CommentBubble key={comment.id} comment={comment} />
              ))}
            </div>
          ))}
        </section>
      )}

      {questioning && !readOnly && (
        <ItemForm>
          <CommentForm
            lineLabel={`Question the author on ${step.filePath}, ${lines}`}
            placeholder="What should the author explain or change?"
            submitLabel="Comment"
            onSubmit={onQuestion}
            onCancel={() => onQuestioningChange(false)}
          />
        </ItemForm>
      )}

      {asking && !readOnly && (
        <ItemForm>
          <CommentForm
            lineLabel="Ask the agent about this step; it answers here"
            placeholder="What do you want to know?"
            onAsk={onAsk}
            onCancel={() => onAskingChange(false)}
          />
        </ItemForm>
      )}

      {answer && (
        <ItemDecision
          answer={answer}
          question={answer === 'questioned' ? question : null}
          onUndo={onUndo}
        />
      )}

      <ItemActions onLater={onLater}>
        <FlowButton variant="primary" shortcut="k" onClick={onAgree}>
          Agree
        </FlowButton>
        <FlowButton
          shortcut="q"
          onClick={() => onQuestioningChange(true)}
          disabled={questioning || readOnly}
          title={readOnly ? READ_ONLY_TITLE : undefined}
        >
          Question the author
        </FlowButton>
        <FlowButton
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
