import { useQueryClient } from '@tanstack/react-query'
import { useState, useEffect, useMemo, useCallback, useRef } from 'react'
import type { DiffHunk, DiffFile, DiffLine as DiffLineType } from '../../../shared/parser/index.js'
import type { CommentActions } from '../../hooks/use-comment-actions.js'
import { useCopy } from '../../hooks/use-copy.js'
import type { HighlightedTokens } from '../../hooks/use-highlighter.js'
import { useLineSelection } from '../../hooks/use-line-selection.js'
import {
  computeGaps,
  createContextLines,
  getExpandRange,
  gapForLine,
  canAutoExpand,
} from '../../lib/context-expansion.js'
import type { ExpandableGap } from '../../lib/context-expansion.js'
import {
  getFilePath,
  extractLinesFromDiff,
  extractLinesFromExpandedLines,
} from '../../lib/diff-utils.js'
import type { ViewMode } from '../../lib/diff-utils.js'
import {
  classifyHunk,
  rangesIntersectingHunk,
  MECHANICAL_LABELS,
} from '../../lib/hunk-attention.js'
import type { MechanicalReason } from '../../lib/hunk-attention.js'
import type { SyntaxToken } from '../../lib/syntax-token.js'
import { anchorLineInHunks } from '../../lib/tour-marks.js'
import type { TourFocusRange, TourMark } from '../../lib/tour-marks.js'
import { fileContentOptions } from '../../queries/file.js'
import { OrphanedThreads } from '../comments/orphaned-threads.js'
import type { CommentAuthor, CommentSide, LineSelection, CommentThread } from '../comments/types.js'
import { GENERAL_THREAD_FILE_PATH, DEFAULT_AUTHOR } from '../comments/types.js'
import { CheckIcon } from '../icons/check-icon.js'
import { CommentIcon } from '../icons/comment-icon.js'
import { CopyIcon } from '../icons/copy-icon.js'
import { Badge } from '../ui/badge.js'
import { IconButton } from '../ui/icon-button.js'
import { StatusBadge } from '../ui/status-badge.js'
import { ThreadBadge } from '../ui/thread-badge.js'
import { DiffStats } from './diff-stats.js'
import { ExpandRow } from './expand-row.js'
import { HunkWithGap } from './hunk-with-gap.js'
import { buildExpansionSyntaxMap, renderExpansionRows } from './render-expansion-rows.js'

export const LARGE_DIFF_LINE_THRESHOLD = 200

function getTotalLineCount(file: DiffFile): number {
  let count = 0
  for (const hunk of file.hunks) {
    count += hunk.lines.length
  }
  return count
}

interface FileBlockProps {
  file: DiffFile
  viewMode: ViewMode
  collapsed: boolean
  onToggleCollapse: (path: string) => void
  reviewed: boolean
  onReviewedChange: (path: string, reviewed: boolean) => void
  highlightLine?: (code: string) => HighlightedTokens[] | null
  threads: CommentThread[]
  commentsEnabled: boolean
  commentActions: CommentActions
  onAddThread: CommentActions['addThread']
  pendingSelection: LineSelection | null
  onPendingSelectionChange: (selection: LineSelection | null) => void
  highlighted?: boolean
  onHighlightEnd?: () => void
  /** Line ranges the walkthrough asked the reader to look at, on the new side. */
  focusRanges?: TourFocusRange[]
  /** The walkthrough's stops in this file, for the gutter lamps. */
  tourMarks?: TourMark[]
  /** Which stop the header is showing, so the others are not dressed up as current. */
  activeStepIndex?: number
  onTourMarkClick?: (stepIndex: number) => void
}

interface GapExpansion {
  fromTop: number
  fromBottom: number
  linesFromTop: DiffLineType[]
  linesFromBottom: DiffLineType[]
}

