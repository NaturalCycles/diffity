import { GENERAL_THREAD_FILE_PATH, UPDATE_COMMIT_LIMIT } from '../shared/api/index.js'
import type {
  CommentThread,
  DiffResponse,
  FileGroup,
  GitHubDetails,
  MovedOn,
  PostedReviewEvent,
  PullCommentsResult,
  ReviewResult,
  ReviewSubmission,
  ReviewUpdate,
  SessionAccess,
  Suppressed,
} from '../shared/api/index.js'
import { parseDiff } from '../shared/parser/index.js'
import { followRename, reanchor, splitLines } from './anchor.js'
import { EXAMPLE, exampleReviews, examplePrMeta, fillExample, isExample } from './example.js'
import { isSha, isSafeRepoPath, isRepoName, keyedSerializer, MissingObjectError } from './git.js'
import type { Mirrors, NameStatus } from './git.js'
import type { GitHubAppBot } from './github-app.js'
import {
  commentableLines,
  existingThreadFor,
  groupPulledThreads,
  isAlreadyCommented,
  matchCreatedComments,
  threadsResolvedRemotely,
  toReviewPayload,
} from './github-review.js'
import type { SentComment } from './github-review.js'
import { GitHubApiError } from './github.js'
import type { GitHubAccess, GitHubApi, ReviewCommentPayload, ReviewRequest } from './github.js'
import { DEFAULT_SEVERITIES, parseReviewConfig, REPO_CONFIG_FILE } from './repo-config.js'
import type { RepoPolicy } from './repo-policy.js'
import { prKey, prSessionSummary } from './reviews.js'
import type { PrMeta, PrSessionSummary, ReviewSessionRecord, Reviews } from './reviews.js'
import type { Users, UserSettings } from './users.js'

/** A failure worth telling the caller about in words, with the HTTP status it amounts to. */
export class ServiceError extends Error {
  /** `details` go out beside the message, for a caller that acts on the failure rather than showing it. */
  constructor(
    message: string,
    readonly status = 400,
    readonly details?: Record<string, unknown>,
  ) {
    super(message)
  }
}

export interface CreateSessionInput {
  repo: string
  pr?: number
  base?: string
  head?: string
  patch?: string
}

export interface CreatedSession {
  session: ReviewSessionRecord
  created: boolean
  carried: number
  files: NameStatus[]
}

/** What an agent is told about a review it is to update rather than write from the start. */
export interface AgentUpdate {
  previousHead: string
  head: string
  /** Open findings carried into the session from older heads, each to get one verdict. */
  carriedFindings: number
}

export interface Standards {
  severities: string[]
  standards: { path: string; content: string } | null
}

export interface ReviewRequestRow extends ReviewRequest {
  /** The user's newest session on this pull request, or their session at its current head. */
  session: PrSessionSummary | null
  /** The pull request's current head where the session is behind it; opening the session brings it there. */
  movedTo: string | null
}

export interface ReviewRequests {
  requests: ReviewRequestRow[]
  /** How many the filters the user set left out: skipped repositories, hidden pull requests and skipped titles. */
  hidden: number
  /** How many drafts the rest left out because the user has not chosen to list drafts. */
  drafts: number
  /** When GitHub was asked, in epoch milliseconds; the answer is cached for a minute. */
  fetchedAt: number
}

export interface OwnPulls {
  requests: ReviewRequestRow[]
  /** How many the user's skipped repositories and hidden pull requests left out. */
  hidden: number
  /** When GitHub was asked, in epoch milliseconds; the answer is cached for a minute. */
  fetchedAt: number
}

export interface PullsQuery {
  now?: number
  /** Asks GitHub again instead of answering from the cache. */
  fresh?: boolean
}

const MAX_PATCH_BYTES = 10 * 1024 * 1024
/** The headers of a binary patch and its hunks; a diff's content lines start with a space, + or -, so they cannot match. */
const BINARY_PATCH_LINE = /^(?:GIT binary patch|literal \d+|delta \d+)\r?$/m
/** GitHub's state of a submitted review, as the event it was submitted with. */
const SUBMITTED_EVENTS: Partial<Record<string, PostedReviewEvent>> = {
  COMMENTED: 'COMMENT',
  APPROVED: 'APPROVE',
  CHANGES_REQUESTED: 'REQUEST_CHANGES',
}
const CACHE_ENTRIES = 256
const REVIEW_REQUESTS_TTL_MS = 60_000
/** GitHub's search allows 30 requests a minute, and a refused one reads as an empty list. */
const FRESH_MIN_AGE_MS = 10_000
const PULL_HEAD_TTL_MS = 60_000
const ADVANCE_CONCURRENCY = 4
const MOVED_ON_WAIT_MS = 2000
const HEAD_LOOKUP_BUDGET_MS = 3000
const REPO_ACCESS_TTL_MS = 5 * 60_000
const REPO_DENIED_TTL_MS = 30_000

/** A session and whether the user looking at it owns it or sees it through its link. */
export interface SessionView {
  session: ReviewSessionRecord
  access: SessionAccess
}

interface RepoAccessEntry {
  token: string
  at: number
  /** Null while GitHub has not answered. */
  readable: boolean | null
  answer: Promise<boolean>
}

interface PullHead {
  headSha: string
  closed: boolean
}

async function eachLimited<T>(
  items: T[],
  limit: number,
  work: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        await work(items[next++])
      }
    }),
  )
}

export function filterReviewRequests(
  requests: ReviewRequest[],
  settings: Pick<UserSettings, 'skipTitles' | 'includeDrafts' | 'skipRepos' | 'hiddenPulls'>,
): ReviewRequest[] {
  const skip = settings.skipTitles.map(pattern => pattern.trim().toLowerCase()).filter(Boolean)
  return filterSkipped(requests, settings).filter(
    request =>
      (settings.includeDrafts || !request.draft) &&
      !skip.some(pattern => request.title.toLowerCase().includes(pattern)),
  )
}

/** Leaves out the pull requests in the user's skipped repositories and the ones they hid, ignoring case. */
export function filterSkipped(
  requests: ReviewRequest[],
  settings: Pick<UserSettings, 'skipRepos' | 'hiddenPulls'>,
): ReviewRequest[] {
  if (settings.skipRepos.length === 0 && settings.hiddenPulls.length === 0) {
    return requests
  }
  const repos = new Set(settings.skipRepos.map(slug => slug.toLowerCase()))
  const pulls = new Set(settings.hiddenPulls.map(key => key.toLowerCase()))
  return requests.filter(
    request =>
      !repos.has(`${request.owner}/${request.repo}`.toLowerCase()) &&
      !pulls.has(prKey(request.owner, request.repo, request.number)),
  )
}

export function parseRepoSlug(slug: string): { owner: string; repo: string } {
  const match = /^([^/\s]+)\/([^/\s]+?)(?:\.git)?$/.exec(slug.trim())
  if (!match || !isRepoName(match[1]) || !isRepoName(match[2])) {
    throw new ServiceError(`repo must be "owner/name", got "${slug}"`)
  }
  if (isExample({ owner: match[1] })) {
    throw new ServiceError(`${slug} is the example in diffity, not a repository on GitHub`)
  }
  return { owner: match[1], repo: match[2] }
}

/** Refuses what would lead to GitHub or to an agent. `because` completes "This is an example, so …". */
export function refuseExample(session: { owner: string }, because: string): void {
  if (isExample(session)) {
    throw new ServiceError(`This is an example, so ${because}.`, 403)
  }
}

