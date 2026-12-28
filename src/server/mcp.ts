import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { CallToolResult, GetPromptResult } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { GENERAL_THREAD_FILE_PATH, THREAD_STATUSES, TOUR_STEP_KINDS } from '../shared/api/index.js'
import type {
  CommentAuthor,
  CommentKind,
  CommentSide,
  CommentThread,
  RecheckVerdict,
  ThreadStatus,
  Tour,
  TourStatus,
  TourStep,
  TourStepChange,
  TourStepKind,
} from '../shared/api/index.js'
import { clampToFile, readAnchor, splitLines } from './anchor.js'
import type { AutomationTokens } from './automation.js'
import { MAX_WAIT_SECONDS, awaitCommand } from './live.js'
import type { Live } from './live.js'
import {
  attendantMethod,
  methodCall,
  reviewPromptMethod,
  reviewUpdateSteps,
  serverInstructions,
} from './method.js'
import { AmbiguousIdError } from './reviews.js'
import type { ReviewSessionRecord, SessionKind } from './reviews.js'
import {
  GROUP_EXAMPLE_LINE_LIMIT,
  GROUP_NOTE_LIMIT,
  ServiceError,
  describeSession,
  refuseExample,
} from './service.js'
import type { ReviewService } from './service.js'

export interface McpContext {
  service: ReviewService
  live: Live
  automationTokens: AutomationTokens
  userId: string
  /** Reached with an automation token rather than through OAuth. */
  automation: boolean
  /** Who the comments are from, as the connecting client named itself when it registered. */
  agentName: string
  version: string
  /** The one session a session token works on. */
  sessionScope?: string
}

function json(value: unknown): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] }
}

function text(value: string): CallToolResult {
  return { content: [{ type: 'text', text: value }] }
}

function failure(message: string): CallToolResult {
  return { content: [{ type: 'text', text: message }], isError: true }
}

