import { memberOf } from './member.js'

export interface GitHubRemote {
  owner: string
  repo: string
}

export interface PrReview {
  author: string
  isBot: boolean
  /** APPROVED, CHANGES_REQUESTED, COMMENTED, DISMISSED. */
  state: string
  body: string
  submittedAt: string
}

export interface GitHubDetails {
  prNumber: number
  prTitle: string
  prUrl: string
  prCreatedAt: string
  headSha: string
  commentCount: number
  /** Who opened it, which is not visible anywhere else in the page. */
  prAuthor: string
  /** GitHub refuses to approve or request changes on your own pull request. */
  viewerDidAuthor: boolean
  /** The signed-in user's own login on GitHub; null or absent while GitHub did not say. */
  viewerLogin?: string | null
  /** The description, which is where the author says what the change is for. */
  prBody: string
  /**
   * Every submitted review, oldest first. GitHub also makes one, without a text, for comments on the
   * lines alone and for each reply to them.
   */
  reviews: PrReview[]
  /**
   * GitHub could not be read: the title and the description are the ones the session stored, and
   * `reviews` is empty although there may be some.
   */
  reviewsUnknown?: boolean
}

export const REVIEW_EVENTS = ['COMMENT', 'APPROVE', 'REQUEST_CHANGES'] as const
export type ReviewEvent = (typeof REVIEW_EVENTS)[number]
export const isReviewEvent = memberOf(REVIEW_EVENTS)

/**
 * `PENDING` sends the review to GitHub without submitting it: the reader finishes it there and
 * chooses Comment, Approve or Request changes on GitHub.
 */
export const POSTED_REVIEW_EVENTS = [...REVIEW_EVENTS, 'PENDING'] as const
export type PostedReviewEvent = (typeof POSTED_REVIEW_EVENTS)[number]
export const isPostedReviewEvent = memberOf(POSTED_REVIEW_EVENTS)

export const PR_COMMENT_SIDES = ['LEFT', 'RIGHT'] as const
export type PrCommentSide = (typeof PR_COMMENT_SIDES)[number]

export interface PrComment {
  /** The finding this came from, so a successful review can mark it as sent. */
  threadId?: string
  filePath: string
  side: PrCommentSide
  startLine: number | null
  endLine: number
  body: string
}

export interface ReviewSubmission {
  event: PostedReviewEvent
  body: string
  comments: PrComment[]
  /** Posts against the session's head even though the pull request has moved on since. */
  allowOutdated?: boolean
}

/** The body of the 409 a review gets when the pull request has moved on since the session's head. */
export interface MovedOnRefusal {
  error: string
  code: 'moved_on'
  headSha: string
  sessionHeadSha: string
}

export interface ReviewResult {
  submitted: number
  /** The findings that actually left the machine, which is not every one that was offered. */
  submittedThreadIds: string[]
  /** The forge's id for each comment it created, so a finding can be recognised by id later. */
  commentIds: { threadId: string; githubCommentId: number }[]
  skipped: number
  failed: number
  errors: string[]
  /** GitHub took the review; false when nothing was sent or GitHub refused it. */
  accepted: boolean
  /** Where the review is on GitHub; null also for a review GitHub took without saying where. */
  reviewUrl: string | null
  /**
   * The commit the review was posted against, which is the one that was reviewed rather than
   * whatever the pull request has got to since.
   */
  commitSha: string
}

/**
 * The body of the 409 a pending review gets when the reader already has an unsubmitted review on
 * the pull request: GitHub allows one per reader.
 */
export interface PendingExistsRefusal {
  error: string
  code: 'pending_exists'
  /** The pull request's files page on GitHub, where the review in progress is. */
  url: string
}

/** What `POST /api/github/pull-comments` answers. */
export interface PullCommentsResult {
  pulled: number
  resolved: number
  skipped: number
  /** True when thread resolution state could not be fetched, so nothing was resolved locally. */
  resolutionUnavailable: boolean
  /** Incoming threads on lines the session's code does not have, so no thread was made for them. */
  unmapped: number
}
