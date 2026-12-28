import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, rename, rm } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { EXAMPLE, EXAMPLE_REFS, exampleHistory, isExample } from './example.js'
import type { ExampleCommits } from './example.js'

export class GitError extends Error {
  constructor(
    message: string,
    readonly exitCode: number | null,
    readonly stderr: string,
  ) {
    super(message)
  }
}

export class MissingObjectError extends Error {
  constructor(
    message: string,
    readonly sha: string,
  ) {
    super(message)
  }
}

export interface GitOptions {
  gitDir?: string
  input?: string
  env?: Record<string, string>
  timeoutMs?: number
}

const MAX_OUTPUT_BYTES = 64 * 1024 * 1024
const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000

/**
 * The operator's own git config — `insteadOf` rewrites, credential helpers, colour — would change
 * what a mirror fetches and with whose credentials, so it is shut out of every call.
 */
const ISOLATED_ENV: Record<string, string> = {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_TERMINAL_PROMPT: '0',
  GIT_ASKPASS: '',
  SSH_ASKPASS: '',
}

export async function runGit(args: string[], options: GitOptions = {}): Promise<string> {
  return (await runGitBuffer(args, options)).toString('utf8')
}

export async function runGitBuffer(args: string[], options: GitOptions = {}): Promise<Buffer> {
  const fullArgs = options.gitDir ? ['--git-dir', options.gitDir, ...args] : args
  return new Promise((resolve, reject) => {
    const child = spawn('git', fullArgs, {
      env: { ...process.env, ...ISOLATED_ENV, ...options.env },
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    })
    const out: Buffer[] = []
    const err: Buffer[] = []
    let size = 0
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > MAX_OUTPUT_BYTES) {
        child.kill()
        return
      }
      out.push(chunk)
    })
    child.stderr.on('data', (chunk: Buffer) => err.push(chunk))
    child.on('error', reject)
    child.on('close', code => {
      const stderr = Buffer.concat(err).toString('utf8')
      if (size > MAX_OUTPUT_BYTES) {
        reject(
          new GitError(`git ${args[0]} produced more than ${MAX_OUTPUT_BYTES} bytes`, code, stderr),
        )
        return
      }
      if (code !== 0) {
        reject(
          new GitError(`git ${args[0]} failed: ${stderr.trim() || `exit ${code}`}`, code, stderr),
        )
        return
      }
      resolve(Buffer.concat(out))
    })
    child.stdin.on('error', () => {})
    child.stdin.end(options.input ?? '')
  })
}

/** Runs works one at a time in arrival order; one failing does not break the chain. */
function serializer(): <T>(work: () => Promise<T>) => Promise<T> {
  let chain: Promise<unknown> = Promise.resolve()
  return work => {
    const run = chain.then(work, work)
    chain = run.catch(() => {})
    return run
  }
}

/** Work under the same key runs in arrival order; different keys run side by side. */
export function keyedSerializer(): (key: string) => <T>(work: () => Promise<T>) => Promise<T> {
  const byKey = new Map<string, <T>(work: () => Promise<T>) => Promise<T>>()
  return key => {
    let run = byKey.get(key)
    if (!run) {
      run = serializer()
      byKey.set(key, run)
    }
    return run
  }
}

/** The format the parser expects, whatever the environment's git defaults. */
const DIFF_FORMAT_ARGS = ['--no-color', '--no-ext-diff', '--src-prefix=a/', '--dst-prefix=b/']

const SHA_PATTERN = /^[0-9a-f]{40}$/
const NAME_PATTERN = /^[A-Za-z0-9_.-]+$/

export function isSha(value: string): boolean {
  return SHA_PATTERN.test(value)
}

export function isRepoName(value: string): boolean {
  return NAME_PATTERN.test(value) && value !== '.' && value !== '..'
}

/**
 * A repository-relative path as the diff names it. Rejected rather than normalised: nothing in a
 * review has a reason to send an absolute path or climb out with `..`.
 */
export function isSafeRepoPath(path: string): boolean {
  // A control character would also break the line-per-path input of `cat-file --batch`.
  // oxlint-disable-next-line no-control-regex
  if (!path || path.startsWith('/') || /[\u0000-\u001F\u007F]/.test(path) || path.includes('\\')) {
    return false
  }
  return path.split('/').every(segment => segment !== '' && segment !== '.' && segment !== '..')
}

