import { useQuery } from '@tanstack/react-query'
import dayjs from 'dayjs'
import relativeTime from 'dayjs/plugin/relativeTime'
import { useState } from 'react'
import { toast } from 'sonner'
import type { NextPull } from '../../../shared/api/index.js'
import { openNewSession } from '../../lib/new-session.js'
import { nextPullOptions } from '../../queries/next-pull.js'
import { FlowButton, flowButtonClass } from './flow-button.js'

dayjs.extend(relativeTime)

/** Which pull request to review next, once the review of `postedAt` was posted. */
export function NextPullNote(props: { postedAt: string }) {
  const { data, isPending } = useQuery(nextPullOptions(props.postedAt))
  const next = data?.next ?? null

  // The height is that of a pull request, so the page below does not move when the answer arrives.
  return (
    <section
      aria-label="Next review"
      className="flex flex-col justify-center gap-2 min-h-46 sm:min-h-28 px-4 py-3 rounded-lg border border-border bg-bg-secondary text-sm"
    >
      {next && <NextPullRow next={next} agentReachable={data?.agentReachable ?? false} />}
      {data && !next && <p className="text-text">Nothing else is waiting for your review.</p>}
      {!isPending && (
        <a href="/" className="self-start text-accent hover:text-accent-hover">
          {data && data.more > 0 ? `${data.more} more on Sessions →` : 'Sessions →'}
        </a>
      )}
    </section>
  )
}

function NextPullRow(props: { next: NextPull; agentReachable: boolean }) {
  const { next, agentReachable } = props
  const { owner, repo, number, title, author, updatedAt, session } = next

  return (
    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
      <div className="flex flex-col gap-0.5 min-w-0">
        <p className="font-semibold text-text line-clamp-2 break-words" title={title}>
          Next: {title}
        </p>
        <p className="text-xs text-text-secondary break-words">
          {owner}/{repo}#{number} · {author} · updated {dayjs(updatedAt).fromNow()}
        </p>
      </div>
      {session ? (
        <a
          href={`/s/${encodeURIComponent(session.id)}/`}
          className={`${flowButtonClass('secondary')} self-start sm:self-auto shrink-0`}
        >
          {session.started ? 'Continue' : 'Open'}
        </a>
      ) : (
        <NewSessionButton next={next} agentReachable={agentReachable} />
      )}
    </div>
  )
}

/** The button the Sessions page has for a pull request without a session. */
function NewSessionButton(props: { next: NextPull; agentReachable: boolean }) {
  const { next, agentReachable } = props
  const [creating, setCreating] = useState(false)
  const label = agentReachable ? 'Review' : 'Create session'

  async function create() {
    setCreating(true)
    try {
      await openNewSession(next, agentReachable)
    } catch {
      setCreating(false)
      toast.error('Could not create the session', { description: 'Try again from Sessions.' })
    }
  }

  return (
    <FlowButton
      className="self-start sm:self-auto shrink-0"
      onClick={() => void create()}
      disabled={creating}
      title={
        agentReachable
          ? 'Creates a review session and asks your agent to review it'
          : 'Creates a review session, which stays empty until you ask an agent to review it'
      }
    >
      {creating ? 'Creating…' : label}
    </FlowButton>
  )
}
