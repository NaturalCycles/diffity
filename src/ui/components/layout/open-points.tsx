import { cn } from '../../lib/cn.js'
import type { ReviewProgress } from '../../lib/flow-items.js'
import { approveSentence, decidedSentence } from '../../lib/review-notes.js'
import { InfoIcon } from '../icons/info-icon.js'

/** What the reader decided of what there is; nothing when the review has nothing to decide. */
export function DecidedLine(props: { progress: ReviewProgress; className?: string }) {
  const sentence = decidedSentence(props.progress)
  return sentence && <p className={cn('text-text-secondary', props.className)}>{sentence}</p>
}

interface ApproveNoteProps {
  progress: ReviewProgress
  /** How many files of the diff the steps do not show and the reader has not marked Viewed. */
  filesNotShown: number
  /** Approve is the type chosen for the review. */
  approving: boolean
  className?: string
}

/** What an approval leaves open. It informs only: the review can be posted all the same. */
export function ApproveNote(props: ApproveNoteProps) {
  const { progress, filesNotShown, approving, className } = props
  const sentence = approveSentence(progress, filesNotShown)
  if (sentence === null) {
    return null
  }
  const line = (
    <p className="flex items-start gap-1.5">
      <InfoIcon className="w-3.5 h-[1lh] shrink-0" aria-hidden="true" />
      {sentence}
    </p>
  )
  return (
    <div className={cn('grid text-text-secondary', className)}>
      {/* Keeps the line's place, so that choosing Approve does not move the buttons. */}
      <div className="invisible col-start-1 row-start-1" aria-hidden="true">
        {line}
      </div>
      <div className="col-start-1 row-start-1" aria-live="polite" data-testid="approve-note">
        {approving && line}
      </div>
    </div>
  )
}
