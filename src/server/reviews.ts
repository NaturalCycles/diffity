import { randomUUID } from 'node:crypto'
import {
  isAuthorType,
  isCommentKind,
  isCommentSide,
  isPostedReviewEvent,
  isThreadStatus,
  isTourStatus,
  isTourStepKind,
  isRecheckVerdict,
} from '../shared/api/index.js'
import type {
  AuthorType,
  Comment,
  AskState,
  CommentAuthor,
  CommentKind,
  CommentSide,
  CommentThread,
  FileGroup,
  GroupExample,
  PostedReview,
  Recheck,
  RecheckVerdict,
  PostedReviewEvent,
  ReviewRun,
  ReviewState,
  ThreadStatus,
  Tour,
  TourStatus,
  TourStep,
  TourStepChange,
  TourStepKind,
} from '../shared/api/index.js'
import { pickActiveTour } from '../shared/review-items.js'
import type { StepFacts, ThreadFacts } from '../shared/review-items.js'
import type { Db, Queryable } from './db.js'
import { REVIEW_STALE_MS } from './live.js'

export type SessionKind = 'pr' | 'shas' | 'patch'

/** A pull request session as the Sessions page lists it. */
export interface PrSessionSummary {
  id: string
  headSha: string
  createdAt: string
  review: ReviewState
  postedReview: PostedReview | null
  /** The review was carried from an older head, and no agent was asked about this one. */
  carried: boolean
}

/** What the rules of `shared/review-items.ts` read of a session, without its texts. */
export interface ReviewFacts {
  threads: ThreadFacts[]
  activeTour: { steps: StepFacts[] } | null
}

export interface PrMeta {
  title: string
  url: string
  createdAt: string
  author: string
  body: string
  headRef: string
  baseRef: string
}

export interface ReviewSessionRecord {
  id: string
  userId: string
  repoId: number
  owner: string
  repo: string
  kind: SessionKind
  prNumber: number | null
  prMeta: PrMeta | null
  baseSha: string
  headSha: string
  review: ReviewRun
  /** The agent's grouping of the changed files by purpose; it may name files a newer head no longer changes. */
  fileGroups: FileGroup[] | null
  /** The last review posted from this session; the session's user posted it, or the App on their behalf. */
  postedReview: PostedReview | null
  /** The head the review carried into this session was made at; null when no finished review was carried. */
  updateFromSha: string | null
  /** How many walkthrough steps the agent removed while it updated the carried review at this head. */
  stepsRemoved: number
  createdAt: string
}

/** A session as the Sessions page and the MCP list it, with when it was last updated, as `SESSION_LAST_ACTIVITY`. */
export interface ListedSession extends ReviewSessionRecord {
  updatedAt: string
}

export class AmbiguousIdError extends Error {}

export class UnknownStepError extends Error {}

interface SessionRow {
  id: string
  user_id: string
  repo_id: number
  owner: string
  name: string
  kind: SessionKind
  pr_number: number | null
  pr_meta: string | null
  base_sha: string
  head_sha: string
  review_started_at: string | null
  review_finished_at: string | null
  review_note: string
  created_at: string
  review_queued_at: string | null
  review_claim_expires_at: number | null
  file_groups: unknown
  posted_review_url: string | null
  posted_review_event: string | null
  posted_review_at: string | null
  update_from_sha: string | null
  steps_removed: number
}

interface ThreadRow {
  id: string
  session_id: string
  file_path: string
  side: string
  start_line: number
  end_line: number
  status: string
  anchor_content: string | null
  submitted_at: string | null
  submitted_review_url: string | null
  submitted_head_sha: string | null
  submitted_body: string | null
  github_comment_id: number | null
  submitted_review_id: number | null
  submitted_pending: boolean
  carried_head_sha: string | null
  recheck_verdict: string | null
  recheck_note: string | null
  recheck_previous_body: string | null
  recheck_head_sha: string | null
  revised_head_sha: string | null
  tour_step_id: string | null
  seen_comment_id: string | null
  created_at: string
  updated_at: string
  /** The head of the session the thread is in, joined in for `carried` and `recheck`. */
  session_head_sha: string
}

interface CommentRow {
  id: string
  thread_id: string
  author_name: string
  author_type: string
  body: string
  kind: string
  created_at: string
  ask?: AskState | null
}

interface TourRow {
  id: string
  session_id: string
  topic: string
  body: string
  status: string
  created_at: string
}

interface TourStepRow {
  id: string
  tour_id: string
  sort_order: number
  file_path: string
  start_line: number
  end_line: number
  body: string
  annotation: string
  kind: string
  changed_head_sha: string | null
  change: string | null
  created_at: string
}

const THREAD_SELECT =
  'SELECT t.*, s.head_sha AS session_head_sha FROM threads t JOIN sessions s ON s.id = t.session_id'

/** The SET list that makes a thread unsent again. */
const UNSENT = `submitted_at = NULL, submitted_review_url = NULL, submitted_head_sha = NULL, submitted_body = NULL,
  github_comment_id = NULL, submitted_review_id = NULL, submitted_pending = false`

const SESSION_COLUMNS =
  's.*, r.owner, r.name, q.created_at AS review_queued_at, q.claim_expires_at AS review_claim_expires_at'

const SESSION_FROM = `
    FROM sessions s JOIN repos r ON r.id = s.repo_id
    LEFT JOIN live_requests q ON q.session_id = s.id AND q.kind = 'review' AND q.answered_at IS NULL`

const SESSION_SELECT = `SELECT ${SESSION_COLUMNS} ${SESSION_FROM}`

/** Epoch milliseconds of a column that holds an ISO time as text. */
function isoMs(column: string): string {
  return `(extract(epoch from (${column})::timestamptz) * 1000)::bigint`
}

/**
 * When session `s` was last updated, in epoch milliseconds: the newest time anything was written to it or to its
 * threads, comments, walkthroughs and agent requests, or an agent read it. Opening it in the browser does not count.
 */
export const SESSION_LAST_ACTIVITY = `GREATEST(
  ${isoMs('s.created_at')}, ${isoMs('s.review_started_at')}, ${isoMs('s.review_finished_at')}, ${isoMs('s.posted_review_at')},
  s.live_polled_at, s.routine_fired_at, s.edited_at,
  (SELECT ${isoMs('max(t.updated_at::timestamptz)')} FROM threads t WHERE t.session_id = s.id),
  (SELECT ${isoMs('max(c.created_at::timestamptz)')} FROM comments c JOIN threads t ON t.id = c.thread_id WHERE t.session_id = s.id),
  (SELECT ${isoMs('max(o.created_at::timestamptz)')} FROM tours o WHERE o.session_id = s.id),
  (SELECT ${isoMs('max(p.created_at::timestamptz)')} FROM tour_steps p JOIN tours o ON o.id = p.tour_id WHERE o.session_id = s.id),
  (SELECT GREATEST(${isoMs('max(q.created_at::timestamptz)')}, max(q.claimed_at), max(q.answered_at)) FROM live_requests q WHERE q.session_id = s.id))`

/**
 * A review under way wins over a queued one, since only an agent starts it. A queued review an
 * agent holds is claimed until the claim runs out; one nobody holds goes stale after a while, so
 * the page can stop waiting for it.
 */
export function reviewRun(
  row: Pick<
    SessionRow,
    | 'review_started_at'
    | 'review_finished_at'
    | 'review_note'
    | 'review_queued_at'
    | 'review_claim_expires_at'
  > &
    Partial<Pick<SessionRow, 'update_from_sha'>>,
  now = Date.now(),
): ReviewRun {
  return {
    state: reviewState(row, now),
    queuedAt: row.review_queued_at,
    startedAt: row.review_started_at,
    doneAt: row.review_finished_at,
    note: row.review_note,
    update: row.update_from_sha ? { previousHead: row.update_from_sha } : null,
  }
}

function reviewState(row: Parameters<typeof reviewRun>[0], now: number): ReviewState {
  if (row.review_started_at !== null && row.review_finished_at === null) {
    return 'reviewing'
  }
  if (row.review_queued_at !== null) {
    if (row.review_claim_expires_at !== null && row.review_claim_expires_at > now) {
      return 'claimed'
    }
    return now - Date.parse(row.review_queued_at) >= REVIEW_STALE_MS ? 'stale' : 'queued'
  }
  return row.review_finished_at === null ? 'none' : 'done'
}

export function prSessionSummary(session: ReviewSessionRecord): PrSessionSummary {
  return {
    id: session.id,
    headSha: session.headSha,
    createdAt: session.createdAt,
    review: session.review.state,
    postedReview: session.postedReview,
    carried: session.updateFromSha !== null && session.review.state === 'none',
  }
}

