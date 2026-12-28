import type { CommentThread } from '../../shared/api/index.js'
import type { Finding } from './findings.js'

const STORAGE_KEY = 'diffity-flow'
const STORAGE_VERSION = 1
const MAX_ENTRIES = 20

interface FlowEntry {
  updatedAt: number
  /** Monotonic write counter that orders entries for eviction; several writes can share a millisecond. */
  seq: number
  /** The keys of the flow items the reader has decided on. */
  decided: string[]
  /** Absent in entries from before the server kept decisions; see `CachedDecisions`. */
  synced?: boolean
  unsent?: Record<string, boolean>
}

interface FlowStore {
  version: number
  seq: number
  entries: Record<string, FlowEntry>
}

/**
 * Kept among the decided keys once the reader has opened the screen of threads already on the pull
 * request: one key per thread, with its number of comments. So another thread or a new reply makes
 * the screen unread again, and a thread that was resolved on GitHub does not. A thread the reader
 * posted has nothing for them to read until somebody replies. A guest posted none of them: they
 * come from the review of the session's owner.
 */
export function onPrReadKeys(findings: Finding[], guest: boolean): string[] {
  return findings
    .filter(({ origin, thread }) => guest || origin !== 'posted' || hasCommentSincePost(thread))
    .map(({ thread }) => `on-pr:${thread.id}:${thread.comments.length}`)
}

/**
 * Kept among the decided keys once the reader has seen the "What changed" screen of a review
 * updated for `headSha`. It names the head, so a key carried over from an older session's screen
 * does not count for this one.
 */
export function changesSeenKey(headSha: string): string {
  return `changes:${headSha.slice(0, 7)}`
}

/** The browser's copy of the reader's decisions on a session. */
export interface CachedDecisions {
  decided: Set<string>
  /** False until the copy was once merged into what the server holds. */
  synced: boolean
  /** The changes the server has not taken yet: the key, and whether it was decided or taken back. */
  unsent: Map<string, boolean>
}

/**
 * Where a user's copy for a session is kept. Several users can open one shared session in the same
 * browser, and each has their own copy. Without a user it is the place of the copies from before
 * they were kept per user.
 */
export function decisionsCacheKey(sessionId: string, userId: string | null): string {
  return userId === null ? sessionId : `${userId}/${sessionId}`
}

/**
 * The user's copy for the session. On a first visit, with nothing kept for it yet, it is the one
 * kept for the newest of `earlierSessionIds` that has any, as on the server, so decisions made at an
 * older head of the pull request carry to the newer one, with the changes the server has not taken.
 * They are then kept for this session too. A copy that names no user becomes the copy of the first
 * user who opens its session or a newer one of the pull request.
 */
export function loadCachedDecisions(
  sessionId: string,
  earlierSessionIds: readonly string[],
  userId: string | null = null,
): CachedDecisions {
  const store = readStore()
  for (const id of [sessionId, ...earlierSessionIds]) {
    const entry = store.entries[decisionsCacheKey(id, userId)] ?? store.entries[id]
    if (!entry) {
      continue
    }
    delete store.entries[id]
    store.entries[decisionsCacheKey(id, userId)] = entry
    if (id !== sessionId) {
      store.seq += 1
      store.entries[decisionsCacheKey(sessionId, userId)] = {
        ...entry,
        updatedAt: Date.now(),
        seq: store.seq,
      }
    }
    writeStore(store)
    return {
      decided: decidedOf(entry),
      synced: entry.synced === true,
      unsent: new Map(Object.entries(entry.unsent ?? {})),
    }
  }
  return { decided: new Set(), synced: false, unsent: new Map() }
}

/** The items decided in the copy at `cacheKey`; see `decisionsCacheKey`. */
export function loadDecided(cacheKey: string): Set<string> {
  return decidedOf(readStore().entries[cacheKey])
}

interface SaveOptions {
  /** Marks the copy as in step with the server; without it the mark stays as it was. */
  synced?: boolean
  /** Changes to keep as unsent. */
  changed?: Iterable<[string, boolean]>
  /** Changes the server has taken. One that was reversed since stays unsent. */
  sent?: Iterable<[string, boolean]>
}

/**
 * Writes the copy at `cacheKey` (see `decisionsCacheKey`). An emptied entry is kept, so that a
 * session whose last decision was taken back is not read as a first visit. The unsent changes are
 * read again before the write, since another tab may have added some.
 */
export function saveDecided(
  cacheKey: string,
  decided: Iterable<string>,
  opt: SaveOptions = {},
): void {
  const store = readStore()
  const previous = store.entries[cacheKey]
  const unsent = new Map(Object.entries(previous?.unsent ?? {}))
  for (const [key, isDecided] of opt.sent ?? []) {
    if (unsent.get(key) === isDecided) {
      unsent.delete(key)
    }
  }
  for (const [key, isDecided] of opt.changed ?? []) {
    unsent.set(key, isDecided)
  }
  const keys = [...decided]
  if (keys.length === 0 && unsent.size === 0 && !previous) {
    return
  }
  store.seq += 1
  store.entries[cacheKey] = {
    updatedAt: Date.now(),
    seq: store.seq,
    decided: keys,
    synced: opt.synced ?? previous?.synced ?? false,
    unsent: Object.fromEntries(unsent),
  }
  writeStore(store)
}

/** The comments from before the post are the reader's talk with their agent, which stays in the thread. */
function hasCommentSincePost(thread: CommentThread): boolean {
  const postedAt = Date.parse(thread.submittedAt ?? '')
  return thread.comments.some(({ createdAt }) => Date.parse(createdAt) > postedAt)
}

function decidedOf(entry: FlowEntry | undefined): Set<string> {
  const decided = entry?.decided
  return new Set(Array.isArray(decided) ? decided.filter(key => typeof key === 'string') : [])
}

function writeStore(store: FlowStore): void {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ ...store, entries: evictOldest(store.entries) }),
    )
  } catch {
    // Storage full, disabled, or unavailable: the page keeps the decisions and still sends them.
  }
}

function readStore(): FlowStore {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) {
      return emptyStore()
    }
    const parsed = JSON.parse(raw) as FlowStore
    if (
      parsed?.version !== STORAGE_VERSION ||
      typeof parsed.entries !== 'object' ||
      parsed.entries === null
    ) {
      return emptyStore()
    }
    return { ...parsed, seq: parsed.seq ?? 0 }
  } catch {
    return emptyStore()
  }
}

function emptyStore(): FlowStore {
  return { version: STORAGE_VERSION, seq: 0, entries: {} }
}

/** Drops the least recently written sessions so the store cannot grow without bound. */
export function evictOldest(
  entries: Record<string, FlowEntry>,
  max = MAX_ENTRIES,
): Record<string, FlowEntry> {
  const keys = Object.keys(entries)
  if (keys.length <= max) {
    return entries
  }
  const next: Record<string, FlowEntry> = {}
  for (const key of keys.sort((a, b) => entries[b].seq - entries[a].seq).slice(0, max)) {
    next[key] = entries[key]
  }
  return next
}
