import { useQuery } from '@tanstack/react-query'
import { useCallback, useMemo, useState } from 'react'
import type { CommentSide } from '../../../shared/api/index.js'
import type { DiffFile, DiffHunk } from '../../../shared/parser/index.js'
import { useHighlighter } from '../../hooks/use-highlighter.js'
import { excerptLines } from '../../lib/context-expansion.js'
import { fileContentOptions } from '../../queries/file.js'
import { DiffLine } from '../diff/diff-line.js'
import { buildExpansionSyntaxMap } from '../diff/render-expansion-rows.js'

const CONTEXT_LINES = 3
const MORE_CONTEXT_LINES = 20
const NO_HUNKS: DiffHunk[] = []

interface CodeExcerptProps {
  /** The diff's entry for the file; undefined for a file the diff does not change. */
  file: DiffFile | undefined
  filePath: string
  side: CommentSide
  startLine: number
  endLine: number
  theme: 'light' | 'dark'
  caption: string
  onOpenInDiff: () => void
}

/** The item's own lines, highlighted, with a little context, drawn the way the diff draws them. */
export function CodeExcerpt(props: CodeExcerptProps) {
  const { file, filePath, side, startLine, endLine, theme, caption, onOpenInDiff } = props
  const [extra, setExtra] = useState(0)
  const context = CONTEXT_LINES + extra
  const hunks = file?.hunks ?? NO_HUNKS
  const baseLineCount = file?.oldFileLineCount ?? null

  const firstPass = useMemo(
    () => excerptLines(hunks, side, startLine, endLine, context, context, null, baseLineCount),
    [hunks, side, startLine, endLine, context, baseLineCount],
  )
  const { data: baseLines } = useQuery(
    fileContentOptions(file?.oldPath || filePath, firstPass.needsFile),
  )
  const excerpt = useMemo(
    () =>
      firstPass.needsFile && baseLines
        ? excerptLines(hunks, side, startLine, endLine, context, context, baseLines, baseLineCount)
        : firstPass,
    [firstPass, baseLines, hunks, side, startLine, endLine, context, baseLineCount],
  )

  const { highlight } = useHighlighter()
  const highlightLine = useCallback(
    (code: string) => highlight(code, filePath, theme),
    [highlight, filePath, theme],
  )
  const syntaxMap = useMemo(
    () => buildExpansionSyntaxMap(excerpt.lines, highlightLine),
    [excerpt.lines, highlightLine],
  )

  function inRange(number: number | null) {
    return number !== null && number >= startLine && number <= endLine
  }

  return (
    <section
      className="border border-border rounded-lg bg-bg-secondary overflow-hidden"
      aria-label="Code"
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2 border-b border-border text-xs text-text-secondary">
        <span className="grow min-w-0 break-all">{caption}</span>
        <span>{side === 'old' ? 'removed code' : 'new code'}</span>
      </div>
      <div className="overflow-x-auto">
        {excerpt.lines.length === 0 ? (
          <div className="px-4 py-3 text-xs text-text-muted">
            {excerpt.needsFile ? 'Loading the code…' : 'No lines to show here.'}
          </div>
        ) : (
          <table className="w-full border-collapse">
            <tbody>
              {excerpt.lines.map((line, index) => {
                const number = line.type === 'delete' ? line.oldLineNumber : line.newLineNumber
                const own = side === 'old' ? line.oldLineNumber : line.newLineNumber
                return (
                  <DiffLine
                    key={`${line.type}-${line.oldLineNumber}-${line.newLineNumber}-${index}`}
                    line={line}
                    syntaxTokens={syntaxMap.get(`${line.type}-${number}`)}
                    isSelected={inRange(own)}
                  />
                )
              })}
            </tbody>
          </table>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2 border-t border-border text-xs">
        <span className="grow text-text-secondary">Need more to judge?</span>
        <button
          type="button"
          className="text-accent hover:text-accent-hover cursor-pointer"
          onClick={() => setExtra(prev => prev + MORE_CONTEXT_LINES)}
        >
          More context
        </button>
        <button
          type="button"
          className="text-accent hover:text-accent-hover cursor-pointer"
          onClick={onOpenInDiff}
        >
          Open in the diff
        </button>
      </div>
    </section>
  )
}