function rowToSession(row: SessionRow): ReviewSessionRecord {
  let prMeta: PrMeta | null = null
  if (row.pr_meta) {
    try {
      prMeta = JSON.parse(row.pr_meta) as PrMeta
    } catch {
      prMeta = null
    }
  }
  return {
    id: row.id,
    userId: row.user_id,
    repoId: row.repo_id,
    owner: row.owner,
    repo: row.name,
    kind: row.kind,
    prNumber: row.pr_number,
    prMeta,
    baseSha: row.base_sha,
    headSha: row.head_sha,
    review: reviewRun(row),
    fileGroups: fileGroupsOf(row.file_groups),
    postedReview: postedReviewOf(row),
    updateFromSha: row.update_from_sha,
    stepsRemoved: row.steps_removed,
    createdAt: row.created_at,
  }
}

function postedReviewOf(row: SessionRow): PostedReview | null {
  if (row.posted_review_at === null || !isPostedReviewEvent(row.posted_review_event)) {
    return null
  }
  return { url: row.posted_review_url, event: row.posted_review_event, at: row.posted_review_at }
}

/** The stored JSON as it was written by `setFileGroups`; anything else reads as no groups. */
function fileGroupsOf(value: unknown): FileGroup[] | null {
  if (!Array.isArray(value)) {
    return null
  }
  const groups = value.filter(
    (group): group is FileGroup =>
      typeof group === 'object' &&
      group !== null &&
      typeof (group as FileGroup).title === 'string' &&
      Array.isArray((group as FileGroup).files) &&
      (group as FileGroup).files.every(file => typeof file === 'string'),
  )
  return groups.length > 0 ? groups.map(storedGroupOf) : null
}

function storedGroupOf(group: FileGroup): FileGroup {
  const { note, example } = group as {
    note?: unknown
    example?: Partial<Record<keyof GroupExample, unknown>> | null
  }
  const read: FileGroup = { title: group.title, files: [...group.files] }
  if (typeof note === 'string' && note !== '') {
    read.note = note
  }
  if (example && typeof example.file === 'string' && typeof example.line === 'number') {
    read.example = {
      file: example.file,
      line: example.line,
      endLine: typeof example.endLine === 'number' ? example.endLine : example.line,
    }
  }
  return read
}

function rowToComment(row: CommentRow): Comment {
  return {
    id: row.id,
    author: {
      name: row.author_name,
      type: authorType(row.author_type),
    },
    body: row.body,
    kind: isCommentKind(row.kind) ? row.kind : 'review',
    createdAt: row.created_at,
    ...(row.ask ? { ask: row.ask } : {}),
  }
}

function authorType(value: string): AuthorType {
  return isAuthorType(value) ? value : 'user'
}

function rowToThread(row: ThreadRow, comments: Comment[]): CommentThread {
  return {
    id: row.id,
    sessionId: row.session_id,
    filePath: row.file_path,
    side: isCommentSide(row.side) ? row.side : 'new',
    startLine: row.start_line,
    endLine: row.end_line,
    status: isThreadStatus(row.status) ? row.status : 'open',
    anchorContent: row.anchor_content,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    submittedAt: row.submitted_at,
    submittedReviewUrl: row.submitted_review_url,
    submittedBody: row.submitted_body,
    submittedHeadSha: row.submitted_head_sha,
    githubCommentId: row.github_comment_id,
    carried: row.carried_head_sha !== null && row.carried_head_sha === row.session_head_sha,
    recheck: recheckOf(row),
    revision: row.revised_head_sha,
    stepId: row.tour_step_id,
    seenCommentId: row.seen_comment_id,
    comments,
  }
}

/** Only a check made at the thread's current head counts; an older one was about other code. */
function recheckOf(row: ThreadRow): Recheck | null {
  if (row.recheck_head_sha !== row.session_head_sha || !isRecheckVerdict(row.recheck_verdict)) {
    return null
  }
  return {
    verdict: row.recheck_verdict,
    note: row.recheck_note,
    previousBody: row.recheck_verdict === 'changed' ? row.recheck_previous_body : null,
  }
}

function rowToStep(row: TourStepRow, headSha: string): TourStep {
  return {
    id: row.id,
    tourId: row.tour_id,
    sortOrder: row.sort_order,
    filePath: row.file_path,
    startLine: row.start_line,
    endLine: row.end_line,
    body: row.body,
    annotation: row.annotation,
    kind: isTourStepKind(row.kind) ? row.kind : 'stop',
    createdAt: row.created_at,
    change: row.changed_head_sha === headSha && isStepChange(row.change) ? row.change : null,
    revision: stepRevision(row),
  }
}

function stepRevision(row: Pick<TourStepRow, 'change' | 'changed_head_sha'>): string | null {
  return row.change === 'changed' ? row.changed_head_sha : null
}

function isStepChange(value: string | null): value is TourStepChange {
  return value === 'new' || value === 'changed'
}

export function prKey(owner: string, repo: string, number: number): string {
  return `${owner.toLowerCase()}/${repo.toLowerCase()}#${number}`
}

/** `%` and `_` in a prefix would otherwise widen the match. */
function likePrefix(prefix: string): string {
  return (
    prefix
      .replaceAll('\\', String.raw`\\`)
      .replaceAll('%', String.raw`\%`)
      .replaceAll('_', String.raw`\_`) + '%'
  )
}

/**
 * Every read and write here names the user it is for, and a row belonging to anyone else is
 * treated exactly like one that does not exist.
 */
export class Reviews {
  constructor(private readonly db: Db) {}

  /** A full id, or a prefix of at least 8 characters, among this user's rows only. */
  private async resolveId(
    table: 'sessions' | 'threads' | 'comments' | 'tours' | 'tour_steps',
    userId: string,
    idOrPrefix: string,
  ): Promise<string | null> {
    const exact = await this.db.one<{ id: string }>(
      `SELECT id FROM ${table} WHERE id = $1 AND user_id = $2`,
      [idOrPrefix, userId],
    )
    if (exact) {
      return exact.id
    }
    if (idOrPrefix.length < 8) {
      return null
    }
    const matches = await this.db.query<{ id: string }>(
      `SELECT id FROM ${table} WHERE user_id = $1 AND id LIKE $2 ESCAPE '\\' LIMIT 2`,
      [userId, likePrefix(idOrPrefix)],
    )
    if (matches.length > 1) {
      throw new AmbiguousIdError(
        `${idOrPrefix} matches more than one ${table.replace(/s$/, '')}; give more of the id`,
      )
    }
    return matches[0]?.id ?? null
  }

  async repoId(owner: string, name: string): Promise<number> {
    await this.db.query(
      'INSERT INTO repos (owner, name) VALUES ($1, $2) ON CONFLICT (owner, name) DO NOTHING',
      [owner, name],
    )
    return (await this.db.one<{ id: number }>(
      'SELECT id FROM repos WHERE owner = $1 AND name = $2',
      [owner, name],
    ))!.id
  }

  async findOrCreateSession(input: {
    userId: string
    owner: string
    repo: string
    kind: SessionKind
    prNumber: number | null
    prMeta: PrMeta | null
    baseSha: string
    headSha: string
  }): Promise<{ session: ReviewSessionRecord; created: boolean }> {
    const repoId = await this.repoId(input.owner, input.repo)
    const inserted = await this.db.one<{ id: string }>(
      `INSERT INTO sessions (id, user_id, repo_id, kind, pr_number, pr_meta, base_sha, head_sha, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (user_id, repo_id, base_sha, head_sha) DO NOTHING RETURNING id`,
      [
        randomUUID(),
        input.userId,
        repoId,
        input.kind,
        input.prNumber,
        input.prMeta ? JSON.stringify(input.prMeta) : null,
        input.baseSha,
        input.headSha,
        new Date().toISOString(),
      ],
    )
    if (inserted) {
      return { session: (await this.getSession(input.userId, inserted.id))!, created: true }
    }
    const existing = (await this.db.one<{ id: string }>(
      'SELECT id FROM sessions WHERE user_id = $1 AND repo_id = $2 AND base_sha = $3 AND head_sha = $4',
      [input.userId, repoId, input.baseSha, input.headSha],
    ))!
    if (input.prMeta) {
      await this.db.query(
        'UPDATE sessions SET pr_meta = $1, pr_number = COALESCE(pr_number, $2) WHERE id = $3',
        [JSON.stringify(input.prMeta), input.prNumber, existing.id],
      )
    }
    return { session: (await this.getSession(input.userId, existing.id))!, created: false }
  }

