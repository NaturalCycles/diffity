import { MAX_DECISION_KEYS } from '../shared/api/index.js'
import type { DecisionsUpdate } from '../shared/api/index.js'
import type { Db, Queryable } from './db.js'
import { ServiceError } from './service.js'

/**
 * Which items of a session's review flow each user has decided on. A user without a row for a
 * session starts from a copy of their row of the newest of `earlierSessionIds` that has one, the
 * older sessions of the same pull request, newest first.
 */
export class Decisions {
  constructor(private readonly db: Db) {}

  /** Null when the user has no row for the session or for an earlier one. */
  async load(
    userId: string,
    sessionId: string,
    earlierSessionIds: readonly string[],
  ): Promise<string[] | null> {
    const stored = await readRow(this.db, userId, sessionId)
    if (stored || earlierSessionIds.length === 0) {
      return stored
    }
    await copyEarlierRow(this.db, userId, sessionId, earlierSessionIds)
    return readRow(this.db, userId, sessionId)
  }

  /**
   * What `load` would answer for each of the user's own sessions, without storing a copy: a session
   * the user has not opened yet reads as the newest earlier one that has decisions. A session
   * without any is left out.
   */
  async loadAll(userId: string, sessionIds: string[]): Promise<Map<string, string[]>> {
    const rows = await this.db.query<{ session_id: string; decided: string }>(
      `SELECT DISTINCT ON (s.id) s.id AS session_id, d.decided
         FROM sessions s
         JOIN sessions p ON p.user_id = s.user_id AND (p.id = s.id OR (
           p.repo_id = s.repo_id AND p.pr_number = s.pr_number AND (p.created_at, p.seq) < (s.created_at, s.seq)))
         JOIN flow_decisions d ON d.session_id = p.id AND d.user_id = s.user_id
        WHERE s.user_id = $1 AND s.id = ANY($2)
        ORDER BY s.id, p.created_at DESC, p.seq DESC`,
      [userId, sessionIds],
    )
    return new Map(rows.map(row => [row.session_id, JSON.parse(row.decided) as string[]]))
  }

  /**
   * Merges the change into what is stored, with the row locked between the read and the write, so
   * two changes at once do not lose one of them. An emptied row stays.
   */
  async update(
    userId: string,
    sessionId: string,
    earlierSessionIds: readonly string[],
    { add = [], remove = [] }: DecisionsUpdate,
  ): Promise<string[]> {
    return this.db.transaction(async tx => {
      await copyEarlierRow(tx, userId, sessionId, earlierSessionIds)
      await tx.query(
        `INSERT INTO flow_decisions (user_id, session_id, decided, updated_at) VALUES ($1, $2, '[]', $3)
         ON CONFLICT (user_id, session_id) DO NOTHING`,
        [userId, sessionId, new Date().toISOString()],
      )
      const decided = new Set(await readRow(tx, userId, sessionId, 'FOR UPDATE'))
      for (const key of add) {
        decided.add(key)
      }
      for (const key of remove) {
        decided.delete(key)
      }
      if (decided.size > MAX_DECISION_KEYS) {
        throw new ServiceError(`A session keeps at most ${MAX_DECISION_KEYS} decisions`)
      }
      const keys = [...decided]
      await tx.query(
        'UPDATE flow_decisions SET decided = $3, updated_at = $4 WHERE user_id = $1 AND session_id = $2',
        [userId, sessionId, JSON.stringify(keys), new Date().toISOString()],
      )
      return keys
    })
  }
}

/** Does nothing when the session has a row already, or no earlier session has one. */
async function copyEarlierRow(
  db: Queryable,
  userId: string,
  sessionId: string,
  earlierSessionIds: readonly string[],
): Promise<void> {
  if (earlierSessionIds.length === 0) {
    return
  }
  await db.query(
    `INSERT INTO flow_decisions (user_id, session_id, decided, updated_at)
     SELECT user_id, $2, decided, $4 FROM flow_decisions
      WHERE user_id = $1 AND session_id = ANY($3::text[])
      ORDER BY array_position($3::text[], session_id) LIMIT 1
     ON CONFLICT (user_id, session_id) DO NOTHING`,
    [userId, sessionId, earlierSessionIds, new Date().toISOString()],
  )
}

async function readRow(
  db: Queryable,
  userId: string,
  sessionId: string,
  lock: 'FOR UPDATE' | '' = '',
): Promise<string[] | null> {
  const row = await db.one<{ decided: string }>(
    `SELECT decided FROM flow_decisions WHERE user_id = $1 AND session_id = $2 ${lock}`,
    [userId, sessionId],
  )
  return row ? (JSON.parse(row.decided) as string[]) : null
}
