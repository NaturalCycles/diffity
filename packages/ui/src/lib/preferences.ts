import { isFlowSectionOrder, readPreferences, THEMES, type Theme, type UserPreferences } from '@diffity/api';
import { apiPath } from './base';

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
};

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

export async function savePreferences(update: UserPreferences): Promise<void> {
  const res = await fetch(apiPath('/api/preferences'), {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(update),
    redirect: 'manual',
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
}

function parseFlag(raw: string): boolean | null {
  return raw === 'true' ? true : raw === 'false' ? false : null;
}

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