  async getSession(userId: string, idOrPrefix: string): Promise<ReviewSessionRecord | null> {
    const id = await this.resolveId('sessions', userId, idOrPrefix)
    if (!id) {
      return null
    }
    const row = await this.db.one<SessionRow>(
      `${SESSION_SELECT} WHERE s.id = $1 AND s.user_id = $2`,
      [id, userId],
    )
    return row ? rowToSession(row) : null
  }

  /**
   * Any user's session, by its full id only. This is the one read that does not name the user: it
   * serves `ReviewService.viewSession`, which lets the caller see the session only after GitHub
   * confirms that the caller can read the session's repository.
   */
  async sharedSession(sessionId: string): Promise<ReviewSessionRecord | null> {
    const row = await this.db.one<SessionRow>(`${SESSION_SELECT} WHERE s.id = $1`, [sessionId])
    return row ? rowToSession(row) : null
  }

  /** Whether the session holds any thread or any walkthrough. */
  async hasWork(userId: string, sessionId: string): Promise<boolean> {
    const row = await this.db.one(
      `SELECT 1 FROM sessions s WHERE s.id = $1 AND s.user_id = $2
         AND (EXISTS (SELECT 1 FROM threads WHERE session_id = s.id) OR EXISTS (SELECT 1 FROM tours WHERE session_id = s.id))`,
      [sessionId, userId],
    )
    return row !== undefined
  }

  /**
   * Copies the review of one user's session into another user's session of the same change, with
   * new ids, in one transaction: every thread with its comments in every status, every walkthrough
   * with its steps, the file groups, the review run's times and note, and the carried-review fields.
   * Posted reviews, live requests, live tokens and poll times stay with the source. An answered or
   * pending question arrives as a plain comment, because its state is read from the source's live
   * requests. A thread the source's user posted to GitHub arrives as a comment that is already on
   * the pull request: its GitHub comment id stays and its submission fields are cleared. A posted
   * thread without a GitHub comment id is copied as it is, still marked as posted, so it is not
   * posted a second time. A draft of a review still pending on GitHub shows to its author only, so
   * it arrives unsent.
   * Copies nothing and answers false when the destination holds any thread or walkthrough.
   */
  async copySessionReview(
    from: { userId: string; sessionId: string },
    to: { userId: string; sessionId: string },
  ): Promise<boolean> {
    return this.db.transaction(async tx => {
      // The lock comes first and the check after it, in its own statement, so that a second copy that waited for
      // the lock sees what the first one wrote.
      const locked = await tx.one<{ id: string }>(
        'SELECT id FROM sessions WHERE id = $1 AND user_id = $2 FOR UPDATE',
        [to.sessionId, to.userId],
      )
      const destination =
        locked &&
        (await tx.one<{ id: string }>(
          `SELECT s.id FROM sessions s WHERE s.id = $1
           AND NOT EXISTS (SELECT 1 FROM threads WHERE session_id = s.id)
           AND NOT EXISTS (SELECT 1 FROM tours WHERE session_id = s.id)`,
          [to.sessionId],
        ))
      const source = await tx.one<SessionRow>(
        'SELECT * FROM sessions WHERE id = $1 AND user_id = $2',
        [from.sessionId, from.userId],
      )
      if (!destination || !source || from.sessionId === to.sessionId) {
        return false
      }
      // A review that is still running stays the owner's agent's work: the copy holds what it has left so far, with no
      // review under way, so that the copier's own agent can be asked.
      const finished = source.review_finished_at !== null
      await tx.query(
        `UPDATE sessions SET file_groups = $1::jsonb, review_started_at = $2, review_finished_at = $3, review_note = $4,
           update_from_sha = $5, steps_removed = $6, edited_at = $9
         WHERE id = $7 AND user_id = $8`,
        [
          source.file_groups === null ? null : JSON.stringify(source.file_groups),
          finished ? source.review_started_at : null,
          source.review_finished_at,
          finished ? source.review_note : '',
          source.update_from_sha,
          source.steps_removed,
          to.sessionId,
          to.userId,
          Date.now(),
        ],
      )
      const stepIds = await copyTours(tx, from, to)
      await copyThreads(tx, from, to, stepIds)
      return true
    })
  }

  async listSessions(
    userId: string,
    filter: { owner?: string; repo?: string; limit?: number } = {},
  ): Promise<ListedSession[]> {
    const byRepo = filter.owner && filter.repo
    const rows = await this.db.query<SessionRow & { last_activity: number }>(
      `SELECT ${SESSION_COLUMNS}, ${SESSION_LAST_ACTIVITY} AS last_activity ${SESSION_FROM} WHERE s.user_id = $1
       ${byRepo ? 'AND lower(r.owner) = lower($3) AND lower(r.name) = lower($4)' : ''}
       ORDER BY s.created_at DESC, s.seq DESC LIMIT $2`,
      byRepo
        ? [userId, filter.limit ?? 100, filter.owner, filter.repo]
        : [userId, filter.limit ?? 100],
    )
    return rows.map(row => ({
      ...rowToSession(row),
      updatedAt: new Date(row.last_activity).toISOString(),
    }))
  }

  /** Deletes the session with its threads, comments, walkthroughs and agent requests; false when it is not this user's. */
  async deleteSession(userId: string, sessionId: string): Promise<boolean> {
    const deleted = await this.db.one<{ id: string }>(
      'DELETE FROM sessions WHERE id = $1 AND user_id = $2 RETURNING id',
      [sessionId, userId],
    )
    return deleted !== undefined
  }

  /**
   * Deletes the user's sessions last updated before `before`, in epoch milliseconds, and answers their ids. A session
   * whose request an agent holds is kept; a review under way counts as activity, so only a long-abandoned one goes.
   * Each candidate is checked again under a lock on its row, then on its requests. Every write to a session's
   * threads, comments or walkthroughs locks the session row first too, so the check sees what they committed.
   */
  async deleteSessionsNotUpdatedSince(
    userId: string,
    before: number,
    now = Date.now(),
  ): Promise<string[]> {
    const candidates = await this.db.query<{ id: string }>(
      `SELECT s.id FROM sessions s WHERE s.user_id = $1 AND ${SESSION_LAST_ACTIVITY} < $2`,
      [userId, before],
    )
    const deleted: string[] = []
    for (const { id } of candidates) {
      const gone = await this.db.transaction(async tx => {
        await tx.query('SELECT id FROM sessions WHERE id = $1 FOR UPDATE', [id])
        await tx.query('SELECT id FROM live_requests WHERE session_id = $1 FOR UPDATE', [id])
        return tx.one<{ id: string }>(
          `DELETE FROM sessions s WHERE s.id = $1 AND ${SESSION_LAST_ACTIVITY} < $2
             AND NOT EXISTS (SELECT 1 FROM live_requests q WHERE q.session_id = s.id AND q.answered_at IS NULL AND q.claim_expires_at > $3)
           RETURNING s.id`,
          [id, before, now],
        )
      })
      if (gone) {
        deleted.push(gone.id)
      }
    }
    return deleted
  }

  /** The newest session of each of these pull requests that has one, keyed by `prKey`. */
  /** With `openWork`, only sessions still holding open threads count. */
  async latestPrSessions(
    userId: string,
    pulls: { owner: string; repo: string; number: number }[],
    { openWork = false }: { openWork?: boolean } = {},
  ): Promise<Map<string, PrSessionSummary>> {
    const found = new Map<string, PrSessionSummary>()
    if (pulls.length === 0) {
      return found
    }
    const rows = await this.db.query<SessionRow>(
      `SELECT DISTINCT ON (lower(r.owner), lower(r.name), s.pr_number) s.*, r.owner, r.name,
              q.created_at AS review_queued_at, q.claim_expires_at AS review_claim_expires_at
       FROM sessions s JOIN repos r ON r.id = s.repo_id
       LEFT JOIN live_requests q ON q.session_id = s.id AND q.kind = 'review' AND q.answered_at IS NULL
       WHERE s.user_id = $1 AND s.pr_number IS NOT NULL
         AND lower(r.owner) || '/' || lower(r.name) || '#' || s.pr_number = ANY($2::text[])
         ${openWork ? "AND EXISTS (SELECT 1 FROM threads t WHERE t.session_id = s.id AND t.status = 'open')" : ''}
       ORDER BY lower(r.owner), lower(r.name), s.pr_number, s.created_at DESC, s.seq DESC`,
      [userId, pulls.map(pull => prKey(pull.owner, pull.repo, pull.number))],
    )
    for (const row of rows) {
      if (row.pr_number !== null) {
        found.set(prKey(row.owner, row.name, row.pr_number), prSessionSummary(rowToSession(row)))
      }
    }
    return found
  }

