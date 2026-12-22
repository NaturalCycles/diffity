import type { DiffFile, DiffHunk, DiffLine } from '../../shared/parser/index.js'

/** A file with this many changed lines or fewer is shown in place in the brief rather than in the diff. */
export const IN_PLACE_LINE_LIMIT = 40

/** Whether the brief shows the file's change in place; otherwise opening it goes to the diff. */
export function opensInPlace(file: DiffFile | undefined): boolean {
  return (
    !!file &&
    !file.isBinary &&
    file.hunks.length > 0 &&
    file.additions + file.deletions <= IN_PLACE_LINE_LIMIT
  )
}

/**
 * The new side's lines `startLine` to `endLine` as the diff shows them, with no context around
 * them. A replacement's removed lines are kept whenever any line that replaced them is, and a
 * removal that nothing replaced when it sits inside the range or just before it. Null when any of
 * the lines is outside the hunks.
 */
export function changeLines(
  hunks: DiffHunk[],
  startLine: number,
  endLine: number,
): DiffLine[] | null {
  function inRange(number: number | null) {
    return number !== null && number >= startLine && number <= endLine
  }

  const lines: DiffLine[] = []
  const seen = new Set<number>()
  for (const hunk of hunks) {
    let last = hunk.newStart - 1
    let index = 0

    function take(line: DiffLine) {
      if (line.newLineNumber !== null) {
        last = line.newLineNumber
        seen.add(line.newLineNumber)
      }
      if (inRange(line.newLineNumber)) {
        lines.push(line)
      }
    }

    while (index < hunk.lines.length) {
      if (hunk.lines[index].type !== 'delete') {
        take(hunk.lines[index++])
        continue
      }
      const removed: DiffLine[] = []
      while (hunk.lines[index]?.type === 'delete') {
        removed.push(hunk.lines[index++])
      }
      const added: DiffLine[] = []
      while (hunk.lines[index]?.type === 'add') {
        added.push(hunk.lines[index++])
      }
      const position = last + 0.5
      const kept =
        added.length > 0
          ? added.some(line => inRange(line.newLineNumber))
          : position > startLine - 1 && position <= endLine
      if (kept) {
        lines.push(...removed)
      }
      added.forEach(take)
    }
  }
  for (let number = startLine; number <= endLine; number++) {
    if (!seen.has(number)) {
      return null
    }
  }
  return lines
}