/** What a session's diff is shown as, and what its GitHub details say, independent of any request. */
export function describeSession(session: ReviewSessionRecord): string {
  if (session.prNumber !== null) {
    return session.prMeta?.title
      ? `#${session.prNumber} ${session.prMeta.title}`
      : `Pull request #${session.prNumber}`
  }
  const head =
    session.kind === 'patch'
      ? `patch (tree ${session.headSha.slice(0, 7)})`
      : session.headSha.slice(0, 7)
  return `${session.baseSha.slice(0, 7)}..${head}`
}

export function gitHubDetailsFor(session: ReviewSessionRecord): GitHubDetails | null {
  if (session.prNumber === null || !session.prMeta) {
    return null
  }
  return {
    prNumber: session.prNumber,
    prTitle: session.prMeta.title,
    prUrl: session.prMeta.url,
    prCreatedAt: session.prMeta.createdAt,
    headSha: session.headSha,
    commentCount: 0,
    prAuthor: session.prMeta.author,
    viewerDidAuthor: false,
    prBody: session.prMeta.body,
    reviews: [],
    reviewsUnknown: true,
  }
}

function parseShortStat(stat: string): { files: number; lines: number } {
  const files = /(\d+) files? changed/.exec(stat)
  const insertions = /(\d+) insertions?\(\+\)/.exec(stat)
  const deletions = /(\d+) deletions?\(-\)/.exec(stat)
  return {
    files: files ? Number(files[1]) : 0,
    lines: (insertions ? Number(insertions[1]) : 0) + (deletions ? Number(deletions[1]) : 0),
  }
}

/** Keeps the most recently used entries. Every key names immutable content, so nothing expires. */
class Cache<T> {
  private readonly entries = new Map<string, Promise<T>>()

  async get(key: string, load: () => Promise<T>): Promise<T> {
    const hit = this.entries.get(key)
    if (hit) {
      this.entries.delete(key)
      this.entries.set(key, hit)
      return hit
    }
    const loading = load()
    this.entries.set(key, loading)
    loading.catch(() => this.entries.delete(key))
    if (this.entries.size > CACHE_ENTRIES) {
      this.entries.delete(this.entries.keys().next().value!)
    }
    return loading
  }
}

export class ReviewService {
  private readonly diffCache = new Cache<string>()
  private readonly filesCache = new Cache<NameStatus[]>()
  private readonly severitiesCache = new Cache<string[]>()
  private readonly updateCache = new Cache<Omit<ReviewUpdate, 'previousHead' | 'stepsRemoved'>>()
  private readonly earlierCache = new Cache<string[]>()
  /** One GitHub mutation per user at a time, so a second submit sees the first one's comments. */
  private readonly githubLock = keyedSerializer()
  private readonly exampleLock = keyedSerializer()
  private readonly reviewRequestCache = new Map<
    string,
    { token: string; at: number; requests: Promise<ReviewRequest[]> }
  >()

  private readonly pullHeads = new Map<string, { at: number; head: Promise<PullHead | null> }>()
  private readonly repoAccess = new Map<string, RepoAccessEntry>()

  // oxlint-disable-next-line max-params -- the service takes its collaborators positionally from index.ts and the tests
  constructor(
    readonly reviews: Reviews,
    private readonly mirrors: Mirrors,
    readonly github: GitHubApi,
    private readonly access: GitHubAccess,
    readonly publicUrl: URL,
    private readonly users: Users,
    private readonly bot: GitHubAppBot | null = null,
    private readonly policy: RepoPolicy | null = null,
  ) {}

  settingsUrl(): string {
    return new URL('/settings', this.publicUrl).href
  }

  sessionUrl(sessionId: string): string {
    return new URL(`/s/${sessionId}/`, this.publicUrl).href
  }

  /** Null when the user has no GitHub access to ask with. */
  async reviewRequests(userId: string, query: PullsQuery = {}): Promise<ReviewRequests | null> {
    const found = await this.searchPulls(
      userId,
      'review',
      token => this.github.reviewRequests(token),
      query,
    )
    if (!found) {
      return null
    }
    const all = await found.requests
    const settings = await this.users.settings(userId)
    const filtered = filterReviewRequests(all, { ...settings, includeDrafts: true })
    const shown = filterReviewRequests(all, settings)
    return {
      requests: await this.withSessions(userId, shown),
      hidden: all.length - filtered.length,
      drafts: filtered.length - shown.length,
      fetchedAt: found.at,
    }
  }

  /** Null when the user has no GitHub access to ask with. */
  async ownPulls(userId: string, query: PullsQuery = {}): Promise<OwnPulls | null> {
    const found = await this.searchPulls(userId, 'own', token => this.github.ownPulls(token), query)
    if (!found) {
      return null
    }
    const all = await found.requests
    const shown = filterSkipped(all, await this.users.settings(userId))
    return {
      requests: await this.withSessions(userId, shown),
      hidden: all.length - shown.length,
      fetchedAt: found.at,
    }
  }

  /**
   * The repositories, as `owner/name`, of the pull requests in both of the user's lists before any filter,
   * from the cache where it is fresh. None when GitHub cannot be asked.
   */
  async pullRepos(userId: string): Promise<string[]> {
    const lists = await Promise.all(
      [
        this.searchPulls(userId, 'review', token => this.github.reviewRequests(token), {}),
        this.searchPulls(userId, 'own', token => this.github.ownPulls(token), {}),
      ].map(async search => {
        try {
          const found = await search
          return found ? await found.requests : []
        } catch {
          return []
        }
      }),
    )
    const repos = new Map<string, string>()
    for (const request of lists.flat()) {
      const slug = `${request.owner}/${request.repo}`
      if (!repos.has(slug.toLowerCase())) {
        repos.set(slug.toLowerCase(), slug)
      }
    }
    return [...repos.values()]
  }

  private async searchPulls(
    userId: string,
    kind: 'review' | 'own',
    search: (token: string) => Promise<ReviewRequest[]>,
    { now = Date.now(), fresh = false }: PullsQuery,
  ): Promise<{ at: number; requests: Promise<ReviewRequest[]> } | null> {
    const token = await this.access.tokenFor(userId)
    if (!token) {
      return null
    }
    for (const [key, entry] of this.reviewRequestCache) {
      if (now - entry.at > REVIEW_REQUESTS_TTL_MS) {
        this.reviewRequestCache.delete(key)
      }
    }
    const key = `${kind}:${userId}`
    let cached = this.reviewRequestCache.get(key)
    if (!cached || cached.token !== token || (fresh && now - cached.at >= FRESH_MIN_AGE_MS)) {
      const entry = { token, at: now, requests: search(token) }
      this.reviewRequestCache.set(key, entry)
      entry.requests.catch(() => {
        if (this.reviewRequestCache.get(key) === entry) {
          this.reviewRequestCache.delete(key)
        }
      })
      cached = entry
    }
    return cached
  }