  /** The user's newest session of the pull request at this head. */
  async prSessionAt(
    userId: string,
    pull: { owner: string; repo: string; number: number },
    headSha: string,
  ): Promise<ReviewSessionRecord | null> {
    const row = await this.db.one<SessionRow>(
      `${SESSION_SELECT} WHERE s.user_id = $1 AND lower(r.owner) = lower($2) AND lower(r.name) = lower($3) AND s.pr_number = $4 AND s.head_sha = $5
       ORDER BY s.created_at DESC, s.seq DESC LIMIT 1`,
      [userId, pull.owner, pull.repo, pull.number, headSha],
    )
    return row ? rowToSession(row) : null
  }

  /** Earlier sessions of the same pull request, newest first — where carried work comes from. */
  async priorPrSessions(
    userId: string,
    repoId: number,
    prNumber: number,
    excludeId: string,
  ): Promise<ReviewSessionRecord[]> {
    const rows = await this.db.query<SessionRow>(
      `${SESSION_SELECT} WHERE s.user_id = $1 AND s.repo_id = $2 AND s.pr_number = $3 AND s.id != $4
       ORDER BY s.created_at DESC, s.seq DESC`,
      [userId, repoId, prNumber, excludeId],
    )
    return rows.map(rowToSession)
  }

  /** The ids of the user's sessions of this pull request created before `sessionId`, newest first. */
  async earlierPrSessionIds(userId: string, sessionId: string): Promise<string[]> {
    const rows = await this.db.query<{ id: string }>(
      `SELECT p.id FROM sessions p JOIN sessions s ON s.id = $2 AND s.user_id = $1
        WHERE p.user_id = $1 AND p.repo_id = s.repo_id AND p.pr_number = s.pr_number
          AND (p.created_at, p.seq) < (s.created_at, s.seq)
        ORDER BY p.created_at DESC, p.seq DESC`,
      [userId, sessionId],
    )
    return rows.map(row => row.id)
  }

  /**
   * Moves rather than copies, so ids stay stable. Resolved and dismissed threads stay with the
   * commit where they were dealt with. A moved thread records the head it was carried to. The
   * destination, while its own review has not started, records the head of the newest source whose
   * review finished, so the agent knows which review to update; with none, there is nothing to update.
   */
  async moveOpenWork(
    userId: string,
    fromSessionIds: string[],
    toSessionId: string,
  ): Promise<string[]> {
    if (fromSessionIds.length === 0) {
      return []
    }
    return this.db.transaction(async tx => {
      // Every session first, in one order, as cleanup locks a session before what is under it.
      await tx.query(
        'SELECT id FROM sessions WHERE user_id = $1 AND id = ANY($2) ORDER BY id FOR UPDATE',
        [userId, [...fromSessionIds, toSessionId]],
      )
      const moved = await tx.query<{ id: string }>(
        `UPDATE threads SET session_id = $1, carried_head_sha = (SELECT head_sha FROM sessions WHERE id = $1)
          WHERE user_id = $2 AND status = 'open' AND session_id = ANY($3) RETURNING id`,
        [toSessionId, userId, fromSessionIds],
      )
      await tx.query(
        `UPDATE sessions d SET update_from_sha = (
           SELECT p.head_sha FROM sessions p
            WHERE p.user_id = $2 AND p.id = ANY($3) AND p.review_finished_at IS NOT NULL AND p.head_sha <> d.head_sha
            ORDER BY p.created_at DESC, p.seq DESC LIMIT 1)
          WHERE d.id = $1 AND d.user_id = $2 AND d.update_from_sha IS NULL AND d.review_started_at IS NULL`,
        [toSessionId, userId, fromSessionIds],
      )
      await tx.query(
        'UPDATE live_requests SET session_id = $1 WHERE user_id = $2 AND thread_id = ANY($3)',
        [toSessionId, userId, moved.map(row => row.id)],
      )
      const tours = await tx.query<{ id: string }>(
        'UPDATE tours SET session_id = $1 WHERE user_id = $2 AND session_id = ANY($3) RETURNING id',
        [toSessionId, userId, fromSessionIds],
      )
      // The newest source's groups, unless the destination has its own already. An example's lines
      // were of the old head and may show other code at the new one, so it stays behind.
      const grouped = await tx.query<{ id: string }>(
        `UPDATE sessions SET file_groups = (
           SELECT (SELECT jsonb_agg(g.value - 'example' ORDER BY g.ordinality)
                     FROM jsonb_array_elements(file_groups) WITH ORDINALITY AS g(value, ordinality))
             FROM sessions WHERE user_id = $2 AND id = ANY($3) AND file_groups IS NOT NULL
            ORDER BY created_at DESC, seq DESC LIMIT 1)
          WHERE id = $1 AND user_id = $2 AND file_groups IS NULL AND EXISTS (
            SELECT 1 FROM sessions WHERE user_id = $2 AND id = ANY($3) AND file_groups IS NOT NULL)
          RETURNING id`,
        [toSessionId, userId, fromSessionIds],
      )
      // Carried work keeps its own old times, so the destination would otherwise look as old as its sources.
      if (moved.length > 0 || tours.length > 0 || grouped.length > 0) {
        await tx.query('UPDATE sessions SET edited_at = $1 WHERE id = $2', [
          Date.now(),
          toSessionId,
        ])
      }
      return moved.map(row => row.id)
    })
  }

  /** Replaces the session's groups; null clears them. */
  async setFileGroups(
    userId: string,
    sessionId: string,
    groups: FileGroup[] | null,
  ): Promise<void> {
    await this.db.query(
      'UPDATE sessions SET file_groups = $1::jsonb, edited_at = $4 WHERE id = $2 AND user_id = $3',
      [groups === null ? null : JSON.stringify(groups), sessionId, userId, Date.now()],
    )
  }

  /** Replaces the session's last posted review. */
  async recordPostedReview(
    userId: string,
    sessionId: string,
    posted: { id: number; url: string | null; event: PostedReviewEvent },
  ): Promise<void> {
    await this.db.query(
      `UPDATE sessions SET posted_review_id = $1, posted_review_url = $2, posted_review_event = $3, posted_review_at = $4
       WHERE id = $5 AND user_id = $6`,
      [posted.id, posted.url, posted.event, new Date().toISOString(), sessionId, userId],
    )
  }

  /**
   * GitHub's ids of the user's pending reviews that concern this session: the one posted from it,
   * and the ones its threads are drafts of, which may have been posted from an older session.
   */
  async pendingReviewIds(userId: string, sessionId: string): Promise<number[]> {
    const rows = await this.db.query<{ id: number }>(
      `SELECT posted_review_id AS id FROM sessions
        WHERE id = $1 AND user_id = $2 AND posted_review_event = 'PENDING' AND posted_review_id IS NOT NULL
       UNION
       SELECT submitted_review_id AS id FROM threads
        WHERE session_id = $1 AND user_id = $2 AND submitted_pending AND submitted_review_id IS NOT NULL`,
      [sessionId, userId],
    )
    return rows.map(row => row.id)
  }

  /**
   * Forgets a pending review the reader discarded on GitHub: every session's record of it, and the
   * sent marks of its drafts wherever they are now, so they can be posted again.
   */
  async forgetPostedReview(userId: string, reviewId: number): Promise<void> {
    await this.db.transaction(async tx => {
      await tx.query(
        `UPDATE threads SET ${UNSENT} WHERE user_id = $1 AND submitted_review_id = $2 AND submitted_pending`,
        [userId, reviewId],
      )
      await tx.query(
        `UPDATE sessions SET posted_review_id = NULL, posted_review_url = NULL, posted_review_event = NULL, posted_review_at = NULL
         WHERE user_id = $1 AND posted_review_id = $2`,
        [userId, reviewId],
      )
    })
  }

  /**
   * Marks a review submitted on GitHub: its drafts are sent for good, and the sessions it was posted
   * from take the verdict and page, when GitHub's state names a verdict.
   */
  async settlePostedReview(
    userId: string,
    reviewId: number,
    verdict: { url: string | null; event: PostedReviewEvent } | null,
  ): Promise<void> {
    await this.db.transaction(async tx => {
      await tx.query(
        'UPDATE threads SET submitted_pending = false WHERE user_id = $1 AND submitted_review_id = $2',
        [userId, reviewId],
      )
      if (verdict) {
        await tx.query(
          'UPDATE sessions SET posted_review_url = $1, posted_review_event = $2 WHERE user_id = $3 AND posted_review_id = $4',
          [verdict.url, verdict.event, userId, reviewId],
        )
      }
    })
  }

