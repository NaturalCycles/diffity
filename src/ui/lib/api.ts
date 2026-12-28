import type {
  AdvanceResponse,
  Comment,
  CommentAuthor,
  CommentThread,
  CopySessionResponse,
  CreateThreadRequest,
  DiffResponse,
  FileContentResponse,
  GitHubDetails,
  LiveStatusResponse,
  MovedOnRefusal,
  NextPullResponse,
  PendingExistsRefusal,
  PullCommentsResult,
  RepoInfoResponse,
  ReplyRequest,
  ReviewRequestResponse,
  ReviewResult,
  ReviewSubmission,
  SeenAnswerRequest,
  ThreadStatus,
  Tour,
} from '../../shared/api/index.js'
import { apiPath } from './base.js'
import { apiRequest } from './request.js'

export type {
  GitHubDetails,
  MovedOn,
  PostedReviewEvent,
  PrComment,
  ReviewEvent,
  ReviewRun,
  ReviewState,
  Tour,
  TourStep,
} from '../../shared/api/index.js'

async function apiFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await apiRequest(apiPath(url), init)
  if (!res.ok) {
    throw new Error(await errorMessage(res))
  }
  return res.json()
}

async function apiVoid(url: string, init?: RequestInit): Promise<void> {
  const res = await apiRequest(apiPath(url), init)
  if (!res.ok) {
    throw new Error(await errorMessage(res))
  }
}

async function errorMessage(res: Response): Promise<string> {
  const json = (await res.json().catch(() => null)) as { error?: string } | null
  return json?.error || `HTTP ${res.status}`
}

function buildUrl(path: string, params?: Record<string, string | undefined>): string {
  if (!params) {
    return path
  }
  const searchParams = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) {
      searchParams.set(key, value)
    }
  }
  const query = searchParams.toString()
  return query ? `${path}?${query}` : path
}

export async function fetchDiff(hideWhitespace: boolean): Promise<DiffResponse> {
  return apiFetch(buildUrl('/api/diff', { whitespace: hideWhitespace ? 'hide' : undefined }))
}

export async function fetchRepoInfo(): Promise<RepoInfoResponse> {
  return apiFetch('/api/info')
}

export async function fetchThreads(
  sessionId: string,
  status?: ThreadStatus,
): Promise<CommentThread[]> {
  return apiFetch(buildUrl('/api/threads', { session: sessionId, status }))
}

const JSON_HEADERS = { 'Content-Type': 'application/json' }

export async function createThread(data: CreateThreadRequest): Promise<CommentThread> {
  return apiFetch('/api/threads', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(data),
  })
}

export async function replyToThread(
  threadId: string,
  body: string,
  author: CommentAuthor,
  ask?: boolean,
): Promise<Comment> {
  const request: ReplyRequest = { body, author, ...(ask ? { ask } : {}) }
  return apiFetch(`/api/threads/${threadId}/reply`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(request),
  })
}

export async function updateThreadStatus(
  threadId: string,
  status: ThreadStatus,
  summary?: string,
): Promise<void> {
  return apiVoid(`/api/threads/${threadId}/status`, {
    method: 'PATCH',
    headers: JSON_HEADERS,
    body: JSON.stringify({ status, summary }),
  })
}

export async function deleteAllThreads(sessionId: string): Promise<void> {
  return apiVoid('/api/threads', {
    method: 'DELETE',
    headers: JSON_HEADERS,
    body: JSON.stringify({ sessionId }),
  })
}

export async function deleteThread(threadId: string): Promise<void> {
  return apiVoid(`/api/threads/${threadId}`, { method: 'DELETE' })
}

export async function editComment(commentId: string, body: string): Promise<void> {
  return apiVoid(`/api/comments/${commentId}`, {
    method: 'PATCH',
    headers: JSON_HEADERS,
    body: JSON.stringify({ body }),
  })
}

/**
 * A plain fetch rather than `apiRequest`: the page sends the mark again while the server lacks it,
 * so a failure must neither show anything nor count as a lost write.
 */
export async function markAnswerSeen(threadId: string, commentId: string): Promise<void> {
  const res = await fetch(apiPath(`/api/threads/${threadId}/seen`), {
    method: 'PATCH',
    headers: JSON_HEADERS,
    body: JSON.stringify({ commentId } satisfies SeenAnswerRequest),
    redirect: 'manual',
  })
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`)
  }
}

export async function deleteComment(commentId: string): Promise<void> {
  return apiVoid(`/api/comments/${commentId}`, { method: 'DELETE' })
}

export async function fetchFileContent(filePath: string): Promise<string[]> {
  const json = await apiFetch<FileContentResponse>(`/api/file/${encodeURIComponent(filePath)}`)
  return json.content
}

export async function fetchGitHubDetails(): Promise<GitHubDetails | null> {
  const res = await apiRequest(apiPath('/api/github/details'))
  if (!res.ok) {
    return null
  }
  return res.json()
}

/** The pull request has moved on since the session's head, and the review was not posted. */
export class MovedOnError extends Error {
  constructor(
    readonly headSha: string,
    readonly sessionHeadSha: string,
    message: string,
  ) {
    super(message)
  }
}

export async function createReviewOnGitHub(review: ReviewSubmission): Promise<ReviewResult> {
  const res = await apiRequest(apiPath('/api/github/create-review'), {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(review),
  })
  if (res.ok) {
    return res.json()
  }
  const json = (await res.json().catch(() => null)) as Partial<
    MovedOnRefusal | PendingExistsRefusal
  > | null
  if (res.status === 409 && json?.code === 'moved_on' && json.headSha && json.sessionHeadSha) {
    throw new MovedOnError(
      json.headSha,
      json.sessionHeadSha,
      json.error ?? 'The pull request has moved on',
    )
  }
  if (res.status === 409 && json?.code === 'pending_exists' && json.url) {
    throw new PendingExistsError(
      json.url,
      json.error ?? 'You already have a review in progress on GitHub',
    )
  }
  throw new Error(json?.error || `HTTP ${res.status}`)
}

/** The reader already has an unsubmitted review on the pull request, which GitHub allows one of. */
export class PendingExistsError extends Error {
  /** `url`: the pull request's files page, where that review is. */
  constructor(
    readonly url: string,
    message: string,
  ) {
    super(message)
  }
}

/** With `prepare` the session at the current head is made, but nothing is moved to it yet. */
export async function advanceSession(prepare = false): Promise<AdvanceResponse> {
  return apiFetch('/api/advance', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ prepare }),
  })
}

/** The caller's own session of this change, with this session's review copied in unless it already held work. */
export async function copySession(): Promise<CopySessionResponse> {
  return apiFetch('/api/copy', { method: 'POST', headers: JSON_HEADERS, body: '{}' })
}

export async function pullCommentsFromGitHub(sessionId: string): Promise<PullCommentsResult> {
  return apiFetch('/api/github/pull-comments', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ sessionId }),
  })
}

export async function fetchNextPull(): Promise<NextPullResponse> {
  return apiFetch('/api/next-pull')
}

export async function fetchLiveStatus(): Promise<LiveStatusResponse> {
  return apiFetch('/api/live/status')
}

/** Calls the user's routine again for the questions waiting on this session. */
export async function retryRoutineCall(): Promise<LiveStatusResponse> {
  return apiFetch('/api/live/retry', { method: 'POST' })
}

export async function requestReview(): Promise<ReviewRequestResponse> {
  return apiFetch('/api/review-request', { method: 'POST' })
}

export async function fetchTours(sessionId: string): Promise<Tour[]> {
  return apiFetch(`/api/tours?session=${encodeURIComponent(sessionId)}`)
}
