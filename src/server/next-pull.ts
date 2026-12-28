import type { NextPull, NextPullResponse } from '../shared/api/index.js'
import type { Decisions } from './decisions.js'
import { prKey } from './reviews.js'
import type { ReviewSessionRecord } from './reviews.js'
import type { ReviewRequestRow, ReviewService } from './service.js'
import { sessionBadges } from './session-state.js'
import type { SessionBadgeKind } from './session-state.js'

export interface NextPullCandidate {
  row: ReviewRequestRow
  /** The state of the user's session on it; null without a session, or for one that shows none. */
  badge: SessionBadgeKind | null
}

/** Reviews the user can read or go on with now. */
const PREFERRED: ReadonlySet<SessionBadgeKind | null> = new Set([
  'ready-to-read',
  'in-progress',
  'ready-to-post',
])
const STARTED: ReadonlySet<SessionBadgeKind | null> = new Set(['in-progress', 'ready-to-post'])

/** The pull request to review after `current`, from the user's "Awaiting your review" list; null without GitHub access. */
export async function nextPull(
  deps: { service: ReviewService; decisions: Decisions },
  userId: string,
  current: ReviewSessionRecord,
): Promise<Omit<NextPullResponse, 'agentReachable'> | null> {
  const found = await deps.service.reviewRequests(userId)
  if (!found) {
    return null
  }
  const badgesOf = await sessionBadges(
    { reviews: deps.service.reviews, decisions: deps.decisions },
    userId,
    found.requests.flatMap(row => row.session ?? []),
  )
  const candidates = found.requests.map((row): NextPullCandidate => ({
    row,
    badge: (row.session && badgesOf(row.session, row.movedTo !== null).state?.kind) ?? null,
  }))
  return chooseNextPull(candidates, current)
}

/**
 * Leaves out the pull request of `current` and those the user posted a review on at their current
 * head. Then the first with a review to read or go on with, else the first of the list.
 */
export function chooseNextPull(
  candidates: NextPullCandidate[],
  current: Pick<ReviewSessionRecord, 'owner' | 'repo' | 'prNumber'>,
): { next: NextPull | null; more: number } {
  const { prNumber } = current
  const currentKey = prNumber === null ? null : prKey(current.owner, current.repo, prNumber)
  const waiting = candidates.filter(
    ({ row }) =>
      prKey(row.owner, row.repo, row.number) !== currentKey &&
      !(row.session?.postedReview && row.movedTo === null),
  )
  const chosen = waiting.find(({ badge }) => PREFERRED.has(badge)) ?? waiting[0]
  return {
    next: chosen ? toNextPull(chosen) : null,
    more: Math.max(0, waiting.length - 1),
  }
}

function toNextPull({ row, badge }: NextPullCandidate): NextPull {
  const { owner, repo, number, title, author, updatedAt, session } = row
  return {
    owner,
    repo,
    number,
    title,
    author,
    updatedAt,
    session: session && { id: session.id, started: STARTED.has(badge) },
  }
}
