import { useEffect, useRef } from 'react'
import { useHotkeys } from 'react-hotkeys-hook'

interface KeyboardActions {
  onNextFile: () => void
  onPrevFile: () => void
  onNextHunk: () => void
  onPrevHunk: () => void
  onToggleCollapse: () => void
  onCollapseAll: () => void
  onToggleReviewed: () => void
  onUnifiedView: () => void
  onSplitView: () => void
  onShowHelp: () => void
  onFocusSearch: () => void
  onEscape: () => void
}

export interface FlowKeyboardActions {
  onKeep: () => void
  onNotAProblem: () => void
  onQuestion: () => void
  onNext: () => void
  onPrevious: () => void
  /** Takes back the last "Not a problem". */
  onUndo: () => void
}

const HOTKEY_OPTIONS = { preventDefault: true }

function isInputFocused(): boolean {
  const tag = document.activeElement?.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA'
}

/** The diff's keys; with `enabled` false they stand down, so the review flow can use the same letters. */
export function useKeyboard(actions: KeyboardActions, enabled = true) {
  const actionsRef = useRef(actions)
  actionsRef.current = actions
  const options = { ...HOTKEY_OPTIONS, enabled }

  useHotkeys('j', actions.onNextFile, options)
  useHotkeys('k', actions.onPrevFile, options)
  useHotkeys('n', actions.onNextHunk, options)
  useHotkeys('p', actions.onPrevHunk, options)
  useHotkeys('x', actions.onToggleCollapse, options)
  useHotkeys('shift+x', actions.onCollapseAll, options)
  useHotkeys('r', actions.onToggleReviewed, options)
  useHotkeys('u', actions.onUnifiedView, options)
  useHotkeys('s', actions.onSplitView, options)
  useHotkeys('escape', actions.onEscape, { enableOnFormTags: ['INPUT', 'TEXTAREA'] })

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === '/' && !isInputFocused()) {
        e.preventDefault()
        actionsRef.current.onFocusSearch()
      }
      if (e.key === '?' && !isInputFocused()) {
        e.preventDefault()
        actionsRef.current.onShowHelp()
      }
    }

    globalThis.addEventListener('keydown', handleKeyDown)
    return () => globalThis.removeEventListener('keydown', handleKeyDown)
  }, [])
}

/**
 * The review flow's keys. Like the diff's, they never fire while a text field has focus, which is
 * react-hotkeys-hook's default.
 */
export function useFlowKeyboard(actions: FlowKeyboardActions, enabled = true) {
  const options = { ...HOTKEY_OPTIONS, enabled }

  useHotkeys('k', actions.onKeep, options)
  useHotkeys('x', actions.onNotAProblem, options)
  useHotkeys('q', actions.onQuestion, options)
  useHotkeys('j', actions.onNext, options)
  useHotkeys('shift+j, p', actions.onPrevious, options)
  useHotkeys('z', actions.onUndo, options)
}
