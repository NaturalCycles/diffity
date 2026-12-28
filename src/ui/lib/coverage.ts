import type { FileGroup } from '../../shared/api/index.js'
import type { Finding } from './findings.js'
import type { FlowItem } from './flow-items.js'
import type { TourFileStop } from './tour-order.js'

/** A file of the diff that no step shows a part of and that the reader has not marked Viewed. */
export interface FileNotShown {
  path: string
  /** The title of the file's group on the brief. */
  group: string
  /** What the walkthrough says about the file in one line, or null when it says nothing. */
  note: string | null
}

/**
 * Which files of the diff the review put before the reader. A step shows only some lines of its file, so no count here
 * means that a whole file was read.
 */
export interface Coverage {
  /** How many files the diff has. */
  files: number
  /** How many files a step or a finding shows a part of. */
  byStep: number
  /** How many files no step shows and the reader marked Viewed. */
  viewedOnly: number
  /** The other files, in the review order. */
  notShown: FileNotShown[]
}

interface CoverageInput {
  /** The diff's files in the review order; see `orderPathsByTour`. */
  paths: string[]
  items: FlowItem[]
  /** The agent's findings that left the queue: posted or dismissed. */
  findingsGone: Finding[]
  viewedFiles: ReadonlySet<string>
  groups: FileGroup[]
  /** The walkthrough's reading stops; see `stopsByPath`. */
  stops: ReadonlyMap<string, TourFileStop>
}

export function fileCoverage(input: CoverageInput): Coverage {
  const { paths, items, findingsGone, viewedFiles, groups, stops } = input
  const shown = new Set([
    ...items.map(item => item.filePath),
    ...findingsGone.map(finding => finding.thread.filePath),
  ])
  const groupOf = new Map(
    groups.flatMap(group => group.files.map((path): [string, string] => [path, group.title])),
  )
  const notByStep = paths.filter(path => !shown.has(path))
  const notShown = notByStep.filter(path => !viewedFiles.has(path))
  return {
    files: paths.length,
    byStep: paths.length - notByStep.length,
    viewedOnly: notByStep.length - notShown.length,
    notShown: notShown.map(path => ({
      path,
      group: groupOf.get(path) ?? '',
      note: stops.get(path)?.annotation || null,
    })),
  }
}

/** The files by the title of their group. The groups come in the order of their first file. */
export function notShownByGroup(files: FileNotShown[]): [group: string, files: FileNotShown[]][] {
  const byGroup = new Map<string, FileNotShown[]>()
  for (const file of files) {
    byGroup.set(file.group, [...(byGroup.get(file.group) ?? []), file])
  }
  return [...byGroup]
}

/** What the brief says about the coverage. */
export function coverageSentence(coverage: Coverage): string {
  const { files, byStep, viewedOnly, notShown } = coverage
  if (notShown.length === 0) {
    return files === 1
      ? 'The 1 file is covered by a step or marked viewed.'
      : `All ${count(files)} files are covered by a step or marked viewed.`
  }
  const steps = `The steps show parts of ${count(byStep)} of ${count(files)} file${files === 1 ? '' : 's'}`
  return viewedOnly > 0 ? `${steps}, and you marked ${count(viewedOnly)} more viewed.` : `${steps}.`
}

function count(value: number): string {
  return value.toLocaleString('en-US')
}
