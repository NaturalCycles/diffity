import { randomUUID } from 'node:crypto'
import { readPreferences } from '../shared/api/index.js'
import type { UserPreferences } from '../shared/api/index.js'
import { decrypt, encrypt, randomToken, sha256 } from './crypto.js'
import type { Db, Queryable } from './db.js'

export interface User {
  id: string
  email: string
  name: string
  githubLogin: string | null
  /** When the user first signed in, as an ISO time. */
  createdAt: string
}

/** What the Sessions page lists of the pull requests waiting for the user's review and of their own. */
export interface UserSettings {
  /** A pull request awaiting review whose title contains any of these, ignoring case, is not listed. */
  skipTitles: string[]
  includeDrafts: boolean
  /** Repositories as lowercase `owner/name`, whose pull requests neither list shows. */
  skipRepos: string[]
  /** Pull requests as `owner/name#number`, repository lowercase, that neither list shows; newest last. */
  hiddenPulls: string[]
  /** The user closed the getting-started guide on the Sessions page. */
  gettingStartedDismissed: boolean
  /** The user opened one of their own review pages whose review an agent had started or finished. */
  reviewPageOpened: boolean
  /** An agent has used diffity for the user. */
  agentUsed: boolean
  /** The newest changelog entry the user has seen; null until a page first counted it for them. */
  changelogSeenId: number | null
  /** Sessions not updated for this many days are deleted; null keeps them. */
  cleanupDays: number | null
}

export const MAX_HIDDEN_PULLS = 200

export const DEFAULT_CLEANUP_DAYS = 14

export const MAX_CLEANUP_DAYS = 3650

/** The Settings form's value: empty or 0 is off, a whole number of days up to MAX_CLEANUP_DAYS is on; anything else is undefined. */
export function cleanupDaysFromForm(value: string): number | null | undefined {
  const trimmed = value.trim()
  if (!/^\d*$/.test(trimmed)) {
    return undefined
  }
  const days = Number(trimmed)
  if (days === 0) {
    return null
  }
  return days <= MAX_CLEANUP_DAYS ? days : undefined
}

interface UserRow {
  id: string
  email: string
  name: string
  github_login: string | null
  created_at: string
}

function rowToUser(row: UserRow): User {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    githubLogin: row.github_login,
    createdAt: row.created_at,
  }
}

export class Users {
  constructor(
    private readonly db: Db,
    private readonly secretKey: Buffer,
  ) {}

  async findOrCreate(email: string, name?: string): Promise<User> {
    const normalised = email.trim().toLowerCase()
    const existing = await this.db.one<UserRow>('SELECT * FROM users WHERE email = $1', [
      normalised,
    ])
    if (existing) {
      return rowToUser(existing)
    }
    await this.db.query(
      'INSERT INTO users (id, email, name, created_at) VALUES ($1, $2, $3, $4) ON CONFLICT (email) DO NOTHING',
      [randomUUID(), normalised, name?.trim() || normalised, new Date().toISOString()],
    )
    return rowToUser(
      (await this.db.one<UserRow>('SELECT * FROM users WHERE email = $1', [normalised]))!,
    )
  }

  async get(id: string): Promise<User | null> {
    const row = await this.db.one<UserRow>('SELECT * FROM users WHERE id = $1', [id])
    return row ? rowToUser(row) : null
  }

  async setGitHubToken(
    userId: string,
    token: string | null,
    login: string | null = null,
  ): Promise<void> {
    await this.db.query('UPDATE users SET github_token = $1, github_login = $2 WHERE id = $3', [
      token ? encrypt(this.secretKey, token) : null,
      token ? login : null,
      userId,
    ])
  }

  async settings(userId: string): Promise<UserSettings> {
    return readSettings(
      await this.db.one<SettingsRow>('SELECT settings FROM users WHERE id = $1', [userId]),
    )
  }

  /**
   * Merged into what is stored: only the keys given change, so the review UI's preferences in the same
   * column are kept.
   */
  async setSettings(userId: string, settings: Partial<UserSettings>): Promise<void> {
    await writeSettings(this.db, userId, settings)
  }

  /**
   * Changes the settings from what is stored now, with the user's row locked between the read and the
   * write, so two changes at once do not lose one of them.
   */
  async updateSettings(
    userId: string,
    change: (current: UserSettings) => Partial<UserSettings>,
  ): Promise<void> {
    await this.db.transaction(async tx => {
      const row = await tx.one<SettingsRow>('SELECT settings FROM users WHERE id = $1 FOR UPDATE', [
        userId,
      ])
      await writeSettings(tx, userId, change(readSettings(row)))
    })
  }

