import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type {
  CommentThread,
  DiffResponse,
  GitHubDetails,
  LiveStatusResponse,
  RepoInfoResponse,
  Tour,
} from '../shared/api/index.js'
import { unreadAnswer } from '../shared/review-items.js'
import { EXAMPLE, examplePrMeta, isExample } from './example.js'
import { MissingObjectError, Mirrors, runGit } from './git.js'
import {
  connectAgent,
  fakeUiDir,
  login,
  removeDir,
  startFakeGitHub,
  startTestServer,
  tempDir,
} from './test/helpers.js'
import type { FakeGitHub, TestServer } from './test/helpers.js'

const { owner, repo } = EXAMPLE

afterEach(() => {
  vi.restoreAllMocks()
})

describe('the repository of the example', () => {
  let dataDir: string
  const asked: string[] = []

  /** Mirrors that record every use of a remote and every question to the gate. */
  function recordingMirrors(): Mirrors {
    return new Mirrors(
      dataDir,
      (remoteOwner, remoteRepo) => {
        asked.push(`remote ${remoteOwner}/${remoteRepo}`)
        return 'file:///nowhere'
      },
      {
        assertOwner: () => asked.push('owner'),
        beforeClone: async () => {
          asked.push('clone')
        },
      },
    )
  }

  beforeAll(() => {
    dataDir = tempDir('example-mirror')
  })

  afterAll(() => {
    removeDir(dataDir)
  })

  it('should have the same commits on a second run, and again after its directory is deleted', async () => {
    const first = await recordingMirrors().exampleCommits()
    expect(await recordingMirrors().exampleCommits()).toEqual(first)

    removeDir(join(dataDir, 'mirrors'))
    const mirrors = recordingMirrors()
    // A session made before the disk was emptied is read without another request for the example.
    expect(await mirrors.readFile(owner, repo, null, first.headSha, 'config/shop.json')).toContain(
      'freeShippingFrom',
    )
    expect(await mirrors.exampleCommits()).toEqual(first)
  })

  it('should be made once, inside the mirror directory, when two requests need it at once', async () => {
    removeDir(join(dataDir, 'mirrors'))
    const mirrors = recordingMirrors()
    const [first, second] = await Promise.all([mirrors.exampleCommits(), mirrors.exampleCommits()])
    expect(second).toEqual(first)
    expect(mirrors.pathFor(owner, repo).startsWith(join(dataDir, 'mirrors'))).toBe(true)
    expect(readdirSync(join(dataDir, 'mirrors'))).toEqual([owner])
    expect(readdirSync(join(dataDir, 'mirrors', owner))).toEqual([`${repo}.git`])
  })

  it('should never be fetched, also for a commit it does not have', async () => {
    const mirrors = recordingMirrors()
    const { baseSha, headSha } = await mirrors.exampleCommits()
    const unknown = 'a'.repeat(40)
    await expect(mirrors.fetchCommits(owner, repo, 'token', [unknown])).rejects.toThrow(
      MissingObjectError,
    )
    await expect(
      mirrors.diff(owner.toUpperCase(), repo, 'token', baseSha, unknown),
    ).rejects.toThrow(MissingObjectError)
    await expect(mirrors.fetchPullHead(owner, repo, 'token', 42)).rejects.toThrow('no pull request')
    expect(await mirrors.diff(owner, repo, 'token', baseSha, headSha)).toContain('config/shop.json')
    expect(await runGit(['remote'], { gitDir: mirrors.pathFor(owner, repo) })).toBe('')
    expect(asked).toEqual([])
  })
})

