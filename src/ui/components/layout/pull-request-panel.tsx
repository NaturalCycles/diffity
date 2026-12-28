import { useMemo, useState } from 'react'
import type { GitHubDetails } from '../../lib/api.js'
import { hasVisibleText } from '../../lib/markdown-html.js'
import { readPanelOpen, writePanelOpen } from '../../lib/panel-state.js'
import { ChevronDownIcon } from '../icons/chevron-down-icon.js'
import { ChevronUpIcon } from '../icons/chevron-up-icon.js'
import { MarkdownContent } from './markdown-content.js'
import { ReviewerLine } from './reviewer-line.js'

interface PullRequestPanelProps {
  details: GitHubDetails | null
  /** Known before the details arrive, so the panel can hold its place rather than pop in. */
  hasPullRequest?: boolean
  /** Scopes the remembered open state, so one repository does not speak for another. */
  repoRoot?: string | null
}

/**
 * What the author says the change is for, and what other reviewers have already said. Reading a
 * diff without either means re-deriving the intent from the code, and repeating a point someone
 * else has already made.
 */
export function PullRequestPanel(props: PullRequestPanelProps) {
  const { details, hasPullRequest, repoRoot } = props
  const scope = repoRoot ?? ''
  const [open, setOpen] = useState(() =>
    typeof window === 'undefined'
      ? true
      : readPanelOpen(globalThis.localStorage, 'pull-request', scope),
  )

  const prBody = details?.prBody ?? ''
  const described = useMemo(() => hasVisibleText(prBody), [prBody])

  function toggle() {
    const next = !open
    setOpen(next)
    if (typeof window !== 'undefined') {
      writePanelOpen(globalThis.localStorage, 'pull-request', scope, next)
    }
  }

  // Rendered as soon as we know there is a pull request, not when its body arrives. Appearing a
  // few seconds late shifted everything below it down, which reads as the page jumping.
  if (!details) {
    return hasPullRequest ? <div className="border-b border-border bg-bg-secondary h-9" /> : null
  }

  // A review with neither a text nor a verdict is only the wrapper of comments on the lines.
  const reviews = details.reviews.filter(
    review => review.body.trim() !== '' || review.state !== 'COMMENTED',
  )

  return (
    <div className="border-b border-border bg-bg-secondary">
      <button
        className="w-full flex items-center gap-2 px-4 py-2 text-xs text-text-secondary hover:text-text cursor-pointer"
        onClick={toggle}
        aria-expanded={open}
      >
        {open ? (
          <ChevronUpIcon className="w-3.5 h-3.5" />
        ) : (
          <ChevronDownIcon className="w-3.5 h-3.5" />
        )}
        <span className="font-medium uppercase tracking-wider">Pull request</span>
        {reviews.length > 0 && (
          <span className="text-text-muted">
            {reviews.length} existing review{reviews.length === 1 ? '' : 's'}
          </span>
        )}
      </button>

      {open && (
        <div className="px-4 pb-3 space-y-3">
          <div className="text-xs text-text-secondary max-h-64 overflow-y-auto">
            {described ? (
              <MarkdownContent content={prBody} />
            ) : (
              <span className="italic text-text-muted">No description on the pull request.</span>
            )}
          </div>

          {reviews.map((review, index) => (
            <div key={`${review.author}-${index}`} className="border-t border-border pt-2">
              <ReviewerLine review={review} className="flex text-[11px] mb-1" />
              {review.body.trim() && (
                <div className="text-xs text-text-secondary max-h-48 overflow-y-auto">
                  <MarkdownContent content={review.body} />
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
