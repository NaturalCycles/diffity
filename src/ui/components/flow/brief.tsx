import { useContext } from 'react'
import { toast } from 'sonner'
import type { GitHubDetails, PostedReview } from '../../../shared/api/index.js'
import type { DiffFile } from '../../../shared/parser/index.js'
import { AgentListeningContext, AgentReachableContext } from '../../lib/agent-listening.js'
import type { AgentSummary } from '../../lib/agent-summary.js'
import { appBase } from '../../lib/base.js'
import { cn } from '../../lib/cn.js'
import { coverageSentence } from '../../lib/coverage.js'
import type { Coverage } from '../../lib/coverage.js'
import { openExample } from '../../lib/example.js'
import type { GroupSummary } from '../../lib/file-groups.js'
import type { FlowItemKind, PartProgress, ReviewProgress } from '../../lib/flow-items.js'
import type { PrPeople } from '../../lib/pr-people.js'
import { CheckIcon } from '../icons/check-icon.js'
import { AskInChatHint } from '../layout/review-banner.js'
import { ExampleBadge } from '../ui/example-badge.js'
import { AgentSummaries } from './agent-summary.js'
import { BriefGroup } from './brief-group.js'
import { FlowButton } from './flow-button.js'
import { PullRequestBlock } from './pull-request-block.js'
import { SeverityChip } from './severity-chip.js'

interface BriefProps {
  title: string
  /** Null for a session without a pull request. */
  pullRequest: { details: GitHubDetails | null; loading: boolean } | null
  files: number
  linesChanged: number
  severityCounts: { severity: string | null; count: number }[]
  severities: string[]
  /** The agent's findings to decide on. */
  findings: number
  /** The findings the agent wrote on this session that left the queue: already on the pull request, or dismissed. */
  findingsGone: { onPr: number; dismissed: number }
  /** The reader's own comments not on the pull request yet, counted apart from the findings. */
  ownComments: number
  /** How much of each part is decided; the findings that left the queue count there too. */
  progress: ReviewProgress
  /** Threads already on the pull request, read on their own screen. */
  onPr: number
  /** How many of them the pull request's author wrote. */
  onPrByAuthor: number
  people: PrPeople
  /** What the agent wrote about the change as a whole. */
  agentSummaries: AgentSummary[]
  /** How many answers of the agent the reader has not seen. */
  unreadAnswers: number
  /** Opens the first of them where it can be read. */
  onOpenAnswer: () => void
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
  /** Which files the steps show; null until there is a finished review. */
  coverage: Coverage | null
  /** The files the reader marked Viewed. */
  viewedFiles: ReadonlySet<string>
  /** Opens the diff with its file list limited to the files the steps do not show. */
  onOpenNotShown: () => void
  filesByPath: Map<string, DiffFile>
  theme: 'light' | 'dark'
  /** Opens the part's first item still to decide, or its first item when none is. */
  onStart: (kind: FlowItemKind) => void
  onGoToPost: () => void
  onOpenFile: (path: string) => void
  onReviewFinding: (key: string) => void
  onOpenOnPr: () => void
}

