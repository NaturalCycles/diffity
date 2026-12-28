import { useMemo, useState } from 'react'
import type { GroupExample } from '../../../shared/api/index.js'
import type { DiffFile } from '../../../shared/parser/index.js'
import type { GroupSummary } from '../../lib/file-groups.js'
import { changeLines, opensInPlace } from '../../lib/file-preview.js'
import type { Finding } from '../../lib/findings.js'
import { findingKey, isOwnComment } from '../../lib/flow-items.js'
import { whoWrote } from '../../lib/pr-people.js'
import type { PrPeople } from '../../lib/pr-people.js'
import { ChevronIcon } from '../icons/chevron-icon.js'
import { MarkdownContent } from '../layout/markdown-content.js'
import { DiffLinesTable } from './diff-lines-table.js'
import { SeverityChip } from './severity-chip.js'

interface BriefGroupProps {
  group: GroupSummary
  /** The files of the change that no step shows and the reader has not marked Viewed. */
  notShown: ReadonlySet<string>
  viewedFiles: ReadonlySet<string>
  filesByPath: Map<string, DiffFile>
  theme: 'light' | 'dark'
  rankOf: (severity: string | null) => number
  /** No agent has reviewed the change yet, so a group without findings is not reported as clean. */
  unreviewed: boolean
  people: PrPeople
  onOpenFile: (path: string) => void
  onReviewFinding: (key: string) => void
}

const PREVIEW_FILES = 3

/**
 * One group of the change. Its note and example read without opening it; opened, it lists its
 * files, each with its findings, and a small file's change shows in place.
 */
export function BriefGroup(props: BriefGroupProps) {
  const {
    group,
    notShown,
    viewedFiles,
    filesByPath,
    theme,
    rankOf,
    unreviewed,
    people,
    onOpenFile,
    onReviewFinding,
  } = props
  const [expanded, setExpanded] = useState(group.hasFinding)
  const [showAll, setShowAll] = useState(false)
  const shown = showAll ? group.files : group.files.slice(0, PREVIEW_FILES)
  const notShownCount = group.files.filter(path => notShown.has(path)).length
  const nothingOpen = !group.hasFinding && group.onPr.length === 0

  return (
    <li className="flex flex-col">
      <button
        type="button"
        className="flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3.5 text-left hover:bg-hover cursor-pointer"
        aria-expanded={expanded}
        onClick={() => setExpanded(prev => !prev)}
      >
        <ChevronIcon expanded={expanded} />
        <span className="grow font-semibold text-text break-words">{group.title}</span>
        {group.severities.map(severity => (
          <SeverityChip
            key={severity ?? ''}
            severity={severity}
            rank={rankOf(severity)}
            title={group.findings
              .filter(finding => finding.severity === severity)
              .map(finding => finding.title)
              .join('\n')}
          />
        ))}
        {group.onPr.length > 0 && (
          <span className="text-xs text-text-secondary">{group.onPr.length} on the PR</span>
        )}
        {nothingOpen && group.dismissed > 0 && (
          <span className="text-xs text-text-secondary">{group.dismissed} dismissed</span>
        )}
        {nothingOpen && group.dismissed === 0 && !unreviewed && (
          <span className="text-xs text-text-secondary">No findings</span>
        )}
        {group.decisions > 0 && (
          <span className="text-xs text-text-secondary">{plural(group.decisions, 'decision')}</span>
        )}
        {group.interfaces > 0 && (
          <span className="text-xs text-text-secondary">
            {plural(group.interfaces, 'interface change')}
          </span>
        )}
        <span className="text-xs text-text-secondary">
          {plural(group.lines, 'line')} · {plural(group.files.length, 'file')}
        </span>
        {notShownCount > 0 && (
          <span className="text-xs text-text-secondary">
            {plural(notShownCount, 'file')} not shown
          </span>
        )}
      </button>
      {(group.note || group.example) && (
        <div className="flex flex-col gap-3 pb-3.5 pl-5 sm:pl-12 pr-5">
          {group.note && <p className="text-sm text-text-secondary">{group.note}</p>}
          {group.example && (
            <ExampleView
              example={group.example}
              file={filesByPath.get(group.example.file)}
              theme={theme}
            />
          )}
        </div>
      )}
      {expanded && (
        <ul className="flex flex-col gap-1 pb-3 pl-5 sm:pl-12 pr-5">
          {shown.map(path => (
            <FileRow
              key={path}
              path={path}
              file={filesByPath.get(path)}
              findings={group.findings.filter(finding => finding.thread.filePath === path)}
              onPr={group.onPr.filter(finding => finding.thread.filePath === path)}
              people={people}
              mark={fileMark(path, notShown, viewedFiles)}
              theme={theme}
              rankOf={rankOf}
              onOpenFile={onOpenFile}
              onReviewFinding={onReviewFinding}
            />
          ))}
          {!showAll && group.files.length > PREVIEW_FILES && (
            <li>
              <button
                type="button"
                className="text-xs text-accent hover:text-accent-hover cursor-pointer"
                onClick={() => setShowAll(true)}
              >
                … {plural(group.files.length - PREVIEW_FILES, 'more file')}
              </button>
            </li>
          )}
        </ul>
      )}
    </li>
  )
}

function fileMark(
  path: string,
  notShown: ReadonlySet<string>,
  viewedFiles: ReadonlySet<string>,
): FileRowProps['mark'] {
  if (viewedFiles.has(path)) {
    return 'viewed'
  }
  return notShown.has(path) ? 'not shown' : null
}

