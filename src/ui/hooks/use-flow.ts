import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router'
import type { ReviewRun } from '../../shared/api/index.js'
import {
  answerChanges,
  firstItemKey,
  firstToDecideKey,
  nextItemKey,
  nextToDecideKey,
  previousItemKey,
} from '../lib/flow-items.js'
import type { FlowItem, FlowItemKind, ItemAnswer, KnownAnswer } from '../lib/flow-items.js'
import { isReviewMode, readStoredMode, resolveMode, writeStoredMode } from '../lib/review-mode.js'
import type { ReviewMode } from '../lib/review-mode.js'
import { isReviewOutstanding } from '../lib/review-status.js'
import type { DecisionChange } from '../lib/session-decisions.js'
import type { ReaderDecisions } from './use-decisions.js'

/** Where the diff should open when the flow hands the reader over to it. */
export interface DiffTarget {
  filePath: string
  line?: number
  threadId?: string
}

const REVEAL_ATTEMPTS = 60

/**
 * Which of the two modes the review page shows. The URL's `mode` holds it, so Back returns to the
 * mode the reader left; a URL without one is settled once, when the page is `ready`,
 * and is null until then. `reveal` puts the diff at a target and answers false while the
 * diff is not mounted yet, so `openInDiff` keeps asking for a while.
 */
export function useReviewMode(input: {
  sessionId: string | null
  ready: boolean
  reveal: (target: DiffTarget) => boolean
}) {
  const { sessionId, ready, reveal } = input
  const [searchParams, setSearchParams] = useSearchParams()
  const fromUrl = searchParams.get('mode')
  const [settled, setSettled] = useState<ReviewMode | null>(null)
  if (settled === null && ready) {
    setSettled(
      resolveMode(fromUrl, sessionId ? readStoredMode(sessionId) : null, sessionId !== null),
    )
  }
  const mode = isReviewMode(fromUrl) ? fromUrl : settled

  // Written in place, so Back does not return to the page before its mode was settled.
  useEffect(() => {
    if (settled !== null && !isReviewMode(fromUrl)) {
      setSearchParams(prev => withParam(prev, 'mode', settled), { replace: true })
    }
  }, [settled, fromUrl, setSearchParams])

  const setMode = useCallback(
    (next: ReviewMode, options: { brief?: boolean } = {}) => {
      if (sessionId) {
        writeStoredMode(sessionId, next)
      }
      if (next === mode && !options.brief) {
        return
      }
      setSearchParams(prev => {
        const updated = withParam(prev, 'mode', next)
        if (options.brief) {
          updated.delete(AT_PARAM)
        }
        return updated
      })
    },
    [sessionId, mode, setSearchParams],
  )

  const pending = useRef<DiffTarget | null>(null)
  const openInDiff = useCallback(
    (target: DiffTarget) => {
      pending.current = target
      setMode('diff')
    },
    [setMode],
  )

  // The diff mounts after the switch, and its virtual list needs a frame or more before it can scroll.
  useEffect(() => {
    if (mode !== 'diff' || !pending.current) {
      return
    }
    let attempts = 0
    let frame = requestAnimationFrame(function tryReveal() {
      const target = pending.current
      if (!target || reveal(target) || attempts++ > REVEAL_ATTEMPTS) {
        pending.current = null
        return
      }
      frame = requestAnimationFrame(tryReveal)
    })
    return () => cancelAnimationFrame(frame)
  }, [mode, reveal])

  return { mode, setMode, openInDiff }
}

const AT_PARAM = 'at'
const POST_SCREEN = 'post'
const ON_PR_SCREEN = 'on-pr'
const CHANGES_SCREEN = 'changes'

/** Whether a review page's address opens the flow on one step or finding. */
export function isFlowItemAddress(params: URLSearchParams): boolean {
  return params.get('mode') === 'flow' && screenAt(params.get(AT_PARAM)).kind === 'item'
}

function withParam(params: URLSearchParams, name: string, value: string): URLSearchParams {
  const updated = new URLSearchParams(params)
  updated.set(name, value)
  return updated
}

function withoutParam(params: URLSearchParams, name: string): URLSearchParams {
  const updated = new URLSearchParams(params)
  updated.delete(name)
  return updated
}

function screenAt(at: string | null): FlowScreen {
  if (at === null) {
    return { kind: 'brief' }
  }
  if (at === POST_SCREEN) {
    return { kind: 'post' }
  }
  if (at === CHANGES_SCREEN) {
    return { kind: 'changes' }
  }
  return at === ON_PR_SCREEN ? { kind: 'onPr' } : { kind: 'item', key: at }
}

function atOf(screen: FlowScreen): string | null {
  switch (screen.kind) {
    case 'brief': {
      return null
    }
    case 'post': {
      return POST_SCREEN
    }
    case 'onPr': {
      return ON_PR_SCREEN
    }
    case 'changes': {
      return CHANGES_SCREEN
    }
    default: {
      return screen.key
    }
  }
}

/**
 * The review the flow waits for in place of its content, or null when the flow can show. A review
 * that finishes while the flow waits is taken in at once, so the reader goes straight on to its
 * brief.
 */
