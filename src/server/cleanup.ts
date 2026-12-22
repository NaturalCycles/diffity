import type { Reviews } from './reviews.js'
import type { Users } from './users.js'

const DAY_MS = 24 * 60 * 60 * 1000

/** Deletes the sessions of every user who turned it on that were not updated for their number of days. */
export class SessionCleanup {
  constructor(
    private readonly users: Users,
    private readonly reviews: Reviews,
  ) {}

  /** Answers how many sessions it deleted of each user it deleted any of. */
  async run(now = Date.now()): Promise<Map<string, number>> {
    const deleted = new Map<string, number>()
    for (const { userId, days } of await this.users.cleanupSchedules()) {
      const ids = await this.reviews.deleteSessionsNotUpdatedSince(userId, now - days * DAY_MS, now)
      if (ids.length > 0) {
        deleted.set(userId, ids.length)
        console.log(
          `Deleted ${ids.length} session${ids.length === 1 ? '' : 's'} not updated for ${days} days of user ${userId}`,
        )
      }
    }
    return deleted
  }
}
