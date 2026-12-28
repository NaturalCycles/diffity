import { goToAnswer } from '../../lib/answer-alerts.js'

/** At the top of an item with an answer the reader has not seen: the answer is under the code. */
export function AnswerLink(props: { commentId: string }) {
  return (
    <button
      type="button"
      className="text-xs font-semibold text-accent hover:text-accent-hover cursor-pointer"
      onClick={() => goToAnswer(props.commentId)}
    >
      The agent answered your question <span aria-hidden="true">↓</span>
    </button>
  )
}