export function Brief(props: BriefProps) {
  const {
    title,
    pullRequest,
    files,
    linesChanged,
    severityCounts,
    severities,
    findings,
    findingsGone,
    ownComments,
    progress,
    onPr,
    onPrByAuthor,
    people,
    agentSummaries,
    unreadAnswers,
    onOpenAnswer,
    carriedFrom,
    unreviewed,
    prUrl,
    posted,
    sectionOrder,
    groups,
    coverage,
    viewedFiles,
    onOpenNotShown,
    filesByPath,
    theme,
    onRequestReview,
    onOpenDiff,
    onStart,
    onGoToPost,
    onOpenFile,
    onReviewFinding,
    onOpenOnPr,
  } = props
  const decisions = progress.decision.total
  const interfaces = progress.interface.total
  // Without an agent's review the counts would read as its result, unless the reader has items of their own.
  const showCounts = !unreviewed || findings + ownComments + decisions + interfaces > 0
  // The one card that says where to go on; the others name their part.
  const main = sectionOrder.find(kind => progress[kind].decided < progress[kind].total)
  const begun = sectionOrder.some(kind => progress[kind].decided > 0)
  const mainLabel = begun ? 'Continue →' : 'Start here →'
  const allDecided = begun && main === undefined && !unreviewed && !posted

  const notShown = new Set(coverage?.notShown.map(file => file.path))

  const allFindings = findings + findingsGone.onPr + findingsGone.dismissed
  const gone = [
    findingsGone.onPr > 0 && `${findingsGone.onPr.toLocaleString('en-US')} on the PR`,
    findingsGone.dismissed > 0 && `${findingsGone.dismissed.toLocaleString('en-US')} dismissed`,
  ]
    .filter(Boolean)
    .join(', ')

  const answersLink = unreadAnswers > 0 && (
    <button
      type="button"
      className="text-left text-sm font-semibold text-accent hover:text-accent-hover cursor-pointer"
      onClick={onOpenAnswer}
    >
      {plural(unreadAnswers, 'answer')} from the agent →
    </button>
  )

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
        {pullRequest && <PullRequestBlock {...pullRequest} />}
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

      {!showCounts && answersLink && <div>{answersLink}</div>}
      {!showCounts && <AgentSummaries summaries={agentSummaries} />}
      {!showCounts && onPr > 0 && (
        <OnPrLink count={onPr} byAuthor={onPrByAuthor} onOpen={onOpenOnPr} />
      )}
      {showCounts && (
        <section className="flex flex-col gap-3">
          {/* As high as the button, which may show only once the server has answered. */}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 min-h-11 -mt-3">
            {allDecided ? (
              <>
                <h2 className="text-sm font-semibold text-text">You have decided everything.</h2>
                <FlowButton variant="primary" onClick={onGoToPost}>
                  Go to Post →
                </FlowButton>
              </>
            ) : (
              <h2 className="text-sm font-semibold text-text-secondary">Look at these first</h2>
            )}
            {answersLink}
          </div>
          <AgentSummaries summaries={agentSummaries} />
          <div className="flex flex-wrap gap-3">
            {sectionOrder.map((kind, index) => {
              if (kind === 'finding') {
                return (
                  <EntryCard
                    key={kind}
                    step={index + 1}
                    title={
                      ownComments > 0
                        ? `${plural(allFindings, 'finding')} · ${ownComments.toLocaleString('en-US')} of your comments`
                        : plural(allFindings, 'finding')
                    }
                    text="Each with the code it is about. Keep it for the PR or dismiss it."
                    progress={progress.finding}
                    onStart={findings + ownComments > 0 ? () => onStart('finding') : undefined}
                    startLabel={kind === main ? mainLabel : 'Go to findings →'}
                    main={kind === main}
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
                    {gone && <span className="text-sm">{gone}</span>}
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
                    progress={progress.decision}
                    onStart={decisions > 0 ? () => onStart('decision') : undefined}
                    startLabel={kind === main ? mainLabel : 'Go to decisions →'}
                    main={kind === main}
                  />
                )
              }
              return (
                <EntryCard
                  key={kind}
                  step={index + 1}
                  title={plural(interfaces, 'interface change')}
                  text="Exported signatures, API routes and shared types, shown before and after."
                  progress={progress.interface}
                  onStart={interfaces > 0 ? () => onStart('interface') : undefined}
                  startLabel={kind === main ? mainLabel : 'Go to interface changes →'}
                  main={kind === main}
                />
              )
            })}
          </div>
          {onPr > 0 && <OnPrLink count={onPr} byAuthor={onPrByAuthor} onOpen={onOpenOnPr} />}
        </section>
      )}

      <section className="flex flex-col gap-3">
        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-2">
          <h2 className="grow text-sm font-semibold text-text-secondary">
            Everything in the change, by purpose
          </h2>
          {coverage && <CoverageLine coverage={coverage} onOpenNotShown={onOpenNotShown} />}
        </div>
        <ul
          className="border border-border rounded-lg bg-bg-secondary overflow-hidden divide-y divide-border"
          aria-label="Groups"
        >
          {groups.map(group => (
            <BriefGroup
              key={group.title}
              group={group}
              notShown={notShown}
              viewedFiles={viewedFiles}
              filesByPath={filesByPath}
              theme={theme}
              rankOf={rankOf}
              unreviewed={unreviewed}
              people={people}
              onOpenFile={onOpenFile}
              onReviewFinding={onReviewFinding}
            />
          ))}
        </ul>
      </section>
    </div>
  )
}

