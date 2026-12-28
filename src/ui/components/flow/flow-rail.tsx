import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { DragEvent, KeyboardEvent } from 'react'
import type { FlowScreen } from '../../hooks/use-flow.js'
import { cn } from '../../lib/cn.js'
import type { Finding } from '../../lib/findings.js'
import { answerTo } from '../../lib/flow-items.js'
import type { FlowItem, FlowItemKind, KnownAnswer } from '../../lib/flow-items.js'
import { moveSection } from '../../lib/flow-section-order.js'
import { GripVerticalIcon } from '../icons/grip-vertical-icon.js'
import { menuItemClass } from '../layout/options-menu.js'
import { ChangeBadge } from './change-badge.js'
import { SeverityChip } from './severity-chip.js'

interface FlowRailProps {
  items: FlowItem[]
  /** Findings marked not a problem: listed struck through under the findings, each opened again on a click. */
  dismissed: Finding[]
  onReopen: (finding: Finding) => void
  screen: FlowScreen
  currentKey: string | null
  decided: ReadonlySet<string>
  /** The items, by key, with an answer of the agent that the reader has not seen. */
  answered: ReadonlySet<string>
  /** The threads already on the pull request: how many, and whether their screen has been opened. */
  onPr: { count: number; read: boolean }
  /** The review was updated for a newer head, so its "What changed" screen leads the flow. */
  changes: boolean
  onSelect: (screen: FlowScreen) => void
  /** The reader's order of the three sections, including any this review has no items in. */
  sectionOrder: readonly FlowItemKind[]
  onReorder: (order: FlowItemKind[]) => void
}

const SECTION_TITLES: Record<FlowItemKind, string> = {
  finding: 'Findings',
  decision: 'Decisions',
  interface: 'Interface changes',
}

const ANSWER_LABELS: Record<KnownAnswer, string> = {
  agreed: 'agreed',
  questioned: 'you asked the author',
  kept: 'kept',
  decided: 'decided',
}

const entryClass =
  'flex items-start gap-2.5 w-full text-left px-2.5 py-2 rounded-lg text-sm text-text-secondary hover:bg-hover hover:text-text cursor-pointer'
const currentClass = 'bg-accent/10 text-text'
const moveItemClass = cn(
  menuItemClass,
  'disabled:opacity-50 disabled:cursor-default disabled:hover:bg-transparent disabled:hover:text-text-secondary',
)
const headingClass =
  'px-2.5 pt-4 pb-2 text-xs font-semibold uppercase tracking-wider text-text-secondary'

/** A click that ends a drag in some browsers comes this soon after it, and must not open the menu. */
const CLICK_AFTER_DRAG_MS = 300

const ARROW_STEPS: Partial<Record<string, -1 | 1>> = { ArrowUp: -1, ArrowDown: 1 }

/**
 * The flow's parts and items. On a narrow screen it sits above the item rather than beside it, folded into one
 * "Contents" button until the reader opens it.
 */
