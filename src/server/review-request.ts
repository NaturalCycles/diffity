import type { Live } from './live.js'
import type { ReviewSessionRecord, Reviews } from './reviews.js'
import type { Routine } from './routine.js'
import { refuseExample } from './service.js'

/** Hands the session to the agent waiting on the user's queue, and calls the user's routine for it. */
export async function requestReview(
  live: Live,
  routine: Routine,
  userId: string,
  session: ReviewSessionRecord,
): Promise<void> {
  refuseExample(session, 'no agent can review it')
  await live.queueReview(userId, session.id)
  await routine.fire(userId, session, 'review')
}

/**
 * After open work was carried into the session: asks for the carried review to be updated, when
 * there is one to update, nothing was asked for yet, and an agent can be reached, which is what the
 * page's own review button needs. True when it asked.
 */
export async function requestUpdateIfDue(
  deps: { live: Live; routine: Routine; reviews: Reviews },
  userId: string,
  sessionId: string,
): Promise<boolean> {
  const session = await deps.reviews.getSession(userId, sessionId)
  if (!session || session.updateFromSha === null || session.review.state !== 'none') {
    return false
  }
  const reachable =
    (await deps.live.status(userId, session.id)).listening ||
    (await deps.routine.callableFor(userId, session))
  if (!reachable) {
    return false
  }
  await requestReview(deps.live, deps.routine, userId, session)
  return true
}
