import type { Finding } from './findings.js'
import { hashString } from './viewed-storage.js'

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
 * Kept among the decided keys once the reader has opened the screen of threads already on the
 * pull request. It hashes each thread's id and number of comments, in any order, so another
 * thread or a new reply there makes the screen unread again.
 */
export function onPrReadKey(findings: Finding[]): string {
  const identities = findings
    .map(finding => `${finding.thread.id}:${finding.thread.comments.length}`)
    .sort()
  return `on-pr:${hashString(identities.join('\n'))}`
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
  /** False for decisions the server never held, such as those from before it kept any. */
  synced: boolean
  /** The changes the server has not taken yet: the key, and whether it was decided or taken back. */
  unsent: Map<string, boolean>
}

/**
 * The copy kept for the session. On a first visit, with nothing kept for it yet, it is the one kept
 * for the newest of `earlierSessionIds` that has any, as on the server, so decisions made at an
 * older head of the pull request carry to the newer one. They are then kept for this session too.
 */
export function loadCachedDecisions(
  sessionId: string,
  earlierSessionIds: readonly string[],
): CachedDecisions {
  const { entries } = readStore()
  const earlier = entries[sessionId] ? undefined : earlierSessionIds.find(id => entries[id])
  if (earlier !== undefined) {
    const decided = decidedOf(entries[earlier])
    const synced = entries[earlier].synced === true
    writeDecided(sessionId, decided, { synced }, true)
    return { decided, synced, unsent: new Map() }
  }
  const entry = entries[sessionId]
  return {
    decided: decidedOf(entry),
    synced: entry?.synced === true,
    unsent: new Map(Object.entries(entry?.unsent ?? {})),
  }
}

/** Which items of a session's review flow this browser's copy holds as decided. */
export function loadDecided(sessionId: string): Set<string> {
  return decidedOf(readStore().entries[sessionId])
}

interface SaveOptions {
  /** Marks the copy as in step with the server; without it the mark stays as it was. */
  synced?: boolean
  /** Changes to keep as unsent. */
  changed?: Iterable<[string, boolean]>
  /** Changes the server has taken. One that was reversed since stays unsent. */
  sent?: Iterable<[string, boolean]>
}

export function saveDecided(
  sessionId: string,
  decided: Iterable<string>,
  opt: SaveOptions = {},
): void {
  writeDecided(sessionId, decided, opt, false)
}

function decidedOf(entry: FlowEntry | undefined): Set<string> {
  const decided = entry?.decided
  return new Set(Array.isArray(decided) ? decided.filter(key => typeof key === 'string') : [])
}

/**
 * An emptied entry is kept, so that a session whose last decision was taken back is not read as a first visit.
 * `always` writes an empty entry for a session that has none too, for decisions carried from an earlier session.
 * The unsent changes are read again before the write, since another tab may have added some.
 */
function writeDecided(
  sessionId: string,
  decided: Iterable<string>,
  opt: SaveOptions,
  always: boolean,
): void {
  try {
    const store = readStore()
    const previous = store.entries[sessionId]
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
    if (keys.length === 0 && unsent.size === 0 && !always && !previous) {
      return
    }
    store.seq += 1
    store.entries[sessionId] = {
      updatedAt: Date.now(),
      seq: store.seq,
      decided: keys,
      synced: opt.synced ?? previous?.synced ?? false,
      unsent: Object.fromEntries(unsent),
    }
    store.entries = evictOldest(store.entries)
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store))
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
