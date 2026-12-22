import { appBase } from '../../lib/base.js'

/** That diffity could not call the user's routine, where to fix it, and, given `onRetry`, a way to call it again. */
export function RoutineCallFailed(props: { onRetry?: () => void }) {
  // Only the hosted server serves a review under a base path, and only it has the Settings page.
  const hosted = appBase() !== ''
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-2 text-xs text-deleted"
      data-testid="routine-call-failed"
    >
      <span>
        Diffity could not call your routine. Check the routine URL and API key on{' '}
        {hosted ? (
          <a href="/settings#call-agent" className="underline">
            Settings
          </a>
        ) : (
          'Settings'
        )}
        .
      </span>
      {props.onRetry && (
        <button
          type="button"
          onClick={props.onRetry}
          className="px-2 py-0.5 rounded border border-deleted/40 hover:bg-deleted/10 cursor-pointer"
        >
          Call the routine again
        </button>
      )}
    </div>
  )
}
