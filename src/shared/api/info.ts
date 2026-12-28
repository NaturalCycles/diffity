import type { GitHubRemote, PostedReviewEvent } from './github.js'

/**
 * Where a session's review stands. `queued` waits for an agent to take it, `stale` waited too long
 * for one, `claimed` is taken by an agent that has not started, `reviewing` is an agent part-way
 * through writing findings.
 */
export type ReviewState = 'none' | 'queued' | 'stale' | 'claimed' | 'reviewing' | 'done'

export interface ReviewRun {
  state: ReviewState
  queuedAt: string | null
  startedAt: string | null
  doneAt: string | null
  note: string
  /** Set when the session holds a review carried from an older head, which the agent is to update. */
  update?: { previousHead: string } | null
}

/** What `/api/info` answers. */
export interface RepoInfoResponse {
  name: string
  branch: string
  root: string
  description: string
  sessionId: string
  review?: ReviewRun | null
  github: GitHubRemote | null
  /** The session is the invented example: nothing on it reaches GitHub or an agent. */
  example?: boolean
  /** The pull request has a newer head than this session shows. */
  movedOn?: MovedOn | null
  /** The severity labels findings start with, most severe first. */
  severities: string[]
  /** The agent's grouping of the changed files by purpose, or null when it set none. */
  fileGroups?: FileGroup[] | null
  /** The last review posted from this session to its pull request, or null when none was. */
  postedReview?: PostedReview | null
  /** The commit the session shows. */
  headSha?: string
  /** What is new since the head the carried review was made at, or null when the review was not carried. */
  update?: ReviewUpdate | null
  /**
   * The ids of the user's sessions of the same pull request created before this one, newest first.
   * On a first visit the reader's decisions start as those of the newest of them that has any.
   */
  earlierSessions?: string[]
  /** The signed-in user's id, which keeps the browser's copies of several users' decisions apart. */
  viewerId?: string
  /** `guest`: the signed-in user opened another user's session through its link and sees it read-only. */
  access?: SessionAccess
  /** For a guest: the display name of the user the session belongs to. */
  sharedBy?: string
}

/** Whether the signed-in user owns the session or sees it read-only through its link. */
export type SessionAccess = 'owner' | 'guest'

/** What `POST /copy` answers: the caller's own session of the same change. */
export interface CopySessionResponse {
  sessionId: string
  /** The page of the caller's session. */
  url: string
  /** False when the caller's session already held work, which was then left as it was. */
  copied: boolean
}

/** The commits between the head a carried review was made at and the session's head. */
export interface ReviewUpdate {
  previousHead: string
  /** Newest first, at most `UPDATE_COMMIT_LIMIT`. */
  commits: { sha: string; subject: string }[]
  /** How many more commits there are than `commits` lists. */
  moreCommits: number
  /** The previous head is not an ancestor of the head: the branch was rebased or force-pushed. */
  rewritten: boolean
  /** How many walkthrough steps the agent removed while it updated the review at this head. */
  stepsRemoved: number
}

export const UPDATE_COMMIT_LIMIT = 30

/** A review GitHub accepted, with or without comments. */
export interface PostedReview {
  /**
   * GitHub's page for the review; null when GitHub answered without one. For a `PENDING` review,
   * the pull request's files page, since only its author can see it.
   */
  url: string | null
  event: PostedReviewEvent
  at: string
}

/** A set of changed files that serve one purpose. A file is in one group at most. */
export interface FileGroup {
  title: string
  files: string[]
  /** One sentence on what the reader needs to know to get past the group. */
  note?: string
  /** The one place that shows what the group's change is, for files that all change the same way. */
  example?: GroupExample
}

/** Lines on the new side of one of the group's files. */
export interface GroupExample {
  file: string
  line: number
  endLine?: number
}

export interface MovedOn {
  headSha: string
  /** The user's session at that head, when there is one already. */
  sessionId: string | null
}

/** What `POST /api/advance` answers: the session at the pull request's current head, which may be this one. */
export interface AdvanceResponse {
  sessionId: string
  headSha: string
}

/** What `POST /api/review-request` answers; the review was asked for on `sessionId`, the session at the pull request's current head. */
export interface ReviewRequestResponse extends ReviewRun {
  sessionId: string
}

/**
 * What `/api/live/status` answers: whether an agent is waiting for questions on this session, or,
 * on the Sessions page, for anything of the user's.
 */
export interface LiveStatusResponse {
  listening: boolean
  lastPollAt: string | null
  /** Requests an agent has taken and not answered yet; it counts as listening while it works on them. */
  working: number
  /** When diffity last fired the user's routine for this session, while that call is still expected to arrive. */
  calledAt: string | null
  /** When diffity's last call to the user's routine for this session failed; null once a later call went through. */
  callFailedAt: string | null
  /** Diffity has a routine to call for this user when no agent is listening. */
  routine: boolean
}
