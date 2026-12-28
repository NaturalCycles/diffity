import type { ReviewUpdate, TourStep } from '../../../shared/api/index.js'
import { cn } from '../../lib/cn.js'
import type { Finding } from '../../lib/findings.js'
import { isUnchanged } from '../../lib/flow-changes.js'
import type { FlowChanges } from '../../lib/flow-changes.js'
import { findingKey } from '../../lib/flow-items.js'
import { ChangeBadge } from './change-badge.js'
import { FlowButton } from './flow-button.js'
import { SeverityChip } from './severity-chip.js'

interface ChangesScreenProps {
  update: ReviewUpdate
  headSha: string
  changes: FlowChanges
  /** Goes to a finding or a step of the flow by its item key. */
  onOpenItem: (key: string) => void
  /** Opens a reading stop, which is not a flow item, in the diff. */
  onOpenStop: (step: TourStep) => void
  /** Opens the comments on the pull request; absent when the reader has read them all or there are none. */
  onOpenUnreadOnPr?: () => void
  onContinue: () => void
}

const linkClass = 'text-left text-accent hover:text-accent-hover cursor-pointer break-words'
const headingClass = 'text-sm font-semibold text-text-secondary'

/** What the agent's update of the review did since the head the reader saw it at. Read first. */
export function ChangesScreen(props: ChangesScreenProps) {
  const { update, headSha, changes, onOpenItem, onOpenStop, onOpenUnreadOnPr, onContinue } = props
  const { fixed, changed, added, steps, stepsRemoved, kept, notRechecked } = changes

  return (
    <div className="flex flex-col gap-8" data-testid="changes-screen">
      <section className="flex flex-col gap-3">
        <div className="text-xs font-semibold uppercase tracking-wider text-text-secondary">
          What changed
        </div>
        <h1 className="text-3xl font-bold leading-tight text-text">
          Review updated for <code className="font-mono">{headSha.slice(0, 7)}</code>
        </h1>
        <p className="text-text-secondary">
          from <code className="font-mono">{update.previousHead.slice(0, 7)}</code>
        </p>
        {update.rewritten && (
          <p className="text-sm text-text-secondary">
            History was rewritten: the earlier head is not an ancestor of the new one. The commits
            below include the rewritten ones and any that a rebase brought in from the base branch.
          </p>
        )}
        {update.commits.length > 0 && (
          <ul className="flex flex-col gap-1 text-sm" aria-label="New commits">
            {update.commits.map(commit => (
              <li key={commit.sha} className="flex gap-3 min-w-0">
                <code className="font-mono text-text-secondary shrink-0">
                  {commit.sha.slice(0, 7)}
                </code>
                <span className="text-text break-words min-w-0">{commit.subject}</span>
              </li>
            ))}
            {update.moreCommits > 0 && (
              <li className="text-text-secondary">
                and {plural(update.moreCommits, 'more commit')}
              </li>
            )}
          </ul>
        )}
      </section>

      {isUnchanged(changes) && (
        <p className="text-text">The new commits did not change any finding or walkthrough step.</p>
      )}

      {fixed.length > 0 && (
        <section className="flex flex-col gap-3" aria-label="Fixed">
          <h2 className={headingClass}>Fixed</h2>
          <ul className="flex flex-col gap-3">
            {fixed.map(finding => (
              <li key={finding.thread.id} className="flex flex-col gap-1">
                <span className="flex flex-wrap items-center gap-2">
                  <SeverityChip severity={finding.severity} rank={finding.rank} />
                  <s className="text-text-secondary break-words">
                    {finding.title || finding.thread.filePath}
                  </s>
                </span>
                <span className="font-mono text-xs text-text-secondary break-all">
                  {placeOf(finding)}
                </span>
                {finding.thread.recheck?.note && (
                  <span className="text-sm text-text">{finding.thread.recheck.note}</span>
                )}
                {finding.origin !== 'local' && (
                  <span className="text-xs text-text-secondary">
                    This finding is on GitHub; resolve it there too.
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {changed.length > 0 && (
        <section className="flex flex-col gap-3" aria-label="Changed">
          <h2 className={headingClass}>Changed</h2>
          <ul className="flex flex-col gap-3">
            {changed.map(finding => (
              <li key={finding.thread.id} className="flex flex-col gap-1">
                <span className="flex flex-wrap items-center gap-2">
                  <SeverityChip severity={finding.severity} rank={finding.rank} />
                  <button
                    type="button"
                    className={linkClass}
                    onClick={() => onOpenItem(findingKey(finding))}
                  >
                    {finding.title || finding.thread.filePath}
                  </button>
                </span>
                <span className="font-mono text-xs text-text-secondary break-all">
                  {placeOf(finding)}
                </span>
                <EarlierWording body={finding.thread.recheck?.previousBody ?? null} />
              </li>
            ))}
          </ul>
        </section>
      )}

      {(added.length > 0 || steps.length > 0) && (
        <section className="flex flex-col gap-3" aria-label="New">
          <h2 className={headingClass}>New</h2>
          <ul className="flex flex-col gap-2">
            {added.map(finding => (
              <li key={finding.thread.id} className="flex flex-wrap items-center gap-2">
                <SeverityChip severity={finding.severity} rank={finding.rank} />
                <button
                  type="button"
                  className={linkClass}
                  onClick={() => onOpenItem(findingKey(finding))}
                >
                  {finding.title || finding.thread.filePath}
                </button>
              </li>
            ))}
            {steps.map(step => (
              <li key={step.id} className="flex flex-wrap items-center gap-2">
                {step.change && <ChangeBadge change={step.change} />}
                <span className="text-xs text-text-secondary">{STEP_KINDS[step.kind]}</span>
                <button
                  type="button"
                  className={linkClass}
                  onClick={() =>
                    step.kind === 'stop' ? onOpenStop(step) : onOpenItem(`step:${step.id}`)
                  }
                >
                  {step.annotation || step.filePath}
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {(kept > 0 || notRechecked > 0 || stepsRemoved > 0) && (
        <section className="flex flex-col gap-1 text-sm text-text-secondary">
          {stepsRemoved > 0 && <p>{plural(stepsRemoved, 'walkthrough step')} removed</p>}
          {kept > 0 && <p>Still valid: {kept}</p>}
          {notRechecked > 0 && <p>Not rechecked: {notRechecked}</p>}
        </section>
      )}

      {/* On the button's line, so nothing moves when the comments arrive from GitHub after the page. */}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
        <FlowButton variant="primary" onClick={onContinue}>
          Go to the brief
        </FlowButton>
        {onOpenUnreadOnPr && (
          <button type="button" className={cn(linkClass, 'text-sm')} onClick={onOpenUnreadOnPr}>
            Comments on the pull request you have not read →
          </button>
        )}
      </div>
    </div>
  )
}

/** A changed finding's wording before the update, closed until the reader opens it. */
export function EarlierWording(props: { body: string | null }) {
  if (!props.body) {
    return null
  }
  return (
    <details className="text-sm">
      <summary className="cursor-pointer text-text-secondary hover:text-text">
        Earlier wording
      </summary>
      <p className="mt-1 whitespace-pre-wrap break-words text-text-secondary">{props.body}</p>
    </details>
  )
}

const STEP_KINDS: Record<TourStep['kind'], string> = {
  stop: 'Reading stop',
  decision: 'Decision',
  interface: 'Interface change',
}

function placeOf(finding: Finding): string {
  const { thread } = finding
  const lines =
    thread.startLine === thread.endLine
      ? `${thread.startLine}`
      : `${thread.startLine}-${thread.endLine}`
  return `${thread.filePath}:${lines}`
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`
}
