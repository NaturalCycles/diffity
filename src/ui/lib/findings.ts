import { GENERAL_THREAD_FILE_PATH } from '../../shared/api/index.js'
import type { CommentThread, ThreadStatus } from '../../shared/api/index.js'

/**
 * Where a finding stands with the pull request: `local` is still to be posted, `posted` went out
 * from here, `github` was written on GitHub and brought in.
 */
export type FindingOrigin = 'local' | 'posted' | 'github'

export interface Finding {
  thread: CommentThread
  origin: FindingOrigin
  /** Who wrote the finding. */
  author: string
  /** The label as the session's severities spell it, or null when the body starts with none of them. */
  severity: string | null
  /** The label's position among the severities; a finding without one ranks after all of them. */
  rank: number
  /** The first sentence of the body after the label. */
  title: string
  /** The rest of the body after the title. */
  detail: string
}

/**
 * Builds the queue of findings: threads in `status` whose first review comment is the finding, not
 * the general thread. Ordered by severity, then by the file's place in the diff, then by line.
 */
export function buildFindings(
  threads: CommentThread[],
  severities: string[],
  filePaths: string[],
  status: ThreadStatus = 'open',
): Finding[] {
  const fileOrder = new Map(filePaths.map((path, index) => [path, index]))
  const findings: Finding[] = []
  for (const thread of threads) {
    const body = findingBody(thread)
    if (thread.status !== status || body === null) {
      continue
    }
    const { severity, text } = parseSeverity(body, severities)
    const { title, detail } = splitTitle(text)
    findings.push({
      thread,
      origin: originOf(thread),
      author: thread.comments.find(comment => comment.kind === 'review')?.author.name ?? '',
      severity,
      rank: severity === null ? severities.length : severities.indexOf(severity),
      title,
      detail,
    })
  }

  function placeOf(finding: Finding) {
    return fileOrder.get(finding.thread.filePath) ?? filePaths.length
  }

  return findings.sort(
    (a, b) => a.rank - b.rank || placeOf(a) - placeOf(b) || a.thread.startLine - b.thread.startLine,
  )
}

export function originOf(thread: CommentThread): FindingOrigin {
  if (thread.submittedAt) {
    return 'posted'
  }
  return thread.githubCommentId == null ? 'local' : 'github'
}

/** An open finding an agent wrote, here or brought in from GitHub. */
export function isOpenAgentFinding(thread: CommentThread): boolean {
  return (
    thread.status === 'open' &&
    findingBody(thread) !== null &&
    thread.comments.find(comment => comment.kind === 'review')?.author.type === 'agent'
  )
}

/** A finding an agent wrote on this session, whatever became of it; the ones brought in from GitHub do not count. */
export function isOwnAgentFinding(thread: CommentThread): boolean {
  return (
    originOf(thread) !== 'github' &&
    findingBody(thread) !== null &&
    thread.comments.find(comment => comment.kind === 'review')?.author.type === 'agent'
  )
}

/** The open findings an agent wrote on this session, leaving out the ones brought in from GitHub. */
export function countOwnAgentFindings(threads: CommentThread[]): number {
  return threads.filter(thread => isOpenAgentFinding(thread) && thread.githubCommentId == null)
    .length
}

/** The body of the comment that makes the thread a finding, or null when it is not one. */
export function findingBody(thread: CommentThread): string | null {
  if (thread.filePath === GENERAL_THREAD_FILE_PATH) {
    return null
  }
  const first = thread.comments.find(comment => comment.kind === 'review')
  if (!first || (first.author.type !== 'agent' && first.author.type !== 'user')) {
    return null
  }
  return first.body
}

/**
 * Reads a leading severity label (`P1: …`, `[P1] …`, `**P1:** …`, `P1 - …`) when it is one of
 * `severities`, matched without regard to case. The text comes back without the label.
 */
export function parseSeverity(
  body: string,
  severities: string[],
): { severity: string | null; text: string } {
  for (const severity of severities) {
    const label = severity.replaceAll(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`)
    const prefix = new RegExp(
      `^\\s*(?:\\*\\*)?\\[?${label}\\]?(?:\\*\\*)?(?=[\\s:\u2013\u2014-]|$)\\s*[:\u2013\u2014-]?\\s*(?:\\*\\*)?\\s*`,
      'i',
    )
    const match = prefix.exec(body)
    if (match) {
      return { severity, text: body.slice(match[0].length).trim() }
    }
  }
  return { severity: null, text: body.trim() }
}

/** The first sentence: up to a full stop, question or exclamation mark before a space, or to the first line break. */
export function splitTitle(text: string): { title: string; detail: string } {
  const trimmed = text.trim()
  const sentence = /[.?!](?=\s|$)/.exec(trimmed)
  const newline = trimmed.indexOf('\n')
  let end = trimmed.length
  if (sentence && (newline === -1 || sentence.index < newline)) {
    end = sentence.index + 1
  } else if (newline !== -1) {
    end = newline
  }
  return { title: trimmed.slice(0, end).trim(), detail: trimmed.slice(end).trim() }
}

/** How many findings carry each label, in the severities' order, with the unlabelled ones last under null. */
export function countBySeverity(
  findings: Finding[],
  severities: string[],
): { severity: string | null; count: number }[] {
  const counts = new Map<string | null, number>()
  for (const finding of findings) {
    counts.set(finding.severity, (counts.get(finding.severity) ?? 0) + 1)
  }
  return [...severities, null]
    .filter(severity => counts.has(severity))
    .map(severity => ({ severity, count: counts.get(severity) ?? 0 }))
}
