import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import type { DiffResponse, RepoInfoResponse } from '../../../shared/api/index.js'
import type { CommentActions } from '../../hooks/use-comment-actions.js'
import { useDecisions } from '../../hooks/use-decisions.js'
import type { FlowReview } from '../../hooks/use-flow-review.js'
import { useFlow } from '../../hooks/use-flow.js'
import type { DiffTarget, FlowScreen } from '../../hooks/use-flow.js'
import { useFlowKeyboard } from '../../hooks/use-keyboard.js'
import type { ReviewQueue } from '../../hooks/use-review-queue.js'
import { agentSummaries } from '../../lib/agent-summary.js'
import type { GitHubDetails, Tour } from '../../lib/api.js'
import { cn } from '../../lib/cn.js'
import { extractLinesFromDiff, getFilePath } from '../../lib/diff-utils.js'
import { EXAMPLE_ASK_TITLE, useExample } from '../../lib/example.js'
import { summariseGroups } from '../../lib/file-groups.js'
import { buildFindings, countBySeverity } from '../../lib/findings.js'
import type { Finding } from '../../lib/findings.js'
import { buildChanges } from '../../lib/flow-changes.js'
import {
  agentAnswers,
  answerTo,
  asidesAt,
  findingDecidedKey,
  findingKey,
  isOwnComment,
  positionOf,
  questionOn,
  stepThreads,
  undecidedFindingIds,
} from '../../lib/flow-items.js'
import type { AgentAnswer, FlowItem } from '../../lib/flow-items.js'
import { changesSeenKey, onPrReadKeys } from '../../lib/flow-progress.js'
import { isByAuthor, prPeople } from '../../lib/pr-people.js'
import { READ_ONLY_KEY_NOTE, useReadOnly } from '../../lib/read-only.js'
import { isUnreviewed } from '../../lib/review-status.js'
import { holdUnsavedWork } from '../../lib/sign-in.js'
import type { CommentThread } from '../comments/types.js'
import { DEFAULT_AUTHOR } from '../comments/types.js'
import { Brief } from './brief.js'
import { ChangesScreen } from './changes-screen.js'
import { FindingCard } from './finding-card.js'
import { FlowRail } from './flow-rail.js'
import { ABOVE_ITEM_ACTIONS } from './item-actions.js'
import { OnPrScreen } from './on-pr-screen.js'
import { PostScreen } from './post-screen.js'
import { StepCard } from './step-card.js'

interface FlowPageProps {
  diff: DiffResponse
  info: RepoInfoResponse
  sessionId: string
  threads: CommentThread[]
  /** The agent's answers the reader has not seen, by comment id. */
  unreadAnswers: ReadonlySet<string>
  tours: Tour[] | undefined
  /** What there is to decide, and which files the review did not show. */
  queue: ReviewQueue
  /** The files the reader marked Viewed. */
  viewedFiles: ReadonlySet<string>
  githubDetails: GitHubDetails | null
  /** The details are still being fetched; null details after that mean the request failed. */
  githubDetailsLoading: boolean
  theme: 'light' | 'dark'
  commentActions: CommentActions
  reviewInProgress: boolean
  /** The page is moving to the pull request's current head. */
  leaving: boolean
  /** What bringing in the pull request's GitHub threads did on this page load, in words. */
  pullNote: string | null
  onOpenInDiff: (target: DiffTarget) => void
  onOpenDiff: () => void
  /** Opens the diff with its file list limited to the files the steps do not show, at the first of them. */
  onOpenNotShown: () => void
  /** Asks an agent for a review; absent where the reader may not. */
  onRequestReview?: () => void
  /** The review the post screen puts together, held by the page. */
  flowReview: FlowReview
  /** Told whether the brief is the screen shown, after any fallback from an address that names no item. */
  onBriefShown?: (shown: boolean) => void
}

const KIND_LABELS: Record<FlowItem['kind'], string> = {
  finding: 'Finding',
  decision: 'Decision',
  interface: 'Interface change',
}

const SCREEN_LABELS: Record<FlowScreen['kind'], string> = {
  changes: 'What changed',
  brief: 'Brief',
  item: 'Brief',
  onPr: 'Already on the PR',
  post: 'Post',
}

