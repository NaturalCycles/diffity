import { useMemo, useState } from 'react'
import { toast } from 'sonner'
import type { DiffFile } from '../../../shared/parser/index.js'
import type { CommentActions } from '../../hooks/use-comment-actions.js'
import type { DiffTarget } from '../../hooks/use-flow.js'
import type { Finding } from '../../lib/findings.js'
import { READ_ONLY_TITLE, useReadOnly } from '../../lib/read-only.js'
import { CommentBubble } from '../comments/comment-bubble.js'
import { CommentForm } from '../comments/comment-form.js'
import { DEFAULT_AUTHOR } from '../comments/types.js'
import { CodeExcerpt } from './code-excerpt.js'

interface OnPrScreenProps {
  threads: Finding[]
  /** The diff's files in order, which the threads are listed in. */
  diffPaths: string[]
  filesByPath: Map<string, DiffFile>
  theme: 'light' | 'dark'
  commentActions: CommentActions
  onOpenInDiff: (target: DiffTarget) => void
}

/** Who wrote a thread that is on the pull request, in a few words. */
export function whoWrote(finding: Finding): string {
  if (finding.origin === 'posted') {
    return 'posted by you'
  }
  return finding.author ? `by ${finding.author}` : 'on GitHub'
}

/** The threads already on the pull request, to read: nothing here is decided on or posted again. */
export function OnPrScreen(props: OnPrScreenProps) {
  const { threads, diffPaths, filesByPath, theme, commentActions, onOpenInDiff } = props
  const byFile = useMemo(() => {
    const order = new Map(diffPaths.map((path, index) => [path, index]))

    function placeOf(path: string) {
      return order.get(path) ?? diffPaths.length
    }

    const sorted = [...threads].sort(
      (a, b) =>
        placeOf(a.thread.filePath) - placeOf(b.thread.filePath) ||
        a.thread.filePath.localeCompare(b.thread.filePath) ||
        a.thread.startLine - b.thread.startLine,
    )
    const files = new Map<string, Finding[]>()
    for (const finding of sorted) {
      files.set(finding.thread.filePath, [...(files.get(finding.thread.filePath) ?? []), finding])
    }
    return [...files]
  }, [threads, diffPaths])

  return (
    <div className="flex flex-col gap-7">
      <section className="flex flex-col gap-2.5">
        <h1 className="text-3xl font-bold leading-tight text-text">Already on the pull request</h1>
        <p className="text-text-secondary">
          Comments other reviewers and you have posted. Nothing here is posted again.
        </p>
      </section>
      {byFile.map(([path, inFile]) => (
        <section key={path} className="flex flex-col gap-3" aria-label={path}>
          <h2 className="font-mono text-sm text-text break-all">{path}</h2>
          {inFile.map(finding => (
            <ThreadBlock
              key={finding.thread.id}
              finding={finding}
              file={filesByPath.get(path)}
              theme={theme}
              commentActions={commentActions}
              onOpenInDiff={onOpenInDiff}
            />
          ))}
        </section>
      ))}
    </div>
  )
}

interface ThreadBlockProps {
  finding: Finding
  file: DiffFile | undefined
  theme: 'light' | 'dark'
  commentActions: CommentActions
  onOpenInDiff: (target: DiffTarget) => void
}

function ThreadBlock(props: ThreadBlockProps) {
  const { finding, file, theme, commentActions, onOpenInDiff } = props
  const { thread } = finding
  const [showCode, setShowCode] = useState(false)
  const [asking, setAsking] = useState(false)
  const lines =
    thread.startLine === thread.endLine
      ? `${thread.startLine}`
      : `${thread.startLine}-${thread.endLine}`

  function openInDiff() {
    return onOpenInDiff({ filePath: thread.filePath, line: thread.startLine, threadId: thread.id })
  }

  async function replied(saved: Promise<void>) {
    return saved.then(
      () => setAsking(false),
      (err: unknown) => {
        toast.error('Could not save the reply', {
          description: err instanceof Error ? err.message : 'Unknown error',
        })
        throw err
      },
    )
  }

  const readOnly = useReadOnly()
  const action =
    'text-text-secondary hover:text-text cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed'

  return (
    <article
      className="flex flex-col gap-1 rounded-lg border border-border bg-bg-secondary"
      aria-label={`${thread.filePath}:${lines}`}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 pt-3 text-xs text-text-secondary">
        <span className="font-mono break-all">
          {thread.filePath}:{lines}
        </span>
        <span>{whoWrote(finding)}</span>
      </div>
      <div className="flex flex-col" data-thread-id={thread.id}>
        {thread.comments.map(comment => (
          <CommentBubble key={comment.id} comment={comment} />
        ))}
      </div>
      {showCode && (
        <div className="px-3">
          <CodeExcerpt
            file={file}
            filePath={thread.filePath}
            side={thread.side}
            startLine={thread.startLine}
            endLine={thread.endLine}
            theme={theme}
            caption="The lines this is about"
            onOpenInDiff={openInDiff}
          />
        </div>
      )}
      {asking && !readOnly && (
        <div className="px-3">
          <CommentForm
            lineLabel="Ask the agent about this comment; it answers in the thread"
            placeholder="What do you want to know?"
            submitLabel="Reply"
            onSubmit={body => replied(commentActions.addReply(thread.id, body, DEFAULT_AUTHOR))}
            onAsk={body => replied(commentActions.addReply(thread.id, body, DEFAULT_AUTHOR, true))}
            onCancel={() => setAsking(false)}
          />
        </div>
      )}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 pt-1 pb-3 text-sm">
        <button
          type="button"
          className={action}
          aria-expanded={showCode}
          onClick={() => setShowCode(prev => !prev)}
        >
          Show the code
        </button>
        <button
          type="button"
          className={action}
          disabled={asking || readOnly}
          title={readOnly ? READ_ONLY_TITLE : undefined}
          onClick={() => setAsking(true)}
        >
          Ask the agent
        </button>
        <button type="button" className={action} onClick={openInDiff}>
          Open in the diff
        </button>
      </div>
    </article>
  )
}
