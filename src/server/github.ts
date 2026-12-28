import type { PrReview } from '../shared/api/index.js'
import type { Users } from './users.js'

/** Whose GitHub credentials act for a user. */
export interface GitHubAccess {
  tokenFor: (userId: string) => Promise<string | null>
}

/** A token the user pasted on the settings page, for a server without the GitHub App. */
export class StoredTokenAccess implements GitHubAccess {
  constructor(
    private readonly users: Users,
    private readonly fallbackToken: string | null,
  ) {}

  async tokenFor(userId: string): Promise<string | null> {
    return (await this.users.gitHubToken(userId)) ?? this.fallbackToken
  }
}

export interface RepoInfo {
  owner: string
  name: string
  /** GitHub's own measure of the repository, in kilobytes. */
  sizeKb: number
}

export interface PullInfo {
  title: string
  url: string
  createdAt: string
  author: string
  body: string
  baseSha: string
  headSha: string
  headRef: string
  baseRef: string
  /** Closed or merged. */
  closed: boolean
}

export interface ReviewComment {
  id: number
  path: string
  line: number | null
  startLine: number | null
  side: string
  body: string
  inReplyToId: number | null
  login: string
  isBot: boolean
  createdAt: string
}

export interface RemoteThreadState {
  filePath: string
  side: 'old' | 'new'
  endLine: number | null
  body: string
  isResolved: boolean
  /** The forge's id for the thread's first comment. */
  firstCommentId: number | null
}

export interface ReviewCommentPayload {
  path: string
  side: string
  line: number
  body: string
  start_line?: number
  start_side?: string
}

export interface ReviewRequest {
  owner: string
  repo: string
  number: number
  title: string
  author: string
  draft: boolean
  updatedAt: string
  url: string
  /** Unresolved review threads; known for the user's own pull requests only. */
  openThreads?: number
  /** More threads than one page holds, so `openThreads` counts only the first page. */
  moreThreads?: boolean
  /** Users and bots by login, and teams by name, whose review is still requested. */
  requestedReviewers?: string[]
  requestedReviewerCount?: number
  /** GitHub's APPROVED, CHANGES_REQUESTED or REVIEW_REQUIRED; null when the repository requires no review. */
  reviewDecision?: string | null
}

interface RawSearchIssue {
  number: number
  title: string
  html_url: string
  repository_url: string
  updated_at: string
  draft?: boolean
  user?: { login?: string } | null
}

export class GitHubApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}

type Fetch = typeof fetch

const PAGE_SIZE = 100
const MAX_PAGES = 30
const REQUEST_TIMEOUT_MS = 60_000

/** `listedRepoCount` reads one page, so it counts no further. */
export const MAX_COUNTED_REPOS = PAGE_SIZE
/** The user waits for this answer after saving a token, and the save does not depend on it. */
const REPO_COUNT_TIMEOUT_MS = 5000

const REVIEW_REQUESTS_QUERY = 'is:pr is:open archived:false review-requested:@me'
const OWN_PULLS_QUERY = 'is:pr is:open archived:false author:@me'
const THREADS_PAGE = 100

const OWN_PULLS_GRAPHQL = `query($q:String!){
  search(type:ISSUE,query:$q,first:50){
    nodes{
      ... on PullRequest{
        url
        reviewDecision
        reviewRequests(first:20){totalCount nodes{requestedReviewer{... on User{login} ... on Bot{login} ... on Team{name}}}}
        reviewThreads(first:${THREADS_PAGE}){totalCount nodes{isResolved}}
      }
    }
  }
}`

interface RawOwnPull {
  url?: string
  reviewDecision?: string | null
  reviewRequests?: {
    totalCount?: number
    nodes?: { requestedReviewer?: { login?: string; name?: string } | null }[]
  } | null
  reviewThreads?: { totalCount?: number; nodes?: { isResolved?: boolean }[] } | null
}

