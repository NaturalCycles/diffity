import { MAX_DECISION_KEYS_PER_REQUEST } from '../../shared/api/index.js'
import type { DecisionsUpdate } from '../../shared/api/index.js'
import { apiPath } from './base.js'
import { decisionsCacheKey, loadCachedDecisions, saveDecided } from './flow-progress.js'

/** A key, and whether it was decided (true) or taken back (false). */
export type DecisionChange = [key: string, isDecided: boolean]

/**
 * The reader's decisions on one session, as every part of the page shows them. The server holds
 * them per user. The copy in this browser shows until the server answers, and alone when it does
 * not answer.
 *
 * A change shows and is cached at once. It stays among the unsent changes, here and in the cache,
 * until the server has taken it, and is laid over every answer meanwhile. Requests go one after
 * another, so an answer never predates a change the server had already taken.
 */
export class SessionDecisions {
  private decided: ReadonlySet<string>
  private readonly cacheKey: string
  /** The cached copy was merged into what the server holds on an earlier visit, so it is not merged again. */
  private readonly cacheSynced: boolean
  /** Key to whether it was decided (true) or taken back (false). */
  private readonly unsent: Map<string, boolean>
  /** The server has answered on this page load. */
  private loaded = false
  private loadDue = false
  private loading = false
  private syncing = false
  private readonly listeners = new Set<() => void>()

  constructor(sessionId: string, earlierSessionIds: readonly string[], userId: string | null) {
    this.cacheKey = decisionsCacheKey(sessionId, userId)
    const cached = loadCachedDecisions(sessionId, earlierSessionIds, userId)
    this.decided = cached.decided
    this.cacheSynced = cached.synced
    this.unsent = cached.unsent
  }

  readonly snapshot = (): ReadonlySet<string> => this.decided

  /** While anyone is subscribed, the decisions are read again each time the window gets the focus. */
  readonly subscribe = (listener: () => void): (() => void) => {
    if (this.listeners.size === 0) {
      openSessions.set(this.cacheKey, this)
      globalThis.addEventListener('focus', this.refresh)
      document.addEventListener('visibilitychange', this.refreshIfVisible)
      this.refresh()
    }
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
      if (this.listeners.size === 0) {
        openSessions.delete(this.cacheKey)
        globalThis.removeEventListener('focus', this.refresh)
        document.removeEventListener('visibilitychange', this.refreshIfVisible)
      }
    }
  }

  /** Marks an item decided, or takes the decision back. */
  readonly change = (key: string, isDecided: boolean): void => this.changeAll([[key, isDecided]])

  /**
   * As `change`, for keys that change together: they show at once and go in one request. When one of them changes, all
   * are sent, because the server may hold one that another browser added and this one does not show yet.
   */
  readonly changeAll = (changes: readonly DecisionChange[]): void => {
    if (this.loaded && changes.every(([key, isDecided]) => this.decided.has(key) === isDecided)) {
      return
    }
    for (const [key, isDecided] of changes) {
      this.unsent.set(key, isDecided)
    }
    this.show(withChanges(this.decided, changes))
    saveDecided(this.cacheKey, this.decided, { changed: changes })
    void this.sync()
  }

  private readonly refresh = (): void => {
    // Coming back to the tab fires both events, and one request answers them.
    if (this.loading) {
      return
    }
    this.loadDue = true
    void this.sync()
  }

  private readonly refreshIfVisible = (): void => {
    if (document.visibilityState === 'visible') {
      this.refresh()
    }
  }

  private async sync(): Promise<void> {
    if (this.syncing) {
      return
    }
    this.syncing = true
    try {
      while (this.loadDue || this.unsent.size > 0) {
        // One at a time: an answer must not overtake a change sent before it.
        await (this.loadDue ? this.load() : this.send())
      }
    } catch {
      // The unsent changes stay, and the next change, focus or page load tries again.
    } finally {
      this.syncing = false
    }
  }

  private async load(): Promise<void> {
    this.loading = true
    let stored: string[] | null
    try {
      stored = await fetchDecisions()
      this.loadDue = false
    } finally {
      this.loading = false
    }
    // Decisions the server never held, such as those from before it kept any, are added to what it
    // has. `accept` then marks the cached copy as synced, so this happens once per browser and session.
    if (!this.loaded && !this.cacheSynced) {
      const held = new Set(stored)
      for (const key of this.decided) {
        if (!held.has(key)) {
          this.unsent.set(key, true)
        }
      }
    }
    this.loaded = true
    this.accept(stored ?? [])
  }

  private async send(): Promise<void> {
    const sent = [...this.unsent].slice(0, MAX_DECISION_KEYS_PER_REQUEST)
    const stored = await sendDecisions({
      add: sent.filter(([, isDecided]) => isDecided).map(([key]) => key),
      remove: sent.filter(([, isDecided]) => !isDecided).map(([key]) => key),
    })
    for (const [key, isDecided] of sent) {
      if (this.unsent.get(key) === isDecided) {
        this.unsent.delete(key)
      }
    }
    this.accept(stored, sent)
  }

  private accept(stored: string[], sent: DecisionChange[] = []): void {
    this.show(withChanges(new Set(stored), this.unsent))
    saveDecided(this.cacheKey, this.decided, { synced: true, changed: this.unsent, sent })
  }

  /** Keeps the shown set when nothing in it changed, so that what depends on it does not run again. */
  private show(next: ReadonlySet<string>): void {
    if (next.size === this.decided.size && [...next].every(key => this.decided.has(key))) {
      return
    }
    this.decided = next
    for (const listener of this.listeners) {
      listener()
    }
  }
}

/** The decisions the page shows, by cache key, so that all its parts share one state. */
const openSessions = new Map<string, SessionDecisions>()

/**
 * `earlierSessionIds` are the reader's older sessions of the same pull request, newest first.
 * `userId` is the signed-in user's.
 */
export function sessionDecisions(
  sessionId: string,
  earlierSessionIds: readonly string[],
  userId: string | null,
): SessionDecisions {
  const cacheKey = decisionsCacheKey(sessionId, userId)
  const open = openSessions.get(cacheKey)
  if (open) {
    return open
  }
  const created = new SessionDecisions(sessionId, earlierSessionIds, userId)
  openSessions.set(cacheKey, created)
  return created
}

function withChanges(decided: ReadonlySet<string>, changes: Iterable<DecisionChange>): Set<string> {
  const next = new Set(decided)
  for (const [key, isDecided] of changes) {
    if (isDecided) {
      next.add(key)
    } else {
      next.delete(key)
    }
  }
  return next
}

/**
 * Plain fetches rather than `apiRequest`: a failure loses nothing, since the cache holds the
 * unsent changes, so it must neither show anything nor report a lost write.
 */
async function fetchDecisions(): Promise<string[] | null> {
  const res = await fetch(apiPath('/api/decisions'), { redirect: 'manual' })
  const { decided } = await answerOf(res)
  return decided === null ? null : keysOf(decided)
}

async function sendDecisions(update: DecisionsUpdate): Promise<string[]> {
  const res = await fetch(apiPath('/api/decisions'), {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(update),
    redirect: 'manual',
  })
  return keysOf((await answerOf(res)).decided)
}

async function answerOf(res: Response): Promise<{ decided?: unknown }> {
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`)
  }
  return res.json()
}

function keysOf(value: unknown): string[] {
  if (!Array.isArray(value)) {
    throw new TypeError('The answer has no decisions')
  }
  return value.filter((key): key is string => typeof key === 'string')
}
