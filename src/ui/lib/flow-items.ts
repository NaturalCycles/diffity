import type { CommentSide, CommentThread, Tour, TourStep } from '../../shared/api/index.js'
import {
  answerIn,
  isToDecide,
  originOf,
  stepDecidedKey,
  threadDecidedKey,
} from '../../shared/review-items.js'
import type { FlowItemKind } from '../../shared/review-items.js'
import { isOpenAgentFinding } from './findings.js'
import type { Finding } from './findings.js'
import { DEFAULT_SECTION_ORDER } from './flow-section-order.js'
import type { DecisionChange } from './session-decisions.js'

export type { FlowItemKind, PartProgress, ReviewProgress } from '../../shared/review-items.js'

/** How an item differs after the agent updated a review carried from an older head. */
export type FlowItemChange = 'new' | 'changed'

export interface FlowItem {
  /** Stable across refetches: the thread's or the step's id, by kind. */
  key: string
  /**
   * What the reader's decision is kept under: the key, with the head of the item's latest revision
   * appended once the agent reworded or amended it, so a revised item is to be decided again and
   * the decision on that revision holds at later heads.
   */
  decidedKey: string
  kind: FlowItemKind
  change: FlowItemChange | null
  filePath: string
  side: CommentSide
  startLine: number
  endLine: number
  title: string
  finding?: Finding
  step?: TourStep
  /** A finding the reader wrote: their own comment, shown apart from the agent's findings. */
  own: boolean
}

/** What the reader answered on an item, kept next to its decided key. */
export type ItemAnswer = 'agreed' | 'questioned' | 'kept'

/** `decided`: the reader decided on the item, and which answer they gave is not known. */
export type KnownAnswer = ItemAnswer | 'decided'

export interface FlowCounts {
  findings: number
  decisions: number
  interfaces: number
  decided: number
}

/** The session the flow is of: whether it holds a review the agent updated from an older head. */
export interface FlowSession {
  updated: boolean
}

const PLAIN_SESSION: FlowSession = { updated: false }

/**
 * The flow's queue: the walkthrough's decisions and its interface changes, and the findings to
 * decide on in their order, as three sections in `order`. Threads already on the pull request are
 * read on a screen of their own.
 */
export function buildFlowItems(
  findings: Finding[],
  tour: Tour | null,
  order: readonly FlowItemKind[] = DEFAULT_SECTION_ORDER,
  session: FlowSession = PLAIN_SESSION,
): FlowItem[] {
  const steps = tour ? [...tour.steps].sort((a, b) => a.sortOrder - b.sortOrder) : []
  const toDecide = findings.filter(isToDecide)
  const sections: Record<FlowItemKind, FlowItem[]> = {
    finding: [
      ...toDecide.filter(finding => !isOwnComment(finding)),
      ...toDecide.filter(isOwnComment),
    ].map(finding => findingItem(finding, session)),
    decision: steps
      .filter(step => step.kind === 'decision')
      .map(step => stepItem(step, 'decision')),
    interface: steps
      .filter(step => step.kind === 'interface')
      .map(step => stepItem(step, 'interface')),
  }
  return order.flatMap(kind => sections[kind])
}

/** A comment the reader wrote, not an agent: the reader's own comment rather than a finding. */
export function isOwnComment(finding: Finding): boolean {
  return isOwnThread(finding.thread)
}

/** A thread whose review comment the reader wrote. */
export function isOwnThread(thread: CommentThread): boolean {
  return thread.comments.find(comment => comment.kind === 'review')?.author.type === 'user'
}

/**
 * The agent's findings, among `threads`, that are still to post and that the reader has neither kept nor
 * dismissed: a review sends one of them only when the reader checks it. The flow's post screen and the diff's post
 * dialog both use this rule.
 */
export function undecidedFindingIds(
  threads: CommentThread[],
  decided: ReadonlySet<string>,
): Set<string> {
  return new Set(
    threads
      .filter(
        thread =>
          isOpenAgentFinding(thread) &&
          originOf(thread) === 'local' &&
          !decided.has(threadDecidedKey(thread)),
      )
      .map(thread => thread.id),
  )
}

/**
 * What the reader answered on an item, or null while it is still to decide. A dismissed finding and
 * an item decided before the answers were kept have none.
 */
export function answerTo(item: FlowItem, decided: ReadonlySet<string>): KnownAnswer | null {
  if (!decided.has(item.decidedKey)) {
    return null
  }
  return ITEM_ANSWERS.find(answer => decided.has(answerKey(item.decidedKey, answer))) ?? 'decided'
}

