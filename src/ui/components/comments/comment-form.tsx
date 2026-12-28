import { useState, useRef, useEffect, useContext } from 'react'
import {
  AgentCallFailedContext,
  AgentCalledContext,
  AgentListeningContext,
  AgentReachableContext,
} from '../../lib/agent-listening.js'
import { useExample } from '../../lib/example.js'
import { READ_ONLY_TITLE, useReadOnly } from '../../lib/read-only.js'
import { RoutineCallFailed } from './routine-call-failed.js'

/** With a promise, the text stays until it resolves, and stays for another try when it rejects. */
type Send = (body: string) => void | Promise<void>

interface CommentFormProps {
  /** Without it the form only asks the agent, and `onAsk` is its one way to send. */
  onSubmit?: Send
  onCancel: () => void
  placeholder?: string
  submitLabel?: string
  autoFocus?: boolean
  lineLabel?: string
  /** Hands the text to the agent as a question; offered only where it is given, and not on the example. */
  onAsk?: Send
}

export function CommentForm(props: CommentFormProps) {
  const {
    onSubmit,
    onCancel,
    placeholder = 'Leave a comment',
    submitLabel = 'Comment',
    autoFocus = true,
    lineLabel,
  } = props
  const example = useExample()
  const onAsk = example ? undefined : props.onAsk
  const listening = useContext(AgentListeningContext)
  const called = useContext(AgentCalledContext)
  const reachable = useContext(AgentReachableContext) || listening
  const callFailed = useContext(AgentCallFailedContext).failed
  const readOnly = useReadOnly()
  const askNote = askNoteFor(readOnly, reachable, listening, called)
  const [body, setBody] = useState('')
  const [sending, setSending] = useState(false)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    if (autoFocus && textareaRef.current) {
      textareaRef.current.focus()
    }
  }, [autoFocus])

  function send(to: Send) {
    const trimmed = body.trim()
    if (!trimmed || sending || readOnly) {
      return
    }
    const saved = to(trimmed)
    if (!(saved instanceof Promise)) {
      setBody('')
      return
    }
    setSending(true)
    saved
      .then(
        () => setBody(current => (current.trim() === trimmed ? '' : current)),
        () => {},
      )
      .finally(() => setSending(false))
  }

  function handleSubmit() {
    if (onSubmit) {
      send(onSubmit)
    } else if (onAsk && reachable) {
      send(onAsk)
    }
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault()
      handleSubmit()
      return
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      onCancel()
    }
  }

  let askSlot = <div className="flex-1" />
  if (onAsk && callFailed && !readOnly) {
    askSlot = (
      <div className="flex-1 min-w-0 px-1.5">
        <RoutineCallFailed />
      </div>
    )
  } else if (onAsk && askNote) {
    askSlot = (
      <span className="flex-1 min-w-0 px-1.5 text-xs text-text-secondary" data-testid="ask-note">
        {askNote}
      </span>
    )
  }

  return (
    <div className="rounded-lg overflow-hidden bg-bg-tertiary pt-2">
      {lineLabel && (
        <div className="px-3 pb-1.5 -mt-0.5">
          <span className="text-xs text-text-secondary font-medium">{lineLabel}</span>
        </div>
      )}
      <div className="mx-1.5 mb-0.5 rounded-md overflow-hidden">
        <textarea
          ref={textareaRef}
          value={body}
          onChange={e => setBody(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          readOnly={readOnly}
          title={readOnly ? READ_ONLY_TITLE : undefined}
          rows={3}
          className="w-full px-3 py-2 text-sm bg-bg text-text resize-y outline-none placeholder:text-text-muted min-h-[80px]"
        />
      </div>
      <div className="flex flex-wrap items-center gap-2 px-1.5 pb-1.5">
        {askSlot}
        <button
          onClick={onCancel}
          className="px-3 py-1.5 text-xs font-medium rounded-md text-text-secondary hover:bg-hover transition-colors cursor-pointer"
        >
          Cancel
        </button>
        {onAsk && (
          <button
            onClick={() => send(onAsk)}
            disabled={readOnly || !reachable || !body.trim() || sending}
            title={
              listening
                ? 'Ask the agent that wrote this review; it answers in this thread.'
                : undefined
            }
            className="px-3 py-1.5 text-xs font-medium rounded-md border border-accent/40 text-accent hover:bg-accent/10 transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
          >
            Ask the agent
          </button>
        )}
        {onSubmit && (
          <button
            onClick={handleSubmit}
            disabled={readOnly || !body.trim() || sending}
            title={readOnly ? READ_ONLY_TITLE : undefined}
            className="px-3 py-1.5 text-xs font-medium rounded-md bg-button text-white hover:bg-button-hover transition-colors disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
          >
            {submitLabel}
          </button>
        )}
      </div>
    </div>
  )
}

function askNoteFor(
  readOnly: boolean,
  reachable: boolean,
  listening: boolean,
  called: boolean,
): string | null {
  if (readOnly) {
    return READ_ONLY_TITLE
  }
  if (!reachable) {
    return 'No agent is listening on this review, and no routine is set up to call one.'
  }
  if (listening) {
    return null
  }
  return called ? 'Agent called, starting…' : 'Diffity calls your routine to answer.'
}
