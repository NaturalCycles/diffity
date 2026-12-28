import { useState, useCallback, useMemo } from 'react'
import { toast } from 'sonner'
import type { DiffLineType, ParsedDiff } from '../../../shared/parser/index.js'
import { isFlowItemAddress } from '../../hooks/use-flow.js'
import type { GitHubDetails } from '../../lib/api.js'
import { cn } from '../../lib/cn.js'
import { getFilePath } from '../../lib/diff-utils.js'
import type { ViewMode } from '../../lib/diff-utils.js'
import { useExample } from '../../lib/example.js'
import type { ReviewProgress } from '../../lib/flow-items.js'
import { useReadOnly } from '../../lib/read-only.js'
import type { ReviewMode } from '../../lib/review-mode.js'
import { hasReviewDraft } from '../../lib/session-head.js'
import { CommentToolbarActions } from '../comments/comment-toolbar-actions.js'
import { GENERAL_THREAD_FILE_PATH, isThreadResolved } from '../comments/types.js'
import type { CommentThread } from '../comments/types.js'
import { DiffStats } from '../diff/diff-stats.js'
import { CollapseAllIcon } from '../icons/collapse-all-icon.js'
import { CopyIcon } from '../icons/copy-icon.js'
import { ExpandAllIcon } from '../icons/expand-all-icon.js'
import { EyeIcon } from '../icons/eye-icon.js'
import { EyeOffIcon } from '../icons/eye-off-icon.js'
import { GitBranchIcon } from '../icons/git-branch-icon.js'
import { GitHubIcon } from '../icons/github-icon.js'
import { KeyboardIcon } from '../icons/keyboard-icon.js'
import { RefreshIcon } from '../icons/refresh-icon.js'
import { SplitViewIcon } from '../icons/split-view-icon.js'
import { TrashIcon } from '../icons/trash-icon.js'
import { UnifiedViewIcon } from '../icons/unified-view-icon.js'
import { UploadIcon } from '../icons/upload-icon.js'
import { ConfirmDialog } from '../ui/confirm-dialog.js'
import { ExampleBadge } from '../ui/example-badge.js'
import { SegmentedToggle } from '../ui/segmented-toggle.js'
import type { SegmentedToggleOption } from '../ui/segmented-toggle.js'
import { GitHubDialog } from './github-dialog.js'
import { OnOff, OptionsMenu, menuItemClass } from './options-menu.js'

const LINE_PREFIXES: Record<DiffLineType, string> = { add: '+', delete: '-', context: ' ' }

interface ToolbarProps {
  reviewInProgress?: boolean
  agentListening?: boolean
  /** Requests the agent has taken and not answered yet. */
  agentWorking?: number
  viewMode: ViewMode
  onViewModeChange: (mode: ViewMode) => void
  hideWhitespace: boolean
  onHideWhitespaceChange: (hide: boolean) => void
  theme: 'light' | 'dark'
  onToggleTheme: () => void
  wrapLines: boolean
  onToggleWrapLines: () => void
  onShowHelp: () => void
  diff?: ParsedDiff
  threads: CommentThread[]
  onDeleteAllComments: () => void
  onScrollToThread: (threadId: string, filePath: string) => void
  repoName: string | null
  branch: string | null
  description: string | null
  /** Says that whitespace changes are hidden, and what that leaves out; null while they are shown. */
  whitespaceNote?: string | null
  /** Every file of the diff is folded. */
  allFilesFolded?: boolean
  /** Folds every file, or opens them all; absent where the page shows no diff. */
  onToggleAllFiles?: () => void
  githubDetails?: GitHubDetails | null
  sessionId?: string | null
  /** The reader's older sessions of the same pull request, for the decisions kept there. */
  earlierSessions?: readonly string[]
  /** The signed-in user's id. */
  viewerId?: string
  /** What the reader decided of what there is, and how many files the steps do not show, for the post dialog. */
  progress?: ReviewProgress
  filesNotShown?: number
  onGitHubPulled?: () => void
  /** The review flow or the full diff; without `onModeChange` there is no switch between them. */
  mode?: ReviewMode
  onModeChange?: (mode: ReviewMode) => void
  /** Asks an agent to review the session's head again; set only when the session holds a review and one can be asked for. */
  onReviewAgain?: () => void
}