describe('the example on the server', () => {
  let github: FakeGitHub
  let dataDir: string
  let server: TestServer
  let reader: Reader
  /** The reader's own agent. */
  let agent: Client
  let sid: string
  /** The users whose GitHub token was asked for; asking can lead to a request that renews it. */
  const tokenAskedFor: string[] = []

  interface Reader {
    id: string
    cookie: string
  }

  beforeAll(async () => {
    github = await startFakeGitHub([])
    github.logins['reader-token'] = 'reader-gh'
    dataDir = tempDir('example')
    server = await startTestServer(dataDir, github.url, {
      gitHubAccess: {
        tokenFor: async userId => {
          tokenAskedFor.push(userId)
          return server.users.gitHubToken(userId)
        },
      },
      uiDir: fakeUiDir(dataDir),
      remoteUrl: () => {
        throw new Error('The example led to a fetch')
      },
    })
    reader = await newReader('reader')
    // With a token, so that a request to GitHub would be made if the example allowed one.
    await server.users.setGitHubToken(reader.id, 'reader-token')
    agent = await connect(reader)
    sid = await openExample(reader)
  })

  afterAll(async () => {
    await agent?.close()
    await server.close()
    await github.close()
    removeDir(dataDir)
  })

  describe('POST /example', () => {
    it('should answer with a redirect to a finished review of the user', async () => {
      const res = await send(reader, 'POST', '/example')
      expect(res.status).toBe(303)
      expect(res.headers.get('location')).toBe(`/s/${sid}/`)
      const { session } = await info(reader, sid)
      expect(session).toMatchObject({
        example: true,
        review: { state: 'done' },
        github: { owner, repo },
        movedOn: null,
      })
    })

    it('should refuse a request from another site', async () => {
      const res = await fetch(`${server.base}/example`, {
        method: 'POST',
        redirect: 'manual',
        headers: { cookie: reader.cookie, 'Sec-Fetch-Site': 'cross-site' },
      })
      expect(res.status).toBe(403)
    })

    it('should send a visitor who is not signed in to the sign-in page', async () => {
      const res = await fetch(`${server.base}/example`, {
        method: 'POST',
        redirect: 'manual',
        headers: { 'Sec-Fetch-Site': 'same-origin' },
      })
      expect(res.headers.get('location')).toBe('/login?next=%2F')
    })

    it('should make one session with one review from two requests at once', async () => {
      const eager = await newReader('eager')
      const user = { id: eager.id, name: 'eager' }
      // Asked of the service, and with the commits at hand: over HTTP the second request comes after the first is done.
      vi.spyOn(Mirrors.prototype, 'exampleCommits').mockResolvedValue(
        await new Mirrors(dataDir).exampleCommits(),
      )
      const opened = await Promise.all([
        server.service.exampleSession(user),
        server.service.exampleSession(user),
      ])
      expect(opened[0]).toBe(opened[1])
      expect(await server.service.reviews.listSessions(eager.id)).toHaveLength(1)
      const { threads, tours } = await content(eager, opened[0])
      expect(threads).toHaveLength(4)
      expect(tours).toHaveLength(1)
    })

    it('should make a review that was cut short again', async () => {
      const unlucky = await newReader('unlucky')
      const { reviews } = server.service
      const { session } = await reviews.findOrCreateSession({
        ...EXAMPLE,
        ...(await new Mirrors(dataDir).exampleCommits()),
        userId: unlucky.id,
        kind: 'pr',
        prMeta: examplePrMeta(Date.now()),
      })
      await reviews.startReview(unlucky.id, session.id, '')
      await reviews.createTour(unlucky.id, session.id, 'Walkthrough', '')

      const opened = await openExample(unlucky)
      expect(await server.service.reviews.listSessions(unlucky.id)).toHaveLength(1)
      const { threads, tours } = await content(unlucky, opened)
      expect(threads).toHaveLength(4)
      expect(tours).toHaveLength(1)
    })

    it('should keep what the reader did in it, until they delete it', async () => {
      const busy = await newReader('busy')
      const first = await openExample(busy)
      const finding = (await content(busy, first)).threads[0]
      const threadPath = `/s/${first}/api/threads/${finding.id}`
      await send(busy, 'POST', `${threadPath}/reply`, { body: 'Seen', author: you })
      await send(busy, 'PATCH', `${threadPath}/status`, { status: 'dismissed' })
      expect(await openExample(busy)).toBe(first)
      const kept = (await content(busy, first)).threads.find(thread => thread.id === finding.id)
      expect(kept).toMatchObject({ status: 'dismissed', comments: [{}, { body: 'Seen' }] })

      await submit(busy, `/sessions/${first}/delete`, { confirm: '1' })
      expect(await server.service.reviews.listSessions(busy.id)).toEqual([])
      const second = await openExample(busy)
      expect(second).not.toBe(first)
      expect((await content(busy, second)).threads[0]).toMatchObject({ status: 'open' })
    })
  })

  describe('the review', () => {
    it('should point every finding, step, and group at lines of the change', async () => {
      const newLines = linesByFile(await json<DiffResponse>(reader, `/s/${sid}/api/diff`))
      const { threads, tours } = await content(reader, sid)
      const { session } = await info(reader, sid)
      const groups = session.fileGroups ?? []
      const places = [
        ...threads.map(({ filePath, startLine, endLine }) => ({ filePath, startLine, endLine })),
        ...tours[0].steps.map(({ filePath, startLine, endLine }) => ({
          filePath,
          startLine,
          endLine,
        })),
        ...groups.flatMap(({ example }) =>
          example
            ? [
                {
                  filePath: example.file,
                  startLine: example.line,
                  endLine: example.endLine ?? example.line,
                },
              ]
            : [],
        ),
      ]
      expect(places).toHaveLength(4 + 10 + 1)
      for (const { filePath, startLine, endLine } of places) {
        const shown = newLines.get(filePath)
        expect({ filePath, lines: shown?.has(startLine) && shown.has(endLine) }).toEqual({
          filePath,
          lines: true,
        })
      }
      expect(groups.flatMap(group => group.files).toSorted()).toEqual(
        [...newLines.keys()].toSorted(),
      )
    })

    it('should have one of everything a reader meets in a review', async () => {
      const { threads, tours } = await content(reader, sid)
      const { steps } = tours[0]
      const findings = threads.filter(thread => /^P\d: /.test(thread.comments[0].body))
      expect(findings.map(thread => thread.comments[0].body.slice(0, 2))).toEqual(['P1', 'P3'])
      expect(steps.filter(step => step.kind === 'decision')).toHaveLength(2)
      expect(steps.filter(step => step.kind === 'interface')).toHaveLength(1)

      const question = threads.find(thread => thread.stepId)
      expect(question?.comments.map(comment => comment.author.type)).toEqual(['user', 'agent'])

      const details = await json<GitHubDetails>(reader, `/s/${sid}/api/github/details`)
      expect(details).toMatchObject({
        prNumber: 42,
        prUrl: '',
        commentCount: 1,
        reviews: [{ state: 'APPROVED' }],
        reviewsUnknown: false,
      })

      const changed = linesByFile(await json<DiffResponse>(reader, `/s/${sid}/api/diff`))
      const withItem = new Set([
        ...findings.map(thread => thread.filePath),
        ...steps.filter(step => step.kind !== 'stop').map(step => step.filePath),
      ])
      expect([...changed.keys()].filter(path => !withItem.has(path))).toHaveLength(2)
      // Every file has its place, and a note, in the reading order.
      expect(
        new Set(steps.filter(step => step.kind === 'stop').map(step => step.filePath)),
      ).toEqual(new Set(changed.keys()))
    })

    it('should hold no answer the reader has not seen', async () => {
      const { threads } = await content(reader, sid)
      expect(threads.map(thread => thread.comments.length)).toContain(2)
      expect(threads.filter(thread => unreadAnswer(thread) !== null)).toEqual([])
    })

    it('should still show its files and context after the mirror is deleted', async () => {
      removeDir(join(dataDir, 'mirrors'))
      const file = await json<{ content: string[] }>(
        reader,
        `/s/${sid}/api/file/src/pricing/shipping.ts`,
      )
      expect(file.content.join('\n')).toContain('shippingPrice')
      expect(existsSync(join(dataDir, 'mirrors', owner, `${repo}.git`))).toBe(true)
    })
  })

  describe('what would reach GitHub or an agent', () => {
    it.each([
      {
        name: 'posting a review',
        path: '/github/create-review',
        body: { event: 'COMMENT', body: 'x', comments: [] },
        reason: 'nothing is posted',
      },
      {
        name: 'continuing on GitHub',
        path: '/github/create-review',
        body: { event: 'PENDING', body: 'x', comments: [] },
        reason: 'nothing is posted',
      },
      {
        name: 'pulling comments',
        path: '/github/pull-comments',
        body: {},
        reason: 'there are no comments to bring in from GitHub',
      },
      {
        name: 'moving to a newer head',
        path: '/advance',
        body: {},
        reason: 'it has no newer commits',
      },
      {
        name: 'asking for a review',
        path: '/review-request',
        body: {},
        reason: 'no agent can review it',
      },
      {
        name: 'calling the agent again',
        path: '/live/retry',
        body: {},
        reason: 'no agent answers questions about it',
      },
      {
        name: 'asking the agent on a line',
        path: '/threads',
        body: {
          filePath: 'README.md',
          side: 'new',
          startLine: 1,
          endLine: 1,
          body: 'Why?',
          author: { name: 'reader', type: 'user' },
          ask: true,
        },
        reason: 'no agent answers questions about it',
      },
    ])('should refuse $name', async ({ path, body, reason }) => {
      const before = await content(reader, sid)
      const res = await send(reader, 'POST', `/s/${sid}/api${path}`, { sessionId: sid, ...body })
      expect(res.status).toBe(403)
      expect(await res.json()).toEqual({ error: `This is an example, so ${reason}.` })
      expect(await content(reader, sid)).toEqual(before)
      expect(tokenAskedFor).toEqual([])
      expect(github.requests).toEqual([])
    })

    it('should refuse a question to the agent in a thread, and write nothing', async () => {
      const { threads } = await content(reader, sid)
      const res = await send(reader, 'POST', `/s/${sid}/api/threads/${threads[0].id}/reply`, {
        body: 'Why?',
        author: you,
        ask: true,
      })
      expect(res.status).toBe(403)
      expect((await content(reader, sid)).threads).toEqual(threads)
    })

    it('should refuse the review request of the Sessions page', async () => {
      const res = await send(reader, 'POST', `/sessions/${sid}/review-request`)
      expect(res.status).toBe(403)
      const { session } = await info(reader, sid)
      expect(session.review?.state).toBe('done')
    })

    it.each([
      { tool: 'post_review', args: { event: 'COMMENT', body: 'x' }, reason: 'nothing is posted' },
      { tool: 'review_start', args: {}, reason: 'its review is finished already' },
      { tool: 'live_token', args: {}, reason: 'no agent answers questions about it' },
    ])('should refuse the tool $tool', async ({ tool, args, reason }) => {
      const result = await callTool(agent, tool, { session: sid, ...args })
      expect(result).toEqual({ isError: true, text: `This is an example, so ${reason}.` })
    })

    it('should say that no agent listens, also when one waits on the queue of the user', async () => {
      const { token } = await server.live.issueToken(reader.id, null)
      await fetch(`${server.base}/live/await?wait=1`, {
        headers: { Authorization: `Bearer ${token}` },
      })
      const status = await json<LiveStatusResponse>(reader, `/s/${sid}/api/live/status`)
      expect(status).toMatchObject({ listening: false, lastPollAt: null })
      expect(status.routine).toBeFalsy()
    })

    it('should let the agent of the reader read it without a request to GitHub', async () => {
      for (const { tool, args } of [
        { tool: 'get_diff', args: {} },
        { tool: 'get_file', args: { path: 'README.md' } },
        { tool: 'get_standards', args: {} },
        { tool: 'list_comments', args: {} },
        { tool: 'list_tours', args: {} },
        { tool: 'list_sessions', args: {} },
      ]) {
        const result = await callTool(
          agent,
          tool,
          tool === 'list_sessions' ? args : { session: sid, ...args },
        )
        expect({ tool, isError: result.isError }).toEqual({ tool, isError: false })
      }
      expect(tokenAskedFor).toEqual([])
      expect(github.requests).toEqual([])
    })
  })

  describe('the reserved owner', () => {
    const slugs = [`${owner}/${repo}`, 'Example.Diffity/other', `${owner}/${repo}.git`]

    it.each(slugs.map(slug => ({ slug })))(
      'should not be a repository to review for an agent: $slug',
      async ({ slug }) => {
        for (const args of [
          { repo: slug, pr: 42 },
          { repo: slug, base: 'a'.repeat(40), head: 'b'.repeat(40) },
          { repo: slug, base: 'a'.repeat(40), patch: 'diff --git a/x b/x\n' },
        ]) {
          const result = await callTool(agent, 'create_session', args)
          expect(result.isError).toBe(true)
          expect(result.text).toContain('is the example in diffity, not a repository on GitHub')
        }
        expect(github.requests).toEqual([])
        expect(readdirSync(join(dataDir, 'mirrors'))).toEqual([owner])
        expect(readdirSync(join(dataDir, 'mirrors', owner))).toEqual([`${repo}.git`])
      },
    )

    it.each([
      { path: '/sessions', fields: { repo: `${owner}/${repo}`, pr: '42' } },
      { path: '/sessions/skip-repo', fields: { repo: `${owner}/${repo}` } },
      { path: '/sessions/hide-pull', fields: { repo: `${owner}/${repo}`, pr: '42' } },
      { path: '/settings/unhide-pull', fields: { repo: `${owner}/${repo}`, pr: '42' } },
    ])('should be refused by the form of $path', async ({ path, fields }) => {
      const before = await server.users.settings(reader.id)
      const res = await submit(reader, path, fields)
      expect(res.status).toBe(400)
      expect(await server.users.settings(reader.id)).toEqual(before)
      expect(github.requests).toEqual([])
    })

    it.each([
      { name: 'example.diffity', expected: true },
      { name: 'Example.Diffity', expected: true },
      { name: 'example-diffity', expected: false },
      { name: 'diffity', expected: false },
    ])('should be told apart from the owner of a repository: $name', ({ name, expected }) => {
      expect(isExample({ owner: name })).toBe(expected)
    })
  })

  it('should not be found by another user, who has a token of their own', async () => {
    const other = await newReader('other')
    await server.users.setGitHubToken(other.id, 'reader-token')
    for (const path of ['/', '/api/info', '/api/diff', '/api/threads', '/api/github/details']) {
      const res = await send(other, 'GET', `/s/${sid}${path}`)
      expect({ path, status: res.status }).toEqual({ path, status: 404 })
    }
    expect((await send(other, 'POST', `/s/${sid}/api/copy`, {})).status).toBe(404)
    const otherAgent = await connect(other)
    expect((await callTool(otherAgent, 'get_diff', { session: sid })).isError).toBe(true)
    expect(github.requests).toEqual([])
    await otherAgent.close()
  })

  it('should not count as a step of the getting-started guide', async () => {
    const newcomer = await newReader('newcomer')
    const opened = await openExample(newcomer)
    expect((await send(newcomer, 'GET', `/s/${opened}/api/info`)).status).toBe(200)
    const page = await (await send(newcomer, 'GET', '/')).text()
    const states = [...page.matchAll(/<details data-step="(\w+)" data-state="(\w+)"/g)].map(
      ([, id, state]) => ({ id, state }),
    )
    expect(states).toContainEqual({ id: 'agent', state: 'later' })
    expect(states).toContainEqual({ id: 'review', state: 'later' })
  })

  it('should be offered to a new user, and listed with its badge once opened', async () => {
    const visitor = await newReader('visitor')
    const button = '<form method="post" action="/example" target="_blank"'
    const before = await (await send(visitor, 'GET', '/')).text()
    // In the guide, and in place of the sessions.
    expect(before.split(button)).toHaveLength(3)
    expect(before).toContain('No review sessions yet')

    const opened = await openExample(visitor)
    const after = await (await send(visitor, 'GET', '/')).text()
    expect(after.split(button)).toHaveLength(2)
    expect(after).toContain('Your review sessions')
    expect(after).toMatch(
      new RegExp(`href="/s/${opened}/"[^>]*>#42 [^<]*<span class="badge">Example</span>`),
    )
    // Only among the sessions: the lists of pull requests come from GitHub.
    expect(after.split(`${owner}/${repo}`)).toHaveLength(2)
  })

  const you = { name: 'reader', type: 'user' }

  async function newReader(name: string): Promise<Reader> {
    const cookie = await login(server.base, `${name}@example.com`)
    return { id: (await server.users.findOrCreate(`${name}@example.com`)).id, cookie }
  }

  async function connect(user: Reader): Promise<Client> {
    const { accessToken } = await connectAgent(server.base, user.cookie)
    const client = new Client({ name: 'test', version: '1.0.0' })
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${server.base}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${accessToken}` } },
      }),
    )
    return client
  }

  async function openExample(user: Reader): Promise<string> {
    const res = await send(user, 'POST', '/example')
    const [, id] = /^\/s\/([^/]+)\/$/.exec(res.headers.get('location') ?? '') ?? []
    if (!id) {
      throw new TypeError(`POST /example answered ${res.status} without a session`)
    }
    return id
  }

  async function send(
    user: Reader,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<Response> {
    return fetch(`${server.base}${path}`, {
      method,
      redirect: 'manual',
      headers: {
        cookie: user.cookie,
        'Sec-Fetch-Site': 'same-origin',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  }

  async function submit(
    user: Reader,
    path: string,
    fields: { repo: string; pr?: string } | { confirm: string },
  ): Promise<Response> {
    return fetch(`${server.base}${path}`, {
      method: 'POST',
      redirect: 'manual',
      headers: { cookie: user.cookie, 'Sec-Fetch-Site': 'same-origin' },
      body: new URLSearchParams(Object.entries(fields)),
    })
  }

  async function json<T>(user: Reader, path: string): Promise<T> {
    const res = await send(user, 'GET', path)
    expect(res.status).toBe(200)
    return (await res.json()) as T
  }

  async function info(user: Reader, id: string): Promise<{ session: RepoInfoResponse }> {
    return { session: await json<RepoInfoResponse>(user, `/s/${id}/api/info`) }
  }

  async function content(
    user: Reader,
    id: string,
  ): Promise<{ threads: CommentThread[]; tours: Tour[] }> {
    const [threads, tours] = await Promise.all([
      json<CommentThread[]>(user, `/s/${id}/api/threads?session=${id}`),
      json<Tour[]>(user, `/s/${id}/api/tours?session=${id}`),
    ])
    return { threads, tours }
  }

  async function callTool(
    client: Client,
    name: string,
    args: Record<string, unknown>,
  ): Promise<{ isError: boolean; text: string }> {
    const result = (await client.callTool({ name, arguments: args })) as {
      isError?: boolean
      content: { text: string }[]
    }
    return { isError: result.isError === true, text: result.content[0].text }
  }
})

/** The new-side line numbers that the diff shows, by file. */
function linesByFile(diff: DiffResponse): Map<string, Set<number>> {
  return new Map(
    diff.files.map(file => [
      file.newPath,
      new Set(
        file.hunks.flatMap(hunk =>
          hunk.lines.flatMap(({ newLineNumber }) => (newLineNumber ? [newLineNumber] : [])),
        ),
      ),
    ]),
  )
}
