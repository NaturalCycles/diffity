import type { DiffLine as DiffLineType } from '../../../shared/parser/index.js'
import { cn } from '../../lib/cn.js'
import { getLineBg } from '../../lib/diff-utils.js'
import { renderContent } from '../../lib/render-content.js'
import type { SyntaxToken } from '../../lib/syntax-token.js'
import type { TourMark } from '../../lib/tour-marks.js'
import { CommentLineNumber } from '../comments/comment-line-number.js'
import type { CommentSide } from '../comments/types.js'
import { TourMarkLamp } from './tour-mark-lamp.js'

export type { SyntaxToken }

interface DiffLineProps {
  line: DiffLineType
  syntaxTokens?: SyntaxToken[]
  expanded?: boolean
  isSelected?: boolean
  onLineMouseDown?: (line: number, side: CommentSide, shiftKey?: boolean) => void
  onLineMouseEnter?: (line: number, side: CommentSide) => void
  onCommentClick?: (line: number, side: CommentSide) => void
  tourMarks?: TourMark[]
  activeStepIndex?: number
  onTourMarkClick?: (stepIndex: number) => void
}

function getPrefix(type: string): string {
  switch (type) {
    case 'add': {
      return '+'
    }
    case 'delete': {
      return '-'
    }
    default: {
      return ' '
    }
  }
}

function getPrefixColor(type: string): string {
  switch (type) {
    case 'add': {
      return 'text-added'
    }
    case 'delete': {
      return 'text-deleted'
    }
    default: {
      return 'text-text-muted'
    }
  }
}

export function DiffLine(props: DiffLineProps) {
  const {
    line,
    syntaxTokens,
    expanded,
    isSelected,
    onLineMouseDown,
    onLineMouseEnter,
    onCommentClick,
    tourMarks,
    activeStepIndex,
    onTourMarkClick,
  } = props

  const side: CommentSide = line.type === 'delete' ? 'old' : 'new'
  const gutterBg = expanded ? 'bg-diff-expanded-gutter' : ''

  return (
    <tr
      className={cn(
        'group/row font-mono text-sm leading-6 hover:brightness-[0.97]',
        expanded ? 'bg-diff-expanded-bg' : getLineBg(line.type),
      )}
      data-new-line={line.newLineNumber ?? undefined}
    >
      <CommentLineNumber
        lineNumber={line.oldLineNumber}
        className={cn('border-r border-border-muted', gutterBg)}
        leadingMarker={
          <TourMarkLamp
            marks={tourMarks}
            line={line.newLineNumber}
            activeStepIndex={activeStepIndex}
            onClick={onTourMarkClick}
            direction="right"
          />
        }
        showCommentButton={
          !!onCommentClick && line.type === 'delete' && line.oldLineNumber !== null
        }
        isSelected={isSelected && side === 'old'}
        onMouseDown={
          line.oldLineNumber === null
            ? undefined
            : (shiftKey: boolean) =>
                onLineMouseDown?.(
                  line.oldLineNumber!,
                  line.type === 'delete' ? 'old' : 'new',
                  shiftKey,
                )
        }
        onMouseEnter={
          line.oldLineNumber === null
            ? undefined
            : () => onLineMouseEnter?.(line.oldLineNumber!, line.type === 'delete' ? 'old' : 'new')
        }
        onCommentClick={
          line.oldLineNumber !== null && line.type === 'delete'
            ? () => onCommentClick?.(line.oldLineNumber!, 'old')
            : undefined
        }
      />
      <CommentLineNumber
        lineNumber={line.newLineNumber}
        className={cn('border-r border-border-muted', gutterBg)}
        showCommentButton={
          !!onCommentClick && line.type !== 'delete' && line.newLineNumber !== null
        }
        isSelected={isSelected && side === 'new'}
        onMouseDown={
          line.newLineNumber === null
            ? undefined
            : (shiftKey: boolean) =>
                onLineMouseDown?.(
                  line.newLineNumber!,
                  line.type === 'delete' ? 'old' : 'new',
                  shiftKey,
                )
        }
        onMouseEnter={
          line.newLineNumber === null
            ? undefined
            : () => onLineMouseEnter?.(line.newLineNumber!, line.type === 'delete' ? 'old' : 'new')
        }
        onCommentClick={
          line.newLineNumber !== null && line.type !== 'delete'
            ? () => onCommentClick?.(line.newLineNumber!, 'new')
            : undefined
        }
      />
      <td
        className={cn(
          'w-5 min-w-5 px-1 text-center select-none align-top',
          getPrefixColor(line.type),
          isSelected && 'bg-diff-comment-bg',
        )}
      >
        {getPrefix(line.type)}
      </td>
      <td className={cn('px-3 code-cell', isSelected && 'bg-diff-comment-bg')}>
        <span className="inline">{renderContent(line, syntaxTokens)}</span>
      </td>
    </tr>
  )
}
