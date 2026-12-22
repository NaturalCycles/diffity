import type { Finding } from './findings';

const STORAGE_KEY = 'diffity-flow';
const STORAGE_VERSION = 1;
const MAX_ENTRIES = 20;

interface FlowEntry {
  updatedAt: number;
  /** Monotonic write counter that orders entries for eviction; several writes can share a millisecond. */
  seq: number;
  /** The keys of the flow items the reader has decided on. */
  decided: string[];
}

interface FlowStore {
  version: number;
  seq: number;
  entries: Record<string, FlowEntry>;
}

/**
 * Kept among the decided keys once the reader has opened the screen of threads already on the
 * pull request. It hashes each thread's id and number of comments, in any order, so another
 * thread or a new reply there makes the screen unread again.
 */
export function onPrReadKey(findings: Finding[]): string {
  const identities = findings.map(finding => `${finding.thread.id}:${finding.thread.comments.length}`).sort();
  return `on-pr:${hashString(identities.join('\n'))}`;
}

/** A short deterministic FNV-1a hash of `text`, in base 36. */
function hashString(text: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

/**
 * Kept among the decided keys once the reader has seen the "What changed" screen of a review
 * updated for `headSha`. It names the head, so a key carried over from an older session's screen
 * does not count for this one.
 */
export function changesSeenKey(headSha: string): string {
  return `changes:${headSha.slice(0, 7)}`;
}

/**
 * The decisions kept for the session. On a first visit, with nothing kept for it yet, they are the
 * ones kept for the newest of `earlierSessionIds` that has any, so decisions made at an older head
 * of the pull request carry to the newer one however the reader got there. They are then kept for
 * this session too.
 */
export function loadDecidedOrEarlier(sessionId: string, earlierSessionIds: readonly string[]): Set<string> {
  const { entries } = readStore();
  if (entries[sessionId]) {
    return loadDecided(sessionId);
  }
  const earlier = earlierSessionIds.find(id => entries[id]);
  if (earlier === undefined) {
    return new Set();
  }
  const decided = loadDecided(earlier);
  writeDecided(sessionId, decided, true);
  return decided;
}

/** Which items of a session's review flow the reader has decided on, kept in this browser only. */
export function loadDecided(sessionId: string): Set<string> {
  const decided = readStore().entries[sessionId]?.decided;
  return new Set(Array.isArray(decided) ? decided.filter(key => typeof key === 'string') : []);
}

export function saveDecided(sessionId: string, decided: Iterable<string>): void {
  writeDecided(sessionId, decided, false);
}

/**
 * An emptied entry is kept, so that a session whose last decision was taken back is not read as a first visit.
 * `always` writes an empty entry for a session that has none too, for decisions carried from an earlier session.
 */
function writeDecided(sessionId: string, decided: Iterable<string>, always: boolean): void {
  try {
    const store = readStore();
    const keys = [...decided];
    if (keys.length === 0 && !always && !store.entries[sessionId]) {
      return;
    }
    store.seq += 1;
    store.entries[sessionId] = { updatedAt: Date.now(), seq: store.seq, decided: keys };
    store.entries = evictOldest(store.entries);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  } catch {
    // Storage full, disabled, or unavailable: the progress lasts until the page reloads.
  }
}

function readStore(): FlowStore {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return emptyStore();
    }
    const parsed = JSON.parse(raw) as FlowStore;
    if (parsed?.version !== STORAGE_VERSION || typeof parsed.entries !== 'object' || parsed.entries === null) {
      return emptyStore();
    }
    return { ...parsed, seq: parsed.seq ?? 0 };
  } catch {
    return emptyStore();
  }
}

function emptyStore(): FlowStore {
  return { version: STORAGE_VERSION, seq: 0, entries: {} };
}

/** Drops the least recently written sessions so the store cannot grow without bound. */
export function evictOldest(entries: Record<string, FlowEntry>, max = MAX_ENTRIES): Record<string, FlowEntry> {
  const keys = Object.keys(entries);
  if (keys.length <= max) {
    return entries;
  }
  const next: Record<string, FlowEntry> = {};
  for (const key of keys.sort((a, b) => entries[b].seq - entries[a].seq).slice(0, max)) {
    next[key] = entries[key];
  }
  return next;
}