/** How many of the change's files the steps show, and the way to the others. */
function CoverageLine(props: { coverage: Coverage; onOpenNotShown: () => void }) {
  const { coverage, onOpenNotShown } = props
  const others = coverage.notShown.length
  return (
    <p className="text-xs text-text-secondary" data-testid="coverage">
      {coverageSentence(coverage)}
      {others > 0 && (
        <>
          {' '}
          <button
            type="button"
            className="font-semibold text-accent hover:text-accent-hover cursor-pointer whitespace-nowrap"
            onClick={onOpenNotShown}
          >
            See the other {others.toLocaleString('en-US')} →
          </button>
        </>
      )}
    </p>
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
  progress: PartProgress
  /** Absent when there is nothing to start: the card then does nothing, and is muted when its part is empty. */
  onStart?: () => void
  /** What the card's link says. */
  startLabel: string
  /** The card to go on with, which stands out among the others. */
  main: boolean
  children?: React.ReactNode
}

function EntryCard(props: EntryCardProps) {
  const { step, title, text, progress, onStart, startLabel, main, children } = props
  const content = (
    <>
      <span className="flex items-center justify-between gap-2 text-xs text-text-secondary">
        <span>Step {step}</span>
        <ProgressNote progress={progress} />
      </span>
      <span className="text-xl font-bold">{title}</span>
      {children}
      <span className="text-sm text-text-secondary">{text}</span>
    </>
  )
  const cardClass = 'flex flex-col gap-2 p-5 min-h-11 grow basis-60 rounded-lg border text-left'
  if (!onStart) {
    return (
      <div
        className={cn(
          cardClass,
          'border-border bg-bg',
          progress.total === 0 ? 'text-text-muted opacity-60' : 'text-text',
        )}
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
        'text-text cursor-pointer',
        main
          ? 'border-accent bg-accent/5 hover:bg-accent/10'
          : 'border-border bg-bg-secondary hover:bg-hover',
      )}
      onClick={onStart}
    >
      {content}
      <span className="mt-1 font-semibold text-accent">{startLabel}</span>
    </button>
  )
}

/** Nothing while none of the part is decided. It shares a line with the step number, so it moves nothing when it comes. */
function ProgressNote(props: { progress: PartProgress }) {
  const { total, decided } = props.progress
  if (decided === 0) {
    return null
  }
  if (decided < total) {
    return (
      <span className="font-semibold text-text">
        {decided.toLocaleString('en-US')} of {total.toLocaleString('en-US')} decided
      </span>
    )
  }
  return (
    <span className="inline-flex items-center gap-1 font-semibold text-added">
      <CheckIcon className="w-3.5 h-3.5" aria-hidden="true" />
      All decided
    </span>
  )
}

/** The one quiet line that leads to the threads already on the pull request, with how many of them its author wrote. */
export function OnPrLink(props: { count: number; byAuthor: number; onOpen: () => void }) {
  const { count, byAuthor, onOpen } = props
  return (
    <button
      type="button"
      className="self-start text-left text-sm text-accent hover:text-accent-hover cursor-pointer"
      onClick={onOpen}
    >
      {plural(count, 'comment')} already on the pull request
      {byAuthor > 0 && `, ${byAuthor.toLocaleString('en-US')} by the author`}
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
