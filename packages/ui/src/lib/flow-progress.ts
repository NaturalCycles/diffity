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
 * Brings the decisions made on a session to the newer session its findings moved to, so the reader
 * does not decide them again. The newer session's own decisions are kept.
 */
export function carryDecided(fromSessionId: string, toSessionId: string): void {
  const carried = loadDecided(fromSessionId);
  if (carried.size === 0 || fromSessionId === toSessionId) {
    return;
  }
  saveDecided(toSessionId, new Set([...loadDecided(toSessionId), ...carried]));
}

/** Which items of a session's review flow the reader has decided on, kept in this browser only. */
export function loadDecided(sessionId: string): Set<string> {
  const decided = readStore().entries[sessionId]?.decided;
  return new Set(Array.isArray(decided) ? decided.filter(key => typeof key === 'string') : []);
}

export function saveDecided(sessionId: string, decided: Iterable<string>): void {
  try {
    const store = readStore();
    const keys = [...decided];
    if (keys.length === 0) {
      delete store.entries[sessionId];
    } else {
      store.seq += 1;
      store.entries[sessionId] = { updatedAt: Date.now(), seq: store.seq, decided: keys };
    }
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