  /**
   * Each row with the user's session that still holds open findings, else their newest one, else their
   * session at the pull request's current head. Nothing is made or moved here: a session left behind is
   * brought forward, findings and all, when it is opened or handed to an agent. Only a pull request
   * updated since its session was made, or one whose findings sit on an older session, can be behind,
   * so the others cost no GitHub request.
   */
  private async withSessions(
    userId: string,
    requests: ReviewRequest[],
  ): Promise<ReviewRequestRow[]> {
    const [newest, withWork] = await Promise.all([
      this.reviews.latestPrSessions(userId, requests),
      this.reviews.latestPrSessions(userId, requests, { openWork: true }),
    ])
    const rows = requests.map(request => {
      const key = prKey(request.owner, request.repo, request.number)
      const working = withWork.get(key) ?? null
      const latest = newest.get(key) ?? null
      const row: ReviewRequestRow = { ...request, session: working ?? latest, movedTo: null }
      return { row, olderWork: !!working && working.id !== latest?.id }
    })
    const behind = rows.filter(
      ({ row, olderWork }) =>
        row.session && (olderWork || Date.parse(row.updatedAt) > Date.parse(row.session.createdAt)),
    )
    // A slow GitHub must not hold the page: what has not answered in time shows next refresh, from the cache.
    const lookups = eachLimited(behind, ADVANCE_CONCURRENCY, async ({ row, olderWork }) => {
      try {
        const head = await this.pullHead(userId, row.owner, row.repo, row.number, false)
        if (!head || head.closed || head.headSha === row.session!.headSha) {
          return
        }
        const current = olderWork ? null : await this.reviews.prSessionAt(userId, row, head.headSha)
        if (current) {
          row.session = prSessionSummary(current)
        } else {
          row.movedTo = head.headSha
        }
      } catch (err) {
        console.warn(
          `Looking up ${row.owner}/${row.repo}#${row.number}'s current head failed: ${err instanceof Error ? err.message : String(err)}`,
        )
      }
    })
    await Promise.race([
      lookups,
      new Promise(resolve => setTimeout(resolve, HEAD_LOOKUP_BUDGET_MS).unref()),
    ])
    return rows.map(({ row }) => ({ ...row }))
  }

  /** The pull request's head as GitHub has it, asked at most once a minute per user and pull request unless `fresh`. */
  private async pullHead(
    userId: string,
    owner: string,
    repo: string,
    prNumber: number,
    fresh: boolean,
  ): Promise<PullHead | null> {
    const now = Date.now()
    for (const [key, entry] of this.pullHeads) {
      if (now - entry.at > PULL_HEAD_TTL_MS) {
        this.pullHeads.delete(key)
      }
    }
    const key = `${userId}\0${prKey(owner, repo, prNumber)}`
    const cached = this.pullHeads.get(key)
    if (cached && !fresh) {
      return cached.head
    }
    const entry = {
      at: now,
      head: (async () => {
        const pull = await this.github.getPull(
          await this.access.tokenFor(userId),
          owner,
          repo,
          prNumber,
        )
        return pull && { headSha: pull.headSha, closed: pull.closed }
      })(),
    }
    this.pullHeads.set(key, entry)
    entry.head.catch(() => {
      if (this.pullHeads.get(key) === entry) {
        this.pullHeads.delete(key)
      }
    })
    return entry.head
  }

  /** Null when GitHub could not say. */
  private async knownPullHead(
    session: ReviewSessionRecord,
    fresh: boolean,
  ): Promise<PullHead | null> {
    try {
      return await this.pullHead(
        session.userId,
        session.owner,
        session.repo,
        session.prNumber!,
        fresh,
      )
    } catch {
      return null
    }
  }

  private async newestPrSession(session: ReviewSessionRecord): Promise<PrSessionSummary | null> {
    const pull = { owner: session.owner, repo: session.repo, number: session.prNumber! }
    return (
      (await this.reviews.latestPrSessions(session.userId, [pull])).get(
        prKey(pull.owner, pull.repo, pull.number),
      ) ?? null
    )
  }

  /**
   * The user's session at the pull request's current head, made if need be, with this session's open
   * findings carried over to it. A session of no pull request, or of a closed one, is its own current
   * session. Where GitHub cannot say what the head is, a newer session of the pull request stands in for it.
   * Without `carry` only the destination is made, so a page that may yet stay keeps its findings.
   */
  async advanceSession(
    session: ReviewSessionRecord,
    { carry = true }: { carry?: boolean } = {},
  ): Promise<ReviewSessionRecord> {
    refuseExample(session, 'it has no newer commits')
    if (session.prNumber === null) {
      return session
    }
    const head = await this.knownPullHead(session, true)
    if (head && (head.closed || head.headSha === session.headSha)) {
      return session
    }
    const pull = { owner: session.owner, repo: session.repo, number: session.prNumber }
    let existing: ReviewSessionRecord | null = null
    if (head) {
      existing = await this.reviews.prSessionAt(session.userId, pull, head.headSha)
    } else {
      const newest = await this.newestPrSession(session)
      if (newest && newest.id !== session.id && newest.createdAt > session.createdAt) {
        existing = await this.reviews.getSession(session.userId, newest.id)
      }
      if (!existing) {
        return session
      }
    }
    if (existing) {
      if (carry) {
        await this.carryForward(existing)
        return (await this.reviews.getSession(existing.userId, existing.id)) ?? existing
      }
      return existing
    }
    const created = await this.createSession(
      session.userId,
      { repo: `${session.owner}/${session.repo}`, pr: session.prNumber },
      { carry },
    )
    return created.session
  }

  /** For handing a session to an agent: one that cannot be advanced is reviewed where it is rather than not at all. */
  async sessionToReview(session: ReviewSessionRecord): Promise<ReviewSessionRecord> {
    refuseExample(session, 'no agent can review it')
    try {
      return await this.advanceSession(session)
    } catch (err) {
      console.warn(
        `Bringing session ${session.id} to its pull request's current head failed: ${err instanceof Error ? err.message : String(err)}`,
      )
      return session
    }
  }

  /** What `advanceSession` would move to, found without making anything; null while the session is current. */
  async movedOn(session: ReviewSessionRecord): Promise<MovedOn | null> {
    if (session.prNumber === null || isExample(session)) {
      return null
    }
    // The page waits on this, so a slow GitHub answers on a later poll from the cache instead.
    const head = await Promise.race([
      this.knownPullHead(session, false),
      new Promise<null>(resolve => setTimeout(resolve, MOVED_ON_WAIT_MS, null).unref()),
    ])
    if (head && (head.closed || head.headSha === session.headSha)) {
      return null
    }
    const newest = await this.newestPrSession(session)
    if (head) {
      return {
        headSha: head.headSha,
        sessionId: newest?.headSha === head.headSha ? newest.id : null,
      }
    }
    return newest && newest.id !== session.id && newest.createdAt > session.createdAt
      ? { headSha: newest.headSha, sessionId: newest.id }
      : null
  }

  /**
   * The session as this user may see it: their own session (by its id or a prefix) as its owner,
   * or another user's session, named by its full id, as a guest when GitHub confirms that this
   * user's token can read the session's repository. Null otherwise, also for a user without a
   * GitHub connection, and for another user's example.
   */
  async viewSession(
    userId: string,
    idOrPrefix: string,
    now = Date.now(),
  ): Promise<SessionView | null> {
    const own = await this.reviews.getSession(userId, idOrPrefix)
    if (own) {
      return { session: own, access: 'owner' }
    }
    const shared = await this.reviews.sharedSession(idOrPrefix)
    if (
      !shared ||
      shared.userId === userId ||
      isExample(shared) ||
      !(await this.canReadRepo(userId, shared.owner, shared.repo, now))
    ) {
      return null
    }
    return { session: shared, access: 'guest' }
  }

  /**
   * GitHub's answer to whether the user's token can read the repository. A yes is kept for five
   * minutes and a no for 30 seconds, per user and repository and only while the token is the same,
   * so that a polling page does not ask GitHub on every request.
   */
  private async canReadRepo(
    userId: string,
    owner: string,
    repo: string,
    now: number,
  ): Promise<boolean> {
    const token = await this.access.tokenFor(userId)
    if (!token) {
      return false
    }
    for (const [key, entry] of this.repoAccess) {
      if (
        entry.readable !== null &&
        now - entry.at >= (entry.readable ? REPO_ACCESS_TTL_MS : REPO_DENIED_TTL_MS)
      ) {
        this.repoAccess.delete(key)
      }
    }
    const key = `${userId}\0${owner.toLowerCase()}/${repo.toLowerCase()}`
    const cached = this.repoAccess.get(key)
    if (cached?.token === token) {
      return cached.answer
    }
    const entry: RepoAccessEntry = {
      token,
      at: now,
      readable: null,
      answer: this.github.getRepo(token, owner, repo).then(found => found !== null),
    }
    this.repoAccess.set(key, entry)
    try {
      entry.readable = await entry.answer
      return entry.readable
    } catch (err) {
      if (this.repoAccess.get(key) === entry) {
        this.repoAccess.delete(key)
      }
      throw err
    }
  }