type OwnPullStatus = Required<
  Pick<
    ReviewRequest,
    | 'openThreads'
    | 'moreThreads'
    | 'requestedReviewers'
    | 'requestedReviewerCount'
    | 'reviewDecision'
  >
>

const REVIEW_THREADS_QUERY = `query($owner:String!,$repo:String!,$number:Int!){
  repository(owner:$owner,name:$repo){
    pullRequest(number:$number){
      reviewThreads(first:100){
        nodes{
          isResolved
          line
          originalLine
          diffSide
          path
          comments(first:1){ nodes{ body fullDatabaseId } }
        }
      }
    }
  }
}`

interface RawReviewThread {
  isResolved: boolean
  line: number | null
  originalLine: number | null
  diffSide: string
  path: string
  comments?: { nodes?: { body: string; fullDatabaseId?: string | null }[] }
}

interface RawComment {
  id: number
  path: string
  line: number | null
  start_line: number | null
  side: string
  body: string
  in_reply_to_id?: number | null
  user?: { login?: string; type?: string } | null
  created_at: string
}

function repoPath(owner: string, repo: string): string {
  return `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`
}

function toReviewComment(raw: RawComment): ReviewComment {
  return {
    id: raw.id,
    path: raw.path,
    line: raw.line ?? null,
    startLine: raw.start_line ?? null,
    side: raw.side,
    body: raw.body,
    inReplyToId: raw.in_reply_to_id ?? null,
    login: raw.user?.login ?? '',
    isBot: raw.user?.type === 'Bot',
    createdAt: raw.created_at,
  }
}

export class GitHubApi {
  private readonly logins = new Map<string, Promise<string | null>>()

  constructor(
    private readonly apiUrl: string,
    private readonly fetchImpl: Fetch = fetch,
  ) {}

