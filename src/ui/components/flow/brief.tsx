import { useContext } from 'react'
import { toast } from 'sonner'
import type { PostedReview } from '../../../shared/api/index.js'
import type { DiffFile } from '../../../shared/parser/index.js'
import { AgentListeningContext, AgentReachableContext } from '../../lib/agent-listening.js'
import { appBase } from '../../lib/base.js'
import { cn } from '../../lib/cn.js'
import { openExample } from '../../lib/example.js'
import type { GroupSummary } from '../../lib/file-groups.js'
import type { FlowItemKind } from '../../lib/flow-items.js'
import { CheckIcon } from '../icons/check-icon.js'
import { AskInChatHint } from '../layout/review-banner.js'
import { ExampleBadge } from '../ui/example-badge.js'
import { BriefGroup } from './brief-group.js'
import { FlowButton } from './flow-button.js'
import { SeverityChip } from './severity-chip.js'

interface BriefProps {
  title: string
  /** The first paragraph of the pull request's description; empty without one. */
  summary: string
  files: number
  linesChanged: number
  severityCounts: { severity: string | null; count: number }[]
  severities: string[]
  /** The agent's findings to decide on. */
  findings: number
  /** The reader's own comments not on the pull request yet, counted apart from the findings. */
  ownComments: number
  decisions: number
  interfaces: number
  /** Threads already on the pull request, read on their own screen. */
  onPr: number
  /** The head the findings were carried from, while the agent has not updated them for this head yet. */
  carriedFrom: string | null
  /** No agent has reviewed the change and the session holds nothing to decide, so the counts would read as a result. */
  unreviewed: boolean
  /** The pull request on GitHub; null for a session without one. */
  prUrl: string | null
  /** The last review posted from this session, or null when none was. */
  posted: PostedReview | null
  /** Absent where the reader may not ask for a review. */
  onRequestReview?: () => void
  onOpenDiff: () => void
  /** The order the reader chose for the three parts, which the entry cards follow. */
  sectionOrder: readonly FlowItemKind[]
  groups: GroupSummary[]
  filesByPath: Map<string, DiffFile>
  theme: 'light' | 'dark'
  onStart: (kind: FlowItemKind) => void
  onOpenFile: (path: string) => void
  onReviewFinding: (key: string) => void
  onOpenOnPr: () => void
}