  /**
   * The caller's own session of the same change as `source`, found or made without asking GitHub,
   * with the source's review copied into it. A session of the caller's that already holds any
   * thread or walkthrough is left as it is, so that the caller's own work is never overwritten.
   */
  async copySession(
    userId: string,
    source: ReviewSessionRecord,
  ): Promise<{ session: ReviewSessionRecord; copied: boolean }> {
    const { session } = await this.reviews.findOrCreateSession({
      userId,
      owner: source.owner,
      repo: source.repo,
      kind: source.kind,
      prNumber: source.prNumber,
      prMeta: source.prMeta,
      baseSha: source.baseSha,
      headSha: source.headSha,
    })
    if (session.id === source.id || (await this.reviews.hasWork(userId, session.id))) {
      return { session, copied: false }
    }
    const copied = await this.reviews.copySessionReview(
      { userId: source.userId, sessionId: source.id },
      { userId, sessionId: session.id },
    )
    return { session, copied }
  }

  /**
   * The id of the user's own session of the example, made with its finished review when they have none. One call
   * at a time per user, so two clicks make one session. A review that was cut short is made again.
   */
  async exampleSession(user: { id: string; name: string }): Promise<string> {
    return this.exampleLock(user.id)(async () => {
      const input = {
        ...EXAMPLE,
        ...(await this.mirrors.exampleCommits()),
        userId: user.id,
        kind: 'pr' as const,
        prMeta: examplePrMeta(Date.now()),
      }
      let { session, created } = await this.reviews.findOrCreateSession(input)
      if (session.review.state === 'done') {
        return session.id
      }
      if (!created) {
        await this.reviews.deleteSession(user.id, session.id)
        session = (await this.reviews.findOrCreateSession(input)).session
      }
      await fillExample(this.reviews, session, user)
      return session.id
    })
  }

  async requireSession(userId: string, idOrPrefix: string): Promise<ReviewSessionRecord> {
    const session = await this.reviews.getSession(userId, idOrPrefix)
    if (!session) {
      throw new ServiceError(`No session matches ${idOrPrefix}`, 404)
    }
    return session
  }

  async createSession(
    userId: string,
    input: CreateSessionInput,
    { carry = true }: { carry?: boolean } = {},
  ): Promise<CreatedSession> {
    const slug = parseRepoSlug(input.repo)
    const mode = sessionMode(input)
    this.policy?.assertOwner(slug.owner, slug.repo)
    const token = await this.access.tokenFor(userId)
    // GitHub is the access check: the mirror is shared, so what a user may see is decided here,
    // with their own credentials, before anything is fetched on their behalf.
    const repoInfo = await this.github.getRepo(token, slug.owner, slug.repo)
    if (!repoInfo) {
      throw new ServiceError(
        token
          ? `${slug.owner}/${slug.repo} does not exist or your GitHub token cannot read it`
          : `${slug.owner}/${slug.repo} is not readable without GitHub access; connect GitHub at ${this.settingsUrl()}`,
        404,
      )
    }
    this.policy?.assertRepo(repoInfo)
    const { owner, name: repo } = repoInfo

    let baseSha: string
    let headSha: string
    let prMeta: PrMeta | null = null
    let prNumber: number | null = null

    if (mode === 'pr') {
      prNumber = input.pr!
      const pull = await this.github.getPull(token, owner, repo, prNumber)
      if (!pull) {
        throw new ServiceError(`${owner}/${repo} has no pull request #${prNumber}`, 404)
      }
      headSha = await this.mirrors.fetchPullHead(owner, repo, token, prNumber)
      await this.mirrors.fetchCommits(owner, repo, token, [pull.baseSha])
      // What GitHub shows is the change since the branches diverged, not against the base's tip.
      baseSha = await this.mirrors.mergeBase(owner, repo, token, pull.baseSha, headSha)
      prMeta = {
        title: pull.title,
        url: pull.url,
        createdAt: pull.createdAt,
        author: pull.author,
        body: pull.body,
        headRef: pull.headRef,
        baseRef: pull.baseRef,
      }
    } else if (mode === 'shas') {
      baseSha = input.base!
      headSha = input.head!
      await this.mirrors.fetchCommits(owner, repo, token, [baseSha, headSha])
    } else {
      baseSha = input.base!
      await this.mirrors.fetchCommits(owner, repo, token, [baseSha])
      try {
        headSha = await this.mirrors.applyPatch(owner, repo, token, baseSha, input.patch!)
      } catch (err) {
        throw new ServiceError(err instanceof Error ? err.message : String(err))
      }
    }

    const { session, created } = await this.reviews.findOrCreateSession({
      userId,
      owner,
      repo,
      kind: mode,
      prNumber,
      prMeta,
      baseSha,
      headSha,
    })
    if (!carry || prNumber === null) {
      return { session, created, carried: 0, files: await this.changedFiles(session) }
    }
    const carried = await this.carryForward(session)
    // Carrying may have recorded which review the session's agent is to update.
    const current = (await this.reviews.getSession(userId, session.id)) ?? session
    return { session: current, created, carried, files: await this.changedFiles(current) }
  }

  /**
   * A pull request that moved on gets a new session, and anything still open has to come along:
   * acting on the findings is what moves the head.
   */
  private async carryForward(session: ReviewSessionRecord): Promise<number> {
    const priors = await this.reviews.priorPrSessions(
      session.userId,
      session.repoId,
      session.prNumber!,
      session.id,
    )
    return this.carryOpenWork(session, priors)
  }

  /**
   * Moves the sources' open findings to `session`. The moved threads' lines follow their code where it
   * can be found; threads that were on `session` already stay where they are.
   */
  private async carryOpenWork(
    session: ReviewSessionRecord,
    sources: ReviewSessionRecord[],
  ): Promise<number> {
    const others = sources.filter(source => source.id !== session.id)
    if (others.length === 0) {
      return 0
    }
    const movedIds = new Set(
      await this.reviews.moveOpenWork(
        session.userId,
        others.map(source => source.id),
        session.id,
      ),
    )
    if (movedIds.size === 0) {
      return 0
    }
    const token = await this.access.tokenFor(session.userId)
    const moves = new Map<string, string>()
    for (const head of new Set(others.map(source => source.headSha))) {
      if (head === session.headSha) {
        continue
      }
      try {
        for (const entry of await this.mirrors.renames(
          session.owner,
          session.repo,
          token,
          head,
          session.headSha,
        )) {
          moves.set(entry.oldPath, entry.newPath)
        }
      } catch {
        // A head the mirror no longer has cannot say what was renamed; the paths stay as they are.
      }
    }
    const threads = (
      await this.reviews.threadsForSession(session.userId, session.id, 'open')
    ).filter(thread => movedIds.has(thread.id))
    for (const thread of threads) {
      const path = followRename(thread.filePath, moves)
      if (path !== thread.filePath) {
        await this.reviews.updateThreadPath(session.userId, thread.id, path)
        thread.filePath = path
      }
    }
    const anchored = threads.filter(
      thread => thread.side === 'new' && thread.anchorContent && isSafeRepoPath(thread.filePath),
    )
    const contents = await this.fromMirror(session, () =>
      this.mirrors.readFiles(session.owner, session.repo, token, session.headSha, [
        ...new Set(anchored.map(thread => thread.filePath)),
      ]),
    )
    for (const thread of anchored) {
      const content = contents.get(thread.filePath)
      if (content == null) {
        continue
      }
      const range = reanchor(thread.anchorContent!, splitLines(content), thread.startLine)
      if (range && range.startLine !== thread.startLine) {
        await this.reviews.updateThreadLines(
          session.userId,
          thread.id,
          range.startLine,
          range.endLine,
        )
      }
    }
    return movedIds.size
  }