  /** Stores that a step of the getting-started guide was done. One statement, since every MCP call makes it; written once. */
  async markGuideStep(userId: string, step: 'agentUsed' | 'reviewPageOpened'): Promise<void> {
    await this.db.query(
      `UPDATE users SET settings = COALESCE(settings, '{}'::jsonb) || $1::jsonb
        WHERE id = $2 AND NOT COALESCE(settings, '{}'::jsonb) @> $1::jsonb`,
      [JSON.stringify({ [step]: true }), userId],
    )
  }

  async skipRepo(userId: string, slug: string): Promise<void> {
    const key = slug.toLowerCase()
    await this.updateSettings(userId, ({ skipRepos }) =>
      skipRepos.includes(key) ? {} : { skipRepos: [...skipRepos, key] },
    )
  }

  /** Hiding a pull request again moves it to the newest end. Beyond MAX_HIDDEN_PULLS the oldest are dropped. */
  async hidePull(userId: string, key: string): Promise<void> {
    const normalised = key.toLowerCase()
    await this.updateSettings(userId, ({ hiddenPulls }) => ({
      hiddenPulls: [...hiddenPulls.filter(hidden => hidden !== normalised), normalised].slice(
        -MAX_HIDDEN_PULLS,
      ),
    }))
  }

  async unhidePull(userId: string, key: string): Promise<void> {
    const normalised = key.toLowerCase()
    await this.updateSettings(userId, ({ hiddenPulls }) => ({
      hiddenPulls: hiddenPulls.filter(hidden => hidden !== normalised),
    }))
  }

  /**
   * The changelog entry the user has seen: the stored one, or else `firstVisit`, which is then stored. Answers
   * the stored value when two first visits race.
   */
  async changelogSeen(userId: string, firstVisit: number): Promise<number> {
    let seen = firstVisit
    await this.updateSettings(userId, ({ changelogSeenId }) => {
      if (changelogSeenId !== null) {
        seen = changelogSeenId
        return {}
      }
      return { changelogSeenId: firstVisit }
    })
    return seen
  }

  /** Never lowers what is stored, so an older page or a race cannot mark read entries as new again. */
  async markChangelogSeen(userId: string, id: number): Promise<void> {
    await this.updateSettings(userId, ({ changelogSeenId }) =>
      changelogSeenId !== null && changelogSeenId >= id ? {} : { changelogSeenId: id },
    )
  }

  /** Every user whose sessions are deleted after a number of days without an update, with that number. */
  async cleanupSchedules(): Promise<{ userId: string; days: number }[]> {
    const rows = await this.db.query<SettingsRow & { id: string }>(
      'SELECT id, settings FROM users ORDER BY id',
    )
    return rows.flatMap(row => {
      const days = readSettings(row).cleanupDays
      return days === null ? [] : [{ userId: row.id, days }]
    })
  }

  /** The review UI's preferences, kept under `preferences` in the settings column. */
  async preferences(userId: string): Promise<UserPreferences> {
    const row = await this.db.one<{ preferences: unknown }>(
      "SELECT settings -> 'preferences' AS preferences FROM users WHERE id = $1",
      [userId],
    )
    return readPreferences(row?.preferences ?? null)
  }

  /**
   * Sets the preferences named in `update` and keeps the others; answers all of them. With
   * `onlyMissing`, a preference that already has a value keeps it.
   */
  async updatePreferences(
    userId: string,
    update: UserPreferences,
    options: { onlyMissing?: boolean } = {},
  ): Promise<UserPreferences> {
    const stored =
      "CASE WHEN jsonb_typeof(settings -> 'preferences') = 'object' THEN settings -> 'preferences' ELSE '{}'::jsonb END"
    const merged = options.onlyMissing ? `$1::jsonb || ${stored}` : `${stored} || $1::jsonb`
    await this.db.query(
      `UPDATE users SET settings = jsonb_set(COALESCE(settings, '{}'::jsonb), '{preferences}', ${merged}) WHERE id = $2`,
      [JSON.stringify(update), userId],
    )
    return this.preferences(userId)
  }

  /** Null as well when the token was sealed with a key this process no longer has. */
  async gitHubToken(userId: string): Promise<string | null> {
    const row = await this.db.one<{ github_token: string | null }>(
      'SELECT github_token FROM users WHERE id = $1',
      [userId],
    )
    return row?.github_token ? decrypt(this.secretKey, row.github_token) : null
  }