export function Brief(props: BriefProps) {
  const {
    title,
    summary,
    files,
    linesChanged,
    severityCounts,
    severities,
    findings,
    ownComments,
    decisions,
    interfaces,
    onPr,
    carriedFrom,
    unreviewed,
    prUrl,
    posted,
    sectionOrder,
    groups,
    filesByPath,
    theme,
    onRequestReview,
    onOpenDiff,
    onStart,
    onOpenFile,
    onReviewFinding,
    onOpenOnPr,
  } = props
  // Without an agent's review the counts would read as its result, unless the reader has items of their own.
  const showCounts = !unreviewed || findings + ownComments + decisions + interfaces > 0
  const counts: Record<FlowItemKind, number> = {
    finding: findings + ownComments,
    decision: decisions,
    interface: interfaces,
  }
  // Only the first part that has something to start with says "Start here"; the others name where they go.
  const first = sectionOrder.find(kind => counts[kind] > 0)

  function rankOf(severity: string | null) {
    return severity === null ? severities.length : severities.indexOf(severity)
  }

  return (
    <div className="flex flex-col gap-8">
      <section className="flex flex-col gap-3">
        <div className="text-xs font-semibold uppercase tracking-wider text-text-secondary">
          Brief
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <h1 className="text-3xl font-bold leading-tight text-text break-words min-w-0">
            {title}
          </h1>
          <ExampleBadge />
        </div>
        {summary && <p className="max-w-[64ch] text-base text-text-secondary">{summary}</p>}
        <div className="text-sm text-text-secondary">
          {plural(files, 'file')} · {linesChanged.toLocaleString('en-US')} line
          {linesChanged === 1 ? '' : 's'} changed
        </div>
        {posted && <PostedLine posted={posted} prUrl={prUrl} />}
        {carriedFrom && (
          <p className="text-sm text-text-secondary" data-testid="carried-from">
            Findings carried from <code className="font-mono">{carriedFrom.slice(0, 7)}</code>. They
            are not checked against the new commits yet.
          </p>
        )}
        {unreviewed && (
          <>
            <p className="text-base text-text" data-testid="not-reviewed">
              No agent has reviewed this change yet.
            </p>
            <ReviewNextStep
              prUrl={prUrl}
              onRequestReview={onRequestReview}
              onOpenDiff={onOpenDiff}
            />
          </>
        )}
      </section>

      {!showCounts && onPr > 0 && <OnPrLink count={onPr} onOpen={onOpenOnPr} />}
      {showCounts && (
        <section className="flex flex-col gap-3">
          <h2 className="text-sm font-semibold text-text-secondary">Look at these first</h2>
          <div className="flex flex-wrap gap-3">
            {sectionOrder.map((kind, index) => {
              if (kind === 'finding') {
                return (
                  <EntryCard
                    key={kind}
                    step={index + 1}
                    title={
                      ownComments > 0
                        ? `${plural(findings, 'finding')} · ${ownComments.toLocaleString('en-US')} of your comments`
                        : plural(findings, 'finding')
                    }
                    text="Each with the code it is about. Keep it for the PR or dismiss it."
                    onStart={counts.finding > 0 ? () => onStart('finding') : undefined}
                    startLabel={kind === first ? undefined : 'Go to findings →'}
                  >
                    {severityCounts.some(entry => entry.severity !== null) && (
                      <span className="flex flex-wrap gap-1.5">
                        {severityCounts.map(entry => (
                          <SeverityChip
                            key={entry.severity ?? ''}
                            severity={entry.severity}
                            rank={rankOf(entry.severity)}
                          >
                            {entry.count} {entry.severity}
                          </SeverityChip>
                        ))}
                      </span>
                    )}
                  </EntryCard>
                )
              }
              if (kind === 'decision') {
                return (
                  <EntryCard
                    key={kind}
                    step={index + 1}
                    title={plural(decisions, 'decision')}
                    text="Choices in the control flow that change behaviour. Agree, or question the author."
                    onStart={decisions > 0 ? () => onStart('decision') : undefined}
                    startLabel={kind === first ? undefined : 'Go to decisions →'}
                  />
                )
              }
              return (
                <EntryCard
                  key={kind}
                  step={index + 1}
                  title={plural(interfaces, 'interface change')}
                  text="Exported signatures, API routes and shared types, shown before and after."
                  onStart={interfaces > 0 ? () => onStart('interface') : undefined}
                  startLabel={kind === first ? undefined : 'Go to interface changes →'}
                />
              )
            })}
          </div>
          {onPr > 0 && <OnPrLink count={onPr} onOpen={onOpenOnPr} />}
        </section>
      )}

      <section className="flex flex-col gap-3">
        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-2">
          <h2 className="grow text-sm font-semibold text-text-secondary">
            Everything in the change, by purpose
          </h2>
          <span className="text-xs text-text-secondary">
            Open a group for its files and findings
          </span>
        </div>
        <ul
          className="border border-border rounded-lg bg-bg-secondary overflow-hidden divide-y divide-border"
          aria-label="Groups"
        >
          {groups.map(group => (
            <BriefGroup
              key={group.title}
              group={group}
              filesByPath={filesByPath}
              theme={theme}
              rankOf={rankOf}
              unreviewed={unreviewed}
              onOpenFile={onOpenFile}
              onReviewFinding={onReviewFinding}
            />
          ))}
        </ul>
      </section>
    </div>
  )
}

/**
 * What to do about a change no agent reviewed: ask the agent diffity can reach, or else how to get one,
 * and the plain diff to read meanwhile.
 */
function ReviewNextStep(props: {
  prUrl: string | null
  onRequestReview?: () => void
  onOpenDiff: () => void
}) {
  const { prUrl, onRequestReview, onOpenDiff } = props
  const listening = useContext(AgentListeningContext)
  const reachable = useContext(AgentReachableContext) || listening
  return (
    <div className="flex flex-col gap-3" data-testid="review-next-step">
      {reachable && onRequestReview ? (
        <div>
          <FlowButton variant="primary" onClick={onRequestReview}>
            Ask your agent to review
          </FlowButton>
        </div>
      ) : (
        <p className="max-w-[64ch] text-sm text-text-secondary">
          <AskInChatHint prUrl={prUrl} />
        </p>
      )}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <FlowButton variant="secondary" onClick={onOpenDiff}>
          Read the plain diff
        </FlowButton>
        {/* Only the hosted server serves a review under a base path, and only it has the example. */}
        {appBase() !== '' && <ExampleLink />}
      </div>
    </div>
  )
}