/** What the operator allows to be mirrored; each check throws to refuse. */
export interface MirrorGate {
  /** Before any git command on the repository's mirror. */
  assertOwner: (owner: string, repo: string) => void
  /** Before the repository is cloned, so a refused one takes no disk. */
  beforeClone: (owner: string, repo: string, token: string | null) => Promise<void>
}

export type RemoteUrlBuilder = (owner: string, repo: string) => string

export const githubRemoteUrl: RemoteUrlBuilder = (owner, repo) =>
  `https://github.com/${owner}/${repo}.git`

/**
 * Passed through the environment rather than `-c`, so the token is not in the argument list that
 * `ps` shows every user on the host, and never written into the mirror's config. Git hands
 * `GIT_CONFIG_*` on to the fetches a partial clone makes behind the scenes.
 */
function authEnv(token: string | null): Record<string, string> {
  if (!token) {
    return {}
  }
  const basic = Buffer.from(`x-access-token:${token}`).toString('base64')
  return {
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'http.extraHeader',
    GIT_CONFIG_VALUE_0: `Authorization: Basic ${basic}`,
  }
}

export interface NameStatus {
  status: string
  oldPath: string
  newPath: string
}

export function parseNameStatus(raw: string): NameStatus[] {
  const entries: NameStatus[] = []
  for (const line of raw.split('\n')) {
    if (!line) {
      continue
    }
    const [status, first, second] = line.split('\t')
    if (!status || !first) {
      continue
    }
    entries.push({ status, oldPath: first, newPath: second ?? first })
  }
  return entries
}

/**
 * Bare, blob-less mirrors of GitHub repositories, one per repository, shared by every user. Access
 * is checked against GitHub before a mirror is touched; the mirror itself only holds what has been
 * fetched with some permitted user's token.
 */
export class Mirrors {
  private readonly lock = keyedSerializer()

  constructor(
    private readonly dataDir: string,
    private readonly remoteUrl: RemoteUrlBuilder = githubRemoteUrl,
    private readonly gate: MirrorGate | null = null,
  ) {}

  pathFor(owner: string, repo: string): string {
    if (!isRepoName(owner) || !isRepoName(repo)) {
      throw new Error(`Not a repository name: ${owner}/${repo}`)
    }
    return join(this.dataDir, 'mirrors', owner.toLowerCase(), `${repo.toLowerCase()}.git`)
  }

  private async withRepo<T>(
    owner: string,
    repo: string,
    work: (gitDir: string) => Promise<T>,
  ): Promise<T> {
    const gitDir = this.pathFor(owner, repo)
    return this.lock(gitDir)(() => {
      if (!isExample({ owner })) {
        this.gate?.assertOwner(owner, repo)
      }
      return work(gitDir)
    })
  }

  /**
   * Writes the example's commits into its repository, made when it is missing, and answers their shas. The
   * repository has no remote, so git has nowhere to fetch from.
   */
  async exampleCommits(): Promise<ExampleCommits> {
    return this.withRepo(EXAMPLE.owner, EXAMPLE.repo, gitDir => this.writeExample(gitDir))
  }

  /** True when it had to clone. */
  private async ensureCloned(
    owner: string,
    repo: string,
    gitDir: string,
    token: string | null,
  ): Promise<boolean> {
    if (existsSync(join(gitDir, 'HEAD'))) {
      return false
    }
    await this.gate?.beforeClone(owner, repo, token)
    await this.putInPlace(gitDir, async staging => {
      await runGit(
        [
          'clone',
          '--bare',
          '--filter=blob:none',
          '--no-tags',
          this.remoteUrl(owner, repo),
          staging,
        ],
        {
          env: authEnv(token),
          timeoutMs: 30 * 60 * 1000,
        },
      )
    })
    return true
  }

  /** `ready` for the example: a commit that is missing is written, never fetched. */
  private async exampleReady(gitDir: string, shas: string[]): Promise<void> {
    if (!existsSync(join(gitDir, 'HEAD')) || (await this.missingOf(gitDir, shas)).length > 0) {
      await this.writeExample(gitDir)
    }
    const [sha] = await this.missingOf(gitDir, shas)
    if (sha) {
      throw new MissingObjectError(`The example has no commit ${sha}`, sha)
    }
  }