  /** The token to read the session's repository with; the example needs none, so GitHub is not asked to renew one. */
  private async mirrorToken(session: ReviewSessionRecord): Promise<string | null> {
    return isExample(session) ? null : this.access.tokenFor(session.userId)
  }

  private async fromMirror<T>(session: ReviewSessionRecord, read: () => Promise<T>): Promise<T> {
    try {
      return await read()
    } catch (err) {
      if (
        err instanceof MissingObjectError &&
        session.kind === 'patch' &&
        err.sha === session.headSha
      ) {
        throw new ServiceError(
          'This session was made from a patch and its tree did not outlive a server restart; create it again',
          410,
        )
      }
      if (err instanceof MissingObjectError && isExample(session)) {
        throw new ServiceError(
          'This example was made by another version of diffity. Delete it, and open the example again.',
          410,
        )
      }
      throw err
    }
  }

  private cacheKey(session: ReviewSessionRecord, ...parts: string[]): string {
    return [session.owner, session.repo, session.baseSha, session.headSha, ...parts].join('\0')
  }

  async diffText(
    session: ReviewSessionRecord,
    options: { ignoreWhitespace?: boolean; path?: string } = {},
  ): Promise<string> {
    if (options.path !== undefined && !isSafeRepoPath(options.path)) {
      throw new ServiceError(`Not a repository path: ${options.path}`)
    }
    const token = await this.mirrorToken(session)
    return this.diffCache.get(
      this.cacheKey(session, options.ignoreWhitespace ? 'w' : '', options.path ?? ''),
      () =>
        this.fromMirror(session, () =>
          this.mirrors.diff(
            session.owner,
            session.repo,
            token,
            session.baseSha,
            session.headSha,
            options,
          ),
        ),
    )
  }

  /**
   * The change from `since` to the session's head: what is new since the review being updated.
   * Only the head of one of the user's sessions of the same pull request is accepted, so no other
   * commit of the mirror can be read through this.
   */
  async diffSince(
    session: ReviewSessionRecord,
    since: string,
    options: { path?: string } = {},
  ): Promise<string> {
    if (session.prNumber === null) {
      throw new ServiceError('since works on a pull request session only')
    }
    // The head the session's own review was carried from counts too: a copied session names a head that only the
    // session it was copied from has.
    const known =
      since === session.updateFromSha ||
      (isSha(since) &&
        (await this.reviews.isPrSessionHead(
          session.userId,
          session.repoId,
          session.prNumber,
          since,
        )))
    if (!known) {
      throw new ServiceError(
        `since must be the full head sha of one of your sessions of this pull request, such as the update's previousHead`,
      )
    }
    if (options.path !== undefined && !isSafeRepoPath(options.path)) {
      throw new ServiceError(`Not a repository path: ${options.path}`)
    }
    const token = await this.mirrorToken(session)
    return this.diffCache.get(
      [session.owner, session.repo, since, session.headSha, '', options.path ?? ''].join('\0'),
      () => this.mirrors.diff(session.owner, session.repo, token, since, session.headSha, options),
    )
  }

  /** Null for a session whose review was not carried from a finished one. */
  async agentUpdate(session: ReviewSessionRecord): Promise<AgentUpdate | null> {
    if (session.updateFromSha === null) {
      return null
    }
    const open = await this.reviews.threadsForSession(session.userId, session.id, 'open')
    return {
      previousHead: session.updateFromSha,
      head: session.headSha,
      carriedFindings: open.filter(
        thread =>
          thread.carried &&
          thread.filePath !== GENERAL_THREAD_FILE_PATH &&
          findingOf(thread) !== undefined,
      ).length,
    }
  }

  /**
   * The commits since the carried review's head, for the page. A head's commits never change, so
   * the answer is kept; where the mirror cannot say, the update is shown without its commits.
   */
  async reviewUpdate(session: ReviewSessionRecord): Promise<ReviewUpdate | null> {
    const previousHead = session.updateFromSha
    if (previousHead === null) {
      return null
    }
    const { owner, repo, headSha } = session
    try {
      const found = await this.updateCache.get(
        [owner, repo, previousHead, headSha].join('\0'),
        async () => {
          const token = await this.mirrorToken(session)
          const [log, ancestor] = await Promise.all([
            this.mirrors.commits(owner, repo, token, previousHead, headSha, UPDATE_COMMIT_LIMIT),
            this.mirrors.isAncestor(owner, repo, token, previousHead, headSha),
          ])
          return {
            commits: log.commits,
            moreCommits: Math.max(0, log.total - log.commits.length),
            rewritten: !ancestor,
          }
        },
      )
      return { previousHead, ...found, stepsRemoved: session.stepsRemoved }
    } catch (err) {
      console.warn(
        `Listing the commits of session ${session.id} since ${previousHead.slice(0, 7)} failed: ${err instanceof Error ? err.message : String(err)}`,
      )
      return {
        previousHead,
        commits: [],
        moreCommits: 0,
        rewritten: false,
        stepsRemoved: session.stepsRemoved,
      }
    }
  }

  /**
   * The user's sessions of the same pull request created before this one, newest first. Sessions
   * are only ever added after it, so the answer is kept per session.
   */
  async earlierSessions(session: ReviewSessionRecord): Promise<string[]> {
    if (session.prNumber === null) {
      return []
    }
    return this.earlierCache.get(session.id, () =>
      this.reviews.earlierPrSessionIds(session.userId, session.id),
    )
  }

  async changedFiles(session: ReviewSessionRecord): Promise<NameStatus[]> {
    const token = await this.mirrorToken(session)
    return this.filesCache.get(this.cacheKey(session, 'names'), () =>
      this.fromMirror(session, () =>
        this.mirrors.nameStatus(
          session.owner,
          session.repo,
          token,
          session.baseSha,
          session.headSha,
        ),
      ),
    )
  }

  /** What `/api/diff` answers: the parsed diff, the base side's line counts, and what `-w` hid. */
  async parsedDiff(
    session: ReviewSessionRecord,
    options: { ignoreWhitespace?: boolean } = {},
  ): Promise<DiffResponse> {
    const diff = parseDiff(await this.diffText(session, options))
    const token = await this.mirrorToken(session)
    const counted = diff.files.filter(file => file.status !== 'added' && !file.isBinary)
    const contents = await this.fromMirror(session, () =>
      this.mirrors.readFiles(
        session.owner,
        session.repo,
        token,
        session.baseSha,
        counted.map(file => file.oldPath || file.newPath),
      ),
    )
    for (const file of counted) {
      const content = contents.get(file.oldPath || file.newPath)
      if (content != null) {
        file.oldFileLineCount = splitLines(content).length
      }
    }
    let suppressed: Suppressed | null = null
    if (options.ignoreWhitespace) {
      const unfiltered = parseShortStat(
        await this.fromMirror(session, () =>
          this.mirrors.shortStat(
            session.owner,
            session.repo,
            token,
            session.baseSha,
            session.headSha,
          ),
        ),
      )
      suppressed = {
        files: Math.max(0, unfiltered.files - diff.stats.filesChanged),
        lines: Math.max(
          0,
          unfiltered.lines - diff.stats.totalAdditions - diff.stats.totalDeletions,
        ),
      }
    }
    return { ...diff, suppressed }
  }