export function FlowRail(props: FlowRailProps) {
  const {
    items,
    dismissed,
    onReopen,
    screen,
    currentKey,
    decided,
    answered,
    onPr,
    changes,
    onSelect: select,
    sectionOrder,
    onReorder,
  } = props
  const [open, setOpen] = useState(false)
  const shown = sectionOrder.filter(
    kind => items.some(item => item.kind === kind) || (kind === 'finding' && dismissed.length > 0),
  )
  const reorderable = shown.length > 1
  const [dragging, setDragging] = useState<FlowItemKind | null>(null)
  const [dropOn, setDropOn] = useState<FlowItemKind | null>(null)
  const [announcement, setAnnouncement] = useState('')
  const handles = useRef(new Map<FlowItemKind, HTMLButtonElement>())
  const refocus = useRef<FlowItemKind | null>(null)
  const [menuFor, setMenuFor] = useState<FlowItemKind | null>(null)
  const dragEndedAt = useRef(-Infinity)

  // Moving a section moves its handle in the document, which takes the focus off it.
  useLayoutEffect(() => {
    const kind = refocus.current
    refocus.current = null
    if (kind) {
      handles.current.get(kind)?.focus()
    }
  }, [sectionOrder])

  function move(kind: FlowItemKind, to: number): boolean {
    const from = shown.indexOf(kind)
    if (from === -1 || to === from || to < 0 || to >= shown.length) {
      return false
    }
    onReorder(moveSection(sectionOrder, shown, kind, to))
    setAnnouncement(`${SECTION_TITLES[kind]} moved to position ${to + 1} of ${shown.length}`)
    return true
  }

  function moveByOne(kind: FlowItemKind, step: -1 | 1) {
    if (move(kind, shown.indexOf(kind) + step)) {
      refocus.current = kind
    }
  }

  function closeMenu(kind: FlowItemKind) {
    setMenuFor(null)
    handles.current.get(kind)?.focus()
  }

  function onHandleClick(kind: FlowItemKind) {
    if (performance.now() - dragEndedAt.current < CLICK_AFTER_DRAG_MS) {
      return
    }
    setMenuFor(open => (open === kind ? null : kind))
  }

  function onHandleKeyDown(event: KeyboardEvent<HTMLButtonElement>, kind: FlowItemKind) {
    const step = ARROW_STEPS[event.key] ?? 0
    if (step === 0) {
      return
    }
    event.preventDefault()
    moveByOne(kind, step)
  }

  function endDrag() {
    dragEndedAt.current = performance.now()
    setDragging(null)
    setDropOn(null)
  }

  function onDragStart(event: DragEvent<HTMLDivElement>, kind: FlowItemKind) {
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', SECTION_TITLES[kind])
    setMenuFor(null)
    setDragging(kind)
  }

  function onDragOver(event: DragEvent<HTMLDivElement>, kind: FlowItemKind) {
    if (dragging === null) {
      return
    }
    event.preventDefault()
    setDropOn(kind)
  }

  function onDragLeave(event: DragEvent<HTMLDivElement>, kind: FlowItemKind) {
    if (dropOn === kind && !event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setDropOn(null)
    }
  }

  function onDrop(event: DragEvent<HTMLDivElement>, kind: FlowItemKind) {
    if (dragging === null) {
      return
    }
    event.preventDefault()
    move(dragging, shown.indexOf(kind))
    endDrag()
  }

  function onSelect(next: FlowScreen) {
    setOpen(false)
    select(next)
  }

  const entries = items.length + dismissed.length
  // Dismissed findings follow the agent's findings to decide, before the reader's own comments.
  const dismissedEntries = dismissed.map(finding => (
    <button
      key={finding.thread.id}
      type="button"
      className={entryClass}
      title="Marked not a problem. Click to open it again."
      onClick={() => {
        setOpen(false)
        onReopen(finding)
      }}
    >
      <SeverityChip severity={finding.severity} rank={finding.rank} />
      <span className="min-w-0 break-words">
        <span className="line-clamp-2 line-through">{finding.title}</span>
        <span className="block text-xs text-text-secondary">dismissed · reopen</span>
      </span>
    </button>
  ))
  return (
    <div className="flex flex-col w-full lg:w-64 shrink-0">
      <button
        type="button"
        className="lg:hidden flex items-center justify-between w-full px-3 py-2 rounded-lg border border-border bg-bg-secondary text-sm font-medium text-text cursor-pointer"
        aria-expanded={open}
        aria-controls="flow-rail"
        onClick={() => setOpen(value => !value)}
      >
        Contents ({entries})<span aria-hidden="true">{open ? '▴' : '▾'}</span>
      </button>
      <nav
        id="flow-rail"
        aria-label="Review steps"
        className={cn('flex-col gap-0.5 w-full max-lg:mt-2 lg:flex', open ? 'flex' : 'hidden')}
      >
        {changes && (
          <button
            type="button"
            className={cn(entryClass, screen.kind === 'changes' && currentClass)}
            aria-current={screen.kind === 'changes' ? 'step' : undefined}
            onClick={() => onSelect({ kind: 'changes' })}
          >
            What changed
          </button>
        )}
        <button
          type="button"
          className={cn(entryClass, screen.kind === 'brief' && currentClass)}
          aria-current={screen.kind === 'brief' ? 'step' : undefined}
          onClick={() => onSelect({ kind: 'brief' })}
        >
          Brief
        </button>
        {shown.map(kind => {
          const inSection = items.filter(item => item.kind === kind)
          const title =
            kind === 'finding' &&
            inSection.length > 0 &&
            dismissed.length === 0 &&
            inSection.every(item => item.own)
              ? 'Your comments'
              : SECTION_TITLES[kind]
          // A dropped section takes the place of the one it is dropped on, so the line is on the side it arrives from.
          let line: 'top' | 'bottom' | null = null
          if (dragging !== null && dragging !== kind && dropOn === kind) {
            line = shown.indexOf(dragging) > shown.indexOf(kind) ? 'top' : 'bottom'
          }
          return (
            <div
              key={kind}
              className={cn('relative flex flex-col gap-0.5', dragging === kind && 'opacity-50')}
              data-testid={`flow-section-${kind}`}
              onDragOver={reorderable ? event => onDragOver(event, kind) : undefined}
              onDragLeave={reorderable ? event => onDragLeave(event, kind) : undefined}
              onDrop={reorderable ? event => onDrop(event, kind) : undefined}
            >
              {line && (
                <div
                  aria-hidden="true"
                  data-testid="flow-section-drop-line"
                  className={cn(
                    'absolute inset-x-0 h-0.5 rounded-full bg-accent',
                    line === 'top' ? '-top-px' : '-bottom-px',
                  )}
                />
              )}
              {reorderable ? (
                <div
                  className={cn(headingClass, 'group flex items-center')}
                  draggable
                  onDragStart={event => onDragStart(event, kind)}
                  onDragEnd={endDrag}
                >
                  {title}
                  <button
                    type="button"
                    ref={element => {
                      if (element) {
                        handles.current.set(kind, element)
                      } else {
                        handles.current.delete(kind)
                      }
                    }}
                    aria-label={`Reorder ${title}`}
                    aria-haspopup="menu"
                    aria-expanded={menuFor === kind}
                    title="Move this section: open a menu to move it up or down, drag it, or use the arrow keys"
                    className={cn(
                      'ml-auto -mr-1 -my-1 flex items-center justify-center w-6 h-6 rounded text-text-secondary hover:text-text hover:bg-hover cursor-grab active:cursor-grabbing',
                      'opacity-0 group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100',
                      (dragging === kind || menuFor === kind) && 'opacity-100',
                    )}
                    onClick={() => onHandleClick(kind)}
                    onKeyDown={event => onHandleKeyDown(event, kind)}
                  >
                    <GripVerticalIcon aria-hidden="true" className="w-3.5 h-3.5" />
                  </button>
                </div>
              ) : (
                <div className={headingClass}>{title}</div>
              )}
              {menuFor === kind && (
                <SectionMenu
                  title={title}
                  canMoveUp={shown.indexOf(kind) > 0}
                  canMoveDown={shown.indexOf(kind) < shown.length - 1}
                  handle={handles.current.get(kind) ?? null}
                  onMove={step => {
                    setMenuFor(null)
                    moveByOne(kind, step)
                  }}
                  onClose={restoreFocus => (restoreFocus ? closeMenu(kind) : setMenuFor(null))}
                />
              )}
              {inSection.map((item, index) => {
                const current = item.key === currentKey
                const answer = answerTo(item, decided)
                const ownStart = item.own && !inSection[index - 1]?.own
                return (
                  <Fragment key={item.key}>
                    {ownStart && dismissedEntries}
                    {ownStart && (index > 0 || dismissed.length > 0) && (
                      <div className={headingClass}>Your comments</div>
                    )}
                    <button
                      type="button"
                      className={cn(entryClass, current && currentClass)}
                      aria-current={current ? 'step' : undefined}
                      onClick={() => onSelect({ kind: 'item', key: item.key })}
                    >
                      {item.finding ? (
                        <SeverityChip severity={item.finding.severity} rank={item.finding.rank} />
                      ) : (
                        <span
                          aria-hidden="true"
                          className={cn(
                            'inline-flex items-center justify-center min-w-5 h-5 px-1 rounded-full text-[11px] font-semibold shrink-0',
                            answer
                              ? 'bg-added/15 text-added'
                              : 'bg-bg-tertiary text-text-secondary',
                          )}
                        >
                          {index + 1}
                        </span>
                      )}
                      <span className="min-w-0 break-words">
                        <span className="line-clamp-2">{item.title}</span>
                        {(answer || item.change || answered.has(item.key)) && (
                          <span className="flex flex-wrap items-center gap-1.5 mt-0.5">
                            {item.change && <ChangeBadge change={item.change} />}
                            {answered.has(item.key) && (
                              <span
                                className="text-xs font-semibold text-accent"
                                title="The agent answered your question"
                              >
                                answered
                              </span>
                            )}
                            {answer && (
                              <span className="text-xs text-added">
                                {ANSWER_LABELS[item.own ? 'decided' : answer]}
                              </span>
                            )}
                          </span>
                        )}
                      </span>
                    </button>
                  </Fragment>
                )
              })}
              {kind === 'finding' && !inSection.some(item => item.own) && dismissedEntries}
            </div>
          )
        })}
        {onPr.count > 0 && (
          <button
            type="button"
            className={cn(entryClass, 'mt-3', screen.kind === 'onPr' && currentClass)}
            aria-current={screen.kind === 'onPr' ? 'step' : undefined}
            onClick={() => onSelect({ kind: 'onPr' })}
          >
            <span className="min-w-0 break-words">
              Already on the PR · {onPr.count}
              {onPr.read && <span className="block text-xs text-added">read</span>}
            </span>
          </button>
        )}
        <div className={headingClass}>Then</div>
        <button
          type="button"
          className={cn(entryClass, screen.kind === 'post' && currentClass)}
          aria-current={screen.kind === 'post' ? 'step' : undefined}
          onClick={() => onSelect({ kind: 'post' })}
        >
          Post
        </button>
        <div aria-live="polite" className="sr-only">
          {announcement}
        </div>
      </nav>
    </div>
  )
}

