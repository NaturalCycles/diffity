import { useMemo, useState } from 'react'
import type { GitHubDetails } from '../../../shared/api/index.js'
import { hasVisibleText } from '../../lib/markdown-html.js'
import { latestVerdicts, prPeople } from '../../lib/pr-people.js'
import type { ReviewerVerdict } from '../../lib/pr-people.js'
import { MarkdownContent } from '../layout/markdown-content.js'
import { ReviewerLine } from '../layout/reviewer-line.js'
import { ClampedMarkdown } from './clamped-markdown.js'

interface PullRequestBlockProps {
  /** Null while they are fetched, and after the request for them failed. */
  details: GitHubDetails | null
  loading: boolean
}

/** What the author says about the change, what the other reviewers said, and the way to GitHub. */
export function PullRequestBlock(props: PullRequestBlockProps) {
  const { details, loading } = props
  const prBody = details?.prBody ?? ''
  const described = useMemo(() => hasVisibleText(prBody), [prBody])
  const boxClass = 'max-w-[80ch] rounded-lg border border-border bg-bg-secondary px-5 py-4 text-sm'
  if (!details) {
    return loading ? (
      // As high as a long description, one review, and the links, so what is below moves up at most.
      <section className={`${boxClass} min-h-68`} aria-label="Pull request" aria-busy="true">
        <p className="text-text-muted">Loading the pull request…</p>
      </section>
    ) : (
      <section className={boxClass} aria-label="Pull request">
        <p className="text-text-secondary">
          The description and the reviews of the pull request could not be loaded. Reload the page
          to try again.
        </p>
      </section>
    )
  }
  const { prAuthor, prUrl } = details
  return (
    <section className={`${boxClass} flex flex-col gap-4`} aria-label="Pull request">
      {described ? (
        <div className="flex flex-col gap-1.5">
          <p className="text-text-secondary">{prAuthor || 'The author'} writes:</p>
          <ClampedMarkdown
            content={prBody}
            lines={6}
            moreLabel="Show the whole description"
            className="text-text break-words"
          />
        </div>
      ) : (
        <p className="text-text-secondary">The pull request has no description.</p>
      )}
      <Reviews details={details} />
      {/* The example's pull request is on no site, so it has no address. */}
      {prUrl && (
        <p className="flex flex-wrap gap-x-5 gap-y-1">
          <GitHubLink href={`${prUrl}/checks`}>Checks on GitHub</GitHubLink>
          <GitHubLink href={prUrl}>Open on GitHub</GitHubLink>
        </p>
      )}
    </section>
  )
}

function Reviews(props: { details: GitHubDetails }) {
  const { details } = props
  if (details.reviewsUnknown) {
    return <p className="text-text-secondary">Diffity could not read the reviews from GitHub.</p>
  }
  const verdicts = latestVerdicts(details.reviews, prPeople(details))
  return (
    <div className="flex flex-col gap-1.5">
      {verdicts.length > 0 && (
        <ul className="flex flex-col gap-1.5" aria-label="Reviews">
          {verdicts.map(verdict => (
            <Verdict key={verdict.review.author} verdict={verdict} />
          ))}
        </ul>
      )}
      {verdicts.every(({ own }) => own) && (
        <p className="text-text-secondary">No other reviews yet.</p>
      )}
    </div>
  )
}

function Verdict(props: { verdict: ReviewerVerdict }) {
  const { review, own, texts } = props.verdict
  const [open, setOpen] = useState(false)
  const label = open ? 'Hide text' : 'Show text'
  return (
    <li className="flex flex-col gap-1.5 min-w-0">
      <div className="flex flex-wrap items-baseline gap-x-3">
        <ReviewerLine review={review} own={own} />
        {texts.length > 0 && (
          <button
            type="button"
            className="text-xs font-medium text-accent hover:text-accent-hover cursor-pointer"
            aria-expanded={open}
            aria-label={`${label}: ${own ? 'your review' : review.author}`}
            onClick={() => setOpen(prev => !prev)}
          >
            {label}
          </button>
        )}
      </div>
      {open && (
        <div className="flex flex-col gap-3 pl-3 border-l-2 border-border text-text break-words overflow-x-auto">
          {texts.map((text, index) => (
            <MarkdownContent key={index} content={text} />
          ))}
        </div>
      )}
    </li>
  )
}

function GitHubLink(props: { href: string; children: string }) {
  return (
    <a
      href={props.href}
      target="_blank"
      rel="noreferrer"
      className="text-accent hover:text-accent-hover"
    >
      {props.children} <span aria-hidden="true">↗</span>
    </a>
  )
}