  async readFile(
    session: ReviewSessionRecord,
    side: 'old' | 'new',
    path: string,
  ): Promise<string | null> {
    if (!isSafeRepoPath(path)) {
      return null
    }
    const token = await this.mirrorToken(session)
    return this.fromMirror(session, () =>
      this.mirrors.readFile(
        session.owner,
        session.repo,
        token,
        side === 'old' ? session.baseSha : session.headSha,
        path,
      ),
    )
  }

  /** The project's own review rules, as they are at the reviewed head. */
  async standards(session: ReviewSessionRecord): Promise<Standards> {
    const raw = await this.readFile(session, 'new', REPO_CONFIG_FILE)
    const review = raw ? parseReviewConfig(raw) : undefined
    let standards: Standards['standards'] = null
    if (review?.standards) {
      const content = await this.readFile(session, 'new', review.standards)
      if (content != null) {
        standards = { path: review.standards, content }
      }
    }
    return { severities: review?.severities ?? DEFAULT_SEVERITIES, standards }
  }

  /**
   * The severity labels of `standards`, without reading the standards themselves; the defaults when
   * the head cannot be read. A head's labels never change and the page asks on every poll, so an
   * answer read from the head is kept.
   */
  async severities(session: ReviewSessionRecord): Promise<string[]> {
    try {
      return await this.severitiesCache.get(this.cacheKey(session, 'severities'), async () => {
        const raw = await this.readFile(session, 'new', REPO_CONFIG_FILE)
        return (raw ? parseReviewConfig(raw).severities : undefined) ?? DEFAULT_SEVERITIES
      })
    } catch {
      return DEFAULT_SEVERITIES
    }
  }

  /**
   * Replaces the session's groups. Every file must be one the diff changes, under its new path, and
   * sit in one group only, so the page never has to choose where a file belongs.
   */
  async setFileGroups(session: ReviewSessionRecord, groups: FileGroup[]): Promise<void> {
    const files = await this.changedFiles(session)
    const inDiff = new Set(files.map(file => file.newPath))
    const named = groups.flatMap(group => group.files)
    const missing = [...new Set(named.filter(file => !inDiff.has(file)))]
    if (missing.length > 0) {
      const listed = files
        .slice(0, 20)
        .map(file => `  ${file.newPath}`)
        .join('\n')
      const more = files.length > 20 ? `\n  … and ${files.length - 20} more` : ''
      throw new ServiceError(
        `${missing.map(file => `"${file}"`).join(', ')} ${missing.length === 1 ? 'is' : 'are'} not on the new side of this session's diff. ` +
          `The diff has ${files.length} file(s):\n${listed}${more}`,
      )
    }
    const seen = new Set<string>()
    const repeated = new Set<string>()
    for (const file of named) {
      if (seen.has(file)) {
        repeated.add(file)
      }
      seen.add(file)
    }
    if (repeated.size > 0) {
      throw new ServiceError(
        `A file goes in one group only; ${[...repeated].map(file => `"${file}"`).join(', ')} ${repeated.size === 1 ? 'is' : 'are'} in more than one`,
      )
    }
    for (const group of groups) {
      assertGroupExtras(group)
    }
    await this.reviews.setFileGroups(session.userId, session.id, groups.map(storedGroup))
  }

  /**
   * Refused where the mistake is made: a thread on a file outside the diff renders nowhere, so the
   * finding would look written and never be seen.
   */
  async assertInDiff(
    session: ReviewSessionRecord,
    filePath: string,
    side: 'old' | 'new',
  ): Promise<void> {
    const files = await this.changedFiles(session)
    const paths = files.map(file => (side === 'old' ? file.oldPath : file.newPath))
    if (!paths.includes(filePath)) {
      const listed = files
        .slice(0, 20)
        .map(file => `  ${file.newPath}`)
        .join('\n')
      const more = files.length > 20 ? `\n  … and ${files.length - 20} more` : ''
      throw new ServiceError(
        `File "${filePath}" is not on the ${side} side of this session's diff. The diff has ${files.length} file(s):\n${listed}${more}`,
      )
    }
  }

  async threadsForSession(session: ReviewSessionRecord): Promise<CommentThread[]> {
    return this.reviews.threadsForSession(session.userId, session.id)
  }

  private async prToken(session: ReviewSessionRecord): Promise<string> {
    if (session.prNumber === null) {
      throw new ServiceError('Only a pull request session can be posted to or pulled from GitHub')
    }
    const token = await this.access.tokenFor(session.userId)
    if (!token) {
      throw new ServiceError(`Connect GitHub first, at ${this.settingsUrl()}`, 403)
    }
    return token
  }

  /** The stored details, brought up to date from GitHub where the user's access allows. */
  async gitHubDetails(
    session: ReviewSessionRecord,
    viewerId: string = session.userId,
  ): Promise<GitHubDetails | null> {
    const stored = gitHubDetailsFor(session)
    if (stored && isExample(session)) {
      return { ...stored, ...exampleReviews(session), reviewsUnknown: false }
    }
    const token = stored ? await this.access.tokenFor(viewerId) : null
    if (!stored || !token) {
      return stored
    }
    try {
      const [pull, comments, reviews, login] = await Promise.all([
        this.github.getPull(token, session.owner, session.repo, stored.prNumber),
        this.github.pullComments(token, session.owner, session.repo, stored.prNumber),
        this.github.reviews(token, session.owner, session.repo, stored.prNumber),
        this.github.viewerLogin(token),
        // Only the owner's own token sees their pending review; a guest's read changes nothing.
        viewerId === session.userId
          ? this.githubLock(session.userId)(() =>
              this.reconcilePendingReviews(session, token),
            ).catch(() => undefined)
          : undefined,
      ])
      return {
        ...stored,
        prTitle: pull?.title ?? stored.prTitle,
        prBody: pull?.body ?? stored.prBody,
        commentCount: comments.length,
        viewerDidAuthor: !!login && login === (pull?.author ?? stored.prAuthor),
        viewerLogin: login,
        reviews,
        reviewsUnknown: false,
      }
    } catch {
      return stored
    }
  }

  /**
   * One review holding every comment, against the reviewed head: the author gets one
   * notification and a partial failure cannot leave half a review. Comments GitHub would refuse,
   * or that are already there, are left out rather than failing the whole review.
   */
  async postReview(
    session: ReviewSessionRecord,
    submission: ReviewSubmission,
  ): Promise<ReviewResult> {
    refuseExample(session, 'nothing is posted')
    const token = await this.prToken(session)
    // A verdict carries its own meaning; only a plain comment, or one to finish on GitHub, needs something in it.
    if (
      needsContent(submission.event) &&
      submission.comments.length === 0 &&
      !submission.body.trim()
    ) {
      throw new ServiceError(
        submission.event === 'PENDING'
          ? 'A review to continue on GitHub needs a summary or at least one comment'
          : 'A comment review needs a summary or at least one comment',
      )
    }
    return this.githubLock(session.userId)(async () => {
      await this.reconcilePendingReviews(session, token)
      return this.submitReview(session, submission, {
        token,
        login: this.github.viewerLogin(token),
        footer: '',
        skipEmpty: false,
      })
    })
  }

