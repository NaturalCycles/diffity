import type { ReviewEvent } from '../../lib/api.js'
import { cn } from '../../lib/cn.js'
import { READ_ONLY_TITLE, useReadOnly } from '../../lib/read-only.js'
import { REVIEW_EVENT_LABELS } from '../../lib/review-submission.js'

interface ReviewEventButtonsProps {
  value: ReviewEvent
  onChange: (event: ReviewEvent) => void
  /** The reader wrote the pull request, so GitHub accepts only a plain comment from them. */
  ownPullRequest: boolean
  /** Sizes the buttons to where they are shown. */
  buttonClassName?: string
  className?: string
}

/** The review type, one pressed button of three. */
export function ReviewEventButtons(props: ReviewEventButtonsProps) {
  const { value, onChange, ownPullRequest, buttonClassName, className } = props
  const readOnly = useReadOnly()
  return (
    <div
      role="group"
      aria-label="Review type"
      className={cn('flex flex-wrap items-center gap-1', className)}
    >
      {(Object.keys(REVIEW_EVENT_LABELS) as ReviewEvent[]).map(event => {
        const blocked = event !== 'COMMENT' && ownPullRequest
        const blockedTitle = blocked
          ? 'GitHub does not allow this on your own pull request'
          : undefined
        return (
          <button
            key={event}
            type="button"
            className={cn(
              'rounded-md border cursor-pointer disabled:cursor-not-allowed disabled:opacity-40',
              value === event
                ? 'border-accent bg-accent/10 text-accent'
                : 'border-border bg-bg hover:bg-hover text-text-secondary',
              buttonClassName ?? 'px-2 py-1 text-[11px]',
            )}
            onClick={() => onChange(event)}
            disabled={blocked || readOnly}
            title={readOnly ? READ_ONLY_TITLE : blockedTitle}
            aria-pressed={value === event}
          >
            {REVIEW_EVENT_LABELS[event]}
          </button>
        )
      })}
    </div>
  )
}
