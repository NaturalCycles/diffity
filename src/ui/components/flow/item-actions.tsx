import type { ReactNode } from 'react'
import { useEffect, useRef } from 'react'
import { cn } from '../../lib/cn.js'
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
    <div className="sticky bottom-0 z-10 py-3 bg-bg" data-testid="item-actions">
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