  private async writeExample(gitDir: string): Promise<ExampleCommits> {
    if (!existsSync(join(gitDir, 'HEAD'))) {
      await this.putInPlace(gitDir, async staging => {
        await runGit(['init', '--quiet', '--bare', '--object-format=sha1', staging])
      })
    }
    // Forced, because the refs may name the commits of a version of diffity with another example.
    await runGit(['fast-import', '--quiet', '--force'], { gitDir, input: exampleHistory() })
    const shas = await runGit(['rev-parse', ...EXAMPLE_REFS], { gitDir })
    const [baseSha, headSha] = shas.trim().split('\n')
    await this.pin(gitDir, baseSha)
    await this.pin(gitDir, headSha)
    return { baseSha, headSha }
  }

  /**
   * Made beside the target and moved into place, so a failed attempt leaves nothing that looks like
   * a mirror.
   */
  private async putInPlace(
    gitDir: string,
    make: (staging: string) => Promise<void>,
  ): Promise<void> {
    await mkdir(dirname(gitDir), { recursive: true })
    const staging = `${gitDir}.tmp-${randomUUID()}`
    try {
      await make(staging)
      // The shas a session needs are pinned by refs, but a gc could still drop what a review is
      // looking at before it is pinned.
      await runGit(['config', 'gc.auto', '0'], { gitDir: staging })
      await runGit(['config', 'maintenance.auto', 'false'], { gitDir: staging })
      await rename(staging, gitDir)
    } catch (err) {
      await rm(staging, { recursive: true, force: true })
      throw err
    }
  }

  /** Each object's type, or `missing`, found without fetching anything. */
  private async objectTypes(gitDir: string, shas: string[]): Promise<Map<string, string>> {
    const types = new Map<string, string>()
    if (shas.length === 0) {
      return types
    }
    const raw = await runGit(['cat-file', '--batch-check'], {
      gitDir,
      env: { GIT_NO_LAZY_FETCH: '1' },
      input: shas.join('\n') + '\n',
    })
    for (const line of raw.split('\n')) {
      const [name, type] = line.split(' ')
      if (name && type) {
        types.set(name, type)
      }
    }
    return types
  }

  private async missingOf(gitDir: string, shas: string[]): Promise<string[]> {
    const types = await this.objectTypes(gitDir, shas)
    return [...types].filter(([, type]) => type === 'missing').map(([sha]) => sha)
  }

  private async pin(gitDir: string, sha: string): Promise<void> {
    await runGit(['update-ref', `refs/diffity/keep/${sha}`, sha], { gitDir })
  }

  /**
   * Every read goes through here first: the mirror lives on the instance's own disk, so it may be
   * gone, or re-cloned without what an older session needs.
   */
  private async ready(
    owner: string,
    repo: string,
    gitDir: string,
    token: string | null,
    shas: string[],
  ): Promise<void> {
    if (isExample({ owner })) {
      await this.exampleReady(gitDir, shas)
      return
    }
    const cloned = await this.ensureCloned(owner, repo, gitDir, token)
    const missing = await this.missingOf(gitDir, shas)
    for (const sha of missing) {
      if (!isSha(sha)) {
        throw new Error(`Not a full commit sha: ${sha}`)
      }
      let detail = 'the remote did not send it'
      try {
        await runGit(['fetch', '--filter=blob:none', '--no-tags', 'origin', sha], {
          gitDir,
          env: authEnv(token),
        })
      } catch (err) {
        if (!(err instanceof GitError)) {
          throw err
        }
        detail = err.stderr.trim()
      }
      if ((await this.objectTypes(gitDir, [sha])).get(sha) === 'missing') {
        throw new MissingObjectError(
          `${sha} could not be fetched into ${owner}/${repo}: ${detail}`,
          sha,
        )
      }
    }
    for (const sha of cloned ? shas : missing) {
      await this.pin(gitDir, sha)
    }
  }

  /** Makes each commit present, fetching the ones that are not, and pins them against gc. */
  async fetchCommits(
    owner: string,
    repo: string,
    token: string | null,
    shas: string[],
  ): Promise<void> {
    return this.withRepo(owner, repo, async gitDir => {
      await this.ready(owner, repo, gitDir, token, shas)
      const types = await this.objectTypes(gitDir, shas)
      for (const sha of shas) {
        if (types.get(sha) !== 'commit') {
          throw new Error(`Not a commit: ${sha}`)
        }
        await this.pin(gitDir, sha)
      }
    })
  }