  /**
   * Clears the sent marks of the review's drafts whose comment is not among `keptCommentIds`: the
   * reader deleted it on GitHub. A draft sent without a known comment id cannot be told apart, so it stays marked.
   */
  async unmarkDeletedDrafts(
    userId: string,
    reviewId: number,
    keptCommentIds: number[],
  ): Promise<void> {
    await this.db.query(
      `UPDATE threads SET ${UNSENT}
       WHERE user_id = $1 AND submitted_review_id = $2 AND submitted_pending
         AND github_comment_id IS NOT NULL AND NOT (github_comment_id = ANY($3::bigint[]))`,
      [userId, reviewId, keptCommentIds],
    )
  }

  async startReview(userId: string, sessionId: string, note: string): Promise<void> {
    await this.db.query(
      'UPDATE sessions SET review_started_at = $1, review_finished_at = NULL, review_note = $2 WHERE id = $3 AND user_id = $4',
      [new Date().toISOString(), note, sessionId, userId],
    )
  }

  async finishReview(userId: string, sessionId: string): Promise<void> {
    await this.db.query(
      'UPDATE sessions SET review_finished_at = $1 WHERE id = $2 AND user_id = $3 AND review_started_at IS NOT NULL',
      [new Date().toISOString(), sessionId, userId],
    )
  }

  async createThread(input: {
    userId: string
    sessionId: string
    filePath: string
    side: CommentSide
    startLine: number
    endLine: number
    body: string
    author: CommentAuthor
    anchorContent?: string | null
    kind?: CommentKind
    githubCommentId?: number | null
    /** A step of a walkthrough of this session; any other id throws `UnknownStepError`. */
    stepId?: string
    /** When the first comment was written, for one written elsewhere first; now by default. */
    createdAt?: string
  }): Promise<CommentThread> {
    const threadId = randomUUID()
    const now = input.createdAt ?? new Date().toISOString()
    await this.db.transaction(async tx => {
      await touchSession(tx, input.userId, 'SELECT $1::text', input.sessionId)
      if (
        input.stepId !== undefined &&
        !(await stepInSession(tx, input.userId, input.sessionId, input.stepId))
      ) {
        throw new UnknownStepError(`Step ${input.stepId} is not in a walkthrough of this session`)
      }
      await tx.query(
        `INSERT INTO threads (id, user_id, session_id, file_path, side, start_line, end_line, anchor_content, github_comment_id,
           tour_step_id, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $11)`,
        [
          threadId,
          input.userId,
          input.sessionId,
          input.filePath,
          input.side,
          input.startLine,
          input.endLine,
          input.anchorContent ?? null,
          input.githubCommentId ?? null,
          input.stepId ?? null,
          now,
        ],
      )
      await insertComment(
        tx,
        input.userId,
        threadId,
        input.author,
        input.body,
        input.kind ?? 'review',
        now,
      )
    })
    return (await this.getThread(input.userId, threadId))!
  }

  private async commentsFor(
    threadIds: string[],
    now = Date.now(),
  ): Promise<Map<string, Comment[]>> {
    const map = new Map<string, Comment[]>()
    if (threadIds.length === 0) {
      return map
    }
    const rows = await this.db.query<CommentRow>(
      `SELECT c.*, CASE WHEN r.id IS NULL THEN NULL WHEN r.answered_at IS NOT NULL THEN 'answered'
                         WHEN r.claim_expires_at > $2 THEN 'working' ELSE 'pending' END AS ask
         FROM comments c LEFT JOIN live_requests r ON r.comment_id = c.id
        WHERE c.thread_id = ANY($1) ORDER BY c.seq ASC`,
      [threadIds, now],
    )
    for (const row of rows) {
      const list = map.get(row.thread_id) ?? []
      list.push(rowToComment(row))
      map.set(row.thread_id, list)
    }
    return map
  }

  async getThread(userId: string, idOrPrefix: string): Promise<CommentThread | null> {
    const id = await this.resolveId('threads', userId, idOrPrefix)
    if (!id) {
      return null
    }
    const row = await this.db.one<ThreadRow>(
      `${THREAD_SELECT} WHERE t.id = $1 AND t.user_id = $2`,
      [id, userId],
    )
    if (!row) {
      return null
    }
    return rowToThread(row, (await this.commentsFor([row.id])).get(row.id) ?? [])
  }

  async threadsForSession(
    userId: string,
    sessionId: string,
    status?: ThreadStatus,
  ): Promise<CommentThread[]> {
    const rows = status
      ? await this.db.query<ThreadRow>(
          `${THREAD_SELECT} WHERE t.user_id = $1 AND t.session_id = $2 AND t.status = $3 ORDER BY t.seq ASC`,
          [userId, sessionId, status],
        )
      : await this.db.query<ThreadRow>(
          `${THREAD_SELECT} WHERE t.user_id = $1 AND t.session_id = $2 ORDER BY t.seq ASC`,
          [userId, sessionId],
        )
    const comments = await this.commentsFor(rows.map(row => row.id))
    return rows.map(row => rowToThread(row, comments.get(row.id) ?? []))
  }

  /** What there is to decide and to read in each of the user's sessions, loaded for all of them at once. */
  async reviewFacts(userId: string, sessionIds: string[]): Promise<Map<string, ReviewFacts>> {
    const facts = new Map<string, ReviewFacts>(
      sessionIds.map(id => [id, { threads: [], activeTour: null }]),
    )
    if (sessionIds.length === 0) {
      return facts
    }
    const [threads, comments, tours] = await Promise.all([
      this.db.query<
        Pick<
          ThreadRow,
          | 'id'
          | 'session_id'
          | 'file_path'
          | 'status'
          | 'submitted_at'
          | 'github_comment_id'
          | 'revised_head_sha'
          | 'seen_comment_id'
        >
      >(
        `SELECT id, session_id, file_path, status, submitted_at, github_comment_id, revised_head_sha, seen_comment_id
           FROM threads WHERE user_id = $1 AND session_id = ANY($2)`,
        [userId, sessionIds],
      ),
      this.db.query<Pick<CommentRow, 'id' | 'thread_id' | 'author_type' | 'kind' | 'created_at'>>(
        `SELECT c.id, c.thread_id, c.author_type, c.kind, c.created_at FROM comments c JOIN threads t ON t.id = c.thread_id
          WHERE t.user_id = $1 AND t.session_id = ANY($2) ORDER BY c.seq ASC`,
        [userId, sessionIds],
      ),
      this.db.query<{ id: string; sessionId: string; createdAt: string }>(
        `SELECT id, session_id AS "sessionId", created_at AS "createdAt" FROM tours
          WHERE user_id = $1 AND session_id = ANY($2) ORDER BY seq ASC`,
        [userId, sessionIds],
      ),
    ])
    const commentsByThread = Map.groupBy(comments, comment => comment.thread_id)
    for (const row of threads) {
      facts.get(row.session_id)?.threads.push({
        id: row.id,
        filePath: row.file_path,
        status: isThreadStatus(row.status) ? row.status : 'open',
        submittedAt: row.submitted_at,
        githubCommentId: row.github_comment_id,
        revision: row.revised_head_sha,
        seenCommentId: row.seen_comment_id,
        comments: (commentsByThread.get(row.id) ?? []).map(comment => ({
          id: comment.id,
          kind: isCommentKind(comment.kind) ? comment.kind : 'review',
          author: { type: authorType(comment.author_type) },
          createdAt: comment.created_at,
        })),
      })
    }
    const stepsByTour = new Map<string, StepFacts[]>()
    for (const [sessionId, ofSession] of Map.groupBy(tours, tour => tour.sessionId)) {
      const session = facts.get(sessionId)
      const active = pickActiveTour(ofSession)
      if (session && active) {
        session.activeTour = { steps: [] }
        stepsByTour.set(active.id, session.activeTour.steps)
      }
    }
    if (stepsByTour.size > 0) {
      const steps = await this.db.query<
        Pick<TourStepRow, 'id' | 'tour_id' | 'kind' | 'change' | 'changed_head_sha' | 'created_at'>
      >(
        'SELECT id, tour_id, kind, change, changed_head_sha, created_at FROM tour_steps WHERE tour_id = ANY($1)',
        [[...stepsByTour.keys()]],
      )
      for (const row of steps) {
        stepsByTour.get(row.tour_id)?.push({
          id: row.id,
          kind: isTourStepKind(row.kind) ? row.kind : 'stop',
          revision: stepRevision(row),
          createdAt: row.created_at,
        })
      }
    }
    return facts
  }