/**
 * The changes to the reader's decisions that leave an item with `answer` and no other, or still to
 * decide with null.
 */
export function answerChanges(decidedKey: string, answer: KnownAnswer | null): DecisionChange[] {
  return [
    [decidedKey, answer !== null],
    ...ITEM_ANSWERS.map((candidate): DecisionChange => [
      answerKey(decidedKey, candidate),
      candidate === answer,
    ]),
  ]
}

const ITEM_ANSWERS: readonly ItemAnswer[] = ['agreed', 'questioned', 'kept']

function answerKey(decidedKey: string, answer: ItemAnswer): string {
  return `${answer}:${decidedKey}`
}

/**
 * The text of the comment in which the reader questioned the author about `step`: their latest that
 * belongs to it. Null once it was deleted or left out of the review.
 */
export function questionOn(
  step: TourStep,
  threads: CommentThread[],
  steps: StepThreads,
): string | null {
  let latest: CommentThread | null = null
  for (const thread of threads) {
    if (
      stepOf(thread, steps) === step.id &&
      thread.status !== 'dismissed' &&
      // Every comment brought in from GitHub counts as a person's, not only the reader's.
      originOf(thread) !== 'github' &&
      isOwnThread(thread) &&
      (!latest || thread.createdAt >= latest.createdAt)
    ) {
      latest = thread
    }
  }
  return latest?.comments.find(comment => comment.kind === 'review')?.body ?? null
}

/** The threads already on the pull request that the flow shows for reading, in the order given. */
export function threadsOnPr(findings: Finding[]): Finding[] {
  return findings.filter(finding => !isToDecide(finding))
}

/** Which step each thread made on a step belongs to; built by `stepThreads`. */
export interface StepThreads {
  /** Every step of the session's walkthroughs, shown in the flow or not. */
  ids: ReadonlySet<string>
  /** The first step in flow order on each file and line range, by `rangeKey`. */
  firstByRange: ReadonlyMap<string, string>
}

/**
 * The conversations with the agent about a step: threads without a review comment, so never
 * posted.
 */
export function asidesAt(
  threads: CommentThread[],
  step: TourStep,
  steps: StepThreads,
): CommentThread[] {
  return threads.filter(thread => isAsideOn(step, thread, steps))
}

function isAsideOn(step: TourStep, thread: CommentThread, steps: StepThreads): boolean {
  return (
    thread.comments.length > 0 &&
    !thread.comments.some(comment => comment.kind === 'review') &&
    stepOf(thread, steps) === step.id
  )
}

/** An answer of the agent that ends its thread, with the item whose card shows it. */
export interface AgentAnswer {
  commentId: string
  thread: CommentThread
  /** Null when the thread belongs to no item, such as a question on lines without a step. */
  itemKey: string | null
}

/** The agent's answers, read or not: those that `items` show in the flow's order, then the others. */
export function agentAnswers(
  items: FlowItem[],
  threads: CommentThread[],
  steps: StepThreads,
): AgentAnswer[] {
  const answers = threads.flatMap(thread => {
    const answer = answerIn(thread)
    return answer ? [{ commentId: answer.id, thread }] : []
  })
  const onItems = items.flatMap(item =>
    answers
      .filter(({ thread }) => isShownOn(item, thread, steps))
      .map(answer => ({ ...answer, itemKey: item.key })),
  )
  const placed = new Set(onItems.map(answer => answer.commentId))
  return [
    ...onItems,
    ...answers
      .filter(answer => !placed.has(answer.commentId))
      .map(answer => ({ ...answer, itemKey: null })),
  ]
}

function isShownOn(item: FlowItem, thread: CommentThread, steps: StepThreads): boolean {
  return item.step ? isAsideOn(item.step, thread, steps) : item.finding?.thread.id === thread.id
}

/** `flowSteps` in the flow's order, and `tours` for every step that still exists. */
export function stepThreads(flowSteps: TourStep[], tours: Tour[] | undefined): StepThreads {
  const firstByRange = new Map<string, string>()
  for (const step of flowSteps) {
    const key = rangeKey(step.filePath, step.startLine, step.endLine)
    if (!firstByRange.has(key)) {
      firstByRange.set(key, step.id)
    }
  }
  return {
    ids: new Set((tours ?? []).flatMap(tour => tour.steps.map(step => step.id))),
    firstByRange,
  }
}