  /** The pull request's head as GitHub has it now, fetched and pinned. */
  async fetchPullHead(
    owner: string,
    repo: string,
    token: string | null,
    prNumber: number,
  ): Promise<string> {
    if (isExample({ owner })) {
      throw new Error('The example has no pull request on GitHub to fetch')
    }
    return this.withRepo(owner, repo, async gitDir => {
      await this.ready(owner, repo, gitDir, token, [])
      const ref = `refs/diffity/pull/${prNumber}`
      await runGit(
        [
          'fetch',
          '--filter=blob:none',
          '--no-tags',
          'origin',
          `+refs/pull/${prNumber}/head:${ref}`,
        ],
        {
          gitDir,
          env: authEnv(token),
        },
      )
      const sha = (await runGit(['rev-parse', '--verify', `${ref}^{commit}`], { gitDir })).trim()
      await this.pin(gitDir, sha)
      return sha
    })
  }

  async mergeBase(
    owner: string,
    repo: string,
    token: string | null,
    a: string,
    b: string,
  ): Promise<string> {
    return this.withRepo(owner, repo, async gitDir => {
      await this.ready(owner, repo, gitDir, token, [a, b])
      return (await runGit(['merge-base', a, b], { gitDir, env: authEnv(token) })).trim()
    })
  }

  /**
   * The tree a patch makes of the base commit, built in a throwaway index so the mirror's own
   * state is never touched. Its sha stands in for a head commit that does not exist.
   */
  async applyPatch(
    owner: string,
    repo: string,
    token: string | null,
    base: string,
    patch: string,
  ): Promise<string> {
    return this.withRepo(owner, repo, async gitDir => {
      await this.ready(owner, repo, gitDir, token, [base])
      const indexFile = join(this.dataDir, 'tmp', `${randomUUID()}.index`)
      await mkdir(dirname(indexFile), { recursive: true })
      const env = { ...authEnv(token), GIT_INDEX_FILE: indexFile }
      try {
        await runGit(['read-tree', base], { gitDir, env })
        try {
          await runGit(['apply', '--cached', '--whitespace=nowarn', '-'], {
            gitDir,
            env,
            input: patch,
          })
        } catch (err) {
          const detail = err instanceof GitError ? err.stderr.trim() : String(err)
          throw new Error(`The patch does not apply to ${base.slice(0, 12)}: ${detail}`, {
            cause: err,
          })
        }
        const tree = (await runGit(['write-tree'], { gitDir, env })).trim()
        await runGit(['update-ref', `refs/diffity/keep/tree-${tree}`, tree], { gitDir })
        return tree
      } finally {
        await rm(indexFile, { force: true })
      }
    })
  }

  // oxlint-disable-next-line max-params -- positional parameters predate the rule; an options object is a separate change
  async diff(
    owner: string,
    repo: string,
    token: string | null,
    base: string,
    head: string,
    options: { ignoreWhitespace?: boolean; path?: string } = {},
  ): Promise<string> {
    return this.withRepo(owner, repo, async gitDir => {
      await this.ready(owner, repo, gitDir, token, [base, head])
      return runGit(
        [
          '--literal-pathspecs',
          'diff',
          ...DIFF_FORMAT_ARGS,
          ...(options.ignoreWhitespace ? ['-w'] : []),
          base,
          head,
          ...(options.path ? ['--', options.path] : []),
        ],
        { gitDir, env: authEnv(token) },
      )
    })
  }

  async shortStat(
    owner: string,
    repo: string,
    token: string | null,
    base: string,
    head: string,
  ): Promise<string> {
    return this.withRepo(owner, repo, async gitDir => {
      await this.ready(owner, repo, gitDir, token, [base, head])
      return runGit(['diff', '--shortstat', base, head], { gitDir, env: authEnv(token) })
    })
  }

  async nameStatus(
    owner: string,
    repo: string,
    token: string | null,
    base: string,
    head: string,
  ): Promise<NameStatus[]> {
    return this.withRepo(owner, repo, async gitDir => {
      await this.ready(owner, repo, gitDir, token, [base, head])
      return parseNameStatus(
        await runGit(['diff', '--name-status', base, head], { gitDir, env: authEnv(token) }),
      )
    })
  }