/** A button, because opening the example may have to make it first. */
function ExampleLink() {
  function open() {
    openExample().catch((err: unknown) => {
      toast.error('Could not open the example', {
        description: err instanceof Error ? err.message : 'Unknown error',
      })
    })
  }

  return (
    <button
      type="button"
      className="text-sm text-accent hover:text-accent-hover cursor-pointer"
      onClick={open}
    >
      See an example of a finished review
    </button>
  )
}

/** That the review of this session is on GitHub, with a link to it there. */
function PostedLine(props: { posted: PostedReview; prUrl: string | null }) {
  const { posted, prUrl } = props
  const link = postedLink(posted, prUrl)
  return (
    <p
      className="inline-flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-text"
      data-testid="brief-posted"
    >
      <CheckIcon className="w-4 h-4 text-accent" aria-hidden="true" />
      <span>{postedSentence(posted.event)}.</span>
      {link && (
        <a href={link.href} target="_blank" rel="noreferrer" className="text-accent underline">
          {link.label}
        </a>
      )}
    </p>
  )
}

interface EntryCardProps {
  step: number
  title: string
  text: string
  /** Absent when there is nothing to start: the card is then muted and does nothing. */
  onStart?: () => void
  /** What the card's link says; "Start here →" by default. */
  startLabel?: string
  children?: React.ReactNode
}

function EntryCard(props: EntryCardProps) {
  const { step, title, text, onStart, startLabel = 'Start here →', children } = props
  const content = (
    <>
      <span className="text-xs text-text-secondary">Step {step}</span>
      <span className="text-xl font-bold">{title}</span>
      {children}
      <span className="text-sm text-text-secondary">{text}</span>
    </>
  )
  const cardClass = 'flex flex-col gap-2 p-5 min-h-11 grow basis-60 rounded-lg border text-left'
  if (!onStart) {
    return (
      <div
        className={cn(cardClass, 'border-border bg-bg text-text-muted opacity-60')}
        aria-disabled="true"
      >
        {content}
      </div>
    )
  }
  return (
    <button
      type="button"
      className={cn(
        cardClass,
        'border-accent bg-accent/5 text-text hover:bg-accent/10 cursor-pointer',
      )}
      onClick={onStart}
    >
      {content}
      <span className="mt-1 font-semibold text-accent">{startLabel}</span>
    </button>
  )
}

/** The one quiet line that leads to the threads already on the pull request. */
export function OnPrLink(props: { count: number; onOpen: () => void }) {
  return (
    <button
      type="button"
      className="self-start text-sm text-accent hover:text-accent-hover cursor-pointer"
      onClick={props.onOpen}
    >
      {plural(props.count, 'comment')} already on the pull request
    </button>
  )
}

/**
 * What a posted review did on GitHub, as a sentence without its full stop. A pending review may
 * have been submitted on GitHub since, so its words say only what diffity did.
 */
export function postedSentence(event: PostedReview['event']): string {
  return `${postedWords(event)} on GitHub`
}

/** What a posted review did on GitHub, as the start of a sentence. */
function postedWords(event: PostedReview['event']): string {
  switch (event) {
    case 'APPROVE': {
      return 'Approved'
    }
    case 'REQUEST_CHANGES': {
      return 'Changes requested'
    }
    case 'COMMENT': {
      return 'Comments posted'
    }
    case 'PENDING': {
      return 'Comments sent to a review'
    }
  }
}

/**
 * Where to see a posted review on GitHub. A pending review shows only to its author, on the pull
 * request's files page.
 */
export function postedLink(
  posted: PostedReview,
  prUrl: string | null,
): { href: string; label: string } | null {
  if (posted.event === 'PENDING') {
    const href = posted.url ?? (prUrl ? `${prUrl}/files` : null)
    return href ? { href, label: 'Open the pull request on GitHub' } : null
  }
  const href = posted.url ?? prUrl
  if (!href) {
    return null
  }
  return {
    href,
    label: posted.url ? 'View the review on GitHub' : 'View the pull request on GitHub',
  }
}

function plural(count: number, noun: string): string {
  return `${count.toLocaleString('en-US')} ${noun}${count === 1 ? '' : 's'}`
}
