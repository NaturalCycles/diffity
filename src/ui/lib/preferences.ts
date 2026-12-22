import { isFlowSectionOrder, readPreferences, THEMES } from '../../shared/api/index.js';
import type { Theme, UserPreferences } from '../../shared/api/index.js';
import { apiPath } from './base.js';

export type PreferenceName = keyof UserPreferences;
type PreferenceValues = Required<UserPreferences>;
export type PreferenceValue<K extends PreferenceName> = PreferenceValues[K];

interface PreferenceCache<T> {
  storageKey: string;
  /** Null for a value this browser did not store in this format. */
  parse: (raw: string) => T | null;
  format: (value: T) => string;
}

/**
 * Where this browser keeps a copy of each preference, so the page shows it before the server
 * answers and without a server. The keys and formats are the ones the preferences had before the
 * server kept them, so a reader's earlier choice is picked up and sent to the server.
 */
const CACHES: { [K in keyof PreferenceValues]: PreferenceCache<PreferenceValues[K]> } = {
  theme: {
    storageKey: 'diffity-theme',
    parse: raw => ((THEMES as readonly string[]).includes(raw) ? raw as Theme : null),
    format: value => value,
  },
  wrapLines: { storageKey: 'diffity-wrap-lines', parse: parseFlag, format: String },
  hideWhitespace: { storageKey: 'diffity-hide-whitespace', parse: parseFlag, format: String },
  flowSectionOrder: {
    storageKey: 'diffity-flow-section-order',
    parse: raw => {
      const value = parseJson(raw);
      return isFlowSectionOrder(value) ? value : null;
    },
    format: value => JSON.stringify(value),
  },
  linkInReview: { storageKey: 'diffity-link-in-review', parse: parseFlag, format: String },
};

export const PREFERENCE_NAMES = Object.keys(CACHES) as PreferenceName[];

export function readCachedPreferences(): UserPreferences {
  const cached: UserPreferences = {};
  for (const name of PREFERENCE_NAMES) {
    const value = readCachedPreference(name);
    if (value !== null) {
      Object.assign(cached, { [name]: value });
    }
  }
  return cached;
}

export function readCachedPreference<K extends PreferenceName>(name: K): PreferenceValue<K> | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const cache: PreferenceCache<PreferenceValues[K]> = CACHES[name];
  try {
    const raw = localStorage.getItem(cache.storageKey);
    return raw === null ? null : cache.parse(raw);
  } catch {
    return null;
  }
}

export function writeCachedPreference<K extends PreferenceName>(name: K, value: PreferenceValue<K>): void {
  const cache: PreferenceCache<PreferenceValues[K]> = CACHES[name];
  try {
    localStorage.setItem(cache.storageKey, cache.format(value));
  } catch {
    // Storage can be unavailable, such as in a private window; the value then lasts for the page.
  }
}

/**
 * Whether the cached value has been in step with a server: written from the server's answer, or
 * saved to it. A cached value that never was is the reader's own choice from before the server kept
 * preferences; one that was, while the server now has none, belongs to an earlier state or to
 * another user of this browser.
 */
export function isCachedPreferenceSynced(name: PreferenceName): boolean {
  try {
    return localStorage.getItem(syncedKey(name)) !== null;
  } catch {
    return false;
  }
}

export function markCachedPreferenceSynced(name: PreferenceName): void {
  try {
    localStorage.setItem(syncedKey(name), '1');
  } catch {
    // Without storage there is no cached value to mark.
  }
}

/** Removes the cached value and its mark. */
export function clearCachedPreference(name: PreferenceName): void {
  try {
    localStorage.removeItem(CACHES[name].storageKey);
    localStorage.removeItem(syncedKey(name));
  } catch {
    // Without storage there is nothing to remove.
  }
}

/**
 * Plain fetches rather than `apiRequest`: without a signed-in user or a server the preferences stay
 * in this browser, and a failure here must neither show anything nor mark the reader signed out.
 */
export async function fetchPreferences(): Promise<UserPreferences> {
  const res = await fetch(apiPath('/api/preferences'), { redirect: 'manual' });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return readPreferences(await res.json());
}

/**
 * Answers the preferences the server holds afterwards. With `onlyMissing` the server keeps the
 * values it has and takes only the others, so a value saved meanwhile elsewhere is not replaced.
 */
export async function savePreferences(update: UserPreferences, options: { onlyMissing?: boolean } = {}): Promise<UserPreferences> {
  const res = await fetch(apiPath(options.onlyMissing ? '/api/preferences?missing=1' : '/api/preferences'), {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(update),
    redirect: 'manual',
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  return readPreferences(await res.json());
}

function syncedKey(name: PreferenceName): string {
  return `${CACHES[name].storageKey}-synced`;
}

function parseFlag(raw: string): boolean | null {
  if (raw === 'true') {
    return true;
  }
  if (raw === 'false') {
    return false;
  }
  return null;
}

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