export function FileBlock(props: FileBlockProps) {
  const {
    file,
    viewMode,
    collapsed,
    onToggleCollapse,
    reviewed,
    onReviewedChange,
    highlightLine,
    focusRanges,
    tourMarks,
    activeStepIndex,
    onTourMarkClick,
    threads: allThreads,
    commentsEnabled,
    commentActions,
    onAddThread: rawAddThread,
    pendingSelection,
    onPendingSelectionChange,
    highlighted,
    onHighlightEnd,
  } = props

  const totalLines = getTotalLineCount(file)
  const isLargeDiff = totalLines >= LARGE_DIFF_LINE_THRESHOLD

  const [largeDiffExpanded, setLargeDiffExpanded] = useState(false)
  const [expansions, setExpansions] = useState<Map<string, GapExpansion>>(new Map())
  const [loadingGap, setLoadingGap] = useState<{
    id: string
    direction: 'up' | 'down' | 'all'
  } | null>(null)

  const filePath = getFilePath(file)
  const showRename = file.status === 'renamed' && file.oldPath !== file.newPath
  const isNewFile = file.status === 'added'

  const queryClient = useQueryClient()
  const fileContentPath = file.oldPath || filePath
  const fileLineCount = file.oldFileLineCount ?? null

  const { copied: pathCopied, copy: copyPath } = useCopy()

  const { addReply, resolveThread, unresolveThread, editComment, deleteComment, deleteThread } =
    commentActions

  const allExpandedLines = useMemo(() => {
    const lines: DiffLineType[] = []
    for (const [, expansion] of expansions) {
      lines.push(...expansion.linesFromTop, ...expansion.linesFromBottom)
    }
    return lines
  }, [expansions])

  const getOriginalCode = useCallback(
    (side: CommentSide, startLine: number, endLine: number) => {
      const fromHunks = extractLinesFromDiff(file.hunks, side, startLine, endLine)
      if (fromHunks) {
        return fromHunks
      }
      return extractLinesFromExpandedLines(allExpandedLines, side, startLine, endLine)
    },
    [file.hunks, allExpandedLines],
  )

  // oxlint-disable max-params -- positional parameters predate the rule; an options object is a separate change
  const addThread = useCallback(
    (
      fp: string,
      side: CommentSide,
      startLine: number,
      endLine: number,
      body: string,
      author: CommentAuthor,
      ask?: boolean,
    ) => {
      let anchorContent = extractLinesFromDiff(file.hunks, side, startLine, endLine)
      anchorContent ||= extractLinesFromExpandedLines(allExpandedLines, side, startLine, endLine)
      void rawAddThread(fp, side, startLine, endLine, body, author, anchorContent || undefined, ask)
    },
    [rawAddThread, file.hunks, allExpandedLines],
  )
  // oxlint-enable max-params

  const allFileThreads = useMemo(() => {
    return allThreads.filter(
      t => t.filePath === filePath && t.filePath !== GENERAL_THREAD_FILE_PATH,
    )
  }, [allThreads, filePath])

  const { anchoredThreads: fileThreads, orphanedThreads } = useMemo(() => {
    const diffLineNumbers = new Set<string>()

    function addLines(lines: DiffLineType[]) {
      for (const line of lines) {
        if (line.oldLineNumber !== null) {
          diffLineNumbers.add(`old:${line.oldLineNumber}`)
        }
        if (line.newLineNumber !== null) {
          diffLineNumbers.add(`new:${line.newLineNumber}`)
        }
      }
    }

    for (const hunk of file.hunks) {
      addLines(hunk.lines)
    }
    addLines(allExpandedLines)

    const anchored: typeof allFileThreads = []
    const orphaned: typeof allFileThreads = []
    for (const thread of allFileThreads) {
      // A thread renders beside its end line, so a range running past what the diff shows -- a
      // comment written against lines the hunk does not reach -- would be counted and
      // highlighted but never displayed. It attaches to the last line that is actually there.
      let lastRendered: number | null = null
      for (let line = thread.startLine; line <= thread.endLine; line++) {
        if (diffLineNumbers.has(`${thread.side}:${line}`)) {
          lastRendered = line
        }
      }

      if (lastRendered === null) {
        orphaned.push(thread)
      } else if (lastRendered === thread.endLine) {
        anchored.push(thread)
      } else {
        anchored.push({ ...thread, endLine: lastRendered })
      }
    }

    return { anchoredThreads: anchored, orphanedThreads: orphaned }
  }, [allFileThreads, file.hunks, allExpandedLines])

  const handleSelectionComplete = useCallback(
    (selection: LineSelection) => {
      if (!commentsEnabled) {
        return
      }
      onPendingSelectionChange(selection)
    },
    [onPendingSelectionChange, commentsEnabled],
  )

  const filePendingSelection = pendingSelection?.filePath === filePath ? pendingSelection : null

  const { isLineInSelection, handleLineMouseDown, handleLineMouseEnter } = useLineSelection({
    filePath,
    onSelectionComplete: handleSelectionComplete,
    pendingSelection: filePendingSelection,
  })

  const handleCommentClickFn = useCallback(
    (line: number, side: CommentSide) => {
      onPendingSelectionChange({
        filePath,
        side,
        startLine: line,
        endLine: line,
      })
    },
    [filePath, onPendingSelectionChange],
  )

  const handleCommentClick = commentsEnabled ? handleCommentClickFn : undefined

  const handleCancelPending = useCallback(() => {
    onPendingSelectionChange(null)
  }, [onPendingSelectionChange])

  const isLineSelected = useCallback(
    (line: number, side: CommentSide) => {
      if (isLineInSelection(line, side)) {
        return true
      }
      if (pendingSelection?.filePath === filePath && pendingSelection.side === side) {
        return line >= pendingSelection.startLine && line <= pendingSelection.endLine
      }
      for (const thread of fileThreads) {
        if (
          thread.side === side &&
          line >= thread.startLine &&
          line <= thread.endLine &&
          thread.status === 'open'
        ) {
          return true
        }
      }
      return false
    },
    [isLineInSelection, pendingSelection, filePath, fileThreads],
  )

  const [syntaxMap, setSyntaxMap] = useState<Map<string, SyntaxToken[]> | undefined>(undefined)

  useEffect(() => {
    if (!highlightLine) {
      return
    }

    const allLines: { content: string; type: string; num: number | null }[] = []
    for (const hunk of file.hunks) {
      for (const line of hunk.lines) {
        const num = line.type === 'delete' ? line.oldLineNumber : line.newLineNumber
        allLines.push({ content: line.content, type: line.type, num })
      }
    }

    let cancelled = false
    const map = new Map<string, SyntaxToken[]>()
    let index = 0
    const CHUNK_SIZE = 50

    // oxlint-disable-next-line func-style -- an arrow keeps the narrowing of `highlightLine` above
    const processChunk = () => {
      if (cancelled) {
        return
      }

      const end = Math.min(index + CHUNK_SIZE, allLines.length)
      for (let i = index; i < end; i++) {
        const line = allLines[i]
        const highlighted = highlightLine(line.content)
        if (highlighted && highlighted.length > 0) {
          const key = `${line.type}-${line.num}`
          map.set(key, highlighted[0].tokens)
        }
      }

      index = end
      if (index < allLines.length) {
        requestAnimationFrame(processChunk)
      } else if (!cancelled) {
        setSyntaxMap(new Map(map))
      }
    }

    requestAnimationFrame(processChunk)

    return () => {
      cancelled = true
    }
  }, [file, highlightLine])

  const hunkAttention = useMemo(() => file.hunks.map(hunk => classifyHunk(file, hunk)), [file])

  const stopsInHunk = useCallback(
    (hunk: DiffHunk): TourFocusRange[] => rangesIntersectingHunk(hunk, focusRanges),
    [focusRanges],
  )

  const gaps = useMemo(() => {
    if (isNewFile) {
      return []
    }
    return computeGaps(file.hunks, fileLineCount)
  }, [file.hunks, fileLineCount, isNewFile])

  const gapMap = useMemo(() => {
    const map = new Map<string, ExpandableGap>()
    for (const gap of gaps) {
      map.set(gap.id, gap)
    }
    return map
  }, [gaps])

  const handleExpand = useCallback(
    async (gap: ExpandableGap, direction: 'up' | 'down' | 'all') => {
      setLoadingGap({ id: gap.id, direction })

      const lines = await queryClient.ensureQueryData(fileContentOptions(fileContentPath, true))

      setExpansions(prev => {
        const next = new Map(prev)
        const existing = next.get(gap.id) || {
          fromTop: 0,
          fromBottom: 0,
          linesFromTop: [],
          linesFromBottom: [],
        }
        const newOffset = gap.newStart - gap.oldStart
        const range = getExpandRange(gap, direction, existing)

        if (!range) {
          return prev
        }

        const contextLines = createContextLines(lines, range.oldStart, range.oldEnd, newOffset)

        if (direction === 'all') {
          next.set(gap.id, {
            fromTop: gap.oldEnd - gap.oldStart + 1,
            fromBottom: 0,
            linesFromTop: contextLines,
            linesFromBottom: [],
          })
        } else if (direction === 'down') {
          const newExpansion = {
            ...existing,
            fromTop: existing.fromTop + (range.oldEnd - range.oldStart + 1),
            linesFromTop: [...existing.linesFromTop, ...contextLines],
          }
          next.set(gap.id, newExpansion)
        } else {
          const newExpansion = {
            ...existing,
            fromBottom: existing.fromBottom + (range.oldEnd - range.oldStart + 1),
            linesFromBottom: [...contextLines, ...existing.linesFromBottom],
          }
          next.set(gap.id, newExpansion)
        }

        return next
      })

      setLoadingGap(null)
    },
    [fileContentPath, queryClient],
  )

  // A walkthrough stop can point at unchanged code, which the diff does not show. Expanding to it
  // is what the reader would do by hand; the alternative is a stop with no visible line at all.
  const autoExpanded = useRef(new Set<string>())
  useEffect(() => {
    for (const mark of tourMarks ?? []) {
      if (anchorLineInHunks(file.hunks, mark.startLine, mark.endLine) !== null) {
        continue
      }
      const gap = gapForLine(gaps, mark.startLine)
      if (
        !gap ||
        !canAutoExpand(gap) ||
        autoExpanded.current.has(gap.id) ||
        expansions.has(gap.id)
      ) {
        continue
      }
      autoExpanded.current.add(gap.id)
      void handleExpand(gap, 'all')
    }
  }, [tourMarks, file.hunks, gaps, expansions, handleExpand])

  const getGapRemaining = useCallback(
    (gap: ExpandableGap): { total: number; up: number; down: number } => {
      const expansion = expansions.get(gap.id)
      if (!expansion) {
        return { total: gap.totalLines, up: gap.totalLines, down: gap.totalLines }
      }
      const total = Math.max(0, gap.totalLines - expansion.fromTop - expansion.fromBottom)
      const up = Math.max(0, gap.totalLines - expansion.fromTop)
      const down = Math.max(0, gap.totalLines - expansion.fromBottom)
      return { total, up, down }
    },
    [expansions],
  )

  const getExpandControlsForHunk = useCallback(
    (hunkIndex: number) => {
      let gap: ExpandableGap | undefined
      let position: 'top' | 'between' = 'between'

      if (hunkIndex === 0) {
        gap = gapMap.get('top')
        position = 'top'
      } else {
        gap = gapMap.get(`between-${hunkIndex - 1}`)
        position = 'between'
      }

      if (!gap) {
        return undefined
      }

      const remaining = getGapRemaining(gap)
      const wasExpanded = expansions.has(gap.id)

      return {
        position,
        remainingLines: remaining.total,
        remainingUp: remaining.up,
        remainingDown: remaining.down,
        loadingDirection: loadingGap?.id === gap.id ? loadingGap.direction : null,
        wasExpanded,
        onExpand: (dir: 'up' | 'down' | 'all') => handleExpand(gap, dir),
      }
    },
    [gapMap, getGapRemaining, loadingGap, handleExpand, expansions],
  )

  const total = file.additions + file.deletions
  const addBlocks = total > 0 ? Math.round((file.additions / total) * Math.min(5, total)) : 0
  const delBlocks = total > 0 ? Math.min(5, total) - addBlocks : 0
  const neutralBlocks = 5 - addBlocks - delBlocks

  const bottomGap = gapMap.get('bottom')
  const bottomRemaining = bottomGap ? getGapRemaining(bottomGap).total : 0

  return (
    <div
      className={`border rounded-lg mx-4 my-3 overflow-clip ${highlighted ? 'animate-flash-highlight-border' : 'border-border'}`}
      id={`file-${encodeURIComponent(filePath)}`}
      onAnimationEnd={onHighlightEnd}
    >
      <div
        data-file-header
        className={`group flex max-md:flex-wrap items-center gap-2 px-3 py-1.5 border-border text-xs sticky top-0 z-10 shadow-sticky ${highlighted ? 'animate-flash-highlight' : 'bg-bg-secondary'}`}
      >
        <IconButton
          className="text-[10px] w-4 h-4 shrink-0"
          onClick={() => onToggleCollapse(filePath)}
          title={collapsed ? 'Expand' : 'Collapse'}
          aria-label={collapsed ? 'Expand' : 'Collapse'}
        >
          {collapsed ? '\u25B6' : '\u25BC'}
        </IconButton>
        <h2 className="min-w-0 max-md:flex-1 m-0 text-xs font-normal">
          <button
            className="font-mono text-xs md:truncate max-md:[overflow-wrap:anywhere] max-w-full text-left cursor-pointer hover:text-accent transition-colors"
            onClick={() => onToggleCollapse(filePath)}
            aria-expanded={!collapsed}
          >
            {showRename ? (
              <>
                <span className="line-through text-text-muted">{file.oldPath}</span>
                <span className="text-text-muted"> → </span>
                <span>{file.newPath}</span>
              </>
            ) : (
              filePath
            )}
          </button>
        </h2>
        <button
          onClick={() => copyPath(filePath)}
          aria-label="Copy file path"
          className="shrink-0 text-text-muted hover:text-text transition-colors cursor-pointer"
          title="Copy file path"
        >
          {pathCopied ? (
            <CheckIcon className="w-3 h-3 text-added" />
          ) : (
            <CopyIcon className="w-3 h-3" />
          )}
        </button>
        {file.status !== 'modified' && <StatusBadge status={file.status} />}
        {file.isBinary && <Badge className="bg-bg-tertiary text-text-muted">Binary</Badge>}
        <div className="ml-auto flex items-center gap-2.5 shrink-0 max-md:basis-full max-md:justify-end">
          {fileThreads.length + orphanedThreads.length > 0 && (
            <span className="text-[11px] text-text-muted flex items-center gap-1">
              <CommentIcon className="w-3 h-3" />
              {fileThreads.length + orphanedThreads.length}
              {orphanedThreads.length > 0 && (
                <ThreadBadge variant="outdated" size="sm">
                  {orphanedThreads.length} outdated
                </ThreadBadge>
              )}
            </span>
          )}
          <div className="flex items-center gap-1.5">
            <DiffStats additions={file.additions} deletions={file.deletions} />
            <div className="flex gap-px">
              {Array.from({ length: addBlocks }).map((_, i) => (
                <span key={`a${i}`} className="w-1.5 h-1.5 rounded-sm bg-added" />
              ))}
              {Array.from({ length: delBlocks }).map((_, i) => (
                <span key={`d${i}`} className="w-1.5 h-1.5 rounded-sm bg-deleted" />
              ))}
              {Array.from({ length: neutralBlocks }).map((_, i) => (
                <span key={`n${i}`} className="w-1.5 h-1.5 rounded-sm bg-border" />
              ))}
            </div>
          </div>
          <label className="flex items-center gap-1.5 text-[11px] text-text-muted cursor-pointer select-none hover:text-text transition-colors">
            <input
              type="checkbox"
              checked={reviewed}
              onChange={() => onReviewedChange(filePath, !reviewed)}
              className="accent-added cursor-pointer w-3 h-3"
            />
            Viewed
          </label>
        </div>
      </div>
      {!collapsed && (
        <div>
          {/* oxlint-disable no-nested-ternary -- one branch per kind of file body */}
          {file.isBinary ? (
            <div className="p-4 text-center text-text-muted italic">Binary file not shown</div>
          ) : file.hunks.length === 0 ? (
            <div className="p-4 text-center text-text-muted italic">
              {file.oldMode && file.newMode
                ? `File mode changed from ${file.oldMode} to ${file.newMode}`
                : 'No content changes'}
            </div>
          ) : isLargeDiff && !largeDiffExpanded && allFileThreads.length === 0 ? (
            <div className="flex items-center justify-center gap-3 py-6 px-4 text-sm text-text-muted">
              <span>Large diff not rendered — {totalLines} lines</span>
              <button
                className="text-accent hover:underline cursor-pointer font-medium"
                onClick={() => setLargeDiffExpanded(true)}
              >
                Load diff
              </button>
            </div>
          ) : (
            <>
              <OrphanedThreads threads={orphanedThreads} commentActions={commentActions} />
              <div className="code-scroll">
                <table className="w-full border-collapse table-fixed code-table">
                  {viewMode === 'split' ? (
                    <colgroup>
                      <col className="w-12.5" />
                      <col className="w-[calc(50%-50px)]" />
                      <col className="w-12.5" />
                      <col />
                    </colgroup>
                  ) : (
                    <colgroup>
                      <col className="w-12.5" />
                      <col className="w-12.5" />
                      <col className="w-5" />
                      <col />
                    </colgroup>
                  )}
                  {file.hunks.map((hunk, i) => {
                    const mechanical = hunkAttention[i]
                    const stops = stopsInHunk(hunk)
                    const isCurrentStop = stops.some(stop => stop.stepIndex === activeStepIndex)
                    const attentionClass = attentionClassFor(
                      isCurrentStop,
                      stops.length > 0,
                      mechanical,
                    )
                    // Only the dimming explains itself on hover. A walkthrough highlight used to as
                    // well, which put a tooltip over the code being read; the lamp's note does it now.
                    const attentionTitle =
                      stops.length === 0 && mechanical
                        ? `Dimmed: ${MECHANICAL_LABELS[mechanical]}`
                        : undefined
                    const betweenGap = i > 0 ? gapMap.get(`between-${i - 1}`) : undefined
                    const betweenExpansion = betweenGap ? expansions.get(betweenGap.id) : undefined
                    const topExpansion = i === 0 ? expansions.get('top') : undefined

                    return (
                      <HunkWithGap
                        key={i}
                        hunk={hunk}
                        attentionClass={attentionClass}
                        attentionTitle={attentionTitle}
                        tourMarks={tourMarks}
                        activeStepIndex={activeStepIndex}
                        onTourMarkClick={onTourMarkClick}
                        viewMode={viewMode}
                        syntaxMap={syntaxMap}
                        expandControls={getExpandControlsForHunk(i)}
                        topExpansionLines={
                          i === 0
                            ? [
                                ...(topExpansion?.linesFromTop ?? []),
                                ...(topExpansion?.linesFromBottom ?? []),
                              ]
                            : undefined
                        }
                        gapExpansion={betweenExpansion}
                        gapId={betweenGap?.id}
                        highlightLine={highlightLine}
                        threads={fileThreads}
                        pendingSelection={filePendingSelection}
                        currentAuthor={DEFAULT_AUTHOR}
                        isLineSelected={isLineSelected}
                        onLineMouseDown={handleLineMouseDown}
                        onLineMouseEnter={handleLineMouseEnter}
                        onCommentClick={handleCommentClick}
                        onAddThread={addThread}
                        onReply={addReply}
                        onResolve={resolveThread}
                        onUnresolve={unresolveThread}
                        onEditComment={editComment}
                        onDeleteComment={deleteComment}
                        onDeleteThread={deleteThread}
                        onCancelPending={handleCancelPending}
                        filePath={filePath}
                        getOriginalCode={getOriginalCode}
                      />
                    )
                  })}
                  {bottomGap &&
                    (() => {
                      const bottomExpansion = expansions.get('bottom')
                      const bottomLines = [
                        ...(bottomExpansion?.linesFromTop ?? []),
                        ...(bottomExpansion?.linesFromBottom ?? []),
                      ]
                      const bottomSyntaxMap = buildExpansionSyntaxMap(bottomLines, highlightLine)
                      const bottomCommentProps = {
                        isLineSelected,
                        onLineMouseDown: handleLineMouseDown,
                        onLineMouseEnter: handleLineMouseEnter,
                        onCommentClick: handleCommentClick,
                        threads: fileThreads,
                        pendingSelection: filePendingSelection,
                        currentAuthor: DEFAULT_AUTHOR,
                        onAddThread: addThread,
                        onReply: addReply,
                        onResolve: resolveThread,
                        onUnresolve: unresolveThread,
                        onEditComment: editComment,
                        onDeleteComment: deleteComment,
                        onDeleteThread: deleteThread,
                        onCancelPending: handleCancelPending,
                        filePath,
                        getOriginalCode,
                      }
                      return (
                        <tbody>
                          {bottomExpansion?.linesFromTop &&
                            bottomExpansion.linesFromTop.length > 0 &&
                            renderExpansionRows(
                              bottomExpansion.linesFromTop,
                              viewMode,
                              'bottom-top',
                              bottomSyntaxMap,
                              bottomCommentProps,
                            )}
                          <ExpandRow
                            position="bottom"
                            remainingLines={bottomRemaining}
                            loading={loadingGap?.id === 'bottom'}
                            onExpand={dir => handleExpand(bottomGap, dir)}
                          />
                          {bottomExpansion?.linesFromBottom &&
                            bottomExpansion.linesFromBottom.length > 0 &&
                            renderExpansionRows(
                              bottomExpansion.linesFromBottom,
                              viewMode,
                              'bottom-bot',
                              bottomSyntaxMap,
                              bottomCommentProps,
                            )}
                        </tbody>
                      )
                    })()}
                </table>
              </div>
            </>
          )}
          {/* oxlint-enable no-nested-ternary */}
        </div>
      )}
    </div>
  )
}

function attentionClassFor(
  isCurrentStop: boolean,
  hasStops: boolean,
  mechanical: MechanicalReason | null,
): string {
  if (isCurrentStop) {
    return 'bg-accent/15'
  }
  if (hasStops) {
    return 'bg-accent/5'
  }
  if (mechanical) {
    return 'opacity-85 hover:opacity-100 transition-opacity'
  }
  return ''
}