  // oxlint-disable-next-line max-params -- positional parameters predate the rule; an options object is a separate change
  async addReply(
    userId: string,
    threadId: string,
    body: string,
    author: CommentAuthor,
    kind: CommentKind = 'review',
    now = new Date().toISOString(),
  ): Promise<Comment> {
    const id = await this.db.transaction(async tx => {
      await touchSession(tx, userId, 'SELECT session_id FROM threads WHERE id = $1', threadId)
      const commentId = await insertComment(tx, userId, threadId, author, body, kind, now)
      // A person answering a finding reopens it; an agent's note on it does not.
      await tx.query(
        `UPDATE threads SET updated_at = $1${author.type === 'user' ? ", status = 'open'" : ''} WHERE id = $2 AND user_id = $3`,
        [now, threadId, userId],
      )
      return commentId
    })
    return rowToComment(
      (await this.db.one<CommentRow>('SELECT * FROM comments WHERE id = $1', [id]))!,
    )
  }

  /**
   * Keeps that the user has seen this answer in their thread, unless they have seen a later one, as
   * in another tab. It is a read, so the session does not count as updated.
   */
  async markAnswerSeen(userId: string, threadId: string, commentId: string): Promise<void> {
    await this.db.query(
      `UPDATE threads t SET seen_comment_id = c.id FROM comments c
        WHERE t.id = $1 AND t.user_id = $2 AND c.id = $3 AND c.thread_id = t.id
          AND NOT EXISTS (SELECT 1 FROM comments s WHERE s.id = t.seen_comment_id AND s.seq > c.seq)`,
      [threadId, userId, commentId],
    )
  }

  async updateThreadStatus(
    userId: string,
    threadId: string,
    status: ThreadStatus,
    summary?: string,
    summaryAuthor?: CommentAuthor,
  ): Promise<void> {
    const now = new Date().toISOString()
    await this.db.transaction(async tx => {
      await touchSession(tx, userId, 'SELECT session_id FROM threads WHERE id = $1', threadId, null)
      const updated = await tx.one(
        'UPDATE threads SET status = $1, updated_at = $2 WHERE id = $3 AND user_id = $4 RETURNING id',
        [status, now, threadId, userId],
      )
      if (updated && summary && summaryAuthor) {
        await insertComment(tx, userId, threadId, summaryAuthor, summary, 'review', now)
      }
    })
  }

  async updateThreadLines(
    userId: string,
    threadId: string,
    startLine: number,
    endLine: number,
  ): Promise<void> {
    await this.db.query(
      'UPDATE threads SET start_line = $1, end_line = $2 WHERE id = $3 AND user_id = $4',
      [startLine, endLine, threadId, userId],
    )
  }

  async updateThreadPath(userId: string, threadId: string, filePath: string): Promise<void> {
    await this.db.query('UPDATE threads SET file_path = $1 WHERE id = $2 AND user_id = $3', [
      filePath,
      threadId,
      userId,
    ])
  }

  /** Puts the thread on other lines of the new side, with the code it is now about. */
  async moveThreadAnchor(
    userId: string,
    threadId: string,
    anchor: { startLine: number; endLine: number; anchorContent: string | null },
  ): Promise<void> {
    await this.db.query(
      "UPDATE threads SET side = 'new', start_line = $1, end_line = $2, anchor_content = $3 WHERE id = $4 AND user_id = $5",
      [anchor.startLine, anchor.endLine, anchor.anchorContent, threadId, userId],
    )
  }

  /**
   * Records the agent's verdict on a finding at `headSha`. `previousBody` is the finding's wording
   * before a `changed` verdict rewords it; the first one given at a head is kept, so the reader sees
   * the wording they read before the update. A `changed` verdict also makes `headSha` the finding's
   * revision, which later verdicts and carries keep.
   */
  async recordRecheck(
    userId: string,
    threadId: string,
    recheck: {
      verdict: RecheckVerdict
      note: string | null
      previousBody: string | null
      headSha: string
    },
  ): Promise<void> {
    await this.db.transaction(async tx => {
      await touchSession(tx, userId, 'SELECT session_id FROM threads WHERE id = $1', threadId)
      await tx.query(
        `UPDATE threads SET recheck_verdict = $1, recheck_note = $2,
           recheck_previous_body = COALESCE(CASE WHEN recheck_head_sha = $4 THEN recheck_previous_body END, $3),
           recheck_head_sha = $4,
           revised_head_sha = CASE WHEN $1 = 'changed' THEN $4 ELSE revised_head_sha END
         WHERE id = $5 AND user_id = $6`,
        [recheck.verdict, recheck.note, recheck.previousBody, recheck.headSha, threadId, userId],
      )
    })
  }

  /** The verdict stored for the thread at `headSha`, whether or not the thread is still at that head. */
  async recheckAt(
    userId: string,
    threadId: string,
    headSha: string,
  ): Promise<RecheckVerdict | null> {
    const row = await this.db.one<{ recheck_verdict: string | null }>(
      'SELECT recheck_verdict FROM threads WHERE id = $1 AND user_id = $2 AND recheck_head_sha = $3',
      [threadId, userId, headSha],
    )
    return row && isRecheckVerdict(row.recheck_verdict) ? row.recheck_verdict : null
  }

  /** Whether `sha` is the head of one of the user's sessions of this pull request. */
  async isPrSessionHead(
    userId: string,
    repoId: number,
    prNumber: number,
    sha: string,
  ): Promise<boolean> {
    const row = await this.db.one(
      'SELECT 1 FROM sessions WHERE user_id = $1 AND repo_id = $2 AND pr_number = $3 AND head_sha = $4 LIMIT 1',
      [userId, repoId, prNumber, sha],
    )
    return row !== undefined
  }

  /** The ids among these whose findings are already on the pull request. */
  async threadsOnTheForge(userId: string, threadIds: string[]): Promise<Set<string>> {
    if (threadIds.length === 0) {
      return new Set()
    }
    const rows = await this.db.query<{ id: string }>(
      `SELECT id FROM threads WHERE user_id = $1 AND id = ANY($2)
         AND (submitted_at IS NOT NULL OR github_comment_id IS NOT NULL)`,
      [userId, threadIds],
    )
    return new Set(rows.map(row => row.id))
  }

  async markThreadsSubmitted(
    userId: string,
    sent: { threadId: string; body?: string; githubCommentId?: number }[],
    submittedIn: {
      reviewUrl: string | null
      headSha: string
      review?: { id: number; pending: boolean }
    },
  ): Promise<void> {
    const now = new Date().toISOString()
    const { reviewUrl, headSha, review } = submittedIn
    for (const entry of sent) {
      await this.db.query(
        `UPDATE threads SET submitted_at = $1, submitted_review_url = $2, submitted_head_sha = $3,
           submitted_body = COALESCE($4, submitted_body), github_comment_id = COALESCE($5, github_comment_id),
           submitted_review_id = $6, submitted_pending = $7
         WHERE id = $8 AND user_id = $9`,
        [
          now,
          reviewUrl,
          headSha,
          entry.body ?? null,
          entry.githubCommentId ?? null,
          review?.id ?? null,
          review?.pending ?? false,
          entry.threadId,
          userId,
        ],
      )
    }
  }

  async setThreadForgeComment(
    userId: string,
    threadId: string,
    githubCommentId: number,
  ): Promise<void> {
    await this.db.query(
      'UPDATE threads SET github_comment_id = $1 WHERE id = $2 AND user_id = $3',
      [githubCommentId, threadId, userId],
    )
  }

  async deleteThread(userId: string, threadId: string): Promise<void> {
    await this.db.transaction(async tx => {
      await touchSession(tx, userId, 'SELECT session_id FROM threads WHERE id = $1', threadId)
      await tx.query('DELETE FROM threads WHERE id = $1 AND user_id = $2', [threadId, userId])
    })
  }

  async deleteThreadsForSession(userId: string, sessionId: string): Promise<void> {
    await this.db.transaction(async tx => {
      await touchSession(tx, userId, 'SELECT $1::text', sessionId)
      await tx.query('DELETE FROM threads WHERE session_id = $1 AND user_id = $2', [
        sessionId,
        userId,
      ])
    })
  }

  /** The comment, with the thread and session it sits in, if it is this user's. */
  async findComment(
    userId: string,
    idOrPrefix: string,
  ): Promise<{ comment: Comment; threadId: string; sessionId: string } | null> {
    const id = await this.resolveId('comments', userId, idOrPrefix)
    if (!id) {
      return null
    }
    const row = await this.db.one<CommentRow & { session_id: string }>(
      `SELECT c.*, t.session_id FROM comments c JOIN threads t ON t.id = c.thread_id
        WHERE c.id = $1 AND c.user_id = $2`,
      [id, userId],
    )
    return row
      ? { comment: rowToComment(row), threadId: row.thread_id, sessionId: row.session_id }
      : null
  }