function extractCodeContext(
  diff: ParsedDiff | undefined,
  filePath: string,
  side: 'old' | 'new',
  startLine: number,
  endLine: number,
): string[] {
  if (!diff) {
    return []
  }

  const file = diff.files.find(f => getFilePath(f) === filePath)
  if (!file) {
    return []
  }

  const lines: string[] = []
  for (const hunk of file.hunks) {
    for (const line of hunk.lines) {
      const lineNum = side === 'old' ? line.oldLineNumber : line.newLineNumber
      if (lineNum !== null && lineNum >= startLine && lineNum <= endLine) {
        const prefix = LINE_PREFIXES[line.type]
        lines.push(`${prefix} ${line.content}`)
      }
    }
  }

  return lines
}

function formatThreadsForCopy(threads: CommentThread[], diff?: ParsedDiff): string {
  const unresolvedThreads = threads.filter(t => !isThreadResolved(t))
  if (unresolvedThreads.length === 0) {
    return ''
  }

  const parts: string[] = []

  for (const thread of unresolvedThreads) {
    if (thread.filePath === GENERAL_THREAD_FILE_PATH) {
      parts.push('## General comment')
    } else {
      const lineRange =
        thread.startLine === thread.endLine
          ? `${thread.startLine}`
          : `${thread.startLine}-${thread.endLine}`
      const sideDesc = thread.side === 'old' ? 'before change' : 'after change'
      parts.push(`## ${thread.filePath}:${lineRange} (${sideDesc})`)
    }

    const codeLines = extractCodeContext(
      diff,
      thread.filePath,
      thread.side,
      thread.startLine,
      thread.endLine,
    )
    if (codeLines.length > 0) {
      parts.push('```diff')
      parts.push(...codeLines)
      parts.push('```')
    }

    const uniqueAuthors = new Set(thread.comments.map(c => c.author.name))
    const singleAuthor = uniqueAuthors.size === 1

    for (const comment of thread.comments) {
      if (singleAuthor) {
        parts.push(comment.body)
      } else {
        const authorName = comment.author.name === 'You' ? 'User' : comment.author.name
        parts.push(`**${authorName}:** ${comment.body}`)
      }
    }
    parts.push('')
  }

  return parts.join('\n')
}