  /** The Claude routine diffity fires to attend the user's sessions; null as well when its key no longer decrypts. */
  async routine(userId: string): Promise<{ url: string; key: string } | null> {
    const row = await this.db.one<{ routine_url: string | null; routine_key: string | null }>(
      'SELECT routine_url, routine_key FROM users WHERE id = $1',
      [userId],
    )
    const key = row?.routine_key ? decrypt(this.secretKey, row.routine_key) : null
    return row?.routine_url && key ? { url: row.routine_url, key } : null
  }

  /** A null URL clears the routine; an undefined key keeps the stored one. */
  /**
   * A failed call stays on record when the routine is changed, so that the page still offers to call again;
   * it is forgotten only with the routine itself, when there is nothing left to call.
   */
  async setRoutine(
    userId: string,
    url: string | null,
    key: string | null | undefined,
  ): Promise<void> {
    if (url === null) {
      await this.db.query(
        'UPDATE sessions SET routine_failed_at = NULL WHERE user_id = $1 AND routine_failed_at IS NOT NULL',
        [userId],
      )
      await this.db.query('UPDATE users SET routine_url = NULL, routine_key = NULL WHERE id = $1', [
        userId,
      ])
      return
    }
    if (key === undefined) {
      await this.db.query('UPDATE users SET routine_url = $1 WHERE id = $2', [url, userId])
      return
    }
    await this.db.query('UPDATE users SET routine_url = $1, routine_key = $2 WHERE id = $3', [
      url,
      key === null ? null : encrypt(this.secretKey, key),
      userId,
    ])
  }

  /** What the settings page shows of the routine: never the key. */
  async routineSettings(userId: string): Promise<{ url: string | null; keySet: boolean }> {
    const row = await this.db.one<{ routine_url: string | null; routine_key: string | null }>(
      'SELECT routine_url, routine_key FROM users WHERE id = $1',
      [userId],
    )
    return { url: row?.routine_url ?? null, keySet: !!row?.routine_key }
  }
}

interface SettingsRow {
  settings: Partial<UserSettings> | null
}

function readSettings(row: SettingsRow | null | undefined): UserSettings {
  const stored = row?.settings ?? {}
  return {
    skipTitles: strings(stored.skipTitles),
    includeDrafts: stored.includeDrafts === true,
    skipRepos: [...new Set(strings(stored.skipRepos).map(slug => slug.toLowerCase()))],
    hiddenPulls: [...new Set(strings(stored.hiddenPulls).map(key => key.toLowerCase()))],
    gettingStartedDismissed: stored.gettingStartedDismissed === true,
    reviewPageOpened: stored.reviewPageOpened === true,
    agentUsed: stored.agentUsed === true,
    changelogSeenId: entryId(stored.changelogSeenId),
    cleanupDays: cleanupDaysOf(stored),
  }
}

async function writeSettings(
  db: Queryable,
  userId: string,
  settings: Partial<UserSettings>,
): Promise<void> {
  await db.query(
    "UPDATE users SET settings = COALESCE(settings, '{}'::jsonb) || $1::jsonb WHERE id = $2",
    [JSON.stringify(settings), userId],
  )
}

/** Stored null is off; a value never stored, or one that is not a valid number of days, is the default. */
function cleanupDaysOf(stored: Partial<UserSettings>): number | null {
  const value = stored.cleanupDays
  if (value === null) {
    return null
  }
  return typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= MAX_CLEANUP_DAYS
    ? value
    : DEFAULT_CLEANUP_DAYS
}

function entryId(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : []
}

export const WEB_SESSION_MAX_AGE_SECONDS = 30 * 24 * 60 * 60

export class WebSessions {
  constructor(private readonly db: Db) {}

  /** The cookie value; the table holds only its hash. */
  async create(userId: string, now = Date.now()): Promise<string> {
    const token = randomToken()
    await this.db.query(
      'INSERT INTO web_sessions (id_hash, user_id, created_at, expires_at) VALUES ($1, $2, $3, $4)',
      [
        sha256(token),
        userId,
        new Date(now).toISOString(),
        now + WEB_SESSION_MAX_AGE_SECONDS * 1000,
      ],
    )
    return token
  }

  async userFor(token: string | undefined, now = Date.now()): Promise<string | null> {
    if (!token) {
      return null
    }
    const row = await this.db.one<{ user_id: string; expires_at: number }>(
      'SELECT user_id, expires_at FROM web_sessions WHERE id_hash = $1',
      [sha256(token)],
    )
    if (!row || row.expires_at < now) {
      return null
    }
    return row.user_id
  }

  async destroy(token: string | undefined): Promise<void> {
    if (token) {
      await this.db.query('DELETE FROM web_sessions WHERE id_hash = $1', [sha256(token)])
    }
  }
}
