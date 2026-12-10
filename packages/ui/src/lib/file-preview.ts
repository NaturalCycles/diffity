import type { DiffFile, DiffHunk, DiffLine } from '@diffity/parser';

/** A file with this many changed lines or fewer is shown in place in the brief rather than in the diff. */
export const IN_PLACE_LINE_LIMIT = 40;

/** Whether the brief shows the file's change in place; otherwise opening it goes to the diff. */
export function opensInPlace(file: DiffFile | undefined): boolean {
  return !!file
    && !file.isBinary
    && file.hunks.length > 0
    && file.additions + file.deletions <= IN_PLACE_LINE_LIMIT;
}

/**
 * The new side's lines `startLine` to `endLine` as the diff shows them, with no context around
 * them: the removed lines of the same change, which sit just before or among them, are kept. Null
 * when any of the lines is outside the hunks.
 */
export function changeLines(hunks: DiffHunk[], startLine: number, endLine: number): DiffLine[] | null {
  const lines: DiffLine[] = [];
  const seen = new Set<number>();
  for (const hunk of hunks) {
    let last = hunk.newStart - 1;
    for (const line of hunk.lines) {
      const position = line.newLineNumber ?? last + 0.5;
      if (line.newLineNumber !== null) {
        last = line.newLineNumber;
        seen.add(line.newLineNumber);
      }
      if (position > startLine - 1 && position <= endLine) {
        lines.push(line);
      }
    }
  }
  for (let number = startLine; number <= endLine; number++) {
    if (!seen.has(number)) {
      return null;
    }
  }
  return lines;
}