export function Toolbar(props: ToolbarProps) {
  const {
    viewMode,
    onViewModeChange,
    hideWhitespace,
    onHideWhitespaceChange,
    theme,
    onToggleTheme,
    wrapLines,
    onToggleWrapLines,
    onShowHelp,
    diff,
    threads,
    onDeleteAllComments,
    onScrollToThread,
    repoName,
    branch,
    description,
    whitespaceNote = null,
    allFilesFolded = false,
    onToggleAllFiles,
    githubDetails,
    reviewInProgress,
    agentListening,
    agentWorking = 0,
    sessionId,
    earlierSessions,
    viewerId,
    progress,
    filesNotShown,
    onGitHubPulled,
    mode,
    onModeChange,
    onReviewAgain,
  } = props
  const readOnly = useReadOnly()
  const example = useExample()
  // A review being posted when the reader moved to the pull request's current head picks up where it was.
  // In the flow, its post screen takes the draft up instead.
  const [showGitHub, setShowGitHub] = useState(
    () => mode !== 'flow' && !!sessionId && hasReviewDraft(sessionId),
  )
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)
  const hasFiles = !!diff && diff.files.length > 0

  const formatForCopy = useCallback(() => {
    return formatThreadsForCopy(threads, diff)
  }, [threads, diff])

  const viewModeOptions = useMemo<SegmentedToggleOption<ViewMode>[]>(
    () => [
      { value: 'unified', label: 'Unified', icon: <UnifiedViewIcon className="w-3.5 h-3.5" /> },
      { value: 'split', label: 'Split', icon: <SplitViewIcon className="w-3.5 h-3.5" /> },
    ],
    [],
  )

  const reviewModeOptions = useMemo<SegmentedToggleOption<ReviewMode>[]>(
    () => [
      { value: 'flow', label: 'Flow' },
      { value: 'diff', label: 'Diff' },
    ],
    [],
  )

  return (
    <div className="flex items-center gap-3 px-4 py-1.5 bg-bg-secondary border-b border-border font-sans text-xs">
      <div className="flex items-center gap-2.5 min-w-0 shrink">
        {repoName && <span className="font-semibold text-text text-sm truncate">{repoName}</span>}
        <ExampleBadge />
        {branch && (
          <span className="hidden min-[90rem]:inline-flex items-center gap-1 px-1.5 py-0.5 bg-diff-hunk-bg text-diff-hunk-text rounded font-mono text-[11px] shrink-0">
            <GitBranchIcon className="w-3 h-3" />
            {branch}
          </span>
        )}
        {/* In the flow each screen has its own h1; on narrow screens the title is there for screen readers only. */}
        {description &&
          (mode === 'flow' ? (
            <span className="text-text-muted truncate hidden lg:inline">{description}</span>
          ) : (
            <h1 className="text-text-muted truncate max-lg:sr-only">{description}</h1>
          ))}
        {whitespaceNote && mode !== 'flow' && (
          <span
            className="hidden md:inline-flex px-1.5 py-0.5 rounded-md bg-bg-tertiary text-text-secondary text-[11px] shrink-0"
            data-testid="whitespace-note"
          >
            {whitespaceNote}
          </span>
        )}
        {diff && (
          <span className="hidden md:inline-flex items-center bg-bg-tertiary rounded-md overflow-hidden text-text-muted shrink-0">
            <span className="px-2 py-0.5">
              {diff.stats.filesChanged} file{diff.stats.filesChanged === 1 ? '' : 's'} changed
            </span>
            <span className="px-2 py-0.5">
              <DiffStats
                additions={diff.stats.totalAdditions}
                deletions={diff.stats.totalDeletions}
              />
            </span>
          </span>
        )}
        {githubDetails && <PullRequestChip details={githubDetails} linked={!example} />}
      </div>
      <div className="flex items-center gap-2 ml-auto shrink-0">
        {agentWorking > 0 ? (
          <span
            className="flex items-center gap-1.5 px-2 py-1 text-xs text-accent"
            role="status"
            title={`The agent is working on ${agentWorking} request${agentWorking === 1 ? '' : 's'}.`}
          >
            <span className="w-1.5 h-1.5 rounded-full bg-added animate-pulse" />
            <span className="max-md:sr-only">Agent working</span>
          </span>
        ) : (
          agentListening && (
            <span
              className="flex items-center gap-1.5 px-2 py-1 text-xs text-accent"
              role="status"
              title="An agent is waiting: Ask the agent on a comment reaches it."
            >
              <span className="w-1.5 h-1.5 rounded-full bg-added" />
              <span className="max-md:sr-only">Agent listening</span>
            </span>
          )
        )}
        {mode && onModeChange && (
          <SegmentedToggle options={reviewModeOptions} value={mode} onChange={onModeChange} />
        )}
        {/* The flow posts from its last screen; the diff posts from here. */}
        {githubDetails && mode !== 'flow' && !readOnly && (
          <button
            type="button"
            onClick={() => setShowGitHub(true)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-button text-white text-xs font-medium hover:bg-button-hover cursor-pointer shrink-0"
          >
            <UploadIcon className="w-3.5 h-3.5" />
            <span className="max-sm:sr-only">Post review…</span>
          </button>
        )}
        {/* Below md the diff is always unified, so there is no choice to offer. */}
        {mode !== 'flow' && hasFiles && (
          <div className="hidden md:block">
            <SegmentedToggle
              options={viewModeOptions}
              value={viewMode}
              onChange={onViewModeChange}
            />
          </div>
        )}
        <CommentToolbarActions
          threads={threads}
          onScrollToThread={onScrollToThread}
          formatForCopy={formatForCopy}
        />
        <OptionsMenu
          theme={theme}
          onToggleTheme={onToggleTheme}
          wrapLines={wrapLines}
          onToggleWrapLines={onToggleWrapLines}
          renderExtraItems={close => (
            <>
              {!readOnly && !example && sessionId && (
                <button
                  className={menuItemClass}
                  onClick={() => {
                    copyShareLink(repoName)
                    close()
                  }}
                >
                  <CopyIcon className="w-3.5 h-3.5" />
                  Copy link to share
                </button>
              )}
              {!readOnly && onReviewAgain && (
                <button
                  className={menuItemClass}
                  onClick={() => {
                    onReviewAgain()
                    close()
                  }}
                >
                  <RefreshIcon className="w-3.5 h-3.5" />
                  Review again
                </button>
              )}
              {mode !== 'flow' && onToggleAllFiles && hasFiles && (
                <button
                  className={menuItemClass}
                  onClick={() => {
                    onToggleAllFiles()
                    close()
                  }}
                >
                  {allFilesFolded ? (
                    <ExpandAllIcon className="w-3.5 h-3.5" />
                  ) : (
                    <CollapseAllIcon className="w-3.5 h-3.5" />
                  )}
                  {allFilesFolded ? 'Open all files' : 'Fold all files'}
                  <span className="ml-auto text-text-muted">Shift+x</span>
                </button>
              )}
              <button
                className={menuItemClass}
                role="checkbox"
                aria-checked={hideWhitespace}
                onClick={() => {
                  onHideWhitespaceChange(!hideWhitespace)
                  close()
                }}
              >
                {hideWhitespace ? (
                  <EyeOffIcon className="w-3.5 h-3.5" />
                ) : (
                  <EyeIcon className="w-3.5 h-3.5" />
                )}
                Hide whitespace changes
                <OnOff on={hideWhitespace} />
              </button>
              <button
                className={menuItemClass}
                onClick={() => {
                  onShowHelp()
                  close()
                }}
              >
                <KeyboardIcon className="w-3.5 h-3.5" />
                Keyboard shortcuts
                <span className="ml-auto text-text-muted">?</span>
              </button>
            </>
          )}
          renderLastItems={
            !readOnly && threads.length > 0
              ? close => (
                  <button
                    className={cn(menuItemClass, 'hover:text-deleted')}
                    onClick={() => {
                      setShowDeleteConfirm(true)
                      close()
                    }}
                  >
                    <TrashIcon className="w-3.5 h-3.5" />
                    Delete all comments
                  </button>
                )
              : undefined
          }
        />
      </div>
      {showDeleteConfirm && !readOnly && (
        <ConfirmDialog
          title="Delete all comments"
          message="Are you sure you want to delete all comments? This action cannot be undone."
          confirmLabel="Delete all"
          onConfirm={() => {
            onDeleteAllComments()
            setShowDeleteConfirm(false)
          }}
          onCancel={() => setShowDeleteConfirm(false)}
        />
      )}
      {showGitHub && githubDetails && (
        <GitHubDialog
          details={githubDetails}
          reviewInProgress={reviewInProgress}
          threads={threads}
          sessionId={sessionId ?? null}
          earlierSessions={earlierSessions}
          viewerId={viewerId}
          progress={progress}
          filesNotShown={filesNotShown}
          onPulled={() => onGitHubPulled?.()}
          onClose={() => setShowGitHub(false)}
        />
      )}
    </div>
  )
}

