import { useState } from 'react'
import { toast } from 'sonner'
import { copySession } from '../../lib/api.js'
import { navigation } from '../../lib/session-head.js'
import { Spinner } from '../icons/spinner.js'

/** How long the "already have a session" note shows before the page leaves for that session. */
export const ALREADY_COPIED_DELAY_MS = 1500

interface SharedBannerProps {
  /** The display name of the user the session belongs to. */
  sharedBy: string
}

/**
 * For a guest: the session is another user's and read-only here. Copying gives the guest their own
 * session of the same change, with this review in it, and the page then opens that session.
 */
export function SharedBanner(props: SharedBannerProps) {
  const { sharedBy } = props
  const [copying, setCopying] = useState(false)

  async function copy() {
    if (copying) {
      return
    }
    setCopying(true)
    try {
      const result = await copySession()
      // A new path means a new base for the page, so the browser loads it in full.
      if (result.copied) {
        navigation.assign(result.url)
        return
      }
      toast.info('You already have a session of this change; opening it.')
      setTimeout(() => navigation.assign(result.url), ALREADY_COPIED_DELAY_MS)
    } catch (err) {
      setCopying(false)
      toast.error('Could not copy the session', {
        description: err instanceof Error ? err.message : 'Unknown error',
      })
    }
  }

  return (
    <div
      role="status"
      data-testid="shared-banner"
      className="flex flex-wrap items-center gap-x-3 gap-y-1.5 px-4 py-2 border-b border-accent/40 bg-accent/10 text-xs text-text"
    >
      <span className="font-medium">Shared by {sharedBy} · read-only</span>
      <span className="text-text-secondary">
        Copy it to decide on the findings, ask your own agent and post a review.
      </span>
      <button
        type="button"
        onClick={() => void copy()}
        disabled={copying}
        className="ml-auto inline-flex items-center gap-1.5 px-3 py-1 rounded-md bg-button text-white font-medium hover:bg-button-hover cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed"
      >
        {copying && <Spinner className="w-3 h-3" />}
        Copy session
      </button>
    </div>
  )
}
