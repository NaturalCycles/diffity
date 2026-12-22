import type { DiffHunk, DiffLine as DiffLineType } from '../../../shared/parser/index.js'
import type { HighlightedTokens } from '../../hooks/use-highlighter.js'
import type { ViewMode } from '../../lib/diff-utils.js'
import type { SyntaxToken } from '../../lib/syntax-token.js'
import type { TourMark } from '../../lib/tour-marks.js'
import type {
  AddThread,
  CommentThread as CommentThreadType,
  CommentAuthor,
  CommentSide,
  LineSelection,
} from '../comments/types.js'
import { HunkBlockSplit } from './hunk-block-split.js'
import { HunkBlock } from './hunk-block.js'
import type { ExpandControls } from './hunk-header.js'
import { buildExpansionSyntaxMap, renderExpansionRows } from './render-expansion-rows.js'

interface GapExpansion {
  fromTop: number
  fromBottom: number
  linesFromTop: DiffLineType[]
  linesFromBottom: DiffLineType[]
}

interface HunkWithGapProps {
  hunk: DiffHunk
  attentionClass?: string
  attentionTitle?: string
  viewMode: ViewMode
  syntaxMap?: Map<string, SyntaxToken[]>
  expandControls?: ExpandControls
  topExpansionLines?: DiffLineType[]
  gapExpansion?: GapExpansion
  gapId?: string
  highlightLine?: (code: string) => HighlightedTokens[] | null
  threads?: CommentThreadType[]
  pendingSelection?: LineSelection | null
  currentAuthor?: CommentAuthor
  isLineSelected?: (line: number, side: CommentSide) => boolean
  onLineMouseDown?: (line: number, side: CommentSide) => void
  onLineMouseEnter?: (line: number, side: CommentSide) => void
  onCommentClick?: (line: number, side: CommentSide) => void
  onAddThread?: AddThread
  onReply?: (threadId: string, body: string, author: CommentAuthor, ask?: boolean) => void
  onResolve?: (threadId: string) => void
  onUnresolve?: (threadId: string) => void
  onEditComment?: (commentId: string, body: string) => void
  onDeleteComment?: (threadId: string, commentId: string) => void
  onDeleteThread?: (threadId: string) => void
  onCancelPending?: () => void
  filePath?: string
  getOriginalCode?: (side: CommentSide, startLine: number, endLine: number) => string
  tourMarks?: TourMark[]
  activeStepIndex?: number
  onTourMarkClick?: (stepIndex: number) => void
}

export function HunkWithGap(props: HunkWithGapProps) {
  const {
    hunk,
    attentionClass,
    attentionTitle,
    viewMode,
    syntaxMap,
    expandControls,
    topExpansionLines,
    gapExpansion,
    gapId,
    highlightLine,
    threads,
    pendingSelection,
    currentAuthor,
    isLineSelected,
    onLineMouseDown,
    onLineMouseEnter,
    onCommentClick,
    onAddThread,
    onReply,
    onResolve,
    onUnresolve,
    onEditComment,
    onDeleteComment,
    onDeleteThread,
    onCancelPending,
    filePath,
    getOriginalCode,
    tourMarks,
    activeStepIndex,
    onTourMarkClick,
  } = props

  const HunkComponent = viewMode === 'split' ? HunkBlockSplit : HunkBlock

  const allExpansionLines = [
    ...(topExpansionLines || []),
    ...(gapExpansion?.linesFromTop || []),
    ...(gapExpansion?.linesFromBottom || []),
  ]
  const expansionSyntaxMap =
    allExpansionLines.length > 0
      ? buildExpansionSyntaxMap(allExpansionLines, highlightLine)
      : undefined

  const commentProps = {
    isLineSelected,
    onLineMouseDown,
    onLineMouseEnter,
    onCommentClick,
    threads,
    pendingSelection,
    currentAuthor,
    onAddThread,
    onReply,
    onResolve,
    onUnresolve,
    onEditComment,
    onDeleteComment,
    onDeleteThread,
    onCancelPending,
    filePath,
    tourMarks,
    activeStepIndex,
    onTourMarkClick,
  }

  return (
    <>
      {gapExpansion && gapExpansion.linesFromTop.length > 0 && (
        <tbody>
          {renderExpansionRows(
            gapExpansion.linesFromTop,
            viewMode,
            `${gapId}-top`,
            expansionSyntaxMap,
            commentProps,
          )}
        </tbody>
      )}
      <HunkComponent
        hunk={hunk}
        attentionClass={attentionClass}
        attentionTitle={attentionTitle}
        syntaxMap={syntaxMap}
        expandControls={expandControls}
        topExpansionLines={
          topExpansionLines && topExpansionLines.length > 0 ? topExpansionLines : undefined
        }
        bottomExpansionLines={
          gapExpansion && gapExpansion.linesFromBottom.length > 0
            ? gapExpansion.linesFromBottom
            : undefined
        }
        expansionSyntaxMap={expansionSyntaxMap}
        threads={threads}
        pendingSelection={pendingSelection}
        currentAuthor={currentAuthor}
        isLineSelected={isLineSelected}
        onLineMouseDown={onLineMouseDown}
        onLineMouseEnter={onLineMouseEnter}
        onCommentClick={onCommentClick}
        onAddThread={onAddThread}
        onReply={onReply}
        onResolve={onResolve}
        onUnresolve={onUnresolve}
        onEditComment={onEditComment}
        onDeleteComment={onDeleteComment}
        onDeleteThread={onDeleteThread}
        onCancelPending={onCancelPending}
        filePath={filePath}
        getOriginalCode={getOriginalCode}
        tourMarks={tourMarks}
        activeStepIndex={activeStepIndex}
        onTourMarkClick={onTourMarkClick}
      />
    </>
  )
}
