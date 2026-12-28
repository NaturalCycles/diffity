import type { ReactNode } from 'react'
import { useEffect, useRef } from 'react'
import { cn } from '../../lib/cn.js'
import type { KnownAnswer } from '../../lib/flow-items.js'
import { CheckIcon } from '../icons/check-icon.js'
import { MarkdownContent } from '../layout/markdown-content.js'
import { FlowButton } from './flow-button.js'

interface ItemActionsProps {
  onLater: () => void
  /** The buttons that decide on the item or ask about it. */
  children: ReactNode
}

/**
 * For the element that scrolls the item: what gets the focus stops above the buttons, also where they take two rows.
 * The buttons take the same length off again, so that focusing one of them does not scroll.
 */
export const ABOVE_ITEM_ACTIONS = 'scroll-pb-34'
const NOT_ABOVE_ITEM_ACTIONS = '*:-scroll-mb-34'

/** What to do with an item. Sticks to the bottom of the view, so a long item does not hide the buttons. */
export function ItemActions(props: ItemActionsProps) {
  const { onLater, children } = props
  return (
    <div className="sticky bottom-0 z-10 py-3 bg-bg" data-testid="item-actions" data-sticky-buttons>
      <div className={cn('flex flex-wrap items-center gap-2.5 max-w-4xl', NOT_ABOVE_ITEM_ACTIONS)}>
        {children}
        <span className="grow" />
        <FlowButton variant="quiet" shortcut="j" onClick={onLater}>
          Decide later
        </FlowButton>
      </div>
    </div>
  )
}

interface ItemDecisionProps {
  answer: KnownAnswer
  /** The text of the reader's question to the author, while its comment exists. */
  question?: string | null
  /** Why the reader may not take the decision back; absent where they may. */
  lockedTitle?: string
  onUndo: () => void
}

const ANSWER_SENTENCES: Record<KnownAnswer, string> = {
  agreed: 'You agreed to this.',
  questioned: 'You questioned the author about this.',
  kept: 'You kept this for the PR.',
  decided: 'You decided on this.',
}

/** What the reader decided on the item shown, with a way to take it back. */
export function ItemDecision(props: ItemDecisionProps) {
  const { answer, question, lockedTitle, onUndo } = props
  return (
    <section
      className="flex flex-col gap-2 max-w-4xl"
      aria-label="Your decision"
      data-testid="item-decision"
    >
      <div className="flex flex-wrap items-center gap-x-3 text-sm text-text">
        <span className="inline-flex items-center gap-2">
          <CheckIcon className="w-4 h-4 text-added" aria-hidden="true" />
          {ANSWER_SENTENCES[answer]}
        </span>
        <button
          type="button"
          className="py-1 font-semibold text-accent hover:text-accent-hover cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          disabled={lockedTitle !== undefined}
          title={lockedTitle}
          onClick={onUndo}
        >
          Undo
        </button>
      </div>
      {question && (
        <div className="pl-3 border-l-2 border-border text-sm text-text-secondary break-words">
          <MarkdownContent content={question} />
        </div>
      )}
    </section>
  )
}

/** Holds a form the buttons open, which would otherwise open below the view or behind the buttons. */
export function ItemForm(props: { children: ReactNode }) {
  const boxRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    boxRef.current?.scrollIntoView({ block: 'nearest' })
  }, [])

  return (
    <div ref={boxRef} className="max-w-4xl">
      {props.children}
    </div>
  )
}
