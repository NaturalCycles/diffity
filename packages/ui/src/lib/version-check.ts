import { readPageState, safeToLeave } from './sign-in';

declare global {
  interface Window {
    /** The server version this page was served by; the hosted server writes it with the base. */
    __DIFFITY_VERSION__?: string;
  }
}

const RELOADED_KEY = 'diffity.reloaded-for-version';

let pageVersion = readVersion(typeof window === 'undefined' ? undefined : window.__DIFFITY_VERSION__);
let newVersion: string | null = null;
const listeners = new Set<() => void>();

/**
 * Called with the `X-Version` of every API answer. A version other than the page's own means the server was
 * deployed again since the page loaded.
 */
export function noteServedVersion(value: string | null): void {
  const served = readVersion(value);
  if (!served || !pageVersion || served === pageVersion || served === newVersion) {
    return;
  }
  newVersion = served;
  for (const listener of listeners) {
    listener();
  }
}

export function newVersionAvailable(): string | null {
  return newVersion;
}

export function subscribeNewVersion(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** No comment form, editor or dialog is open, and nothing typed or being saved would be lost by a reload. */
export function pageIdle(doc: Document = document): boolean {
  const open = doc.querySelector('textarea, [contenteditable="true"], dialog[open], [role="dialog"]') !== null;
  return !open && safeToLeave(readPageState(doc));
}

/**
 * Reloads in place for the new version when the page is idle, at most once per version: the version is
 * recorded in sessionStorage first, and without sessionStorage the page never reloads on its own, so a
 * server that keeps answering another version cannot make it loop.
 */
export function reloadForNewVersion(
  reload: () => void,
  idle: boolean = pageIdle(),
  storage: Pick<Storage, 'getItem' | 'setItem'> | null = sessionStorageOrNull(),
): boolean {
  if (!newVersion || !idle || !storage) {
    return false;
  }
  try {
    if (storage.getItem(RELOADED_KEY) === newVersion) {
      return false;
    }
    storage.setItem(RELOADED_KEY, newVersion);
  } catch {
    return false;
  }
  reload();
  return true;
}

export function resetVersionCheckForTests(version: string | null): void {
  pageVersion = version;
  newVersion = null;
  listeners.clear();
}

function readVersion(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

function sessionStorageOrNull(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}