/** The review as a short queue: the brief, then each item with only the code it needs, then posting. */
// oxlint-disable-next-line complexity -- the page component holds the state its parts share
export function FlowPage(props: FlowPageProps) {
  const {
    diff,
    info,
    sessionId,
    threads,
    unreadAnswers,
    tours,
    queue,
    viewedFiles,
    githubDetails,
    githubDetailsLoading,
    theme,
    commentActions,
    reviewInProgress,
    leaving,
    pullNote,
    onOpenInDiff,
    onOpenDiff,
    onOpenNotShown,
    onRequestReview,
    flowReview,
    onBriefShown,
  } = props
  const severities = info.severities
  const readOnly = useReadOnly()
  const {
    diffPaths,
    findings,
    toDecide,
    onPr,
    dismissed,
    findingsGone,
    update,
    session,
    activeTour,
    items,
    sectionOrder,
    setSectionOrder,
    fileGroups,
    progress,
    coverage,
  } = queue
  const example = useExample()
  const filesByPath = useMemo(
    () => new Map(diff.files.map(file => [getFilePath(file), file])),
    [diff],
  )
  const agentFindings = useMemo(
    () => toDecide.filter(finding => !isOwnComment(finding)),
    [toDecide],
  )
  const onPrThreads = useMemo(
    () => ({ keys: onPr.map(findingKey), readKeys: onPrReadKeys(onPr, readOnly) }),
    [onPr, readOnly],
  )
  const changes = useMemo(
    () =>
      update
        ? buildChanges(
            findings,
            buildFindings(threads, severities, diffPaths, 'resolved'),
            activeTour,
            session,
            update.stepsRemoved,
          )
        : null,
    [update, findings, threads, severities, diffPaths, activeTour, session],
  )
  const changesScreen = useMemo(
    () => (update && info.headSha ? { seenKey: changesSeenKey(info.headSha) } : null),
    [update, info.headSha],
  )
  const carriedFrom = info.review?.state === 'none' ? (info.update?.previousHead ?? null) : null
  const unreviewed = isUnreviewed(info, tours, threads)
  const groups = useMemo(
    () =>
      summariseGroups(fileGroups, diff.files, toDecide, getFilePath, {
        onPr,
        dismissed: findingsGone.dismissed,
        items,
      }),
    [fileGroups, diff.files, toDecide, onPr, findingsGone, items],
  )
  const decisions = useDecisions(sessionId, info.earlierSessions, info.viewerId)
  const flow = useFlow(decisions, items, onPrThreads, changesScreen)
  const briefShown = flow.screen.kind === 'brief'
  useEffect(() => {
    onBriefShown?.(briefShown)
  }, [briefShown, onBriefShown])
  useEffect(() => () => onBriefShown?.(false), [onBriefShown])
  const { current, decided, undecide } = flow
  const people = prPeople(githubDetails, readOnly)
  const onPrByAuthor = onPr.filter(finding => isByAuthor(finding, people)).length
  const { review, showDraft, onDraftShown, posts } = flowReview
  const { resetChoice } = review
  // An agent's finding the reader has neither kept nor dismissed goes with the review only when they check it on the
  // post screen. A comment the reader wrote, such as a question to the author, goes without a decision.
  const undecided = useMemo(
    () =>
      readOnly
        ? new Set<string>()
        : undecidedFindingIds(
            toDecide.map(finding => finding.thread),
            decided,
          ),
    [readOnly, toDecide, decided],
  )
  const { setUndecided } = review
  useEffect(() => {
    setUndecided(undecided)
  }, [setUndecided, undecided])
  // A draft brought along from an older session's post screen is picked up where it was left.
  useEffect(() => {
    if (showDraft) {
      onDraftShown()
      flow.setScreen({ kind: 'post' })
    }
  }, [showDraft, onDraftShown, flow])
  /** The form open on an item: the question to the author, or, on a finding or a step, asking the agent. */
  const [formFor, setFormFor] = useState<{ key: string; form: 'question' | 'ask' } | null>(null)
  /** The reader's unsaved wording of the shown finding's comment. */
  const [draft, setDraft] = useState<{ key: string; body: string } | null>(null)
  const formOpen = !!current && formFor?.key === current.key
  const openForm = formOpen ? (formFor?.form ?? null) : null
  /** The answer the shown item was marked for, which keeps its marks while the reader reads it there. */
  const [heldAnswer, setHeldAnswer] = useState<string | null>(null)
  const scrollerRef = useRef<HTMLDivElement>(null)
  // By the item shown, not by the address, which follows a moment later when an item left the queue. The confirmation
  // of a post shows at the top, so a post counts as a new screen.
  const shownScreen =
    current?.key ?? (flow.screen.kind === 'post' ? `post:${posts}` : flow.screen.kind)
  useLayoutEffect(() => {
    if (scrollerRef.current) {
      scrollerRef.current.scrollTop = 0
    }
    // A form left open would take the focus when the reader comes back, and scroll down to it.
    setFormFor(null)
    setHeldAnswer(null)
  }, [shownScreen])
  const steps = useMemo(
    () =>
      stepThreads(
        items.flatMap(item => (item.step ? [item.step] : [])),
        tours,
      ),
    [items, tours],
  )
  const conversation = useMemo(
    () => (current?.step ? asidesAt(threads, current.step, steps) : []),
    [threads, current, steps],
  )
  const answers = useMemo(() => agentAnswers(items, threads, steps), [items, threads, steps])
  const unread = answers.filter(({ commentId }) => unreadAnswers.has(commentId))
  const answersHere = answers.filter(({ itemKey }) => itemKey !== null && itemKey === current?.key)
  const unreadHere = answersHere.find(({ commentId }) => unreadAnswers.has(commentId))?.commentId
  useEffect(() => {
    if (unreadHere !== undefined) {
      setHeldAnswer(unreadHere)
    }
  }, [unreadHere])
  const answerHere =
    unreadHere ?? answersHere.find(({ commentId }) => commentId === heldAnswer)?.commentId
  const answeredKeys = new Set(unread.flatMap(({ itemKey }) => itemKey ?? []))
  if (current && answerHere !== undefined) {
    answeredKeys.add(current.key)
  }
  // An edit is kept while the reader is on another screen, where no field shows it, so it is held as unsaved work.
  const drafting = draft !== null
  useEffect(() => (drafting ? holdUnsavedWork() : undefined), [drafting])
  const draftBody = current && draft?.key === current.key ? draft.body : null

  const openInDiff = useCallback(
    (item: FlowItem) => {
      onOpenInDiff({
        filePath: item.filePath,
        line: item.startLine,
        threadId: item.finding?.thread.id,
      })
    },
    [onOpenInDiff],
  )

  function openAnswer({ itemKey, thread }: AgentAnswer) {
    if (itemKey === null) {
      onOpenInDiff({ filePath: thread.filePath, line: thread.startLine, threadId: thread.id })
    } else {
      flow.setScreen({ kind: 'item', key: itemKey })
    }
  }

  const saving = useRef(false)
  const edit = useMemo(() => {
    const comment = current?.finding?.thread.comments.find(candidate => candidate.kind === 'review')
    const body = draftBody?.trim()
    return current && comment && body && body !== comment.body.trim()
      ? { key: current.key, commentId: comment.id, body }
      : null
  }, [current, draftBody])

  /** Settles false when the save failed, and the draft is kept for another try. */
  const saveDraft = useCallback(async (): Promise<boolean> => {
    if (!edit) {
      setDraft(null)
      return true
    }
    if (saving.current) {
      return false
    }
    saving.current = true
    try {
      await commentActions.editComment(edit.commentId, edit.body)
      setDraft(prev => (prev?.key === edit.key && prev.body.trim() === edit.body ? null : prev))
      return true
    } catch (err) {
      toast.error('Could not save the comment', {
        description: err instanceof Error ? err.message : 'Unknown error',
      })
      return false
    } finally {
      saving.current = false
    }
  }, [edit, commentActions])

  const answer = current ? answerTo(current, decided) : null
  const askedAuthor = useMemo(
    () => (current?.step ? questionOn(current.step, threads, steps) : null),
    [current, threads, steps],
  )

  /** Takes the decision on the shown item back; the reader stays on it. */
  const takeBack = useCallback(() => {
    if (!current) {
      return
    }
    if (current.finding && !current.own) {
      // A check made on the post screen would still send the finding, though it is to decide again.
      resetChoice(current.finding.thread.id)
    }
    undecide(current.decidedKey)
  }, [current, resetChoice, undecide])

  /** Keeping a finding keeps it as the reader last worded it. Agreeing to a step only marks it decided for the reader. */
  const keep = useCallback(() => {
    if (current && readOnly && current.kind === 'finding') {
      toast.info(READ_ONLY_KEY_NOTE)
      return
    }
    if (!current || formOpen) {
      return
    }
    const given = current.kind === 'finding' ? 'kept' : 'agreed'
    if (!edit) {
      setDraft(null)
      flow.decide(given)
      return
    }
    void saveDraft().then(saved => {
      if (saved) {
        flow.decide(given)
      }
    })
  }, [current, formOpen, readOnly, edit, saveDraft, flow])

  /** Opens a dismissed finding again, and it is back among the ones to decide; settles false when that failed. */
  const restore = useCallback(
    async (finding: Finding): Promise<boolean> => {
      try {
        await commentActions.unresolveThread(finding.thread.id)
      } catch (err) {
        toast.error('Could not restore the finding', {
          description: err instanceof Error ? err.message : 'Unknown error',
        })
        return false
      }
      // A check made on the post screen before the dismissal would still send the finding, though it is to decide again.
      resetChoice(finding.thread.id)
      undecide(findingDecidedKey(finding))
      return true
    },
    [commentActions, undecide, resetChoice],
  )

  // The restored finding is shown once the queue holds it again, from the render that has it: the toast's Undo keeps
  // the callbacks of an older render, whose screen is not the one the reader is on.
  const [toShow, setToShow] = useState<string | null>(null)
  const { setScreen } = flow
  useEffect(() => {
    if (toShow !== null && items.some(item => item.key === toShow)) {
      setToShow(null)
      setScreen({ kind: 'item', key: toShow })
    }
  }, [toShow, items, setScreen])

  /** Restores a dismissed finding and shows it, for the rail's dismissed entries and for Undo. */
  const reopen = useCallback(
    async (finding: Finding) => {
      if (readOnly) {
        toast.info(READ_ONLY_KEY_NOTE)
        return
      }
      if (await restore(finding)) {
        setToShow(findingKey(finding))
      }
    },
    [readOnly, restore],
  )

  /** The finding last marked not a problem here, which Undo and `z` restore. */
  const lastDismissed = useRef<Finding | null>(null)

  const undoDismissal = useCallback(() => {
    const finding = lastDismissed.current
    if (!finding || readOnly) {
      return
    }
    lastDismissed.current = null
    toast.dismiss(UNDO_TOAST)
    void reopen(finding)
  }, [readOnly, reopen])

  const notAProblem = useCallback(async () => {
    if (current?.finding && readOnly) {
      toast.info(READ_ONLY_KEY_NOTE)
      return
    }
    if (current?.finding?.origin !== 'local' || formOpen || saving.current) {
      return
    }
    // Taken before the threads are refetched, while the queue still holds the finding to count the next item from.
    const { decideLeft } = flow
    const { finding } = current
    saving.current = true
    try {
      await commentActions.dismissThread(finding.thread.id)
    } catch (err) {
      toast.error('Could not dismiss the finding', {
        description: err instanceof Error ? err.message : 'Unknown error',
      })
      return
    } finally {
      saving.current = false
    }
    setDraft(null)
    decideLeft()
    lastDismissed.current = finding
    toast(current.own ? 'Left out of the review' : 'Marked not a problem', {
      id: UNDO_TOAST,
      action: { label: 'Undo (z)', onClick: undoDismissal },
    })
  }, [current, formOpen, readOnly, commentActions, flow, undoDismissal])

  /** The new-side lines an item covers, kept with a thread made on them. */
  const anchorOf = useCallback(
    (item: FlowItem): string | undefined => {
      const file = filesByPath.get(item.filePath)
      return (
        (file ? extractLinesFromDiff(file.hunks, 'new', item.startLine, item.endLine) : '') ||
        undefined
      )
    },
    [filesByPath],
  )

  const question = useCallback(
    async (body: string) => {
      if (!current) {
        return
      }
      try {
        await commentActions.addThread(
          current.filePath,
          'new',
          current.startLine,
          current.endLine,
          body,
          DEFAULT_AUTHOR,
          anchorOf(current),
          false,
          current.step?.id,
        )
        setFormFor(null)
        flow.decide('questioned')
      } catch (err) {
        toast.error('Could not save the question', {
          description: err instanceof Error ? err.message : 'Unknown error',
        })
        throw err
      }
    },
    [current, commentActions, flow, anchorOf],
  )

  /** Hands a question about the shown step to the agent; the reader stays on the step for the answer. */
  const askAgent = useCallback(
    async (body: string) => {
      if (!current) {
        return
      }
      try {
        await commentActions.addThread(
          current.filePath,
          'new',
          current.startLine,
          current.endLine,
          body,
          DEFAULT_AUTHOR,
          anchorOf(current),
          true,
          current.step?.id,
        )
        setFormFor(null)
      } catch (err) {
        toast.error('Could not ask the agent', {
          description: err instanceof Error ? err.message : 'Unknown error',
        })
        throw err
      }
    },
    [current, commentActions, anchorOf],
  )

  useFlowKeyboard({
    onKeep: keep,
    onNotAProblem: notAProblem,
    onQuestion: () => {
      if (!current || readOnly) {
        return
      }
      if (example && current.kind === 'finding') {
        toast.info(EXAMPLE_ASK_TITLE)
        return
      }
      setFormFor({ key: current.key, form: current.kind === 'finding' ? 'ask' : 'question' })
    },
    onNext: flow.next,
    onPrevious: flow.previous,
    onUndo: undoDismissal,
  })

  const undecidedSteps = useMemo(
    () => items.filter(item => item.kind !== 'finding' && !decided.has(item.decidedKey)),
    [items, decided],
  )

  const position = current ? positionOf(items, current.key) : null
  const where =
    current && position
      ? `${current.own ? 'Your comment' : KIND_LABELS[current.kind]} ${position.index} of ${position.total}`
      : SCREEN_LABELS[flow.screen.kind]

  return (
    <div
      ref={scrollerRef}
      className={cn('flex-1 min-h-0 overflow-y-auto overflow-x-hidden', ABOVE_ITEM_ACTIONS)}
      data-testid="review-flow"
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 sm:px-6 py-2 border-b border-border text-xs text-text-secondary">
        <nav aria-label="Where you are" className="grow">
          <ol className="flex flex-wrap gap-x-1.5">
            <li>
              <a href="/" className="text-accent hover:text-accent-hover">
                Sessions
              </a>
              <span aria-hidden="true" className="ml-1.5 text-text-muted">
                /
              </span>
            </li>
            <li aria-current="page">{where}</li>
          </ol>
        </nav>
        {pullNote && <span>{pullNote}</span>}
      </div>
      <div className="flex flex-col lg:flex-row gap-8 max-w-[110rem] mx-auto px-4 sm:px-6 py-6 sm:py-8">
        <FlowRail
          items={items}
          dismissed={dismissed}
          onReopen={finding => void reopen(finding)}
          screen={flow.screen}
          currentKey={current?.key ?? null}
          decided={decided}
          answered={answeredKeys}
          onPr={{ count: onPr.length, read: flow.onPrRead }}
          changes={changesScreen !== null}
          onSelect={flow.setScreen}
          sectionOrder={sectionOrder}
          onReorder={setSectionOrder}
        />
        <main className="flex-1 min-w-0">
          {flow.screen.kind === 'changes' && update && changes && info.headSha && (
            <ChangesScreen
              update={update}
              headSha={info.headSha}
              changes={changes}
              onOpenItem={key => flow.setScreen({ kind: 'item', key })}
              onOpenStop={step => onOpenInDiff({ filePath: step.filePath, line: step.startLine })}
              onOpenUnreadOnPr={
                onPr.length > 0 && !flow.onPrRead
                  ? () => flow.setScreen({ kind: 'onPr' })
                  : undefined
              }
              onContinue={flow.next}
            />
          )}
          {flow.screen.kind === 'brief' && (
            <Brief
              title={(info.github && githubDetails?.prTitle) || info.description}
              pullRequest={
                info.github ? { details: githubDetails, loading: githubDetailsLoading } : null
              }
              files={diff.stats.filesChanged}
              linesChanged={diff.stats.totalAdditions + diff.stats.totalDeletions}
              severityCounts={countBySeverity(agentFindings, severities)}
              severities={severities}
              findings={agentFindings.length}
              findingsGone={{
                onPr: findingsGone.onPr.length,
                dismissed: findingsGone.dismissed.length,
              }}
              ownComments={toDecide.length - agentFindings.length}
              progress={progress}
              onPr={onPr.length}
              onPrByAuthor={onPrByAuthor}
              people={people}
              agentSummaries={agentSummaries(threads)}
              unreadAnswers={unread.length}
              onOpenAnswer={() => openAnswer(unread[0])}
              carriedFrom={carriedFrom}
              unreviewed={unreviewed}
              prUrl={githubDetails?.prUrl ?? null}
              posted={info.postedReview ?? null}
              onRequestReview={onRequestReview}
              onOpenDiff={onOpenDiff}
              sectionOrder={sectionOrder}
              groups={groups}
              coverage={coverage}
              viewedFiles={viewedFiles}
              onOpenNotShown={onOpenNotShown}
              filesByPath={filesByPath}
              theme={theme}
              onStart={flow.start}
              onGoToPost={() => flow.setScreen({ kind: 'post' })}
              onOpenFile={path => onOpenInDiff({ filePath: path })}
              onReviewFinding={key => flow.setScreen({ kind: 'item', key })}
              onOpenOnPr={() => flow.setScreen({ kind: 'onPr' })}
            />
          )}
          {flow.screen.kind === 'onPr' && (
            <OnPrScreen
              threads={onPr}
              people={people}
              diffPaths={diffPaths}
              filesByPath={filesByPath}
              theme={theme}
              commentActions={commentActions}
              onOpenInDiff={onOpenInDiff}
            />
          )}
          {current?.kind === 'finding' && (
            <FindingCard
              key={current.key}
              item={current}
              file={filesByPath.get(current.filePath)}
              theme={theme}
              commentActions={commentActions}
              draft={draftBody}
              onDraftChange={body => setDraft(body === null ? null : { key: current.key, body })}
              onSaveDraft={saveDraft}
              asking={formOpen}
              onAskingChange={asking =>
                setFormFor(asking ? { key: current.key, form: 'ask' } : null)
              }
              answer={answer}
              agentAnswer={answerHere ?? null}
              onUndo={takeBack}
              onKeep={keep}
              onNotAProblem={notAProblem}
              onLater={flow.next}
              onOpenInDiff={() => openInDiff(current)}
            />
          )}
          {current && current.kind !== 'finding' && (
            <StepCard
              key={current.key}
              item={current}
              file={filesByPath.get(current.filePath)}
              theme={theme}
              questioning={openForm === 'question'}
              onQuestioningChange={questioning =>
                setFormFor(questioning ? { key: current.key, form: 'question' } : null)
              }
              asking={openForm === 'ask'}
              onAskingChange={asking =>
                setFormFor(asking ? { key: current.key, form: 'ask' } : null)
              }
              onAsk={askAgent}
              conversation={conversation}
              onQuestion={question}
              answer={answer}
              agentAnswer={answerHere ?? null}
              question={askedAuthor}
              onUndo={takeBack}
              onAgree={() => flow.decide('agreed')}
              onLater={flow.next}
              onOpenInDiff={() => openInDiff(current)}
            />
          )}
          {flow.screen.kind === 'post' && (
            <PostScreen
              toPost={toDecide}
              dismissed={dismissed}
              onRestore={readOnly ? undefined : finding => void restore(finding)}
              onPr={onPr.length}
              onPrByAuthor={onPrByAuthor}
              onOpenOnPr={() => flow.setScreen({ kind: 'onPr' })}
              progress={progress}
              undecidedSteps={undecidedSteps}
              filesNotShown={coverage?.notShown ?? []}
              onOpenItem={key => flow.setScreen({ kind: 'item', key })}
              onOpenFile={path => onOpenInDiff({ filePath: path })}
              details={githubDetails}
              reviewInProgress={reviewInProgress}
              leaving={leaving}
              review={review}
              repoName={info.name}
              posted={info.postedReview ?? null}
              onBack={flow.previous}
            />
          )}
        </main>
      </div>
    </div>
  )
}

/** The one toast that offers to undo the last "Not a problem", replaced by the next one. */
const UNDO_TOAST = 'undo-dismissal'
