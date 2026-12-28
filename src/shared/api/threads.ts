import { memberOf } from './member.js'

/** Threads with this path are about the whole diff rather than any file. */
export const GENERAL_THREAD_FILE_PATH = '__general__'

export const COMMENT_SIDES = ['old', 'new'] as const
export type CommentSide = (typeof COMMENT_SIDES)[number]
export const isCommentSide = memberOf(COMMENT_SIDES)

/**
 * What a comment is for, which decides where it can go. A review comment is the finding, and it
 * can be posted; an aside is the conversation about the review, and it is never posted.
 */
export const COMMENT_KINDS = ['review', 'aside'] as const
export type CommentKind = (typeof COMMENT_KINDS)[number]
export const isCommentKind = memberOf(COMMENT_KINDS)

export const THREAD_STATUSES = ['open', 'resolved', 'dismissed'] as const
export type ThreadStatus = (typeof THREAD_STATUSES)[number]
export const isThreadStatus = memberOf(THREAD_STATUSES)

/**
 * What an agent found when it checked a finding again at a newer head: `kept` still holds as
 * written, `changed` still holds and was reworded or moved, `fixed` no longer holds.
 */
export const RECHECK_VERDICTS = ['kept', 'changed', 'fixed'] as const
export type RecheckVerdict = (typeof RECHECK_VERDICTS)[number]
export const isRecheckVerdict = memberOf(RECHECK_VERDICTS)

export interface Recheck {
  verdict: RecheckVerdict
  /** For a fixed finding: what in the new commits fixed it. */
  note: string | null
  /** For a changed finding: its wording before the agent changed it. */
  previousBody: string | null
}

export const AUTHOR_TYPES = ['user', 'agent'] as const
export type AuthorType = (typeof AUTHOR_TYPES)[number]
export const isAuthorType = memberOf(AUTHOR_TYPES)

export interface CommentAuthor {
  name: string
  type: AuthorType
  avatarUrl?: string
}

/**
 * Where a question handed to the agent has got to: `working` once an agent has taken it, and an
 * answer in the thread settles it.
 */
export type AskState = 'pending' | 'working' | 'answered'

export interface Comment {
  id: string
  author: CommentAuthor
  body: string
  kind: CommentKind
  createdAt: string
  /** Present when the comment was handed to the agent as a question. */
  ask?: AskState
}

export interface CommentThread {
  id: string
  sessionId: string
  filePath: string
  side: CommentSide
  startLine: number
  endLine: number
  status: ThreadStatus
  anchorContent: string | null
  createdAt: string
  updatedAt: string
  /** When this finding was last sent to the forge, or null while it has never been posted. */
  submittedAt: string | null
  submittedReviewUrl: string | null
  submittedHeadSha: string | null
  /** The body as it was sent, which an amendment here does not change. */
  submittedBody: string | null
  /** The forge's id for the comment this finding went out as, or null while it has none. */
  githubCommentId: number | null
  /** The thread was moved into this session from an older head of the pull request. */
  carried?: boolean
  /** The agent's check of the finding at this session's head, or null when there was none. */
  recheck?: Recheck | null
  /**
   * The head at which the agent last reworded or moved the finding, at this head or an older one;
   * null when it never did. A decision made on an earlier wording does not count for this one.
   */
  revision?: string | null
  /**
   * The walkthrough step a question in the flow was asked on, or null for a thread not asked on a
   * step. The step may have been removed since, such as when the agent rewrote the walkthrough.
   */
  stepId: string | null
  /**
   * The answer the owner of the session has seen last, or null when they have seen none. Absent for
   * a guest, who is not told what the owner has read.
   */
  seenCommentId?: string | null
  comments: Comment[]
}
