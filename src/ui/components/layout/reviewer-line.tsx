import dayjs from 'dayjs'
import relativeTime from 'dayjs/plugin/relativeTime'
import type { PrReview } from '../../../shared/api/index.js'
import { cn } from '../../lib/cn.js'

dayjs.extend(relativeTime)

interface ReviewerLineProps {
  review: PrReview
  /** The reader's own review, which says "You" in place of their login. */
  own?: boolean
  className?: string
}

/** One review on GitHub: who, their verdict in words, and when. */
export function ReviewerLine(props: ReviewerLineProps) {
  const { review, own, className } = props
  const { author, isBot, state, submittedAt } = review
  // The spaces between the parts are for a screen reader; the gap sets them apart on screen.
  return (
    <span className={cn('inline-flex flex-wrap items-center gap-x-2 min-w-0', className)}>
      <span className="font-medium text-text break-all">{own ? 'You' : author}</span>{' '}
      {isBot && (
        <span
          className="px-1 rounded bg-bg-tertiary text-[0.82em] text-text-muted"
          title="Posted by a bot account on GitHub."
        >
          bot
        </span>
      )}{' '}
      <span className={cn('font-medium', stateClass(state))}>{verdictWords(state)}</span>{' '}
      {submittedAt && <span className="text-text-muted">{dayjs(submittedAt).fromNow()}</span>}
    </span>
  )
}

/** What the reviewer did, to follow their name. */
function verdictWords(state: string): string {
  switch (state) {
    case 'APPROVED': {
      return 'approved'
    }
    case 'CHANGES_REQUESTED': {
      return 'requested changes'
    }
    case 'DISMISSED': {
      return 'had a review dismissed'
    }
    default: {
      return 'commented'
    }
  }
}

function stateClass(state: string): string {
  if (state === 'APPROVED') {
    return 'text-added'
  }
  if (state === 'CHANGES_REQUESTED') {
    return 'text-deleted'
  }
  return 'text-text-muted'
}
