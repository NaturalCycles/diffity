import { cn } from '../../lib/cn.js'
import { READ_ONLY_TITLE, useReadOnly } from '../../lib/read-only.js'
import { PlusIcon } from '../icons/plus-icon.js'

interface CommentLineNumberProps {
  lineNumber: number | null
  className?: string
  isSelected?: boolean
  onMouseDown?: (shiftKey: boolean) => void
  onMouseEnter?: () => void
  onCommentClick?: () => void
  showCommentButton?: boolean
  forceShowButton?: boolean
  /** Sits at the left edge of the gutter, where the right-aligned number leaves room. */
  leadingMarker?: React.ReactNode
}

const baseClass =
  'w-12.5 min-w-12.5 px-2 text-right text-text-muted select-none cursor-pointer align-top text-xs leading-6 relative group/line'

export function CommentLineNumber(props: CommentLineNumberProps) {
  const {
    lineNumber,
    className,
    isSelected,
    onMouseDown,
    onMouseEnter,
    onCommentClick,
    showCommentButton,
    forceShowButton,
    leadingMarker,
  } = props
  // A guest selects no lines for a comment; the button stays, greyed out, to say why.
  const readOnly = useReadOnly()

  return (
    <td
      className={cn(
        baseClass,
        className,
        // Muted numbers are too faint on the selection's yellow.
        isSelected && 'bg-diff-comment-gutter text-text',
      )}
      onMouseDown={e => {
        if (onMouseDown && lineNumber !== null && !readOnly) {
          e.preventDefault()
          onMouseDown(e.shiftKey)
        }
      }}
      onMouseEnter={() => {
        if (onMouseEnter && lineNumber !== null && !readOnly) {
          onMouseEnter()
        }
      }}
    >
      {leadingMarker}
      {showCommentButton && lineNumber !== null && (
        <button
          disabled={readOnly}
          className={cn(
            'absolute right-[-2px] top-0.5 w-5 h-5 flex items-center justify-center rounded bg-button text-white cursor-pointer z-10 hover:bg-button-hover',
            forceShowButton
              ? 'opacity-100'
              : 'opacity-0 group-hover/row:opacity-100 group-hover/line:opacity-100',
            readOnly &&
              'bg-text-muted hover:bg-text-muted cursor-not-allowed group-hover/row:opacity-50 group-hover/line:opacity-50',
          )}
          onClick={e => {
            e.stopPropagation()
            e.preventDefault()
            if (onCommentClick && !readOnly) {
              onCommentClick()
            }
          }}
          title={readOnly ? READ_ONLY_TITLE : 'Add comment'}
        >
          <PlusIcon className="w-2.5 h-2.5" />
        </button>
      )}
      {lineNumber ?? ''}
    </td>
  )
}