/**
 * `linked`: false for the example, whose pull request is on no site to open; on a phone its number is left out, because
 * the Example badge takes that room.
 */
function PullRequestChip(props: { details: GitHubDetails; linked: boolean }) {
  const { prNumber, prAuthor, prUrl } = props.details
  const chipClass =
    'items-center gap-1 px-1.5 py-0.5 bg-bg-tertiary rounded-md font-mono text-[11px] text-text-secondary shrink-0'
  const label = (
    <>
      <GitHubIcon className="w-3 h-3" />#{prNumber}
      {prAuthor && <span className="hidden md:inline">by {prAuthor}</span>}
    </>
  )
  if (!props.linked) {
    return <span className={cn('hidden sm:inline-flex', chipClass)}>{label}</span>
  }
  return (
    <a
      href={prUrl}
      target="_blank"
      rel="noopener noreferrer"
      title={`Open pull request #${prNumber} on GitHub`}
      className={cn('inline-flex hover:text-text transition-colors', chipClass)}
    >
      {label}
    </a>
  )
}

/**
 * Puts the page's address on the clipboard as it is, so the link opens the step or finding shown.
 * Anyone signed in who can read the repository opens it read-only.
 */
function copyShareLink(repoName: string | null): void {
  const url = new URL(globalThis.location.href)
  const repo = repoName ?? 'the repository'
  const copied = isFlowItemAddress(url.searchParams) ? 'Link to this step copied' : 'Link copied'
  navigator.clipboard.writeText(url.href).then(
    () => toast.success(`${copied}. Anyone signed in who can read ${repo} can open it read-only.`),
    () => toast.error('Could not copy the link', { description: url.href }),
  )
}