export function useReviewWaiting(input: {
  mode: ReviewMode | null
  review: ReviewRun | null | undefined
  arrival: { ready: boolean; reload: () => void }
}): ReviewRun | null {
  const {
    mode,
    review,
    arrival: { ready, reload },
  } = input
  const [searchParams, setSearchParams] = useSearchParams()
  const takeIn = mode === 'flow' && ready
  const atScreen = searchParams.has(AT_PARAM)
  useEffect(() => {
    if (takeIn) {
      reload()
    }
  }, [takeIn, reload])
  useEffect(() => {
    if (takeIn && atScreen) {
      setSearchParams(prev => withoutParam(prev, AT_PARAM), { replace: true })
    }
  }, [takeIn, atScreen, setSearchParams])
  return mode === 'flow' && review && (isReviewOutstanding(review.state) || takeIn) ? review : null
}

export type FlowScreen =
  | { kind: 'changes' }
  | { kind: 'brief' }
  | { kind: 'item'; key: string }
  | { kind: 'onPr' }
  | { kind: 'post' }

/** The threads already on the pull request, as the flow tracks them. */
export interface OnPrThreads {
  keys: string[]
  readKeys: string[]
}

const NO_ON_PR_THREADS: OnPrThreads = { keys: [], readKeys: [] }

/** The "What changed" screen of an updated review: null when the session has none, else the key kept once it was seen. */
export type ChangesScreen = { seenKey: string } | null

/**
 * The reader's place in the review flow, held in the URL's `at` (absent on the brief) so Back
 * steps through the screens, and what they have decided (see `useDecisions`). An item that leaves
 * the queue while it is shown, such as a finding resolved elsewhere, gives way to the next item
 * after it that is still to decide, or to posting when there is none; an `at` naming an item that
 * is not in the queue shows the brief, or the threads already on the pull request when it names one
 * of those.
 * `onPr.keys` are the item keys those threads would have, and `onPr.readKeys` are kept among the
 * decided keys once their screen is shown (see `onPrReadKeys`). From their screen, `next` goes to
 * posting and `previous` to the last item, or to the brief when the queue is empty. With `changes`,
 * the "What changed" screen comes before the brief, opens by itself on the brief until it has been
 * seen once, and `next` goes from it to the brief. Whether it opens is settled once, from the
 * decisions known when the brief would first show, so an answer from the server that comes later
 * never changes the screen. From the brief, `next` goes to the first item still to decide, or to
 * posting when there is none.
 */