/** Every tool answers a mistake as a result the model can read, never as a protocol error. */
function guarded<A>(
  work: (args: A) => Promise<CallToolResult>,
): (args: A) => Promise<CallToolResult> {
  return async args => {
    try {
      return await work(args)
    } catch (err) {
      if (err instanceof ServiceError || err instanceof AmbiguousIdError) {
        return failure(err.message)
      }
      return failure(`Unexpected error: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
}

function reviewPromptText(repo: string, pr?: string): string {
  const number = pr?.trim().replace(/^#/, '')
  const target = number
    ? `Review pull request #${number} of ${repo}: \`create_session { repo: "${repo}", pr: ${number} }\`.`
    : `Review a change in ${repo}.`
  return `${target}\n\n${reviewPromptMethod()}`
}

function reviewPrompt(input: { repo: string; pr?: string }): GetPromptResult {
  return {
    description: 'Review a change on this diffity server',
    messages: [
      { role: 'user', content: { type: 'text', text: reviewPromptText(input.repo, input.pr) } },
    ],
  }
}

const sessionArg = z.string().min(1).describe('Session id (full or its first 8 characters)')
const line = z.number().int().min(1)
const body = z.string().min(1)

/** How the agent names a verdict, and how it is kept. */
const RECHECK_VERDICTS: Record<'still_valid' | 'changed' | 'fixed', RecheckVerdict> = {
  still_valid: 'kept',
  changed: 'changed',
  fixed: 'fixed',
}

interface ThreadSummary {
  id: string
  status: ThreadStatus
  file: string | null
  side: CommentSide
  startLine: number
  endLine: number
  carried: boolean
  recheck: { verdict: RecheckVerdict; note: string | null } | null
  step: string | null
  comments: {
    id: string
    author: CommentAuthor
    kind: CommentKind
    body: string
    createdAt: string
  }[]
}

interface TourSummary {
  id: string
  topic: string
  status: TourStatus
  steps: {
    id: string
    kind: TourStepKind
    file: string
    line: number
    endLine: number
    annotation: string
    body: string
    change: TourStepChange | null
  }[]
}

interface SessionSummary {
  session: string
  url: string
  repo: string
  kind: SessionKind
  pr: number | null
  title: string | null
  description: string
  base: string
  head: string
  createdAt: string
}

function summariseThread(thread: CommentThread): ThreadSummary {
  return {
    id: thread.id,
    status: thread.status,
    file: thread.filePath === GENERAL_THREAD_FILE_PATH ? null : thread.filePath,
    side: thread.side,
    startLine: thread.startLine,
    endLine: thread.endLine,
    carried: thread.carried ?? false,
    recheck: thread.recheck ? { verdict: thread.recheck.verdict, note: thread.recheck.note } : null,
    step: thread.stepId,
    comments: thread.comments.map(comment => ({
      id: comment.id,
      author: comment.author,
      kind: comment.kind,
      body: comment.body,
      createdAt: comment.createdAt,
    })),
  }
}

function summariseTour(tour: Tour): TourSummary {
  return {
    id: tour.id,
    topic: tour.topic,
    status: tour.status,
    steps: tour.steps.map(step => ({
      id: step.id,
      kind: step.kind,
      file: step.filePath,
      line: step.startLine,
      endLine: step.endLine,
      annotation: step.annotation,
      body: step.body,
      change: step.change ?? null,
    })),
  }
}

export function createMcpServer(ctx: McpContext): McpServer {
  const { service, userId } = ctx
  const reviews = service.reviews
  const agent: CommentAuthor = { name: ctx.agentName, type: 'agent' }
  const server = new McpServer(
    { name: 'diffity', version: ctx.version },
    { instructions: serverInstructions(ctx.sessionScope !== undefined) },
  )

  async function session(id: string): Promise<ReviewSessionRecord> {
    const record = await service.requireSession(userId, id)
    if (ctx.sessionScope !== undefined && record.id !== ctx.sessionScope) {
      throw new ServiceError(`This token is for session ${ctx.sessionScope.slice(0, 8)} only`)
    }
    return record
  }

  async function thread(id: string, sessionId = ctx.sessionScope): Promise<CommentThread> {
    const found = await reviews.getThread(userId, id)
    if (!found) {
      throw new ServiceError(`No thread matches ${id}`)
    }
    if (sessionId !== undefined && found.sessionId !== (await session(sessionId)).id) {
      throw new ServiceError(`Thread ${id} belongs to another session`)
    }
    return found
  }

  async function tour(id: string): Promise<Tour> {
    const found = await reviews.getTour(userId, id)
    if (!found) {
      throw new ServiceError(`No walkthrough matches ${id}`)
    }
    if (ctx.sessionScope !== undefined) {
      await session(found.sessionId)
    }
    return found
  }

  async function tourStep(id: string): Promise<{ step: TourStep; tour: Tour }> {
    const found = await reviews.getTourStep(userId, id)
    if (!found) {
      throw new ServiceError(`No walkthrough step matches ${id}`)
    }
    return { step: found, tour: await tour(found.tourId) }
  }

  /** The head a step added or amended now is marked with: only while the session's carried review is updated. */
  function changeHead(record: ReviewSessionRecord): string | null {
    return record.updateFromSha === null ? null : record.headSha
  }

  function describe(record: ReviewSessionRecord): SessionSummary {
    return {
      session: record.id,
      url: service.sessionUrl(record.id),
      repo: `${record.owner}/${record.repo}`,
      kind: record.kind,
      pr: record.prNumber,
      title: record.prMeta?.title ?? null,
      description: describeSession(record),
      base: record.baseSha,
      head: record.headSha,
      createdAt: record.createdAt,
    }
  }

  // A session token's run works on its one session and reads the code from its own checkout.
  if (!ctx.sessionScope) {
    server.registerTool(
      'create_session',
      {
        description:
          'Open a review session on pushed code. Give the repository and exactly one of: `pr` (a pull request number); ' +
          '`base` and `head` (full commit shas); or `base` and `patch` (a unified diff applied to base, for work that is not pushed). ' +
          'Returns the session id, the URL the user opens to read the review, and the changed files. ' +
          "With `review: true` the session is queued for the agent waiting on the user's queue (live_token {}) to review. " +
          'The session is empty until an agent reviews it; review_method {} returns how to review it.',
        inputSchema: {
          repo: z.string().describe('"owner/name" on GitHub'),
          pr: z.number().int().positive().optional(),
          base: z.string().optional().describe('Full 40-character commit sha'),
          head: z.string().optional().describe('Full 40-character commit sha'),
          patch: z.string().optional().describe('Unified diff (git diff output) against base'),
          review: z
            .boolean()
            .optional()
            .describe('Queue the session for the agent waiting on your queue to review'),
        },
      },
      guarded(async ({ review, ...input }) => {
        const created = await service.createSession(userId, input)
        const queued = review ? await ctx.live.queueReview(userId, created.session.id) : false
        return json({
          ...describe(created.session),
          ...(review ? { review: queued ? 'queued' : 'already queued' } : {}),
          created: created.created,
          carriedThreads: created.carried,
          next: createSessionNext(review === true, created.session),
          files: created.files.map(file => ({
            status: file.status,
            path: file.newPath,
            ...(file.oldPath === file.newPath ? {} : { oldPath: file.oldPath }),
          })),
        })
      }),
    )

    server.registerTool(
      'review_method',
      {
        description:
          'The method for reviewing a session through these tools: the findings, the walkthrough with its decisions and ' +
          'interface changes, the file groups, and the hand-over. Call it before the first review in a conversation and ' +
          'follow it. The `review` prompt holds the same text.',
        inputSchema: {},
        annotations: { readOnlyHint: true },
      },
      guarded(async () => text(reviewPromptMethod())),
    )

    server.registerTool(
      'list_sessions',
      {
        description: 'List your review sessions, newest first.',
        inputSchema: { repo: z.string().optional().describe('Only sessions of this "owner/name"') },
        annotations: { readOnlyHint: true },
      },
      guarded(async ({ repo }) => {
        const [owner, name] = repo?.split('/') ?? []
        return json((await reviews.listSessions(userId, { owner, repo: name })).map(describe))
      }),
    )

    server.registerTool(
      'list_review_requests',
      {
        description:
          'List the open pull requests waiting for your review on GitHub, after your filters on the Settings page, ' +
          'each with your newest session on it, if any. Review one with create_session { repo, pr }.',
        inputSchema: {},
        annotations: { readOnlyHint: true },
      },
      guarded(async () => {
        const found = await service.reviewRequests(userId)
        if (!found) {
          throw new ServiceError(`Connect GitHub first, at ${service.settingsUrl()}`)
        }
        return json({
          requests: found.requests.map(request => ({
            repo: `${request.owner}/${request.repo}`,
            pr: request.number,
            title: request.title,
            author: request.author,
            draft: request.draft,
            updatedAt: request.updatedAt,
            url: request.url,
            session: request.session
              ? {
                  id: request.session.id,
                  headSha: request.session.headSha,
                  createdAt: request.session.createdAt,
                  review: request.session.review,
                  url: service.sessionUrl(request.session.id),
                }
              : null,
          })),
          hidden: found.hidden + found.drafts,
        })
      }),
    )

    server.registerTool(
      'get_diff',
      {
        description:
          "The session's unified diff; line numbers are in the @@ hunk headers. With `since`, the diff from that commit to the " +
          "session's head instead: what is new since the review being updated. `since` must be the head of one of your sessions " +
          "of the same pull request, such as the update's `previousHead`. After a rebase that diff also holds the changes the " +
          'rebase brought in from the base branch.',
        inputSchema: {
          session: sessionArg,
          file: z.string().optional().describe('Only this file'),
          since: z
            .string()
            .optional()
            .describe('Full 40-character commit sha: diff from here to the head'),
        },
        annotations: { readOnlyHint: true },
      },
      guarded(async args => {
        const record = await session(args.session)
        const raw =
          args.since === undefined
            ? await service.diffText(record, { path: args.file })
            : await service.diffSince(record, args.since, { path: args.file })
        return text(raw.trim() ? raw : 'No changes.')
      }),
    )

    server.registerTool(
      'get_file',
      {
        description: 'A file as it is on one side of the diff: `new` is the head, `old` the base.',
        inputSchema: {
          session: sessionArg,
          path: z.string().min(1),
          side: z.enum(['old', 'new']).default('new'),
        },
        annotations: { readOnlyHint: true },
      },
      guarded(async args => {
        const content = await service.readFile(await session(args.session), args.side, args.path)
        if (content === null) {
          throw new ServiceError(`${args.path} does not exist on the ${args.side} side`)
        }
        return text(content)
      }),
    )

    function requireSignedIn(): void {
      if (ctx.automation) {
        throw new ServiceError(
          'Automation tokens are managed by a signed-in agent, not by an automation token',
        )
      }
    }

    const tokenName = z
      .string()
      .trim()
      .min(1)
      .max(100)
      .describe('What the token is for, e.g. "pr-review routine"')

    server.registerTool(
      'automation_token',
      {
        description:
          'Mint a bearer token for an agent that cannot sign in, such as a scheduled routine: it reaches this MCP endpoint ' +
          'as you, with every tool, until revoked here or on the Settings page. Shown once; store it as a secret.',
        inputSchema: { name: tokenName },
      },
      guarded(async args => {
        requireSignedIn()
        const token = await ctx.automationTokens.mint(userId, args.name)
        return json({
          name: args.name,
          token,
          use: `Send it as "Authorization: Bearer <token>" to ${new URL('/mcp', service.publicUrl).href}. It is not shown again.`,
        })
      }),
    )

    server.registerTool(
      'automation_tokens',
      {
        description: 'List your automation tokens, without the tokens themselves.',
        inputSchema: {},
        annotations: { readOnlyHint: true },
      },
      guarded(async () => {
        requireSignedIn()
        return json(await ctx.automationTokens.list(userId))
      }),
    )

    server.registerTool(
      'automation_token_revoke',
      {
        description: 'Revoke one of your automation tokens by name.',
        inputSchema: { name: tokenName },
      },
      guarded(async args => {
        requireSignedIn()
        if (!(await ctx.automationTokens.revoke(userId, args.name))) {
          throw new ServiceError(`You have no automation token named "${args.name}"`)
        }
        return text(`Revoked automation token "${args.name}"`)
      }),
    )
  }

  server.registerTool(
    'get_standards',
    {
      description:
        "The project's review standards and severity labels, from .diffity.json at the head.",
      inputSchema: { session: sessionArg },
      annotations: { readOnlyHint: true },
    },
    guarded(async args => json(await service.standards(await session(args.session)))),
  )

  server.registerTool(
    'review_start',
    {
      description:
        'Say a review is under way, so the page shows it is not finished. Call review_done at the end, always. ' +
        'For a session that holds a review carried from an older head, the result holds `update` and the `steps` to update it with.',
      inputSchema: { session: sessionArg, note: z.string().optional() },
    },
    guarded(async args => {
      const record = await session(args.session)
      refuseExample(record, 'its review is finished already')
      await reviews.startReview(userId, record.id, args.note ?? '')
      await ctx.live.extendClaims(userId, record.id)
      const update = await service.agentUpdate(record)
      if (!update) {
        return text(
          'Review marked as in progress. Before review_done, the review needs its findings (comment), a walkthrough ' +
            '(tour_start, tour_step with kind decision and interface, tour_done) and the file groups (set_groups). ' +
            `If you have not read the review method, ${methodCall(ctx.sessionScope !== undefined)} returns it.`,
        )
      }
      return json({ review: 'Review marked as in progress', update, steps: reviewUpdateSteps() })
    }),
  )

  server.registerTool(
    'review_done',
    {
      description: 'Say the review is finished, including when nothing was found.',
      inputSchema: { session: sessionArg },
    },
    guarded(async args => {
      const record = await session(args.session)
      await reviews.finishReview(userId, record.id)
      await ctx.live.answerReview(userId, record.id)
      return text('Review marked as finished')
    }),
  )

  server.registerTool(
    'comment',
    {
      description:
        'Leave an inline finding on a file in the diff. `side` is `new` (default) for added or kept lines, `old` for removed ones.',
      inputSchema: {
        session: sessionArg,
        file: z.string().min(1),
        line,
        endLine: line.optional(),
        side: z.enum(['old', 'new']).default('new'),
        body,
      },
    },
    guarded(async args => {
      if (args.endLine !== undefined && args.endLine < args.line) {
        throw new ServiceError('endLine must not be before line')
      }
      const record = await session(args.session)
      await service.assertInDiff(record, args.file, args.side)
      const content = await service.readFile(record, args.side, args.file)
      const requestedEnd = args.endLine ?? args.line
      const { startLine, endLine } = clampToFile(
        content === null ? null : splitLines(content).length,
        args.line,
        requestedEnd,
      )
      const created = await reviews.createThread({
        userId,
        sessionId: record.id,
        filePath: args.file,
        side: args.side,
        startLine,
        endLine,
        body: args.body,
        author: agent,
        // Recorded so the finding can follow its code when the pull request moves on.
        anchorContent:
          args.side === 'new' && content !== null ? readAnchor(content, startLine, endLine) : null,
      })
      return json({
        thread: created.id,
        startLine,
        endLine,
        ...(startLine !== args.line || endLine !== requestedEnd
          ? {
              warning: `${args.file} has fewer lines than ${args.line}-${requestedEnd}; anchored to ${startLine}-${endLine}`,
            }
          : {}),
      })
    }),
  )

  server.registerTool(
    'general_comment',
    {
      description: 'A comment on the whole diff rather than on any line: the review summary.',
      inputSchema: { session: sessionArg, body },
    },
    guarded(async args => {
      const created = await reviews.createThread({
        userId,
        sessionId: (await session(args.session)).id,
        filePath: GENERAL_THREAD_FILE_PATH,
        side: 'new',
        startLine: 0,
        endLine: 0,
        body: args.body,
        author: agent,
      })
      return json({ thread: created.id })
    }),
  )

  server.registerTool(
    'reply',
    {
      description:
        'Reply in a thread. An aside is a note for the reader that is never posted to the forge.',
      inputSchema: {
        id: z.string().min(1).describe('Thread id (full or first 8 characters)'),
        body,
        session: sessionArg.optional(),
        aside: z.boolean().optional(),
      },
    },
    guarded(async args => {
      const found = await thread(args.id, args.session)
      const reply = await reviews.addReply(
        userId,
        found.id,
        args.body,
        agent,
        args.aside ? 'aside' : 'review',
      )
      await ctx.live.extendClaims(userId, found.sessionId)
      await ctx.live.answer(userId, found.id)
      return json({ thread: found.id, comment: reply.id })
    }),
  )

  server.registerTool(
    'amend',
    {
      description:
        "Rewrite a comment's body. Takes a comment id, or a thread id to rewrite the finding that opens it.",
      inputSchema: { id: z.string().min(1), body, session: sessionArg.optional() },
    },
    guarded(async args => {
      const asked = args.session ?? ctx.sessionScope
      const scoped = asked === undefined ? undefined : (await session(asked)).id
      const comment = await reviews.findComment(userId, args.id)
      let commentId: string
      let sessionId: string
      if (comment) {
        commentId = comment.comment.id
        sessionId = comment.sessionId
      } else {
        const found = await reviews.getThread(userId, args.id)
        if (!found || found.comments.length === 0) {
          throw new ServiceError(`No comment or thread matches ${args.id}`)
        }
        commentId = found.comments[0].id
        sessionId = found.sessionId
      }
      if (scoped !== undefined && sessionId !== scoped) {
        throw new ServiceError(`${args.id} belongs to another session`)
      }
      await reviews.editComment(userId, commentId, args.body)
      return json({ comment: commentId })
    }),
  )

  server.registerTool(
    'resolve',
    {
      description: 'Mark a thread as fixed, optionally saying what was done.',
      inputSchema: {
        id: z.string().min(1),
        summary: z.string().optional(),
        session: sessionArg.optional(),
      },
    },
    guarded(async args => {
      const found = await thread(args.id, args.session)
      await reviews.updateThreadStatus(
        userId,
        found.id,
        'resolved',
        args.summary,
        args.summary ? agent : undefined,
      )
      return text(`Resolved thread ${found.id.slice(0, 8)}`)
    }),
  )

  server.registerTool(
    'dismiss',
    {
      description: "Mark a thread as won't fix, optionally saying why.",
      inputSchema: {
        id: z.string().min(1),
        reason: z.string().optional(),
        session: sessionArg.optional(),
      },
    },
    guarded(async args => {
      const found = await thread(args.id, args.session)
      await reviews.updateThreadStatus(
        userId,
        found.id,
        'dismissed',
        args.reason,
        args.reason ? agent : undefined,
      )
      return text(`Dismissed thread ${found.id.slice(0, 8)}`)
    }),
  )

  server.registerTool(
    'recheck',
    {
      description:
        "Give a finding carried from an older head its verdict at the session's head. `still_valid`: it holds as written. " +
        '`changed`: it holds but needs other words or other lines; `body` is the new wording, and `line`/`endLine` (new side) ' +
        'move it. `fixed`: the new commits fixed it; `note` says in one sentence what fixed it, and the finding is resolved. ' +
        'A finding the reader wrote is never `changed`.',
      inputSchema: {
        id: z.string().min(1).describe('Thread id (full or first 8 characters)'),
        verdict: z.enum(['still_valid', 'changed', 'fixed']),
        note: z.string().optional(),
        body: z.string().optional(),
        line: line.optional(),
        endLine: line.optional(),
        session: sessionArg.optional(),
      },
    },
    guarded(async args => {
      const found = await thread(args.id, args.session)
      const record = await session(found.sessionId)
      const verdict = RECHECK_VERDICTS[args.verdict]
      if (found.status !== 'open') {
        if ((await reviews.recheckAt(userId, found.id, record.headSha)) === verdict) {
          return json({ thread: found.id, verdict: args.verdict })
        }
        throw new ServiceError(
          `Thread ${found.id.slice(0, 8)} is ${found.status}; only open findings get a verdict`,
        )
      }
      const finding = found.comments.find(comment => comment.kind === 'review')
      if (!found.carried || found.filePath === GENERAL_THREAD_FILE_PATH || !finding) {
        throw new ServiceError(
          `Thread ${found.id.slice(0, 8)} is not a finding carried from an older head; only those get a verdict`,
        )
      }
      if (verdict === 'changed') {
        await recheckChanged(found, record, finding, args)
      } else if (verdict === 'fixed' && !args.note?.trim()) {
        throw new ServiceError(
          'A fixed finding needs `note`: one sentence on what in the new commits fixed it',
        )
      }
      if (
        verdict !== 'changed' &&
        (args.body !== undefined || args.line !== undefined || args.endLine !== undefined)
      ) {
        throw new ServiceError('body, line and endLine go with the verdict changed only')
      }
      await reviews.recordRecheck(userId, found.id, {
        verdict,
        note: args.note?.trim() || null,
        previousBody: verdict === 'changed' ? (finding?.body ?? null) : null,
        headSha: record.headSha,
      })
      if (verdict === 'changed' && finding && args.body !== undefined) {
        await reviews.editComment(userId, finding.id, args.body)
      }
      if (verdict === 'fixed') {
        await reviews.updateThreadStatus(userId, found.id, 'resolved')
      }
      return json({ thread: found.id, verdict: args.verdict })
    }),
  )

  /** Checks a changed verdict and moves the finding to its new lines; the new wording is written once the old one is kept. */
  async function recheckChanged(
    found: CommentThread,
    record: ReviewSessionRecord,
    finding: CommentThread['comments'][number] | undefined,
    args: { body?: string; line?: number; endLine?: number },
  ): Promise<void> {
    if (!finding) {
      throw new ServiceError(`Thread ${found.id.slice(0, 8)} holds no finding to change`)
    }
    if (finding.author.type === 'user') {
      throw new ServiceError(
        'The reader wrote this finding; do not rewrite their words: give still_valid or fixed',
      )
    }
    if (!args.body?.trim()) {
      throw new ServiceError('A changed finding needs `body`: its new wording')
    }
    if (args.line === undefined) {
      if (args.endLine !== undefined) {
        throw new ServiceError('endLine goes with line')
      }
      return
    }
    if (found.filePath === GENERAL_THREAD_FILE_PATH) {
      throw new ServiceError('A general comment is on no line')
    }
    if (args.endLine !== undefined && args.endLine < args.line) {
      throw new ServiceError('endLine must not be before line')
    }
    await service.assertInDiff(record, found.filePath, 'new')
    const content = await service.readFile(record, 'new', found.filePath)
    const { startLine, endLine } = clampToFile(
      content === null ? null : splitLines(content).length,
      args.line,
      args.endLine ?? args.line,
    )
    await reviews.moveThreadAnchor(userId, found.id, {
      startLine,
      endLine,
      anchorContent: content === null ? null : readAnchor(content, startLine, endLine),
    })
  }

  server.registerTool(
    'list_comments',
    {
      description:
        "The session's threads with their comments. `carried` is true for a thread moved in from an older head of the pull request; " +
        '`recheck` is the verdict given to it at this head, if any. `step` is the walkthrough step a question was asked on, ' +
        'if any; list_tours shows it.',
      inputSchema: { session: sessionArg, status: z.enum(THREAD_STATUSES).optional() },
      annotations: { readOnlyHint: true },
    },
    guarded(async args =>
      json(
        (
          await reviews.threadsForSession(userId, (await session(args.session)).id, args.status)
        ).map(summariseThread),
      ),
    ),
  )

  server.registerTool(
    'tour_start',
    {
      description:
        'Start a walkthrough, such as the reading order of a review. Add steps with tour_step, then tour_done.',
      inputSchema: { session: sessionArg, topic: z.string().min(1), body: z.string().optional() },
    },
    guarded(async args => {
      const created = await reviews.createTour(
        userId,
        (await session(args.session)).id,
        args.topic,
        args.body ?? '',
      )
      return json({ tour: created.id })
    }),
  )

  server.registerTool(
    'tour_step',
    {
      description:
        'Add a step to a walkthrough, last or right `after` the step with that id. A `stop` (the default) is a place in the reading ' +
        "order, and its `annotation` becomes the file's label in the reordered file list: say why it is read here. A `decision` " +
        'is a choice that changes behaviour and an `interface` is a changed signature, route or shared type: for those, ' +
        '`annotation` is the title and `body` is markdown. A walkthrough marked ready takes steps too, and stays ready.',
      inputSchema: {
        tour: z.string().min(1),
        file: z.string().min(1),
        line,
        endLine: line.optional(),
        body,
        annotation: z.string().optional(),
        kind: z.enum(TOUR_STEP_KINDS).default('stop'),
        after: z.string().min(1).optional().describe('Step id (full or first 8 characters)'),
      },
    },
    guarded(async args => {
      if (args.endLine !== undefined && args.endLine < args.line) {
        throw new ServiceError('endLine must not be before line')
      }
      const found = await tour(args.tour)
      const record = await session(found.sessionId)
      const after = args.after === undefined ? undefined : (await tourStep(args.after)).step
      if (after && after.tourId !== found.id) {
        throw new ServiceError(`Step ${args.after} is in another walkthrough`)
      }
      await assertAtHead(record, args.file)
      const step = await reviews.addTourStep(
        userId,
        found.id,
        {
          filePath: args.file,
          startLine: args.line,
          endLine: args.endLine ?? args.line,
          body: args.body,
          annotation: args.annotation ?? '',
          kind: args.kind,
        },
        { afterId: after?.id, changedAt: changeHead(record) },
      )
      return json({ tour: found.id, step: step.sortOrder, id: step.id })
    }),
  )

  server.registerTool(
    'tour_step_amend',
    {
      description:
        'Change a walkthrough step: what is given replaces what it had, the rest stays. Use it when the code it points at moved or changed.',
      inputSchema: {
        step: z.string().min(1).describe('Step id (full or first 8 characters)'),
        file: z.string().min(1).optional(),
        line: line.optional(),
        endLine: line.optional(),
        body: body.optional(),
        annotation: z.string().optional(),
      },
    },
    guarded(async args => {
      const { step, tour: found } = await tourStep(args.step)
      const record = await session(found.sessionId)
      const startLine = args.line ?? step.startLine
      const endLine = args.endLine ?? args.line ?? step.endLine
      if (endLine < startLine) {
        throw new ServiceError('endLine must not be before line')
      }
      const filePath = args.file ?? step.filePath
      if (args.file !== undefined) {
        await assertAtHead(record, filePath)
      }
      await reviews.amendTourStep(
        userId,
        step.id,
        {
          filePath,
          startLine,
          endLine,
          body: args.body ?? step.body,
          annotation: args.annotation ?? step.annotation,
        },
        changeHead(record),
      )
      return json({ tour: found.id, step: step.id })
    }),
  )

  server.registerTool(
    'tour_step_delete',
    {
      description: 'Remove one step from a walkthrough, such as one about code that is gone.',
      inputSchema: { step: z.string().min(1).describe('Step id (full or first 8 characters)') },
    },
    guarded(async args => {
      const { step, tour: found } = await tourStep(args.step)
      await reviews.deleteTourStep(userId, step.id, changeHead(await session(found.sessionId)))
      return text(`Removed step ${step.id.slice(0, 8)} from walkthrough ${found.id.slice(0, 8)}`)
    }),
  )

  server.registerTool(
    'list_tours',
    {
      description: "The session's walkthroughs with their steps and the steps' ids.",
      inputSchema: { session: sessionArg },
      annotations: { readOnlyHint: true },
    },
    guarded(async args =>
      json(
        (await reviews.toursForSession(userId, (await session(args.session)).id)).map(
          summariseTour,
        ),
      ),
    ),
  )

  async function assertAtHead(record: ReviewSessionRecord, file: string): Promise<void> {
    if ((await service.readFile(record, 'new', file)) === null) {
      throw new ServiceError(`${file} does not exist at the session's head`)
    }
  }

  server.registerTool(
    'set_groups',
    {
      description:
        "Group the diff's changed files by purpose, for the page's overview. Every file must be in the diff, under its new path, " +
        "and in one group only. Replaces any groups set before. A group's `note` is one sentence, at most " +
        `${GROUP_NOTE_LIMIT} characters, on what the reader needs to know to get past it. Its \`example\` is the one place ` +
        `that shows the group's change, in one of its files (new-side lines, at most ${GROUP_EXAMPLE_LINE_LIMIT}), for a group ` +
        'whose files all change the same way, such as a rename.',
      inputSchema: {
        session: sessionArg,
        groups: z
          .array(
            z.object({
              title: z.string().min(1),
              files: z.array(z.string().min(1)).min(1),
              note: z.string().optional(),
              example: z
                .object({ file: z.string().min(1), line, endLine: line.optional() })
                .optional(),
            }),
          )
          .min(1),
      },
    },
    guarded(async args => {
      const record = await session(args.session)
      await service.setFileGroups(record, args.groups)
      return json({
        groups: args.groups.length,
        files: args.groups.reduce((total, group) => total + group.files.length, 0),
      })
    }),
  )

  server.registerTool(
    'get_method',
    {
      description:
        "The method the routine's attendant follows for a session: how to listen for the reader's questions, how to review, " +
        "how to answer. The routine's prompt calls this first and follows what it returns.",
      inputSchema: { session: sessionArg },
    },
    guarded(async args =>
      text(attendantMethod(service.publicUrl, (await session(args.session)).id)),
    ),
  )

  server.registerTool(
    'tour_done',
    {
      description: 'Mark a walkthrough as ready to read.',
      inputSchema: { tour: z.string().min(1) },
    },
    guarded(async args => {
      const found = await tour(args.tour)
      await reviews.updateTourStatus(userId, found.id, 'ready')
      return text('Walkthrough marked as ready')
    }),
  )

  server.registerTool(
    'tour_delete',
    {
      description: 'Remove a walkthrough, to rebuild one that went in wrong.',
      inputSchema: { tour: z.string().min(1) },
    },
    guarded(async args => {
      const found = await tour(args.tour)
      await reviews.deleteTour(userId, found.id)
      return text(`Removed walkthrough ${found.id.slice(0, 8)}`)
    }),
  )

  server.registerTool(
    'live_token',
    {
      description:
        'Wait for work from the reader. Returns a shell command to run in the background: it exits when something arrives, ' +
        'printing it as JSON. With `session` it waits for questions on that session; without, for everything of yours: ' +
        'questions on any session (`kind: "ask"`) and sessions handed over for review (`kind: "review"`). ' +
        `Answer a question with \`reply\`, review a session with the method ${methodCall(ctx.sessionScope !== undefined)} returns, then run the command again. ` +
        'The token only waits and expires after 12 hours; the command exits non-zero once it is refused.',
      inputSchema: { session: sessionArg.optional() },
    },
    guarded(async args => {
      const scoped = ctx.sessionScope ?? args.session
      const record = scoped === undefined ? null : await session(scoped)
      if (record) {
        refuseExample(record, 'no agent answers questions about it')
      }
      const { token, expiresAt } = await ctx.live.issueToken(userId, record?.id ?? null)
      const query = record
        ? `session=${record.id}&wait=${MAX_WAIT_SECONDS}`
        : `wait=${MAX_WAIT_SECONDS}`
      const pollUrl = new URL(`/live/await?${query}`, service.publicUrl).href
      return json({
        session: record?.id ?? null,
        token,
        expiresAt: new Date(expiresAt).toISOString(),
        pollUrl,
        command: awaitCommand(token, pollUrl),
        run:
          'Run `command` as a background command (Claude Code: Bash with run_in_background). When it exits 0 its output ' +
          'is the request: a question to answer with `reply`, or a session to review. Then run the same command again. ' +
          'Exit 1 means the token is no longer valid.',
      })
    }),
  )

  server.registerTool(
    'post_review',
    {
      description:
        "Post the session's open findings to its pull request as one review by the diffity GitHub App, never as the user; " +
        'the review names who asked for it. Findings already on the pull request are skipped. Without `body`, the ' +
        "session's general comments are the review's summary. For automated runs; in an interactive review the reader posts from the page.",
      inputSchema: {
        session: sessionArg,
        event: z.enum(['COMMENT', 'REQUEST_CHANGES']),
        body: z.string().optional().describe('The review summary'),
      },
    },
    guarded(async args => {
      const result = await service.postReviewAsBot(await session(args.session), args)
      if (!result.reviewUrl && result.errors.length > 0) {
        throw new ServiceError(`Nothing was posted:\n${result.errors.join('\n')}`)
      }
      return json({
        posted: result.submitted,
        skipped: result.skipped,
        url: result.reviewUrl,
        ...(result.errors.length > 0 ? { errors: result.errors } : {}),
      })
    }),
  )

  server.registerPrompt(
    'review',
    {
      title: 'Review a change',
      description:
        'How to review a pull request, commit range or patch through these tools, ending with the review URL for the user.',
      argsSchema: {
        repo: z.string().describe('"owner/name" on GitHub'),
        pr: z.string().optional().describe('Pull request number'),
      },
    },
    args => reviewPrompt(args),
  )

  return server
}

/** What the caller of `create_session` does next; the call may have returned a session that was there already. */
function createSessionNext(queued: boolean, record: ReviewSessionRecord): string {
  if (queued) {
    return (
      'The session is queued for review by the agent that waits on your queue (live_token {}). ' +
      'That agent reviews it; do not review it yourself as well.'
    )
  }
  const { state } = record.review
  if (state === 'done') {
    return 'The session already holds a finished review. Give the user the URL; review it again only when the user asks for that.'
  }
  if (state !== 'none' && state !== 'stale') {
    return (
      `A review of this session is ${state === 'reviewing' ? 'under way' : 'queued for another agent'}. ` +
      'Do not start a second one unless the user asks for that.'
    )
  }
  if (record.review.doneAt !== null) {
    return (
      'The session holds a finished review. Another review of it was queued, but no agent picked it up. ' +
      'Review it again only when the user asks for that, and call review_start before anything else.'
    )
  }
  // A request no agent picked up in time is open to this caller. The queue stops handing it out once review_start is called.
  const unclaimed =
    state === 'stale'
      ? 'The session was queued for review, but no agent picked it up. If you review it, call review_start before anything else, ' +
        'so that the queue does not hand it to another agent as well. '
      : ''
  if (record.updateFromSha !== null) {
    return (
      unclaimed +
      'The session holds a review carried from an older head, not yet updated for this head. Unless the user asked only ' +
      'for the session, call review_method {} and then review_start, which returns the steps for updating it.'
    )
  }
  return (
    unclaimed +
    'The session is empty: the page tells the reader that no agent has reviewed it yet. ' +
    'Unless the user asked only for the session, call review_method {} and follow it from review_start to review_done.'
  )
}