  async editComment(userId: string, commentId: string, body: string): Promise<void> {
    await this.db.transaction(async tx => {
      await touchSession(
        tx,
        userId,
        'SELECT t.session_id FROM comments c JOIN threads t ON t.id = c.thread_id WHERE c.id = $1',
        commentId,
      )
      await tx.query('UPDATE comments SET body = $1 WHERE id = $2 AND user_id = $3', [
        body,
        commentId,
        userId,
      ])
    })
  }

  /**
   * The last comment of a thread takes the thread with it: an empty thread renders as nothing. When
   * the answer seen last is deleted, the comment before it takes its place, so that no older answer
   * counts as unread.
   */
  async deleteComment(userId: string, commentId: string): Promise<void> {
    await this.db.transaction(async tx => {
      await touchSession(
        tx,
        userId,
        'SELECT t.session_id FROM comments c JOIN threads t ON t.id = c.thread_id WHERE c.id = $1',
        commentId,
      )
      const deleted = await tx.one<{ thread_id: string; seq: number }>(
        'DELETE FROM comments WHERE id = $1 AND user_id = $2 RETURNING thread_id, seq',
        [commentId, userId],
      )
      if (deleted) {
        await tx.query(
          `UPDATE threads SET seen_comment_id =
             (SELECT id FROM comments WHERE thread_id = $1 AND seq < $2 ORDER BY seq DESC LIMIT 1)
            WHERE id = $1 AND user_id = $3 AND seen_comment_id = $4`,
          [deleted.thread_id, deleted.seq, userId, commentId],
        )
        await tx.query(
          'DELETE FROM threads WHERE id = $1 AND user_id = $2 AND NOT EXISTS (SELECT 1 FROM comments WHERE thread_id = $1)',
          [deleted.thread_id, userId],
        )
      }
    })
  }

  async createTour(userId: string, sessionId: string, topic: string, body: string): Promise<Tour> {
    const id = randomUUID()
    await this.db.query(
      'INSERT INTO tours (id, user_id, session_id, topic, body, created_at) VALUES ($1, $2, $3, $4, $5, $6)',
      [id, userId, sessionId, topic, body, new Date().toISOString()],
    )
    return (await this.getTour(userId, id))!
  }

  async getTour(userId: string, idOrPrefix: string): Promise<Tour | null> {
    const id = await this.resolveId('tours', userId, idOrPrefix)
    if (!id) {
      return null
    }
    const row = await this.db.one<TourRow & { session_head_sha: string }>(
      'SELECT t.*, s.head_sha AS session_head_sha FROM tours t JOIN sessions s ON s.id = t.session_id WHERE t.id = $1 AND t.user_id = $2',
      [id, userId],
    )
    if (!row) {
      return null
    }
    const steps = await this.db.query<TourStepRow>(
      'SELECT * FROM tour_steps WHERE tour_id = $1 ORDER BY sort_order ASC',
      [row.id],
    )
    return rowToTour(
      row,
      steps.map(step => rowToStep(step, row.session_head_sha)),
    )
  }

  async toursForSession(userId: string, sessionId: string): Promise<Tour[]> {
    const rows = await this.db.query<TourRow & { session_head_sha: string }>(
      `SELECT t.*, s.head_sha AS session_head_sha FROM tours t JOIN sessions s ON s.id = t.session_id
        WHERE t.user_id = $1 AND t.session_id = $2 ORDER BY t.seq ASC`,
      [userId, sessionId],
    )
    if (rows.length === 0) {
      return []
    }
    const steps = await this.db.query<TourStepRow>(
      'SELECT * FROM tour_steps WHERE tour_id = ANY($1) ORDER BY sort_order ASC',
      [rows.map(row => row.id)],
    )
    return rows.map(row =>
      rowToTour(
        row,
        steps
          .filter(step => step.tour_id === row.id)
          .map(step => rowToStep(step, row.session_head_sha)),
      ),
    )
  }