  private async request(
    token: string | null,
    path: string,
    init: { method?: string; body?: unknown; timeoutMs?: number } = {},
  ): Promise<Response> {
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'diffity-server',
    }
    if (token) {
      headers['Authorization'] = `Bearer ${token}`
    }
    if (init.body !== undefined) {
      headers['Content-Type'] = 'application/json'
    }
    return this.fetchImpl(`${this.apiUrl}${path}`, {
      method: init.method ?? 'GET',
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(init.timeoutMs ?? REQUEST_TIMEOUT_MS),
    })
  }

  private async json<T>(
    token: string | null,
    path: string,
    init: { method?: string; body?: unknown; timeoutMs?: number } = {},
  ): Promise<T> {
    const res = await this.request(token, path, init)
    if (!res.ok) {
      const detail = await res.text().catch(() => '')
      let message = detail
      try {
        const parsed = JSON.parse(detail) as { message?: string; errors?: unknown[] }
        message = [
          parsed.message,
          ...(parsed.errors ?? []).map(e => (typeof e === 'string' ? e : JSON.stringify(e))),
        ]
          .filter(Boolean)
          .join(': ')
      } catch {
        // Not JSON; the text is the message.
      }
      throw new GitHubApiError(
        `GitHub answered ${res.status} for ${init.method ?? 'GET'} ${path.split('?')[0]}${message ? `: ${message}` : ''}`,
        res.status,
      )
    }
    return (await res.json()) as T
  }

  private async paginate<T>(token: string | null, path: string): Promise<T[]> {
    const items: T[] = []
    for (let page = 1; page <= MAX_PAGES; page++) {
      const separator = path.includes('?') ? '&' : '?'
      const batch = await this.json<T[]>(
        token,
        `${path}${separator}per_page=${PAGE_SIZE}&page=${page}`,
      )
      items.push(...batch)
      if (batch.length < PAGE_SIZE) {
        break
      }
    }
    return items
  }

  /**
   * Whether this token may read the repository, answered by GitHub itself. Null for both "does not
   * exist" and "not yours": GitHub answers 404 to both so as not to say which.
   */
  async getRepo(token: string | null, owner: string, repo: string): Promise<RepoInfo | null> {
    const res = await this.request(token, repoPath(owner, repo))
    if (res.status === 404 || res.status === 403 || res.status === 401) {
      return null
    }
    if (!res.ok) {
      throw new GitHubApiError(`GitHub answered ${res.status} for ${owner}/${repo}`, res.status)
    }
    const json = (await res.json()) as { name: string; owner: { login: string }; size?: unknown }
    return {
      owner: json.owner.login,
      name: json.name,
      sizeKb: typeof json.size === 'number' ? json.size : 0,
    }
  }

  async getPull(
    token: string | null,
    owner: string,
    repo: string,
    prNumber: number,
  ): Promise<PullInfo | null> {
    const res = await this.request(token, `${repoPath(owner, repo)}/pulls/${prNumber}`)
    if (res.status === 404) {
      return null
    }
    if (!res.ok) {
      throw new GitHubApiError(
        `GitHub answered ${res.status} for ${owner}/${repo}#${prNumber}`,
        res.status,
      )
    }
    const json = (await res.json()) as {
      title: string
      html_url: string
      created_at: string
      body: string | null
      state?: string
      user: { login: string } | null
      base: { sha: string; ref: string }
      head: { sha: string; ref: string }
    }
    return {
      title: json.title,
      url: json.html_url,
      createdAt: json.created_at,
      author: json.user?.login ?? '',
      body: json.body ?? '',
      baseSha: json.base.sha,
      headSha: json.head.sha,
      headRef: json.head.ref,
      baseRef: json.base.ref,
      closed: json.state === 'closed',
    }
  }

  /** Asked with the App's JWT; GitHub answers 404 when the App is not installed on the repository. */
  async repoInstallationId(appJwt: string, owner: string, repo: string): Promise<number> {
    return (await this.json<{ id: number }>(appJwt, `${repoPath(owner, repo)}/installation`)).id
  }

  async createInstallationToken(
    appJwt: string,
    installationId: number,
  ): Promise<{ token: string; expiresAt: string }> {
    const json = await this.json<{ token: string; expires_at: string }>(
      appJwt,
      `/app/installations/${installationId}/access_tokens`,
      { method: 'POST' },
    )
    return { token: json.token, expiresAt: json.expires_at }
  }

  /** The token's own account; asked once per token. */
  /**
   * Asks GitHub who the token belongs to, once and uncached: 'rejected' when GitHub refuses it as a
   * credential, 'unreachable' when GitHub gave no answer about it.
   */
  async checkToken(token: string): Promise<{ login: string | null } | 'rejected' | 'unreachable'> {
    try {
      const user = await this.json<{ login?: string }>(token, '/user')
      return { login: user.login ?? null }
    } catch (err) {
      return err instanceof GitHubApiError && err.status === 401 ? 'rejected' : 'unreachable'
    }
  }

  /**
   * How many repositories GitHub lists for the token, up to MAX_COUNTED_REPOS; null when GitHub gave no list.
   * The list holds what the token's account has explicit permission to access, so a public repository that
   * diffity could read anyway is counted only when the account has a role on it.
   */
  async listedRepoCount(token: string): Promise<number | null> {
    try {
      const repos = await this.json<unknown>(token, `/user/repos?per_page=${MAX_COUNTED_REPOS}`, {
        timeoutMs: REPO_COUNT_TIMEOUT_MS,
      })
      return Array.isArray(repos) ? repos.length : null
    } catch {
      return null
    }
  }

  async viewerLogin(token: string): Promise<string | null> {
    let login = this.logins.get(token)
    if (!login) {
      if (this.logins.size > 1000) {
        this.logins.clear()
      }
      login = this.json<{ login?: string }>(token, '/user').then(
        user => user.login ?? null,
        () => null,
      )
      void login.then(value => {
        if (value === null) {
          this.logins.delete(token)
        }
      })
      this.logins.set(token, login)
    }
    return login
  }

  /** Open pull requests waiting for the token's own review, most recently updated first. */
  async reviewRequests(token: string): Promise<ReviewRequest[]> {
    return this.searchPulls(token, REVIEW_REQUESTS_QUERY)
  }

  /**
   * The token's own open pull requests, most recently updated first, with who each is waiting on where
   * GitHub lets the token see it. Review threads and requested reviewers live on GraphQL only, which
   * refuses them in repositories the App is not installed on; those pull requests come without them.
   */
  async ownPulls(token: string): Promise<ReviewRequest[]> {
    const pulls = await this.searchPulls(token, OWN_PULLS_QUERY)
    if (pulls.length === 0) {
      return pulls
    }
    let statuses: Map<string, OwnPullStatus>
    try {
      statuses = await this.ownPullStatuses(token)
    } catch (err) {
      console.warn(
        `Reading who pull requests wait on failed: ${err instanceof Error ? err.message : String(err)}`,
      )
      statuses = new Map()
    }
    return pulls.map(pull => ({ ...pull, ...statuses.get(pull.url) }))
  }

  /** By pull request URL. A pull request GraphQL refuses is a null node with an error of its own, and is left out. */
  private async ownPullStatuses(token: string): Promise<Map<string, OwnPullStatus>> {
    const json = await this.json<{
      data?: { search?: { nodes?: (RawOwnPull | null)[] } }
      errors?: { message?: string }[]
    }>(token, '/graphql', {
      method: 'POST',
      body: { query: OWN_PULLS_GRAPHQL, variables: { q: `${OWN_PULLS_QUERY} sort:updated-desc` } },
    })
    if (!json.data?.search) {
      throw new Error(json.errors?.map(e => e.message).join('; ') || 'no data')
    }
    const statuses = new Map<string, OwnPullStatus>()
    for (const node of json.data.search.nodes ?? []) {
      if (!node?.url || !node.reviewThreads || !node.reviewRequests) {
        continue
      }
      const threads = node.reviewThreads.nodes ?? []
      const reviewers = (node.reviewRequests.nodes ?? [])
        .map(request => request.requestedReviewer?.login ?? request.requestedReviewer?.name)
        .filter((name): name is string => !!name)
      statuses.set(node.url, {
        openThreads: threads.filter(thread => !thread.isResolved).length,
        moreThreads: (node.reviewThreads.totalCount ?? 0) > threads.length,
        requestedReviewers: reviewers,
        requestedReviewerCount: node.reviewRequests.totalCount ?? reviewers.length,
        reviewDecision: node.reviewDecision ?? null,
      })
    }
    return statuses
  }

  private async searchPulls(token: string, q: string): Promise<ReviewRequest[]> {
    const query = new URLSearchParams({ q, sort: 'updated', order: 'desc', per_page: '50' })
    let result: { items?: RawSearchIssue[] }
    try {
      result = await this.json(token, `/search/issues?${query.toString()}`)
    } catch (err) {
      // A query GitHub cannot validate, e.g. for an App without access, has no results. A rate limit's 403 is a failure.
      if (err instanceof GitHubApiError && err.status === 422) {
        console.warn(`Searching pull requests failed: ${err.message}`)
        return []
      }
      throw err
    }
    return (result.items ?? []).flatMap(item => {
      const repo = /\/repos\/([^/]+)\/([^/]+)$/.exec(item.repository_url)
      if (!repo) {
        return []
      }
      return [
        {
          owner: decodeURIComponent(repo[1]),
          repo: decodeURIComponent(repo[2]),
          number: item.number,
          title: item.title,
          author: item.user?.login ?? '',
          draft: !!item.draft,
          updatedAt: item.updated_at,
          url: item.html_url,
        },
      ]
    })
  }

  async pullComments(
    token: string,
    owner: string,
    repo: string,
    prNumber: number,
  ): Promise<ReviewComment[]> {
    return (
      await this.paginate<RawComment>(token, `${repoPath(owner, repo)}/pulls/${prNumber}/comments`)
    ).map(toReviewComment)
  }

  async reviews(token: string, owner: string, repo: string, prNumber: number): Promise<PrReview[]> {
    const raw = await this.paginate<{
      user?: { login?: string; type?: string }
      state?: string
      body?: string
      submitted_at?: string
    }>(token, `${repoPath(owner, repo)}/pulls/${prNumber}/reviews`)
    return (
      raw
        .map(review => ({
          author: review.user?.login ?? 'unknown',
          isBot: review.user?.type === 'Bot',
          state: review.state ?? 'COMMENTED',
          body: review.body ?? '',
          submittedAt: review.submitted_at ?? '',
        }))
        // A review with no body and no verdict is the wrapper of a batch of inline comments. A pending
        // one is the viewer's own, not submitted.
        .filter(
          review =>
            review.state !== 'PENDING' &&
            (review.body.trim().length > 0 || review.state !== 'COMMENTED'),
        )
    )
  }

  /**
   * One review's state and page, or null when the pull request has no such review any more: a
   * pending review the viewer discarded. GitHub lists a pending review to its author only.
   */
  async reviewState(
    token: string,
    owner: string,
    repo: string,
    prNumber: number,
    reviewId: number,
  ): Promise<{ state: string; htmlUrl: string | null } | null> {
    try {
      const review = await this.json<{ state?: string; html_url?: string }>(
        token,
        `${repoPath(owner, repo)}/pulls/${prNumber}/reviews/${reviewId}`,
      )
      return { state: review.state ?? 'COMMENTED', htmlUrl: review.html_url ?? null }
    } catch (err) {
      if (err instanceof GitHubApiError && err.status === 404) {
        return null
      }
      throw err
    }
  }

  /** Without `event` GitHub keeps the review PENDING: started, and visible only to its author until submitted. */
  async createReview(
    token: string,
    owner: string,
    repo: string,
    prNumber: number,
    review: { commit_id: string; event?: string; body: string; comments: ReviewCommentPayload[] },
  ): Promise<{ id: number; htmlUrl: string | null }> {
    const json = await this.json<{ id: number; html_url?: string }>(
      token,
      `${repoPath(owner, repo)}/pulls/${prNumber}/reviews`,
      {
        method: 'POST',
        body: review,
      },
    )
    return { id: json.id, htmlUrl: json.html_url ?? null }
  }

  async reviewComments(
    token: string,
    owner: string,
    repo: string,
    prNumber: number,
    reviewId: number,
  ): Promise<ReviewComment[]> {
    return (
      await this.paginate<RawComment>(
        token,
        `${repoPath(owner, repo)}/pulls/${prNumber}/reviews/${reviewId}/comments`,
      )
    ).map(toReviewComment)
  }

  /**
   * Whether the author has ticked a thread off, which lives on GraphQL's review threads only. One
   * page: past a hundred threads the rest are left open here, never wrongly closed. Null when the
   * question could not be asked, as opposed to asked with nothing back.
   */
  async threadState(
    token: string,
    owner: string,
    repo: string,
    prNumber: number,
  ): Promise<RemoteThreadState[] | null> {
    try {
      const json = await this.json<{
        data?: { repository?: { pullRequest?: { reviewThreads?: { nodes?: RawReviewThread[] } } } }
      }>(token, '/graphql', {
        method: 'POST',
        body: { query: REVIEW_THREADS_QUERY, variables: { owner, repo, number: prNumber } },
      })
      const nodes = json.data?.repository?.pullRequest?.reviewThreads?.nodes
      if (!nodes) {
        return null
      }
      return nodes.flatMap(node => {
        const first = node.comments?.nodes?.[0]
        if (!first?.body || !node.path) {
          return []
        }
        return [
          {
            filePath: node.path,
            side: node.diffSide === 'LEFT' ? ('old' as const) : ('new' as const),
            endLine: node.line ?? node.originalLine ?? null,
            body: first.body,
            isResolved: node.isResolved,
            firstCommentId: first.fullDatabaseId == null ? null : Number(first.fullDatabaseId),
          },
        ]
      })
    } catch {
      return null
    }
  }
}
