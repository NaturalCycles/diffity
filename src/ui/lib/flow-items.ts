import type { CommentSide, CommentThread, Tour, TourStep } from '../../shared/api/index.js'
import { isOpenAgentFinding, originOf } from './findings.js'
import type { Finding } from './findings.js'
import { DEFAULT_SECTION_ORDER } from './flow-section-order.js'

export type FlowItemKind = 'finding' | 'decision' | 'interface'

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

/** A finding not on the pull request yet, so the reader keeps or dismisses it. */
export function isToDecide(finding: Finding): boolean {
  return finding.origin === 'local'
}

/**
 * Written on GitHub by the pull request's own author, such as a reply to a reviewer: the flow
 * leaves it to the diff.
 */
export function isPrAuthors(finding: Finding, prAuthor: string | null): boolean {
  return (
    finding.origin === 'github' &&
    !!prAuthor &&
    finding.author.toLowerCase() === prAuthor.toLowerCase()
  )
}

/** The threads already on the pull request that the flow shows for reading, in the order given. */
export function threadsOnPr(findings: Finding[], prAuthor: string | null): Finding[] {
  return findings.filter(finding => !isToDecide(finding) && !isPrAuthors(finding, prAuthor))
}

/** Which step each conversation with the agent shows on; built by `asideSteps`. */
export interface AsideSteps {
  /** Every step of the session's walkthroughs, shown in the flow or not. */
  ids: ReadonlySet<string>
  /** The first step in flow order on each file and line range, by `rangeKey`. */
  firstByRange: ReadonlyMap<string, string>
}

/**
 * The conversations with the agent about a step: threads without a review comment, so never
 * posted. A thread asked on a step that still exists shows on that step only. Any other shows on
 * the first step, in flow order, with exactly its file and lines.
 */
export function asidesAt(
  threads: CommentThread[],
  step: TourStep,
  steps: AsideSteps,
): CommentThread[] {
  return threads.filter(
    thread =>
      thread.comments.length > 0 &&
      !thread.comments.some(comment => comment.kind === 'review') &&
      asideStepOf(thread, steps) === step.id,
  )
}

/** `flowSteps` in the flow's order, and `tours` for every step that still exists. */
export function asideSteps(flowSteps: TourStep[], tours: Tour[] | undefined): AsideSteps {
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

function asideStepOf(thread: CommentThread, steps: AsideSteps): string | null {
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
  const key = `step:${step.id}`
  const change = step.change ?? null
  return {
    key,
    decidedKey: decidedKeyOf(key, step.revision ?? null),
    kind,
    change,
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

function threadDecidedKey(thread: CommentThread): string {
  return decidedKeyOf(`finding:${thread.id}`, thread.revision ?? null)
}

/** The one place the revision goes on a decided key. */
function decidedKeyOf(key: string, revision: string | null): string {
  return revision ? `${key}@${revision.slice(0, 7)}` : key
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