  /**
   * Adds the step last, or right after the step `afterId` names. `changedAt`, the session's head
   * while its carried review is updated, marks the step as new at that head.
   */
  async addTourStep(
    userId: string,
    tourId: string,
    step: {
      filePath: string
      startLine: number
      endLine: number
      body: string
      annotation: string
      kind?: TourStepKind
    },
    placement: { afterId?: string; changedAt?: string | null } = {},
  ): Promise<TourStep> {
    const id = randomUUID()
    await this.db.transaction(async tx => {
      await touchSession(tx, userId, 'SELECT session_id FROM tours WHERE id = $1', tourId, null)
      let sortOrder: number
      if (placement.afterId === undefined) {
        const last = await tx.one<{ n: number | null }>(
          'SELECT MAX(sort_order) AS n FROM tour_steps WHERE tour_id = $1',
          [tourId],
        )
        sortOrder = (last?.n ?? 0) + 1
      } else {
        const after = await tx.one<{ sort_order: number }>(
          'SELECT sort_order FROM tour_steps WHERE id = $1 AND tour_id = $2 AND user_id = $3',
          [placement.afterId, tourId, userId],
        )
        if (!after) {
          throw new Error(`Step ${placement.afterId} is not in this walkthrough`)
        }
        await tx.query(
          'UPDATE tour_steps SET sort_order = sort_order + 1 WHERE tour_id = $1 AND sort_order > $2',
          [tourId, after.sort_order],
        )
        sortOrder = after.sort_order + 1
      }
      await tx.query(
        `INSERT INTO tour_steps (id, user_id, tour_id, sort_order, file_path, start_line, end_line, body, annotation, kind, created_at, changed_head_sha, change)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
        [
          id,
          userId,
          tourId,
          sortOrder,
          step.filePath,
          step.startLine,
          step.endLine,
          step.body,
          step.annotation,
          step.kind ?? 'stop',
          new Date().toISOString(),
          placement.changedAt ?? null,
          placement.changedAt ? 'new' : null,
        ],
      )
    })
    const added = await this.getTourStep(userId, id)
    if (!added) {
      throw new Error(`Step ${id} vanished after it was added`)
    }
    return added
  }

  async getTourStep(userId: string, idOrPrefix: string): Promise<TourStep | null> {
    const id = await this.resolveId('tour_steps', userId, idOrPrefix)
    if (!id) {
      return null
    }
    const row = await this.db.one<TourStepRow & { session_head_sha: string }>(
      `SELECT st.*, s.head_sha AS session_head_sha FROM tour_steps st
         JOIN tours t ON t.id = st.tour_id JOIN sessions s ON s.id = t.session_id
        WHERE st.id = $1 AND st.user_id = $2`,
      [id, userId],
    )
    return row ? rowToStep(row, row.session_head_sha) : null
  }

  /**
   * Changes what is given and keeps the rest. `changedAt` marks the step as changed at that head,
   * unless it was added at that head, which it then stays.
   */
  async amendTourStep(
    userId: string,
    stepId: string,
    changes: {
      filePath: string
      startLine: number
      endLine: number
      body: string
      annotation: string
    },
    changedAt: string | null,
  ): Promise<void> {
    await this.db.transaction(async tx => {
      await touchSession(
        tx,
        userId,
        'SELECT t.session_id FROM tour_steps st JOIN tours t ON t.id = st.tour_id WHERE st.id = $1',
        stepId,
      )
      await tx.query(
        `UPDATE tour_steps SET file_path = $1, start_line = $2, end_line = $3, body = $4, annotation = $5,
           change = CASE WHEN $6::text IS NULL THEN change WHEN changed_head_sha = $6 AND change = 'new' THEN 'new' ELSE 'changed' END,
           changed_head_sha = COALESCE($6, changed_head_sha)
         WHERE id = $7 AND user_id = $8`,
        [
          changes.filePath,
          changes.startLine,
          changes.endLine,
          changes.body,
          changes.annotation,
          changedAt,
          stepId,
          userId,
        ],
      )
    })
  }

  /**
   * The steps after it move up, so the order stays without gaps. `removedAt`, the session's head
   * while its carried review is updated, counts the removal on that session, unless the step was
   * added at that head.
   */
  async deleteTourStep(
    userId: string,
    stepId: string,
    removedAt: string | null = null,
  ): Promise<void> {
    await this.db.transaction(async tx => {
      await touchSession(
        tx,
        userId,
        'SELECT t.session_id FROM tour_steps st JOIN tours t ON t.id = st.tour_id WHERE st.id = $1',
        stepId,
      )
      const deleted = await tx.one<{
        tour_id: string
        sort_order: number
        changed_head_sha: string | null
        change: string | null
      }>(
        'DELETE FROM tour_steps WHERE id = $1 AND user_id = $2 RETURNING tour_id, sort_order, changed_head_sha, change',
        [stepId, userId],
      )
      if (!deleted) {
        return
      }
      await tx.query(
        'UPDATE tour_steps SET sort_order = sort_order - 1 WHERE tour_id = $1 AND sort_order > $2',
        [deleted.tour_id, deleted.sort_order],
      )
      const addedThen = deleted.change === 'new' && deleted.changed_head_sha === removedAt
      if (removedAt !== null && !addedThen) {
        await tx.query(
          `UPDATE sessions SET steps_removed = steps_removed + 1
            WHERE user_id = $1 AND head_sha = $2 AND id = (SELECT session_id FROM tours WHERE id = $3)`,
          [userId, removedAt, deleted.tour_id],
        )
      }
    })
  }

  async updateTourStatus(userId: string, tourId: string, status: TourStatus): Promise<void> {
    await this.db.transaction(async tx => {
      await touchSession(tx, userId, 'SELECT session_id FROM tours WHERE id = $1', tourId)
      await tx.query('UPDATE tours SET status = $1 WHERE id = $2 AND user_id = $3', [
        status,
        tourId,
        userId,
      ])
    })
  }

  async deleteTour(userId: string, tourId: string): Promise<void> {
    await this.db.transaction(async tx => {
      await touchSession(tx, userId, 'SELECT session_id FROM tours WHERE id = $1', tourId)
      await tx.query('DELETE FROM tours WHERE id = $1 AND user_id = $2', [tourId, userId])
    })
  }
}

interface SessionOf {
  userId: string
  sessionId: string
}

/**
 * For `copySessionReview`: the threads and their comments, in their order, under new ids. A thread
 * keeps its step by the step's new id in `stepIds`, from `copyTours`.
 */
async function copyThreads(
  tx: Queryable,
  from: SessionOf,
  to: SessionOf,
  stepIds: Map<string, string>,
): Promise<void> {
  const threads = await tx.query<ThreadRow>(
    'SELECT * FROM threads WHERE session_id = $1 AND user_id = $2 ORDER BY seq ASC',
    [from.sessionId, from.userId],
  )
  if (threads.length === 0) {
    return
  }
  const comments = await tx.query<CommentRow>(
    'SELECT * FROM comments WHERE thread_id = ANY($1) AND user_id = $2 ORDER BY seq ASC',
    [threads.map(thread => thread.id), from.userId],
  )
  // The two reads are separate statements. A thread deleted or created between them has no comments here and is
  // left out, so the copy never holds an empty thread.
  const lastComments = new Map(comments.map(comment => [comment.thread_id, comment.id]))
  const newIds = new Map<string, string>()
  const newCommentIds = new Map(comments.map(comment => [comment.id, randomUUID()]))
  for (const thread of threads) {
    const lastComment = lastComments.get(thread.id)
    if (lastComment === undefined) {
      continue
    }
    const id = randomUUID()
    newIds.set(thread.id, id)
    // A thread the owner posted whose GitHub comment is known is, for the copier, a comment on the pull request.
    // One without a known comment, such as the general thread, stays marked as posted, so it is not posted again.
    const posted = thread.submitted_at !== null && thread.github_comment_id !== null
    const unsent = posted || thread.submitted_pending
    await tx.query(
      `INSERT INTO threads (id, user_id, session_id, file_path, side, start_line, end_line, status, anchor_content,
         submitted_at, submitted_review_url, submitted_head_sha, submitted_body, github_comment_id,
         carried_head_sha, recheck_verdict, recheck_note, recheck_previous_body, recheck_head_sha, revised_head_sha,
         tour_step_id, seen_comment_id, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24)`,
      [
        id,
        to.userId,
        to.sessionId,
        thread.file_path,
        thread.side,
        thread.start_line,
        thread.end_line,
        thread.status,
        thread.anchor_content,
        unsent ? null : thread.submitted_at,
        unsent ? null : thread.submitted_review_url,
        unsent ? null : thread.submitted_head_sha,
        unsent ? null : thread.submitted_body,
        thread.submitted_pending ? null : thread.github_comment_id,
        thread.carried_head_sha,
        thread.recheck_verdict,
        thread.recheck_note,
        thread.recheck_previous_body,
        thread.recheck_head_sha,
        thread.revised_head_sha,
        thread.tour_step_id === null ? null : (stepIds.get(thread.tour_step_id) ?? null),
        // The questions were the owner's, so no answer in the copy waits for the copier.
        newCommentIds.get(lastComment),
        thread.created_at,
        thread.updated_at,
      ],
    )
  }
  for (const comment of comments) {
    const threadId = newIds.get(comment.thread_id)
    if (threadId === undefined) {
      continue
    }
    await tx.query(
      `INSERT INTO comments (id, user_id, thread_id, author_name, author_type, body, kind, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [
        newCommentIds.get(comment.id),
        to.userId,
        threadId,
        comment.author_name,
        comment.author_type,
        comment.body,
        comment.kind,
        comment.created_at,
      ],
    )
  }
}

/**
 * For `copySessionReview`: the walkthroughs and their steps, in their order, under new ids. Answers
 * each copied step's new id by its old one.
 */
async function copyTours(
  tx: Queryable,
  from: SessionOf,
  to: SessionOf,
): Promise<Map<string, string>> {
  const stepIds = new Map<string, string>()
  const tours = await tx.query<TourRow>(
    'SELECT * FROM tours WHERE session_id = $1 AND user_id = $2 ORDER BY seq ASC',
    [from.sessionId, from.userId],
  )
  if (tours.length === 0) {
    return stepIds
  }
  const steps = await tx.query<TourStepRow>(
    'SELECT * FROM tour_steps WHERE tour_id = ANY($1) AND user_id = $2 ORDER BY sort_order ASC',
    [tours.map(tour => tour.id), from.userId],
  )
  // A walkthrough without steps is copied too: leaving out the newest one would show an older one in its place.
  const newIds = new Map<string, string>()
  for (const tour of tours) {
    const id = randomUUID()
    newIds.set(tour.id, id)
    await tx.query(
      'INSERT INTO tours (id, user_id, session_id, topic, body, status, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7)',
      [id, to.userId, to.sessionId, tour.topic, tour.body, tour.status, tour.created_at],
    )
  }
  for (const step of steps) {
    const tourId = newIds.get(step.tour_id)
    if (tourId === undefined) {
      continue
    }
    const id = randomUUID()
    stepIds.set(step.id, id)
    await tx.query(
      `INSERT INTO tour_steps (id, user_id, tour_id, sort_order, file_path, start_line, end_line, body, annotation, kind,
         created_at, changed_head_sha, change)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [
        id,
        to.userId,
        tourId,
        step.sort_order,
        step.file_path,
        step.start_line,
        step.end_line,
        step.body,
        step.annotation,
        step.kind,
        step.created_at,
        step.changed_head_sha,
        step.change,
      ],
    )
  }
  return stepIds
}

async function stepInSession(
  tx: Queryable,
  userId: string,
  sessionId: string,
  stepId: string,
): Promise<boolean> {
  const found = await tx.one(
    `SELECT 1 FROM tour_steps st JOIN tours t ON t.id = st.tour_id
      WHERE st.id = $1 AND st.user_id = $2 AND t.session_id = $3 AND t.user_id = $2`,
    [stepId, userId, sessionId],
  )
  return found !== undefined
}

// oxlint-disable-next-line max-params -- positional parameters predate the rule; an options object is a separate change
async function insertComment(
  tx: Queryable,
  userId: string,
  threadId: string,
  author: CommentAuthor,
  body: string,
  kind: CommentKind,
  createdAt: string,
): Promise<string> {
  const id = randomUUID()
  await tx.query(
    `INSERT INTO comments (id, user_id, thread_id, author_name, author_type, body, kind, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [id, userId, threadId, author.name, author.type, body, kind, createdAt],
  )
  return id
}

function rowToTour(row: TourRow, steps: TourStep[]): Tour {
  return {
    id: row.id,
    sessionId: row.session_id,
    topic: row.topic,
    body: row.body,
    status: isTourStatus(row.status) ? row.status : 'ready',
    createdAt: row.created_at,
    steps,
  }
}

/**
 * Locks the user's session row before a transaction writes anything under it, so that cleanup, which locks the
 * session first as well, neither deadlocks with the write nor deletes the session without seeing it. `sessionOf`
 * selects the session id from the one parameter. `editedAt` marks a change that leaves no newer time of its own,
 * such as an edit or a deletion; null is for a new row, whose own time counts.
 */
async function touchSession(
  tx: Queryable,
  userId: string,
  sessionOf: string,
  id: string,
  editedAt: number | null = Date.now(),
): Promise<void> {
  await tx.query(
    `UPDATE sessions SET edited_at = COALESCE($2, edited_at) WHERE id = (${sessionOf}) AND user_id = $3`,
    [id, editedAt, userId],
  )
}