interface FileRowProps {
  path: string
  file: DiffFile | undefined
  findings: Finding[]
  onPr: Finding[]
  people: PrPeople
  /** Whether the reader marked the file Viewed, or no step shows it; null otherwise. */
  mark: 'viewed' | 'not shown' | null
  theme: 'light' | 'dark'
  rankOf: (severity: string | null) => number
  onOpenFile: (path: string) => void
  onReviewFinding: (key: string) => void
}

function FileRow(props: FileRowProps) {
  const { path, file, findings, onPr, people, mark, theme, rankOf, onOpenFile, onReviewFinding } =
    props
  const [open, setOpen] = useState(false)
  const inPlace = opensInPlace(file)
  const name = (
    <>
      {dirname(path)}
      <span className="text-text">{basename(path)}</span>
    </>
  )
  const rowClass =
    'flex items-center gap-1.5 text-left font-mono text-xs leading-7 text-text-secondary break-all hover:text-accent cursor-pointer'

  return (
    <li className="flex flex-col gap-2 min-w-0">
      <div className="flex items-baseline gap-2">
        {inPlace ? (
          <button
            type="button"
            className={rowClass}
            aria-expanded={open}
            onClick={() => setOpen(prev => !prev)}
          >
            <ChevronIcon expanded={open} />
            {/* The button's baseline is then the path's, which the mark beside it aligns with. */}
            <span className="self-baseline">{name}</span>
          </button>
        ) : (
          <button type="button" className={rowClass} onClick={() => onOpenFile(path)}>
            {name}
          </button>
        )}
        {mark && <span className="shrink-0 text-xs text-text-secondary">{mark}</span>}
      </div>
      {open && file && (
        <section
          className="border border-border rounded-lg bg-bg overflow-hidden"
          aria-label={`Change in ${path}`}
        >
          <div className="max-h-96 overflow-auto">
            <DiffLinesTable
              sections={file.hunks.map(hunk => hunk.lines)}
              filePath={path}
              theme={theme}
            />
          </div>
          <div className="px-3 py-1.5 border-t border-border text-xs">
            <button
              type="button"
              className="text-accent hover:text-accent-hover cursor-pointer"
              onClick={() => onOpenFile(path)}
            >
              Open in the diff
            </button>
          </div>
        </section>
      )}
      {findings.length > 0 && (
        <ul className="flex flex-col gap-2 mb-2" aria-label={`Findings in ${path}`}>
          {findings.map(finding => (
            <li
              key={finding.thread.id}
              className="flex flex-col gap-2 p-3.5 rounded-lg border border-border bg-bg"
            >
              <div className="flex flex-wrap items-start gap-2">
                <SeverityChip severity={finding.severity} rank={rankOf(finding.severity)} />
                <span className="font-semibold text-sm text-text break-words">
                  {finding.title || path}
                </span>
                {isOwnComment(finding) && (
                  <span className="text-xs text-text-secondary">your comment</span>
                )}
              </div>
              {finding.detail && (
                <div className="text-sm text-text-secondary">
                  <MarkdownContent content={finding.detail} />
                </div>
              )}
              <button
                type="button"
                className="self-start text-sm font-semibold text-accent hover:text-accent-hover cursor-pointer"
                onClick={() => onReviewFinding(findingKey(finding))}
              >
                {isOwnComment(finding) ? 'Review your comment →' : 'Review this finding →'}
              </button>
            </li>
          ))}
        </ul>
      )}
      {onPr.length > 0 && (
        <ul
          className="flex flex-col gap-2 mb-2"
          aria-label={`Already on the pull request in ${path}`}
        >
          {onPr.map(finding => (
            <li
              key={finding.thread.id}
              className="flex flex-col gap-2 p-3.5 rounded-lg border border-border bg-bg-secondary"
            >
              <div className="flex flex-wrap items-start gap-2">
                <SeverityChip severity={finding.severity} rank={rankOf(finding.severity)} />
                <span className="text-sm text-text break-words">{finding.title || path}</span>
                <span className="text-xs text-text-secondary">{whoWrote(finding, people)}</span>
              </div>
              {finding.detail && (
                <div className="text-sm text-text-secondary">
                  <MarkdownContent content={finding.detail} />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </li>
  )
}

function ExampleView(props: {
  example: GroupExample
  file: DiffFile | undefined
  theme: 'light' | 'dark'
}) {
  const { example, file, theme } = props
  const lines = useMemo(
    () => (file ? changeLines(file.hunks, example.line, example.endLine ?? example.line) : null),
    [file, example],
  )
  if (!lines || lines.length === 0) {
    return null
  }
  return (
    <figure className="border border-border rounded-lg bg-bg overflow-hidden">
      <figcaption className="px-3 py-1.5 border-b border-border text-xs text-text-secondary break-all">
        For example, in{' '}
        <span className="font-mono text-text" title={example.file}>
          {basename(example.file)}
        </span>
      </figcaption>
      <div className="overflow-x-auto">
        <DiffLinesTable sections={[lines]} filePath={example.file} theme={theme} />
      </div>
    </figure>
  )
}

function plural(count: number, noun: string): string {
  return `${count.toLocaleString('en-US')} ${noun}${count === 1 ? '' : 's'}`
}

function dirname(path: string): string {
  const slash = path.lastIndexOf('/')
  return slash === -1 ? '' : path.slice(0, slash + 1)
}

function basename(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1)
}