  /**
   * A review left pending on GitHub can be discarded there, or lose draft comments, which would
   * leave its drafts marked as sent for good. A discarded review's drafts, and drafts whose comment
   * was deleted, can be posted again; a submitted review's drafts stay sent, and the sessions it was
   * posted from get the verdict. GitHub is asked only about pending reviews this session's records
   * name, read now, as a post may have replaced one since `session` was loaded. Called holding
   * `githubLock`, with the owner's token.
   */
  private async reconcilePendingReviews(
    session: ReviewSessionRecord,
    token: string,
  ): Promise<void> {
    const { prNumber, owner, repo, userId } = session
    if (prNumber === null) {
      return
    }
    for (const reviewId of await this.reviews.pendingReviewIds(userId, session.id)) {
      const remote = await this.github.reviewState(token, owner, repo, prNumber, reviewId)
      if (!remote) {
        await this.reviews.forgetPostedReview(userId, reviewId)
        continue
      }
      const kept = await this.github.reviewComments(token, owner, repo, prNumber, reviewId)
      await this.reviews.unmarkDeletedDrafts(
        userId,
        reviewId,
        kept.map(comment => comment.id),
      )
      if (remote.state !== 'PENDING') {
        const event = SUBMITTED_EVENTS[remote.state]
        await this.reviews.settlePostedReview(
          userId,
          reviewId,
          event ? { url: remote.htmlUrl, event } : null,
        )
      }
    }
  }

  /**
   * The session's open findings, posted by the GitHub App as itself rather than as anyone, with a
   * footer naming who asked for it. A general comment is posted once, as the summary; findings
   * already on the pull request are skipped, so a second run on the same head adds only what is new.
   */
  async postReviewAsBot(
    session: ReviewSessionRecord,
    input: { event: 'COMMENT' | 'REQUEST_CHANGES'; body?: string },
  ): Promise<ReviewResult> {
    refuseExample(session, 'nothing is posted')
    const bot = this.bot
    if (!bot) {
      throw new ServiceError('Bot posting is not configured on this server')
    }
    if (session.prNumber === null) {
      throw new ServiceError('Only a pull request session can be posted to or pulled from GitHub')
    }
    const { owner, repo } = session
    return this.githubLock(session.userId)(async () => {
      const threads = await this.reviews.threadsForSession(session.userId, session.id, 'open')
      const general = threads.filter(
        thread =>
          thread.filePath === GENERAL_THREAD_FILE_PATH && !thread.submittedAt && findingOf(thread),
      )
      const comments = threads.flatMap(thread => {
        const finding = findingOf(thread)
        return thread.filePath === GENERAL_THREAD_FILE_PATH || !finding
          ? []
          : [
              {
                threadId: thread.id,
                filePath: thread.filePath,
                side: thread.side === 'old' ? ('LEFT' as const) : ('RIGHT' as const),
                startLine: thread.startLine === thread.endLine ? null : thread.startLine,
                endLine: thread.endLine,
                body: finding,
              },
            ]
      })
      const body = input.body ?? general.map(findingOf).join('\n\n')
      const requester = (await this.users.get(session.userId))?.githubLogin
      let token: string
      try {
        token = await bot.installationToken(owner, repo)
      } catch (err) {
        if (err instanceof GitHubApiError && err.status === 404) {
          throw new ServiceError(
            `The diffity GitHub App is not installed on ${owner}/${repo}${bot.installUrl ? `; install it at ${bot.installUrl}` : ''}`,
          )
        }
        throw err
      }
      const result = await this.submitReview(
        session,
        { event: input.event, body, comments },
        {
          token,
          login: Promise.resolve(bot.login),
          footer: `— diffity review, requested by ${requester ? `@${requester}` : 'a diffity user'}`,
          skipEmpty: true,
          onUnauthorized: () => bot.invalidate(owner, repo),
        },
      )
      if (result.reviewUrl && input.body === undefined && general.length > 0) {
        await this.reviews.markThreadsSubmitted(
          session.userId,
          general.map(thread => ({ threadId: thread.id, body: findingOf(thread) })),
          { reviewUrl: result.reviewUrl, headSha: session.headSha },
        )
      }
      return result
    })
  }

  /** Called holding `githubLock`. */
  private async submitReview(
    session: ReviewSessionRecord,
    submission: ReviewSubmission,
    as: {
      token: string
      login: Promise<string | null>
      footer: string
      skipEmpty: boolean
      onUnauthorized?: () => void
    },
  ): Promise<ReviewResult> {
    const { token } = as
    const { owner, repo } = session
    const prNumber = session.prNumber!
    const pull = await this.github.getPull(token, owner, repo, prNumber)
    if (!pull) {
      throw new ServiceError(`${owner}/${repo} has no pull request #${prNumber}`, 404)
    }
    if (pull.headSha !== session.headSha && !submission.allowOutdated) {
      throw new ServiceError(
        `The pull request has moved on to ${pull.headSha.slice(0, 7)} since this session (${session.headSha.slice(0, 7)}). ` +
          `Call create_session { repo: "${owner}/${repo}", pr: ${prNumber} } for a session at the current head; open findings carry over to it.`,
        409,
        { code: 'moved_on', headSha: pull.headSha, sessionHeadSha: session.headSha },
      )
    }
    const [patch, existing, viewerLogin] = await Promise.all([
      this.diffText(session),
      this.github.pullComments(token, owner, repo, prNumber),
      as.login,
    ])
    const commentable = commentableLines(patch)
    const threadIds = await this.reviews.threadsOnTheForge(
      session.userId,
      submission.comments.map(comment => comment.threadId).filter((id): id is string => !!id),
    )

    const errors: string[] = []
    const payload: ReviewCommentPayload[] = []
    const sent: SentComment[] = []
    let skipped = 0
    for (const comment of submission.comments) {
      const sides = commentable.get(comment.filePath)
      if (!sides) {
        errors.push(`${comment.filePath} — not in the pull request's diff`)
        continue
      }
      if (!sides[comment.side].has(comment.endLine)) {
        errors.push(
          `${comment.filePath}:${comment.endLine} — not a line of the pull request's diff, so GitHub will not take a comment there`,
        )
        continue
      }
      if (isAlreadyCommented(existing, comment, { threadIds, viewerLogin })) {
        skipped++
        continue
      }
      payload.push(toReviewPayload(comment))
      if (comment.threadId) {
        sent.push({
          threadId: comment.threadId,
          path: comment.filePath,
          body: comment.body,
          endLine: comment.endLine,
        })
      }
    }

    const body = submission.body.trim()
    const result: ReviewResult = {
      submitted: 0,
      submittedThreadIds: [],
      commentIds: [],
      skipped,
      failed: errors.length,
      errors,
      accepted: false,
      reviewUrl: null,
      commitSha: session.headSha,
    }
    if (payload.length === 0 && !body && (needsContent(submission.event) || as.skipEmpty)) {
      return result
    }

    const pending = submission.event === 'PENDING'
    const filesUrl = `${pull.url}/files`
    let review: { id: number; htmlUrl: string | null }
    try {
      review = await this.github.createReview(token, owner, repo, prNumber, {
        commit_id: session.headSha,
        ...(pending ? {} : { event: submission.event }),
        body: [body, as.footer].filter(Boolean).join('\n\n'),
        comments: payload,
      })
    } catch (err) {
      if (as.onUnauthorized && err instanceof GitHubApiError && err.status === 401) {
        as.onUnauthorized()
        throw err
      }
      if (pending && isPendingReviewConflict(err)) {
        throw new ServiceError(
          'You already have a review in progress on GitHub. Submit or discard it there, then try again.',
          409,
          { code: 'pending_exists', url: filesUrl },
        )
      }
      return {
        ...result,
        failed: errors.length + payload.length,
        errors: [...errors, err instanceof Error ? err.message : 'GitHub rejected the review'],
      }
    }
    // A pending review's own page shows only to its author; the files page is where it is finished.
    const reviewUrl = pending ? filesUrl : review.htmlUrl
    await this.reviews.recordPostedReview(session.userId, session.id, {
      id: review.id,
      url: reviewUrl,
      event: submission.event,
    })
    // Without the ids a sent finding is still recognised by its wording later.
    const created = await this.github
      .reviewComments(token, owner, repo, prNumber, review.id)
      .catch(() => [])
    const commentIds = matchCreatedComments(sent, created)
    const ids = new Map(commentIds.map(entry => [entry.threadId, entry.githubCommentId]))
    await this.reviews.markThreadsSubmitted(
      session.userId,
      sent.map(entry => ({
        threadId: entry.threadId,
        body: entry.body,
        githubCommentId: ids.get(entry.threadId),
      })),
      { reviewUrl, headSha: session.headSha, review: { id: review.id, pending } },
    )
    return {
      ...result,
      submitted: payload.length,
      submittedThreadIds: sent.map(entry => entry.threadId),
      commentIds,
      accepted: true,
      reviewUrl,
    }
  }