export function useFlow(
  { decided, changeDecision, changeDecisions }: ReaderDecisions,
  items: FlowItem[],
  onPr: OnPrThreads = NO_ON_PR_THREADS,
  changes: ChangesScreen = null,
) {
  const { keys: onPrKeys, readKeys } = onPr
  const [searchParams, setSearchParams] = useSearchParams()
  const at = searchParams.get(AT_PARAM)
  const modeInUrl = isReviewMode(searchParams.get('mode'))
  const screen = useMemo(() => screenAt(at), [at])
  const seenKey = changes?.seenKey ?? null
  const changesUnseen = seenKey !== null && !decided.has(seenKey)
  /** The "What changed" screen for which it is settled whether it opens by itself. */
  const settledFor = useRef<string | null>(null)
  useEffect(() => {
    // While the URL has no mode, `useReviewMode` writes it from the same params in the same commit and would drop `at`.
    if (!modeInUrl || seenKey === null || at !== null || settledFor.current === seenKey) {
      return
    }
    settledFor.current = seenKey
    if (changesUnseen) {
      setSearchParams(prev => withParam(prev, AT_PARAM, CHANGES_SCREEN), { replace: true })
    }
  }, [modeInUrl, seenKey, changesUnseen, at, setSearchParams])
  /** The item last shown, with the keys of the items that came after it then. */
  const lastShown = useRef<{ key: string; after: string[] } | null>(null)

  const current = useMemo((): FlowItem | null => {
    if (screen.kind !== 'item') {
      return null
    }
    const found = items.find(item => item.key === screen.key)
    if (found) {
      return found
    }
    const left = lastShown.current
    if (left?.key !== screen.key) {
      return null
    }
    // The first item after the one that left that is still in the queue and still to decide, as `decide` picks it, so
    // a dismissal and the refetch that drops the finding lead to the same screen; when none is, nothing, so the reader
    // goes on to posting and not back to an item they have read.
    const byKey = new Map(items.map(item => [item.key, item]))
    for (const key of left.after) {
      const successor = byKey.get(key)
      if (successor && !decided.has(successor.decidedKey)) {
        return successor
      }
    }
    return null
  }, [screen, items, decided])

  useEffect(() => {
    if (current && screen.kind === 'item' && current.key === screen.key) {
      lastShown.current = {
        key: current.key,
        after: items.slice(items.indexOf(current) + 1).map(item => item.key),
      }
    }
  }, [current, screen, items])

  let shown: FlowScreen = screen
  if (screen.kind === 'item' && !current) {
    if (lastShown.current?.key === screen.key) {
      shown = { kind: 'post' }
    } else {
      shown = onPrKeys.includes(screen.key) ? { kind: 'onPr' } : { kind: 'brief' }
    }
  } else if (
    (screen.kind === 'onPr' && onPrKeys.length === 0) ||
    (screen.kind === 'changes' && changes === null)
  ) {
    shown = { kind: 'brief' }
  }

  const tookPlace =
    screen.kind === 'item' && current?.key !== screen.key && lastShown.current?.key === screen.key
      ? (current?.key ?? POST_SCREEN)
      : null
  useEffect(() => {
    if (tookPlace !== null) {
      setSearchParams(prev => withParam(prev, AT_PARAM, tookPlace), { replace: true })
    }
  }, [tookPlace, setSearchParams])

  const setScreen = useCallback(
    (next: FlowScreen, options: { replace?: boolean } = {}) => {
      const value = atOf(next)
      if (value === at) {
        return
      }
      setSearchParams(
        prev => {
          const updated = new URLSearchParams(prev)
          if (value === null) {
            updated.delete(AT_PARAM)
          } else {
            updated.set(AT_PARAM, value)
          }
          return updated
        },
        { replace: options.replace ?? false },
      )
    },
    [at, setSearchParams],
  )

  const goToItem = useCallback(
    (key: string | null) => {
      setScreen(key === null ? { kind: 'post' } : { kind: 'item', key })
    },
    [setScreen],
  )

  const next = useCallback(() => {
    if (shown.kind === 'changes') {
      setScreen({ kind: 'brief' })
    } else if (shown.kind === 'brief') {
      goToItem(firstToDecideKey(items, decided))
    } else if (shown.kind === 'onPr') {
      setScreen({ kind: 'post' })
    } else if (current) {
      goToItem(nextItemKey(items, current.key))
    }
  }, [shown.kind, current, items, decided, goToItem, setScreen])

  const previous = useCallback(() => {
    if (current) {
      const before = previousItemKey(items, current.key)
      setScreen(before === null ? { kind: 'brief' } : { kind: 'item', key: before })
    } else if (shown.kind === 'post' || shown.kind === 'onPr') {
      const last = items.at(-1)
      setScreen(last ? { kind: 'item', key: last.key } : { kind: 'brief' })
    }
  }, [current, shown.kind, items, setScreen])

  const unreadKeys = useMemo(() => readKeys.filter(key => !decided.has(key)), [readKeys, decided])
  const onPrShown = shown.kind === 'onPr'
  useEffect(() => {
    if (onPrShown && unreadKeys.length > 0) {
      changeDecisions(unreadKeys.map((key): DecisionChange => [key, true]))
    }
  }, [onPrShown, unreadKeys, changeDecisions])

  const unseenShown = shown.kind === 'changes' && changesUnseen
  useEffect(() => {
    if (unseenShown && seenKey !== null) {
      changeDecision(seenKey, true)
    }
  }, [unseenShown, seenKey, changeDecision])

  // A dismissal calls `decideLeft` after its request, from an older render. The reader may have gone to another item
  // and decided it meanwhile, so the screen and the decisions are read as they are now.
  const latest = useRef({ screen, decided })
  latest.current = { screen, decided }

  const decideShown = useCallback(
    (answer: KnownAnswer, replace: boolean) => {
      if (!current) {
        return
      }
      changeDecisions(answerChanges(current.decidedKey, answer))
      const now = latest.current
      if (now.screen.kind !== 'item' || now.screen.key !== current.key) {
        return
      }
      const key = nextToDecideKey(items, current.key, now.decided)
      setScreen(key === null ? { kind: 'post' } : { kind: 'item', key }, { replace })
    },
    [current, items, changeDecisions, setScreen],
  )

  /**
   * Marks the shown item as decided, with the reader's answer in place of an earlier one, and goes on to the next item
   * after it that is still to decide, or to posting when every item after it is decided.
   */
  const decide = useCallback((answer: ItemAnswer) => decideShown(answer, false), [decideShown])

  /**
   * As `decide`, for an item that has left the queue, such as a dismissed finding: its place in the history goes to
   * the next screen, so Back does not return to it. Called from the render that showed the item, it counts the next
   * item from the queue that still held it.
   */
  const decideLeft = useCallback(() => decideShown('decided', true), [decideShown])

  /**
   * Returns the item with this decided key to the ones still to decide, such as a dismissed finding the reader
   * restored. The screen stays.
   */
  const undecide = useCallback(
    (decidedKey: string) => changeDecisions(answerChanges(decidedKey, null)),
    [changeDecisions],
  )

  /** Goes to the first item of a part that is still to decide, or to its first item when none is. */
  const start = useCallback(
    (kind: FlowItemKind) => {
      const key = firstToDecideKey(items, decided, kind) ?? firstItemKey(items, kind)
      if (key !== null) {
        goToItem(key)
      }
    },
    [items, decided, goToItem],
  )

  return {
    screen: shown,
    current,
    decided,
    onPrRead: unreadKeys.length === 0,
    setScreen,
    next,
    previous,
    decide,
    decideLeft,
    undecide,
    start,
  }
}
