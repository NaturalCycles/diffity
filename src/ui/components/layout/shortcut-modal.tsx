import { useEffect, useRef } from 'react'
import type { ReviewMode } from '../../lib/review-mode.js'
import { XIcon } from '../icons/x-icon.js'

interface ShortcutModalProps {
  /** The mode the reader is in, whose keys come first. */
  mode: ReviewMode
  onClose: () => void
}

interface ShortcutGroup {
  title: string
  items: { key: string; description: string }[]
}

/** The flow and the diff give some letters different meanings, so each group names its mode. */
const FLOW_GROUPS: ShortcutGroup[] = [
  {
    title: 'Flow',
    items: [
      { key: 'k', description: 'Keep the finding, or agree' },
      { key: 'x', description: 'Not a problem' },
      { key: 'z', description: 'Undo Not a problem' },
      { key: 'q', description: 'Ask the agent, or question the author' },
      { key: 'j', description: 'Next item, deciding later' },
      { key: 'Shift+j / p', description: 'Previous item' },
    ],
  },
]

const DIFF_GROUPS: ShortcutGroup[] = [
  {
    title: 'Diff · Navigation',
    items: [
      { key: 'j', description: 'Next file' },
      { key: 'k', description: 'Previous file' },
      { key: 'n', description: 'Next changed hunk' },
      { key: 'p', description: 'Previous changed hunk' },
      { key: '/', description: 'Focus search' },
    ],
  },
  {
    title: 'Diff · View',
    items: [
      { key: 'u', description: 'Unified view' },
      { key: 's', description: 'Split view' },
      { key: 'x', description: 'Collapse/expand file' },
      { key: 'Shift+x', description: 'Collapse/expand all files' },
      { key: 'r', description: 'Toggle file as viewed' },
    ],
  },
]

const BOTH_MODES: ShortcutGroup = {
  title: 'Both modes',
  items: [
    { key: '?', description: 'Show shortcuts' },
    { key: 'Esc', description: 'Close modal / clear' },
  ],
}

export function ShortcutModal(props: ShortcutModalProps) {
  const { mode, onClose } = props
  const groups =
    mode === 'flow'
      ? [...FLOW_GROUPS, ...DIFF_GROUPS, BOTH_MODES]
      : [...DIFF_GROUPS, ...FLOW_GROUPS, BOTH_MODES]
  const dialogRef = useRef<HTMLDialogElement>(null)

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) {
      return
    }

    dialog.showModal()
    return () => dialog.close()
  }, [])

  return (
    <dialog
      ref={dialogRef}
      className="bg-bg text-text border border-border rounded-xl shadow-md w-[420px] max-w-[90vw] max-h-[80vh] overflow-y-auto backdrop:bg-black/60 backdrop:backdrop-blur-sm p-0 m-auto fixed inset-0 h-fit"
      onClose={onClose}
      onClick={e => {
        if (e.target === dialogRef.current) {
          onClose()
        }
      }}
    >
      <div className="flex items-center justify-between px-5 py-3.5 border-b border-border">
        <h2 className="text-sm font-semibold">Keyboard shortcuts</h2>
        <button
          type="button"
          className="p-1 rounded-md text-text-muted hover:text-text hover:bg-hover cursor-pointer"
          onClick={onClose}
          aria-label="Close"
        >
          <XIcon className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>
      <div className="px-5 py-4">
        {groups.map(group => (
          <div key={group.title} className="mb-5 last:mb-0">
            <h3 className="text-[10px] font-semibold text-text-muted mb-2.5 uppercase tracking-widest">
              {group.title}
            </h3>
            <div className="flex flex-col gap-1.5">
              {group.items.map(item => (
                <div key={item.key} className="flex items-center justify-between py-0.5">
                  <span className="text-xs text-text-secondary">{item.description}</span>
                  <kbd className="inline-flex items-center justify-center min-w-6 h-5 px-1.5 bg-bg-secondary border border-border rounded font-mono text-[11px] text-text-muted shadow-[inset_0_-1px_0_var(--color-border)]">
                    {item.key}
                  </kbd>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </dialog>
  )
}
