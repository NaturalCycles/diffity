import type { CommentThread } from '../../shared/api/index.js'
import { isGeneral, isReviewComment } from './review-submission.js'

/** What an agent wrote about the change as a whole, on no line of it. */
export interface AgentSummary {
  threadId: string
  body: string
}

/** The agent's general comments still open, in the order written. */
export function agentSummaries(threads: CommentThread[]): AgentSummary[] {
  return threads.filter(isGeneral).flatMap(thread => {
    const comment = thread.comments.find(isReviewComment)
    return comment?.author.type === 'agent' ? [{ threadId: thread.id, body: comment.body }] : []
  })
}
