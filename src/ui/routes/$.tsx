import { Link } from 'react-router'

/**
 * Has a loader so that, on a page opened at an unknown address, hydration shows the root's fallback
 * as the served page does, and this view replaces it after.
 */
export function clientLoader() {
  return null
}

export default function NotFound() {
  return (
    <div className="flex items-center justify-center h-screen bg-bg text-text">
      <div className="max-w-lg text-center px-6">
        <h1 className="text-lg font-semibold mb-2">Page not found</h1>
        <p className="text-sm text-text-secondary mb-6">
          This session has no page at this address.
        </p>
        <Link
          to="/diff"
          className="px-4 py-2 text-sm rounded-md bg-button text-white hover:bg-button-hover transition-colors"
        >
          Open the review
        </Link>
      </div>
    </div>
  )
}
