import { GENERAL_THREAD_FILE_PATH } from './api/index.js'
import type { Comment, CommentThread, Tour, TourStep } from './api/index.js'

export type FlowItemKind = 'finding' | 'decision' | 'interface'

/** How much of one part of the flow the reader has decided. */
export interface PartProgress {
  total: number
  decided: number
}

/** How far the reader is in each part of the flow. */
export type ReviewProgress = Record<FlowItemKind, PartProgress>

/**
 * Where a finding stands with the pull request: `local` is still to be posted, `posted` went out
 * from here, `github` was written on GitHub and brought in.
 */
export type FindingOrigin = 'local' | 'posted' | 'github'

/** What the rules here read of a comment, so the Sessions page does not load the texts. */
export interface CommentFacts {
  id: string
  kind: Comment['kind']
  author: Pick<Comment['author'], 'type'>
  createdAt: string
}

export interface ThreadFacts extends Pick<
  CommentThread,
  'id' | 'filePath' | 'status' | 'submittedAt' | 'githubCommentId' | 'revision' | 'seenCommentId'
> {
  comments: CommentFacts[]
}

export type StepFacts = Pick<TourStep, 'id' | 'kind' | 'revision' | 'createdAt'>

/** An item the reader decides on, with what its decision is kept under. */
export interface ItemToDecide {
  kind: FlowItemKind
  decidedKey: string
  /** Of a finding, when its comment was written: a thread can start as a talk with the agent. */
  createdAt: string
}

/**
 * How far the reader is in each part of a review. An agent's finding that left the queue with a decision counts as
 * decided.
 */
export function reviewProgress(
  threads: ThreadFacts[],
  activeTour: { steps: StepFacts[] } | null,
  decided: ReadonlySet<string>,
): ReviewProgress {
  const findingsGone = threads.filter(hasLeftDecided).length
  const progress: ReviewProgress = {
    finding: { total: findingsGone, decided: findingsGone },
    decision: { total: 0, decided: 0 },
    interface: { total: 0, decided: 0 },
  }
  for (const item of itemsToDecide(threads, activeTour)) {
    progress[item.kind].total += 1
    progress[item.kind].decided += decided.has(item.decidedKey) ? 1 : 0
  }
  return progress
}

/**
 * What there is to decide, decided already or not, in no particular order. The reader's own comments
 * need no decision.
 */
export function itemsToDecide(
  threads: ThreadFacts[],
  activeTour: { steps: StepFacts[] } | null,
): ItemToDecide[] {
  const items: ItemToDecide[] = []
  for (const thread of threads) {
    const comment = findingComment(thread)
    if (
      thread.status === 'open' &&
      comment?.author.type === 'agent' &&
      isToDecide({ origin: originOf(thread) })
    ) {
      items.push({
        kind: 'finding',
        decidedKey: threadDecidedKey(thread),
        createdAt: comment.createdAt,
      })
    }
  }
  for (const step of activeTour?.steps ?? []) {
    if (step.kind !== 'stop') {
      items.push({ kind: step.kind, decidedKey: stepDecidedKey(step), createdAt: step.createdAt })
    }
  }
  return items
}

/** An agent's finding that left the queue, marked not a problem or posted, which decided it. */
function hasLeftDecided(thread: ThreadFacts): boolean {
  return (
    isOwnAgentFinding(thread) &&
    (thread.status === 'dismissed' || (thread.status === 'open' && originOf(thread) === 'posted'))
  )
}

/**
 * The open finding of the agent, or comment of the reader, in the thread that is not on the pull
 * request, or null. What the agent wrote on the change as a whole is a note to the reader, who need
 * not post it.
 */
export function unpostedComment(thread: ThreadFacts): CommentFacts | null {
  if (thread.status !== 'open' || originOf(thread) !== 'local') {
    return null
  }
  const comment = thread.comments.find(({ kind }) => kind === 'review')
  return comment?.author.type === 'user' ? comment : findingComment(thread)
}

/** A finding not on the pull request yet, so the reader keeps or dismisses it. */
export function isToDecide(finding: { origin: FindingOrigin }): boolean {
  return finding.origin === 'local'
}

/** A finding an agent wrote on this session, whatever became of it; the ones brought in from GitHub do not count. */
export function isOwnAgentFinding(thread: ThreadFacts): boolean {
  return originOf(thread) !== 'github' && findingComment(thread)?.author.type === 'agent'
}

/** The comment that makes the thread a finding, or null when it is not one. */
export function findingComment<C extends CommentFacts>(thread: {
  filePath: string
  comments: C[]
}): C | null {
  if (thread.filePath === GENERAL_THREAD_FILE_PATH) {
    return null
  }
  return thread.comments.find(comment => comment.kind === 'review') ?? null
}

/**
 * The agent's answer in the thread that its owner has not seen yet, or null. Always null where the
 * thread does not say what was seen, as for a guest.
 */
export function unreadAnswer<C extends CommentFacts>(
  thread: Pick<ThreadFacts, 'seenCommentId' | 'githubCommentId'> & { comments: C[] },
): C | null {
  const { comments, seenCommentId } = thread
  const answer = answerIn(thread)
  if (!answer || seenCommentId === undefined) {
    return null
  }
  // What was seen last can be a later comment, such as a reply on GitHub.
  const lastSeen = comments.findIndex(comment => comment.id === seenCommentId)
  return comments.indexOf(answer) <= lastSeen ? null : answer
}

/**
 * The agent's answer that ends the thread: its last comment, when a person wrote one before it. In a
 * thread on GitHub, where bots and people talk with each other, only the asides are the reader's
 * talk with their agent.
 */
export function answerIn<C extends CommentFacts>(
  thread: Pick<ThreadFacts, 'githubCommentId'> & { comments: C[] },
): C | null {
  const talk =
    thread.githubCommentId === null
      ? thread.comments
      : thread.comments.filter(comment => comment.kind === 'aside')
  const last = talk.at(-1)
  return last?.author.type === 'agent' && talk.some(comment => comment.author.type === 'user')
    ? last
    : null
}

export function originOf(
  thread: Pick<ThreadFacts, 'submittedAt' | 'githubCommentId'>,
): FindingOrigin {
  if (thread.submittedAt) {
    return 'posted'
  }
  return thread.githubCommentId == null ? 'local' : 'github'
}

/** The walkthrough in use: the newest, also while it is being written. */
export function pickActiveTour<T extends Pick<Tour, 'createdAt'>>(
  tours: T[] | undefined | null,
): T | null {
  if (!tours || tours.length === 0) {
    return null
  }
  let latest = tours[0]
  for (const tour of tours) {
    if (tour.createdAt > latest.createdAt) {
      latest = tour
    }
  }
  return latest
}

/** What the reader's decision on a finding is kept under. */
export function threadDecidedKey(thread: Pick<ThreadFacts, 'id' | 'revision'>): string {
  return decidedKeyOf(`finding:${thread.id}`, thread.revision ?? null)
}

/** What the reader's decision on a walkthrough step is kept under. */
export function stepDecidedKey(step: Pick<StepFacts, 'id' | 'revision'>): string {
  return decidedKeyOf(`step:${step.id}`, step.revision ?? null)
}

/** The one place the revision goes on a decided key. */
function decidedKeyOf(key: string, revision: string | null): string {
  return revision ? `${key}@${revision.slice(0, 7)}` : key
}
