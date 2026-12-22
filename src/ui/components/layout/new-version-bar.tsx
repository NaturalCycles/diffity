import { useEffect, useSyncExternalStore } from 'react';
import { newVersionAvailable, reloadForNewVersion, subscribeNewVersion } from '../../lib/version-check.js';

/** How often a page that could not reload for a new version checks whether its form was closed. */
export const NEW_VERSION_RETRY_MS = 1000;

function reloadPage(): void {
  globalThis.location.reload();
}

/**
 * After a deploy: reloads the page in place when nothing is open or typed, and otherwise offers a reload,
 * which then happens on its own once the form is closed.
 */
export function NewVersionBar(props: { reload?: () => void }) {
  const { reload = reloadPage } = props;
  const version = useSyncExternalStore(subscribeNewVersion, newVersionAvailable, () => null);

  useEffect(() => {
    if (!version || reloadForNewVersion(reload)) {
      return;
    }
    const timer = setInterval(() => {
      if (reloadForNewVersion(reload)) {
        clearInterval(timer);
      }
    }, NEW_VERSION_RETRY_MS);
    return () => clearInterval(timer);
  }, [version, reload]);

  if (!version) {
    return null;
  }

  return (
    <div
      role="status"
      data-testid="new-version-bar"
      className="fixed bottom-4 left-4 z-50 flex items-center gap-3 px-3 py-2 rounded-lg border border-border bg-bg-secondary shadow-lg text-xs text-text"
    >
      <span>A new version of diffity is available</span>
      <button
        type="button"
        onClick={reload}
        className="px-2 py-0.5 rounded border border-accent/60 text-accent hover:bg-accent/15 cursor-pointer"
      >
        Reload
      </button>
    </div>
  );
}