/**
 * A thread made on a step that still exists belongs to that step only. Any other belongs to the first step, in flow
 * order, with exactly its file and lines.
 */
function stepOf(thread: CommentThread, steps: StepThreads): string | null {
  if (thread.stepId && steps.ids.has(thread.stepId)) {
    return thread.stepId
  }
  return thread.side === 'new'
    ? (steps.firstByRange.get(rangeKey(thread.filePath, thread.startLine, thread.endLine)) ?? null)
    : null
}

function rangeKey(filePath: string, startLine: number, endLine: number): string {
  return `${startLine}:${endLine}:${filePath}`
}

export function findingKey(finding: Finding): string {
  return `finding:${finding.thread.id}`
}

function findingItem(finding: Finding, session: FlowSession): FlowItem {
  const { thread } = finding
  const change = findingChange(finding, session)
  return {
    key: findingKey(finding),
    decidedKey: findingDecidedKey(finding),
    kind: 'finding',
    change,
    filePath: thread.filePath,
    side: thread.side,
    startLine: thread.startLine,
    endLine: thread.endLine,
    title: finding.title,
    finding,
    own: isOwnComment(finding),
  }
}

function stepItem(step: TourStep, kind: 'decision' | 'interface'): FlowItem {
  return {
    key: `step:${step.id}`,
    decidedKey: stepDecidedKey(step),
    kind,
    change: step.change ?? null,
    filePath: step.filePath,
    side: 'new',
    startLine: step.startLine,
    endLine: step.endLine,
    title: step.annotation || step.filePath,
    step,
    own: false,
  }
}

/**
 * A finding the agent reworded or moved at this head has changed. In a session whose review was
 * updated, a finding not carried from the older head is new.
 */
export function findingChange(
  finding: Finding,
  session: FlowSession = PLAIN_SESSION,
): FlowItemChange | null {
  if (finding.thread.recheck?.verdict === 'changed') {
    return 'changed'
  }
  return session.updated && !finding.thread.carried ? 'new' : null
}

/** The finding's decided key; see `FlowItem.decidedKey`. */
export function findingDecidedKey(finding: Finding): string {
  return threadDecidedKey(finding.thread)
}

/** The key after `key`, or null past the last item. An unknown key starts at the first item. */
export function nextItemKey(items: FlowItem[], key: string | null): string | null {
  const index = key === null ? -1 : items.findIndex(item => item.key === key)
  return items[index + 1]?.key ?? null
}

/** The key of the first item after `key` that is not in `decided`, or null when there is none. */
export function nextToDecideKey(
  items: FlowItem[],
  key: string,
  decided: ReadonlySet<string>,
): string | null {
  const index = items.findIndex(item => item.key === key)
  return items.slice(index + 1).find(item => !decided.has(item.decidedKey))?.key ?? null
}

/**
 * The key of the first item, of `kind` when given, that is not in `decided`, or null when there is none. The reader's
 * own comments go to the pull request without a decision, so they are never the item to go on with.
 */
export function firstToDecideKey(
  items: FlowItem[],
  decided: ReadonlySet<string>,
  kind?: FlowItemKind,
): string | null {
  return (
    items.find(
      item =>
        !item.own && (kind === undefined || item.kind === kind) && !decided.has(item.decidedKey),
    )?.key ?? null
  )
}

/** The key before `key`, or null before the first item or for an unknown key. */
export function previousItemKey(items: FlowItem[], key: string): string | null {
  const index = items.findIndex(item => item.key === key)
  return index > 0 ? items[index - 1].key : null
}

export function firstItemKey(items: FlowItem[], kind: FlowItemKind): string | null {
  return items.find(item => item.kind === kind)?.key ?? null
}

/** Where an item stands among the items of its own kind, both 1-based; the reader's own comments count apart. */
export function positionOf(
  items: FlowItem[],
  key: string,
): { index: number; total: number } | null {
  const item = items.find(candidate => candidate.key === key)
  if (!item) {
    return null
  }
  const sameKind = items.filter(
    candidate => candidate.kind === item.kind && candidate.own === item.own,
  )
  return { index: sameKind.indexOf(item) + 1, total: sameKind.length }
}

export function countFlowItems(items: FlowItem[], decided: Set<string>): FlowCounts {
  return {
    findings: items.filter(item => item.kind === 'finding').length,
    decisions: items.filter(item => item.kind === 'decision').length,
    interfaces: items.filter(item => item.kind === 'interface').length,
    decided: items.filter(item => decided.has(item.decidedKey)).length,
  }
}