  /** The commits in `to` that are not in `from`, newest first: at most `limit` of them, and how many there are in all. */
  // oxlint-disable-next-line max-params -- positional parameters predate the rule; an options object is a separate change
  async commits(
    owner: string,
    repo: string,
    token: string | null,
    from: string,
    to: string,
    limit: number,
  ): Promise<{ commits: { sha: string; subject: string }[]; total: number }> {
    return this.withRepo(owner, repo, async gitDir => {
      await this.ready(owner, repo, gitDir, token, [from, to])
      const env = authEnv(token)
      const range = `${from}..${to}`
      const total = Number((await runGit(['rev-list', '--count', range], { gitDir, env })).trim())
      const raw = await runGit(['log', `--max-count=${limit}`, '--format=%H%x00%s', range], {
        gitDir,
        env,
      })
      const commits = raw
        .split('\n')
        .filter(Boolean)
        .map(line => {
          const [sha, subject = ''] = line.split('\0')
          return { sha, subject }
        })
      return { commits, total }
    })
  }

  /** Whether `ancestor` is reachable from `descendant`; a commit is its own ancestor. */
  async isAncestor(
    owner: string,
    repo: string,
    token: string | null,
    ancestor: string,
    descendant: string,
  ): Promise<boolean> {
    return this.withRepo(owner, repo, async gitDir => {
      await this.ready(owner, repo, gitDir, token, [ancestor, descendant])
      try {
        await runGit(['merge-base', '--is-ancestor', ancestor, descendant], {
          gitDir,
          env: authEnv(token),
        })
        return true
      } catch (err) {
        if (err instanceof GitError && err.exitCode === 1) {
          return false
        }
        throw err
      }
    })
  }

  async renames(
    owner: string,
    repo: string,
    token: string | null,
    from: string,
    to: string,
  ): Promise<NameStatus[]> {
    return this.withRepo(owner, repo, async gitDir => {
      await this.ready(owner, repo, gitDir, token, [from, to])
      return parseNameStatus(
        await runGit(['diff', '-M', '--name-status', '--diff-filter=R', from, to], {
          gitDir,
          env: authEnv(token),
        }),
      )
    })
  }

  /** Many files in one git call; a path missing at that revision maps to null. */
  async readFiles(
    owner: string,
    repo: string,
    token: string | null,
    rev: string,
    paths: string[],
  ): Promise<Map<string, string | null>> {
    const wanted = paths.filter(isSafeRepoPath)
    const result = new Map<string, string | null>(paths.map(path => [path, null]))
    if (wanted.length === 0) {
      return result
    }
    return this.withRepo(owner, repo, async gitDir => {
      await this.ready(owner, repo, gitDir, token, [rev])
      const raw = await runGitBuffer(['cat-file', '--batch'], {
        gitDir,
        env: authEnv(token),
        input: wanted.map(path => `${rev}:${path}`).join('\n') + '\n',
      })
      let offset = 0
      for (const path of wanted) {
        const newline = raw.indexOf(0x0a, offset)
        if (newline === -1) {
          break
        }
        const header = raw.subarray(offset, newline).toString('utf8')
        offset = newline + 1
        const match = /^[0-9a-f]+ (\w+) (\d+)$/.exec(header)
        if (!match) {
          continue
        }
        const size = Number(match[2])
        if (match[1] === 'blob') {
          result.set(path, raw.subarray(offset, offset + size).toString('utf8'))
        }
        offset += size + 1
      }
      return result
    })
  }

  /** Null when the path does not exist at that revision. */
  async readFile(
    owner: string,
    repo: string,
    token: string | null,
    rev: string,
    path: string,
  ): Promise<string | null> {
    if (!isSafeRepoPath(path)) {
      return null
    }
    return this.withRepo(owner, repo, async gitDir => {
      await this.ready(owner, repo, gitDir, token, [rev])
      try {
        return await runGit(['cat-file', 'blob', `${rev}:${path}`], { gitDir, env: authEnv(token) })
      } catch (err) {
        if (err instanceof GitError) {
          return null
        }
        throw err
      }
    })
  }
}
