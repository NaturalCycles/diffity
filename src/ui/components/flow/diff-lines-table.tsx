import { useCallback, useMemo } from 'react'
import type { DiffLine as DiffLineType } from '../../../shared/parser/index.js'
import { useHighlighter } from '../../hooks/use-highlighter.js'
import { DiffLine } from '../diff/diff-line.js'
import { buildExpansionSyntaxMap } from '../diff/render-expansion-rows.js'

interface DiffLinesTableProps {
  /** Runs of lines, such as a file's hunks; a gap row separates one run from the next. */
  sections: DiffLineType[][]
  filePath: string
  theme: 'light' | 'dark'
}

/** Lines drawn the way the diff draws them, highlighted for the file's language. */
export function DiffLinesTable(props: DiffLinesTableProps) {
  const { sections, filePath, theme } = props
  const { highlight } = useHighlighter()
  const highlightLine = useCallback(
    (code: string) => highlight(code, filePath, theme),
    [highlight, filePath, theme],
  )
  const syntaxMap = useMemo(
    () => buildExpansionSyntaxMap(sections.flat(), highlightLine),
    [sections, highlightLine],
  )

  return (
    <table className="w-full border-collapse">
      <tbody>
        {sections.map((lines, sectionIndex) => [
          sectionIndex > 0 && (
            <tr key={`gap-${sectionIndex}`} aria-hidden="true">
              <td colSpan={4} className="px-3 text-xs leading-6 text-text-muted bg-bg-secondary">
                ⋯
              </td>
            </tr>
          ),
          ...lines.map((line, index) => {
            const number = line.type === 'delete' ? line.oldLineNumber : line.newLineNumber
            return (
              <DiffLine
                key={`${sectionIndex}-${line.type}-${line.oldLineNumber}-${line.newLineNumber}-${index}`}
                line={line}
                syntaxTokens={syntaxMap.get(`${line.type}-${number}`)}
              />
            )
          }),
        ])}
      </tbody>
    </table>
  )
}
