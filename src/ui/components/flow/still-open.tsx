import { useId, useState } from 'react'
import { notShownByGroup } from '../../lib/coverage.js'
import type { FileNotShown } from '../../lib/coverage.js'
import type { FlowItem } from '../../lib/flow-items.js'

interface StillOpenProps {
  /** How many of the agent's findings the reader has neither kept nor dismissed; the screen lists them itself. */
  findings: number
  /** The decisions and interface changes still to decide. */
  steps: FlowItem[]
  /** The files that no step shows and that are not marked Viewed. */
  files: FileNotShown[]
  onOpenItem: (key: string) => void
  onOpenFile: (path: string) => void
}

const linkClass = 'text-left text-accent hover:text-accent-hover cursor-pointer'

/** What the reader has not decided or seen before they post, each with the way to it. */
export function StillOpen(props: StillOpenProps) {
  const { findings, steps, files, onOpenItem, onOpenFile } = props
  if (findings === 0 && steps.length === 0 && files.length === 0) {
    return null
  }

  return (
    <section className="flex flex-col gap-2 text-sm" aria-label="Still open">
      <h2 className="font-semibold text-text-secondary">Still open</h2>
      <ul className="flex flex-col gap-1.5">
        {steps.map(step => (
          <li key={step.key} className="flex flex-wrap items-baseline gap-x-2 min-w-0">
            <span className="text-xs text-text-secondary sm:min-w-24">
              {step.kind === 'decision' ? 'Decision' : 'Interface change'}
            </span>
            <button
              type="button"
              className={`${linkClass} min-w-0 break-words`}
              onClick={() => onOpenItem(step.key)}
            >
              {step.title}
            </button>
          </li>
        ))}
        {findings > 0 && (
          <li className="text-text-secondary">{plural(findings, 'finding')}, listed below</li>
        )}
        {files.length > 0 && <NotShown files={files} onOpenFile={onOpenFile} />}
      </ul>
    </section>
  )
}

function NotShown(props: { files: FileNotShown[]; onOpenFile: (path: string) => void }) {
  const { files, onOpenFile } = props
  const [open, setOpen] = useState(false)
  const listId = useId()

  return (
    <li className="flex flex-col gap-2">
      <span className="flex flex-wrap items-baseline gap-x-3 text-text-secondary">
        {plural(files.length, 'file')} not shown
        <button
          type="button"
          className={`${linkClass} font-semibold`}
          aria-expanded={open}
          aria-controls={listId}
          onClick={() => setOpen(prev => !prev)}
        >
          {open ? 'Hide them' : 'Show them →'}
        </button>
      </span>
      <div
        id={listId}
        hidden={!open}
        className="border border-border rounded-lg bg-bg-secondary px-4 py-3"
      >
        <ul className="flex flex-col gap-4" aria-label="Files not shown">
          {notShownByGroup(files).map(([group, members]) => (
            <li key={group} className="flex flex-col gap-1.5">
              <span className="font-semibold text-text break-words">{group}</span>
              <ul className="flex flex-col gap-1.5">
                {members.map(file => (
                  <li key={file.path} className="flex flex-col min-w-0">
                    <button
                      type="button"
                      className={`${linkClass} self-start font-mono text-xs break-all`}
                      onClick={() => onOpenFile(file.path)}
                    >
                      {file.path}
                    </button>
                    {file.note && (
                      <span className="text-xs text-text-secondary break-words">{file.note}</span>
                    )}
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      </div>
    </li>
  )
}

function plural(count: number, noun: string): string {
  return `${count.toLocaleString('en-US')} ${noun}${count === 1 ? '' : 's'}`
}
