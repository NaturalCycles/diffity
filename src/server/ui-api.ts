import express from 'express'
import type { Request, Response, Router } from 'express'
import {
  isThreadStatus,
  parseCreateThreadRequest,
  parseDecisionsUpdate,
  parseDeleteThreadsRequest,
  parseEditCommentRequest,
  parsePreferencesUpdate,
  parsePullCommentsRequest,
  parseReplyRequest,
  parseReviewSubmission,
  parseSeenAnswerRequest,
  parseUpdateThreadStatusRequest,
  THREAD_STATUSES,
} from '../shared/api/index.js'
import type {
  CommentAuthor,
  FileContentResponse,
  AdvanceResponse,
  CopySessionResponse,
  DecisionsResponse,
  DecisionsUpdateResponse,
  LiveStatusResponse,
  NextPullResponse,
  ParseResult,
  RepoInfoResponse,
  ReviewRequestResponse,
  SessionAccess,
  UserPreferences,
  CommentThread,
  Comment,
} from '../shared/api/index.js'
import { splitLines } from './anchor.js'
import type { Decisions } from './decisions.js'
import { isExample } from './example.js'
import type { Live } from './live.js'
import { nextPull } from './next-pull.js'
import { requestReview, requestUpdateIfDue } from './review-request.js'
import { UnknownStepError } from './reviews.js'
import type { ReviewSessionRecord } from './reviews.js'
import type { Routine } from './routine.js'
import { describeSession, refuseExample, ServiceError } from './service.js'
import type { ReviewService } from './service.js'
import type { User, Users } from './users.js'

export interface UiApiDeps {
  service: ReviewService
  live: Live
  routine: Routine
  users: Users
  decisions: Decisions
  userFor: (req: Request) => Promise<User | null>
}

interface Scoped {
  user: User
  session: ReviewSessionRecord
  /** A guest reads the session's data as its owner and may change nothing of it; see `GUEST_WRITES`. */
  access: SessionAccess
}

export const READ_ONLY_MESSAGE = 'This session is shared with you read-only. Copy it to work on it.'

/** Why the example refuses a question, after "This is an example, so". */
const NO_ANSWER = 'no agent answers questions about it'

/** What a guest may send other than a read: a copy goes to a session of their own, and their decisions are theirs. */
const GUEST_WRITES = [
  { method: 'POST', path: '/copy' },
  { method: 'PATCH', path: '/decisions' },
]

function fail(
  res: Response,
  status: number,
  message: string,
  details?: Record<string, unknown>,
): void {
  res.status(status).json({ ...details, error: message })
}

function parsed<T>(res: Response, result: ParseResult<T>): T | null {
  if (!result.ok) {
    fail(res, 400, result.error)
    return null
  }
  return result.value
}