  /**
   * GitHub's review threads into this session, and the ones the author resolved there resolved
   * here. A thread on a line this session's code does not have is left out: it would sit on
   * whatever happens to be at that line.
   */
  async pullComments(session: ReviewSessionRecord): Promise<PullCommentsResult> {
    refuseExample(session, 'there are no comments to bring in from GitHub')
    const token = await this.prToken(session)
    const { owner, repo, userId } = session
    const prNumber = session.prNumber!
    return this.githubLock(userId)(async () => {
      await this.reconcilePendingReviews(session, token)
      const [remoteComments, remoteState] = await Promise.all([
        this.github.pullComments(token, owner, repo, prNumber),
        this.github.threadState(token, owner, repo, prNumber),
      ])
      const remote = groupPulledThreads(remoteComments)
      const local = await this.reviews.threadsForSession(userId, session.id)

      const incoming = remote.filter(thread => !existingThreadFor(local, thread))
      const lineCounts = new Map<string, number>()
      for (const side of ['old', 'new'] as const) {
        const paths = [
          ...new Set(
            incoming.filter(thread => thread.side === side).map(thread => thread.filePath),
          ),
        ]
        const contents = await this.fromMirror(session, () =>
          this.mirrors.readFiles(
            owner,
            repo,
            token,
            side === 'old' ? session.baseSha : session.headSha,
            paths,
          ),
        )
        for (const [path, content] of contents) {
          if (content != null) {
            lineCounts.set(`${side}\0${path}`, splitLines(content).length)
          }
        }
      }
      const unmappable = new Set(
        incoming.filter(
          thread => (lineCounts.get(`${thread.side}\0${thread.filePath}`) ?? 0) < thread.endLine,
        ),
      )

      const settled = remoteState ? threadsResolvedRemotely(local, remoteState) : []
      for (const threadId of settled) {
        await this.reviews.updateThreadStatus(userId, threadId, 'resolved')
      }

      let pulled = 0
      let skipped = 0
      for (const thread of remote) {
        if (unmappable.has(thread)) {
          continue
        }
        const existing = existingThreadFor(local, thread)
        if (existing) {
          skipped++
          if (existing.githubCommentId == null) {
            await this.reviews.setThreadForgeComment(userId, existing.id, thread.firstCommentId)
            existing.githubCommentId = thread.firstCommentId
          }
          continue
        }
        const [first, ...rest] = thread.comments
        const created = await this.reviews.createThread({
          userId,
          sessionId: session.id,
          filePath: thread.filePath,
          side: thread.side,
          startLine: thread.startLine,
          endLine: thread.endLine,
          body: first.body,
          author: { name: first.authorName, type: first.authorType },
          githubCommentId: thread.firstCommentId,
          createdAt: storedTime(first.createdAt),
        })
        for (const reply of rest) {
          await this.reviews.addReply(
            userId,
            created.id,
            reply.body,
            { name: reply.authorName, type: reply.authorType },
            'review',
            storedTime(reply.createdAt),
          )
        }
        pulled++
      }
      return {
        pulled,
        skipped,
        resolved: settled.length,
        resolutionUnavailable: remoteState === null,
        unmapped: unmappable.size,
      }
    })
  }
}

/** A verdict says something on its own; a plain comment, and a review finished on GitHub, need a summary or a comment. */
function needsContent(event: PostedReviewEvent): boolean {
  return event === 'COMMENT' || event === 'PENDING'
}

/** GitHub allows one pending review per reader and pull request, and answers 422 to a second. */
function isPendingReviewConflict(err: unknown): boolean {
  return err instanceof GitHubApiError && err.status === 422 && /pending review/i.test(err.message)
}

/** A time from GitHub in the form this server stores; one it cannot read is now. */
function storedTime(at: string): string {
  const ms = Date.parse(at)
  return new Date(Number.isNaN(ms) ? Date.now() : ms).toISOString()
}

/** Only the finding travels, never the conversation that followed it. */
function findingOf(thread: CommentThread): string | undefined {
  return thread.comments.find(comment => comment.kind === 'review')?.body
}

function sessionMode(input: CreateSessionInput): 'pr' | 'shas' | 'patch' {
  const hasPr = input.pr !== undefined
  const hasHead = input.head !== undefined
  const hasPatch = input.patch !== undefined
  if (hasPr && !hasHead && !hasPatch && input.base === undefined) {
    if (!Number.isInteger(input.pr) || input.pr! < 1) {
      throw new ServiceError('pr must be a positive integer')
    }
    return 'pr'
  }
  if (!hasPr && input.base !== undefined && hasHead !== hasPatch) {
    if (!isSha(input.base)) {
      throw new ServiceError('base must be a full 40-character commit sha')
    }
    if (hasHead) {
      if (!isSha(input.head!)) {
        throw new ServiceError('head must be a full 40-character commit sha')
      }
      return 'shas'
    }
    if (!input.patch!.trim()) {
      throw new ServiceError('patch is empty')
    }
    if (Buffer.byteLength(input.patch!) > MAX_PATCH_BYTES) {
      throw new ServiceError(`patch is larger than ${MAX_PATCH_BYTES / 1024 / 1024} MB`)
    }
    // A binary hunk is compressed, so a small patch can describe a blob larger than the server's memory.
    if (BINARY_PATCH_LINE.test(input.patch!)) {
      throw new ServiceError(
        'The patch changes a binary file (GIT binary patch). Binary changes are not supported in a patch session; ' +
          'make the patch without the binary files.',
      )
    }
    return 'patch'
  }
  throw new ServiceError('Give exactly one of: pr; base and head; base and patch')
}

export const GROUP_NOTE_LIMIT = 200
export const GROUP_EXAMPLE_LINE_LIMIT = 6

function assertGroupExtras(group: FileGroup): void {
  const note = group.note?.trim() ?? ''
  if (note.length > GROUP_NOTE_LIMIT) {
    throw new ServiceError(
      `The note of "${group.title}" is ${note.length} characters; keep it to one sentence of at most ${GROUP_NOTE_LIMIT}`,
    )
  }
  const { example } = group
  if (!example) {
    return
  }
  if (!group.files.includes(example.file)) {
    throw new ServiceError(
      `The example of "${group.title}" is in "${example.file}", which is not one of the group's files`,
    )
  }
  const endLine = example.endLine ?? example.line
  if (endLine < example.line) {
    throw new ServiceError(`The example of "${group.title}" has endLine before line`)
  }
  const lines = endLine - example.line + 1
  if (lines > GROUP_EXAMPLE_LINE_LIMIT) {
    throw new ServiceError(
      `The example of "${group.title}" is ${lines} lines; show at most ${GROUP_EXAMPLE_LINE_LIMIT}`,
    )
  }
}

/** The group as it is kept: an empty note is no note. */
function storedGroup(group: FileGroup): FileGroup {
  const note = group.note?.trim()
  const { example } = group
  return {
    title: group.title,
    files: [...group.files],
    ...(note ? { note } : {}),
    ...(example
      ? {
          example: {
            file: example.file,
            line: example.line,
            endLine: example.endLine ?? example.line,
          },
        }
      : {}),
  }
}
