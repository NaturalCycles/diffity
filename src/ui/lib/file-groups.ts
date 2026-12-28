import type { FileGroup } from '../../shared/api/index.js'
import type { DiffFile } from '../../shared/parser/index.js'
import type { Finding } from './findings.js'
import type { FlowItem } from './flow-items.js'

export const OTHER_GROUP = 'Other'
export const TESTS_GROUP = 'Tests'
export const DOCS_GROUP = 'Docs'
export const TOP_LEVEL_GROUP = 'Top level'

/**
 * The diff's files by purpose. The agent's groups come first, limited to files the diff has, and
 * the files they leave out go into a last group, "Other". Without the agent's groups, files are
 * grouped by their place in the repository: one group per top two directories, in diff order,
 * then the tests, then the docs.
 */
export function resolveFileGroups(
  diffPaths: string[],
  agentGroups: FileGroup[] | null | undefined,
): FileGroup[] {
  if (agentGroups && agentGroups.length > 0) {
    return fromAgentGroups(diffPaths, agentGroups)
  }
  return fallbackGroups(diffPaths)
}

function fromAgentGroups(diffPaths: string[], agentGroups: FileGroup[]): FileGroup[] {
  const inDiff = new Set(diffPaths)
  const placed = new Set<string>()
  const groups: FileGroup[] = []
  for (const group of agentGroups) {
    const files = group.files.filter(file => inDiff.has(file) && !placed.has(file))
    for (const file of files) {
      placed.add(file)
    }
    if (files.length > 0) {
      groups.push({
        title: group.title,
        files,
        ...(group.note ? { note: group.note } : {}),
        ...(group.example && files.includes(group.example.file) ? { example: group.example } : {}),
      })
    }
  }
  const rest = diffPaths.filter(path => !placed.has(path))
  if (rest.length > 0) {
    groups.push({ title: OTHER_GROUP, files: rest })
  }
  return groups
}

function fallbackGroups(diffPaths: string[]): FileGroup[] {
  const byArea = new Map<string, string[]>()
  const tests: string[] = []
  const docs: string[] = []
  for (const path of diffPaths) {
    if (isTestPath(path)) {
      tests.push(path)
    } else if (isDocPath(path)) {
      docs.push(path)
    } else {
      const area = areaOf(path)
      byArea.set(area, [...(byArea.get(area) ?? []), path])
    }
  }
  const groups = [...byArea].map(([title, files]) => ({ title, files }))
  if (tests.length > 0) {
    groups.push({ title: TESTS_GROUP, files: tests })
  }
  if (docs.length > 0) {
    groups.push({ title: DOCS_GROUP, files: docs })
  }
  return groups
}

export function isTestPath(path: string): boolean {
  const rooted = `/${path}`
  return (
    rooted.includes('/tests/') ||
    rooted.includes('/test/') ||
    path.includes('__tests__') ||
    /\.(test|spec)\./.test(path)
  )
}

export function isDocPath(path: string): boolean {
  return path.toLowerCase().endsWith('.md') || `/${path}`.includes('/docs/')
}

/** Up to the top two directories of the path; a file at the root has none. */
function areaOf(path: string): string {
  const directories = path.split('/').slice(0, -1)
  return directories.length === 0 ? TOP_LEVEL_GROUP : directories.slice(0, 2).join('/')
}

export interface GroupSummary extends FileGroup {
  /** Added and deleted lines across the group's files. */
  lines: number
  /** The severities of the open findings in the group's files, most severe first, each once. */
  severities: (string | null)[]
  /** Holds a file with an open finding, so the brief opens it. */
  hasFinding: boolean
  /** The open findings in the group's files, most severe first. */
  findings: Finding[]
  /** The threads in the group's files that are on the pull request already. */
  onPr: Finding[]
  /** How many findings in the group's files the reader marked not a problem. */
  dismissed: number
  /** How many decisions of the walkthrough are in the group's files. */
  decisions: number
  /** How many interface changes of the walkthrough are in the group's files. */
  interfaces: number
}

/** What a group counts besides its open findings. */
interface GroupExtras {
  onPr?: Finding[]
  dismissed?: Finding[]
  /** The flow's items; the findings among them are not counted again. */
  items?: FlowItem[]
}

/** `findings` are the ones to decide on, counted in the group's chips; `onPr` are only listed. */
export function summariseGroups(
  groups: FileGroup[],
  files: DiffFile[],
  findings: Finding[],
  pathOf: (file: DiffFile) => string,
  { onPr = [], dismissed = [], items = [] }: GroupExtras = {},
): GroupSummary[] {
  const linesByPath = new Map(files.map(file => [pathOf(file), file.additions + file.deletions]))
  return groups.map(group => {
    const members = new Set(group.files)
    const inGroup = findings.filter(finding => members.has(finding.thread.filePath))
    const ranked = [...inGroup].sort((a, b) => a.rank - b.rank)
    const itemsInGroup = items.filter(item => members.has(item.filePath))
    return {
      ...group,
      lines: group.files.reduce((total, file) => total + (linesByPath.get(file) ?? 0), 0),
      severities: [...new Set(ranked.map(finding => finding.severity))],
      hasFinding: inGroup.length > 0,
      findings: ranked,
      onPr: onPr.filter(finding => members.has(finding.thread.filePath)),
      dismissed: dismissed.filter(finding => members.has(finding.thread.filePath)).length,
      decisions: itemsInGroup.filter(item => item.kind === 'decision').length,
      interfaces: itemsInGroup.filter(item => item.kind === 'interface').length,
    }
  })
}