interface SectionMenuProps {
  title: string
  canMoveUp: boolean
  canMoveDown: boolean
  /** The grip button that opened the menu: a click on it toggles the menu rather than counting as outside. */
  handle: HTMLButtonElement | null
  onMove: (step: -1 | 1) => void
  /** `restoreFocus` is false for a click elsewhere, which leaves the focus where that click put it. */
  onClose: (restoreFocus: boolean) => void
}

/** Moving a section by clicks alone, for readers who cannot drag or use the arrow keys. */
function SectionMenu(props: SectionMenuProps) {
  const { title, canMoveUp, canMoveDown, handle, onMove, onClose } = props
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    menuRef.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
  }, [])

  useEffect(() => {
    function onMouseDown(event: MouseEvent) {
      const target = event.target as Node
      if (!menuRef.current?.contains(target) && !handle?.contains(target)) {
        onClose(false)
      }
    }

    function onKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose(true)
      }
    }

    document.addEventListener('mousedown', onMouseDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onMouseDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [handle, onClose])

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label={`Move ${title}`}
      onKeyDown={focusNextItem}
      onBlur={event => {
        const next = event.relatedTarget
        if (
          next instanceof Node &&
          !event.currentTarget.contains(next) &&
          !handle?.contains(next)
        ) {
          onClose(false)
        }
      }}
      className="absolute right-0 top-10 w-36 py-1 bg-bg-secondary rounded-md shadow-lg ring-1 ring-border z-50"
    >
      <button
        type="button"
        role="menuitem"
        className={moveItemClass}
        disabled={!canMoveUp}
        onClick={() => onMove(-1)}
      >
        Move up
      </button>
      <button
        type="button"
        role="menuitem"
        className={moveItemClass}
        disabled={!canMoveDown}
        onClick={() => onMove(1)}
      >
        Move down
      </button>
    </div>
  )
}

/** ArrowUp and ArrowDown move the focus between the menu's enabled items, wrapping at the ends. */
function focusNextItem(event: KeyboardEvent<HTMLDivElement>): void {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') {
    return
  }
  event.preventDefault()
  event.stopPropagation()
  const items = [
    ...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'),
  ]
  if (items.length === 0) {
    return
  }
  // oxlint-disable-next-line unicorn/prefer-array-index-of -- `activeElement` is an Element or null, not a button
  const at = items.findIndex(item => item === document.activeElement)
  const step = event.key === 'ArrowDown' ? 1 : -1
  items[(at + step + items.length) % items.length]?.focus()
}