/** The `/api/*` subset the review UI needs, scoped to one session of the signed-in user. */
export function uiApiRouter(deps: UiApiDeps): Router {
  const { service, live, routine, users, decisions } = deps
  const reviews = service.reviews
  const router = express.Router({ mergeParams: true })
  router.use(express.json({ limit: '2mb' }))

  async function scope(req: Request, res: Response): Promise<Scoped | null> {
    const user = await deps.userFor(req)
    if (!user) {
      fail(res, 401, 'Sign in first')
      return null
    }
    const view = await service.viewSession(user.id, String(req.params['sid']))
    // A session the user can neither own nor read through its repository answers exactly like one that does not exist.
    if (!view || view.session.id !== req.params['sid']) {
      fail(res, 404, 'Session not found')
      return null
    }
    return { user, session: view.session, access: view.access }
  }

  function guestMayNot(req: Request): boolean {
    return (
      req.method !== 'GET' &&
      req.method !== 'HEAD' &&
      !GUEST_WRITES.some(write => req.method === write.method && req.path === write.path)
    )
  }

  function handle(work: (scoped: Scoped, req: Request, res: Response) => Promise<void> | void) {
    return async (req: Request, res: Response): Promise<void> => {
      try {
        const scoped = await scope(req, res)
        if (!scoped) {
          return
        }
        if (scoped.access === 'guest' && guestMayNot(req)) {
          fail(res, 403, READ_ONLY_MESSAGE)
          return
        }
        await work(scoped, req, res)
      } catch (err) {
        if (!res.headersSent) {
          fail(
            res,
            statusOf(err),
            err instanceof Error ? err.message : String(err),
            err instanceof ServiceError ? err.details : undefined,
          )
        }
      }
    }
  }

  /** For what belongs to the signed-in user rather than to the session in the path. */
  function handleUser(work: (user: User, req: Request, res: Response) => Promise<void>) {
    return async (req: Request, res: Response): Promise<void> => {
      try {
        const user = await deps.userFor(req)
        if (!user) {
          fail(res, 401, 'Sign in first')
          return
        }
        await work(user, req, res)
      } catch (err) {
        if (!res.headersSent) {
          fail(res, 500, err instanceof Error ? err.message : String(err))
        }
      }
    }
  }

  function author(user: User): CommentAuthor {
    return { name: user.name, type: 'user' }
  }

  async function ask(
    { user, session }: Scoped,
    threadId: string,
    commentId: string,
  ): Promise<void> {
    await live.ask(user.id, session.id, threadId, commentId)
    if (!(await live.status(user.id, session.id)).listening) {
      await routine.fire(user.id, session, 'ask')
    }
  }

  /** The earlier sessions are the owner's, so a guest is told of none. */
  async function earlierSessions(
    session: ReviewSessionRecord,
    access: SessionAccess,
  ): Promise<string[]> {
    return access === 'guest' ? [] : service.earlierSessions(session)
  }

  function sessionMatches(res: Response, session: ReviewSessionRecord, asked: unknown): boolean {
    if (asked !== undefined && asked !== null && asked !== '' && asked !== session.id) {
      fail(res, 400, 'session does not match this review')
      return false
    }
    return true
  }

  async function threadInSession(
    res: Response,
    { user, session }: Scoped,
    threadId: string,
  ): Promise<CommentThread | null> {
    const thread = await reviews.getThread(user.id, threadId)
    if (!thread || thread.sessionId !== session.id) {
      fail(res, 404, 'Thread not found')
      return null
    }
    return thread
  }

  async function commentInSession(
    res: Response,
    { user, session }: Scoped,
    commentId: string,
  ): Promise<{ comment: Comment; threadId: string; sessionId: string } | null> {
    const comment = await reviews.findComment(user.id, commentId)
    if (!comment || comment.sessionId !== session.id) {
      fail(res, 404, 'Comment not found')
      return null
    }
    return comment
  }

  router.get(
    '/preferences',
    handleUser(async (user, _req, res) => {
      res.json((await users.preferences(user.id)) satisfies UserPreferences)
    }),
  )

  router.patch(
    '/preferences',
    handleUser(async (user, req, res) => {
      const update = parsed(res, parsePreferencesUpdate(req.body))
      if (update) {
        res.json(
          (await users.updatePreferences(user.id, update, {
            onlyMissing: req.query['missing'] === '1',
          })) satisfies UserPreferences,
        )
      }
    }),
  )

  router.get(
    '/info',
    handle(async ({ user, session, access }, _req, res) => {
      const guest = access === 'guest'
      const reviewed = session.review.startedAt !== null || session.review.doneAt !== null
      if (!guest && reviewed && !isExample(session)) {
        // Here and not where the page is served, because a review can arrive while the page is open.
        await users.markGuideStep(user.id, 'reviewPageOpened')
      }
      res.json({
        name: `${session.owner}/${session.repo}`,
        branch: session.prMeta?.headRef ?? session.headSha.slice(0, 7),
        root: `github.com/${session.owner}/${session.repo}`,
        description: describeSession(session),
        sessionId: session.id,
        review: session.review,
        github: session.prNumber === null ? null : { owner: session.owner, repo: session.repo },
        ...(isExample(session) ? { example: true } : {}),
        movedOn: await service.movedOn(session),
        severities: await service.severities(session),
        fileGroups: session.fileGroups,
        postedReview: session.postedReview,
        headSha: session.headSha,
        update: await service.reviewUpdate(session),
        earlierSessions: await earlierSessions(session, access),
        viewerId: user.id,
        access,
        ...(guest ? { sharedBy: (await users.get(session.userId))?.name ?? 'another user' } : {}),
      } satisfies RepoInfoResponse)
    }),
  )

  router.get(
    '/decisions',
    handle(async ({ user, session, access }, _req, res) => {
      const earlier = await earlierSessions(session, access)
      res.json({
        decided: await decisions.load(user.id, session.id, earlier),
      } satisfies DecisionsResponse)
    }),
  )

  router.patch(
    '/decisions',
    handle(async ({ user, session, access }, req, res) => {
      const update = parsed(res, parseDecisionsUpdate(req.body))
      if (update) {
        const earlier = await earlierSessions(session, access)
        res.json({
          decided: await decisions.update(user.id, session.id, earlier, update),
        } satisfies DecisionsUpdateResponse)
      }
    }),
  )

  router.post(
    '/advance',
    handle(async ({ user, session }, req, res) => {
      const carry = req.body?.prepare !== true
      const advanced = await service.advanceSession(session, { carry })
      if (carry && advanced.id !== session.id) {
        await requestUpdateIfDue({ live, routine, reviews }, user.id, advanced.id)
      }
      res.json({ sessionId: advanced.id, headSha: advanced.headSha } satisfies AdvanceResponse)
    }),
  )

  router.get(
    '/diff',
    handle(async ({ session }, req, res) => {
      res.json(
        await service.parsedDiff(session, { ignoreWhitespace: req.query['whitespace'] === 'hide' }),
      )
    }),
  )

  router.get(
    '/file/{*path}',
    handle(async ({ session }, req, res) => {
      const raw = (req.params as { path?: string | string[] }).path
      const path = Array.isArray(raw) ? raw.join('/') : (raw ?? '')
      const content = await service.readFile(session, 'old', path)
      if (content === null) {
        fail(res, 404, `File not found: ${path}`)
        return
      }
      res.json({ path, content: splitLines(content) } satisfies FileContentResponse)
    }),
  )

  router.get(
    '/threads',
    handle(async ({ session, access }, req, res) => {
      if (!sessionMatches(res, session, req.query['session'])) {
        return
      }
      const status =
        typeof req.query['status'] === 'string' && req.query['status']
          ? req.query['status']
          : undefined
      if (status !== undefined && !isThreadStatus(status)) {
        fail(res, 400, `status must be one of: ${THREAD_STATUSES.join(', ')}`)
        return
      }
      const threads = await reviews.threadsForSession(session.userId, session.id, status)
      res.json(access === 'guest' ? threads.map(withoutSeen) : threads)
    }),
  )

  router.post(
    '/threads',
    handle(async (scoped, req, res) => {
      const { user, session } = scoped
      const body = parsed(res, parseCreateThreadRequest(req.body))
      if (!body || !sessionMatches(res, session, body.sessionId)) {
        return
      }
      if (body.ask) {
        refuseExample(session, NO_ANSWER)
      }
      const thread = await reviews.createThread({
        userId: user.id,
        sessionId: session.id,
        filePath: body.filePath,
        side: body.side,
        startLine: body.startLine,
        endLine: body.endLine,
        body: body.body,
        author: author(user),
        anchorContent: body.anchorContent,
        kind: body.ask ? 'aside' : (body.kind ?? 'review'),
        stepId: body.stepId,
      })
      if (body.ask) {
        await ask(scoped, thread.id, thread.comments[0].id)
      }
      res.json(body.ask ? await reviews.getThread(user.id, thread.id) : thread)
    }),
  )

  router.delete(
    '/threads',
    handle(async ({ user, session }, req, res) => {
      const body = parsed(res, parseDeleteThreadsRequest(req.body))
      if (!body || !sessionMatches(res, session, body.sessionId)) {
        return
      }
      await reviews.deleteThreadsForSession(user.id, session.id)
      res.json({ ok: true })
    }),
  )

  router.post(
    '/threads/:id/reply',
    handle(async (scoped, req, res) => {
      const thread = await threadInSession(res, scoped, String(req.params['id']))
      const body = thread && parsed(res, parseReplyRequest(req.body))
      if (!thread || !body) {
        return
      }
      if (body.ask) {
        refuseExample(scoped.session, NO_ANSWER)
      }
      const kind = body.ask ? 'aside' : (body.kind ?? 'review')
      const reply = await reviews.addReply(
        scoped.user.id,
        thread.id,
        body.body,
        author(scoped.user),
        kind,
      )
      if (body.ask) {
        await ask(scoped, thread.id, reply.id)
      }
      res.json(body.ask ? { ...reply, ask: 'pending' } : reply)
    }),
  )

  router.patch(
    '/threads/:id/status',
    handle(async (scoped, req, res) => {
      const thread = await threadInSession(res, scoped, String(req.params['id']))
      const body = thread && parsed(res, parseUpdateThreadStatusRequest(req.body))
      if (!thread || !body) {
        return
      }
      await reviews.updateThreadStatus(
        scoped.user.id,
        thread.id,
        body.status,
        body.summary,
        body.summary ? { name: 'System', type: 'user' } : undefined,
      )
      res.json({ ok: true })
    }),
  )

  router.patch(
    '/threads/:id/seen',
    handle(async (scoped, req, res) => {
      const thread = await threadInSession(res, scoped, String(req.params['id']))
      const body = thread && parsed(res, parseSeenAnswerRequest(req.body))
      if (!thread || !body) {
        return
      }
      await reviews.markAnswerSeen(scoped.user.id, thread.id, body.commentId)
      res.json({ ok: true })
    }),
  )

  router.delete(
    '/threads/:id',
    handle(async (scoped, req, res) => {
      const thread = await threadInSession(res, scoped, String(req.params['id']))
      if (!thread) {
        return
      }
      await reviews.deleteThread(scoped.user.id, thread.id)
      res.json({ ok: true })
    }),
  )

  router.patch(
    '/comments/:id',
    handle(async (scoped, req, res) => {
      const comment = await commentInSession(res, scoped, String(req.params['id']))
      const body = comment && parsed(res, parseEditCommentRequest(req.body))
      if (!comment || !body) {
        return
      }
      await reviews.editComment(scoped.user.id, comment.comment.id, body.body)
      res.json({ ok: true })
    }),
  )

  router.delete(
    '/comments/:id',
    handle(async (scoped, req, res) => {
      const comment = await commentInSession(res, scoped, String(req.params['id']))
      if (!comment) {
        return
      }
      await reviews.deleteComment(scoped.user.id, comment.comment.id)
      res.json({ ok: true })
    }),
  )

  router.get(
    '/tours',
    handle(async ({ session }, req, res) => {
      if (!sessionMatches(res, session, req.query['session'])) {
        return
      }
      res.json(await reviews.toursForSession(session.userId, session.id))
    }),
  )

  router.get(
    '/live/status',
    handle(async ({ user, session, access }, _req, res) => {
      if (access === 'guest' || isExample(session)) {
        res.json({
          listening: false,
          lastPollAt: null,
          working: 0,
          calledAt: null,
          callFailedAt: null,
          routine: false,
        } satisfies LiveStatusResponse)
        return
      }
      res.json({
        ...(await live.status(user.id, session.id)),
        routine: await routine.callableFor(user.id, session),
      } satisfies LiveStatusResponse)
    }),
  )

  // Calls the routine again for the questions still waiting on the session, after a call that failed.
  router.post(
    '/live/retry',
    handle(async ({ user, session }, _req, res) => {
      refuseExample(session, NO_ANSWER)
      const status = await live.status(user.id, session.id)
      if (!status.listening && (await live.hasWaitingQuestion(user.id, session.id))) {
        await routine.fire(user.id, session, 'ask')
      }
      res.json({
        ...(await live.status(user.id, session.id)),
        routine: await routine.callableFor(user.id, session),
      } satisfies LiveStatusResponse)
    }),
  )

  router.post(
    '/review-request',
    handle(async ({ user, session }, _req, res) => {
      const current = await service.sessionToReview(session)
      await requestReview(live, routine, user.id, current)
      res.json({
        ...(await reviews.getSession(user.id, current.id))!.review,
        sessionId: current.id,
      } satisfies ReviewRequestResponse)
    }),
  )

  // Asked with the viewer's own token: GitHub lists a pending review only to its author, so a guest
  // does not see the owner's.
  router.get(
    '/github/details',
    handle(async ({ user, session }, _req, res) => {
      res.json(await service.gitHubDetails(session, user.id))
    }),
  )

  router.post(
    '/github/create-review',
    handle(async ({ session }, req, res) => {
      const body = parsed(res, parseReviewSubmission(req.body))
      if (body) {
        res.json(await service.postReview(session, body))
      }
    }),
  )

  // The page asks once a review is posted. The list is the viewer's own, whoever the session belongs to.
  router.get(
    '/next-pull',
    handle(async ({ user, session }, _req, res) => {
      refuseExample(session, 'no pull request follows it')
      const [found, status, routineConfigured] = await Promise.all([
        nextPull({ service, decisions }, user.id, session),
        live.userStatus(user.id),
        routine.configured(user.id),
      ])
      if (!found) {
        fail(res, 403, 'Connect GitHub first')
        return
      }
      res.json({
        ...found,
        agentReachable: status.listening || routineConfigured,
      } satisfies NextPullResponse)
    }),
  )

  router.post(
    '/copy',
    handle(async ({ user, session }, _req, res) => {
      const copy = await service.copySession(user.id, session)
      res.json({
        sessionId: copy.session.id,
        url: service.sessionUrl(copy.session.id),
        copied: copy.copied,
      } satisfies CopySessionResponse)
    }),
  )

  router.post(
    '/github/pull-comments',
    handle(async ({ session }, req, res) => {
      const body = parsed(res, parsePullCommentsRequest(req.body))
      if (body && sessionMatches(res, session, body.sessionId)) {
        res.json(await service.pullComments(session))
      }
    }),
  )

  router.use((_req: Request, res: Response) => fail(res, 404, 'Not found'))
  return router
}

/** A guest is not told which answers the owner has read. */
function withoutSeen(thread: CommentThread): CommentThread {
  return { ...thread, seenCommentId: undefined }
}

function statusOf(err: unknown): number {
  if (err instanceof ServiceError) {
    return err.status
  }
  return err instanceof UnknownStepError ? 400 : 500
}
