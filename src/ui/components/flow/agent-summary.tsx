import type { AgentSummary } from '../../lib/agent-summary.js'
import { ClampedMarkdown } from './clamped-markdown.js'

/** What the agent wrote about the change as a whole, such as "No issues found"; nothing without any. */
export function AgentSummaries(props: { summaries: AgentSummary[] }) {
  if (props.summaries.length === 0) {
    return null
  }
  return (
    <section className="flex flex-col gap-2 max-w-[80ch]" aria-label="The agent’s summary">
      <h3 className="text-sm font-semibold text-text">The agent’s summary</h3>
      {props.summaries.map(({ threadId, body }) => (
        <ClampedMarkdown
          key={threadId}
          content={body}
          lines={6}
          moreLabel="Show the whole summary"
          className="text-sm text-text break-words"
        />
      ))}
    </section>
  )
}
