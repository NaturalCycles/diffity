import type { DiffHunk, DiffLine } from '../../shared/parser/index.js';

const EXPAND_CHUNK_SIZE = 20;

export interface ExpandableGap {
  id: string;
  position: 'top' | 'between' | 'bottom';
  oldStart: number;
  oldEnd: number;
  newStart: number;
  newEnd: number;
  totalLines: number;
}

export function computeGaps(hunks: DiffHunk[], fileLineCount: number | null): ExpandableGap[] {
  if (hunks.length === 0) {
    return [];
  }

  const gaps: ExpandableGap[] = [];

  const firstHunk = hunks[0];
  if (firstHunk.oldStart > 1) {
    const hiddenLines = firstHunk.oldStart - 1;
    gaps.push({
      id: 'top',
      position: 'top',
      oldStart: 1,
      oldEnd: firstHunk.oldStart - 1,
      newStart: 1,
      newEnd: firstHunk.newStart - 1,
      totalLines: hiddenLines,
    });
  }

  for (let i = 0; i < hunks.length - 1; i++) {
    const current = hunks[i];
    const next = hunks[i + 1];
    const currentEnd = current.oldStart + current.oldCount;
    const nextStart = next.oldStart;
    const hiddenLines = nextStart - currentEnd;

    if (hiddenLines > 0) {
      const currentNewEnd = current.newStart + current.newCount;
      gaps.push({
        id: `between-${i}`,
        position: 'between',
        oldStart: currentEnd,
        oldEnd: nextStart - 1,
        newStart: currentNewEnd,
        newEnd: next.newStart - 1,
        totalLines: hiddenLines,
      });
    }
  }

  const lastHunk = hunks[hunks.length - 1];
  const lastOldEnd = lastHunk.oldStart + lastHunk.oldCount;
  const lastNewEnd = lastHunk.newStart + lastHunk.newCount;

  if (fileLineCount !== null) {
    const remaining = fileLineCount - lastOldEnd + 1;

    if (remaining > 0) {
      gaps.push({
        id: 'bottom',
        position: 'bottom',
        oldStart: lastOldEnd,
        oldEnd: fileLineCount,
        newStart: lastNewEnd,
        newEnd: lastNewEnd + remaining - 1,
        totalLines: remaining,
      });
    }
  }

  return gaps;
}

export function createContextLines(
  fileLines: string[],
  oldStart: number,
  oldEnd: number,
  newOffset: number
): DiffLine[] {
  const lines: DiffLine[] = [];
  for (let i = oldStart; i <= oldEnd; i++) {
    const content = fileLines[i - 1] ?? '';
    lines.push({
      type: 'context',
      content,
      oldLineNumber: i,
      newLineNumber: i + newOffset,
    });
  }
  return lines;
}

export function getExpandRange(
  gap: ExpandableGap,
  direction: 'up' | 'down' | 'all',
  alreadyExpanded: { fromTop: number; fromBottom: number }
): { oldStart: number; oldEnd: number } | null {
  const remainingStart = gap.oldStart + alreadyExpanded.fromTop;
  const remainingEnd = gap.oldEnd - alreadyExpanded.fromBottom;

  if (remainingStart > remainingEnd) {
    return null;
  }

  const remaining = remainingEnd - remainingStart + 1;

  if (direction === 'all' || remaining <= EXPAND_CHUNK_SIZE) {
    return { oldStart: remainingStart, oldEnd: remainingEnd };
  }

  if (direction === 'down') {
    return { oldStart: remainingStart, oldEnd: Math.min(remainingStart + EXPAND_CHUNK_SIZE - 1, remainingEnd) };
  }

  return { oldStart: Math.max(remainingEnd - EXPAND_CHUNK_SIZE + 1, remainingStart), oldEnd: remainingEnd };
}

/**
 * Reaching a line in the middle of a gap means expanding the whole gap, so an automatic expansion
 * is bounded: past this the reader is better served by the gap's own expand controls.
 */
export const AUTO_EXPAND_GAP_LIMIT = 200;

export function gapForLine(gaps: ExpandableGap[], line: number): ExpandableGap | null {
  return gaps.find(gap => line >= gap.newStart && line <= gap.newEnd) ?? null;
}

export function canAutoExpand(gap: ExpandableGap): boolean {
  return gap.totalLines <= AUTO_EXPAND_GAP_LIMIT;
}

export interface ExcerptWindow {
  /** The lines to show, in diff order: changed lines from the hunks, unchanged ones from the base file. */
  lines: DiffLine[];
  /** Part of the window lies outside the hunks and the base file's lines were not given. */
  needsFile: boolean;
}

/**
 * The lines from `startLine - before` to `endLine + after` on `side`. A line the other side alone
 * has (a deletion on the new side, an addition on the old) is kept where it falls among them.
 * Lines between hunks come from `baseLines`, the file at the base, as the diff's expansion does.
 */
// oxlint-disable-next-line max-params -- positional parameters predate the rule; an options object is a separate change
export function excerptLines(
  hunks: DiffHunk[],
  side: 'old' | 'new',
  startLine: number,
  endLine: number,
  before: number,
  after: number,
  baseLines: string[] | null,
  baseLineCount: number | null,
): ExcerptWindow {
  const low = Math.max(1, startLine - before);
  const high = endLine + after;
  
function numberOf(line: DiffLine) {
    return side === 'old' ? line.oldLineNumber : line.newLineNumber;
  }
  
const result: DiffLine[] = [];
  let needsFile = false;

  function takeGap(gap: ExpandableGap) {
    const gapLow = side === 'old' ? gap.oldStart : gap.newStart;
    const gapHigh = side === 'old' ? gap.oldEnd : gap.newEnd;
    const from = Math.max(low, gapLow);
    const to = Math.min(high, gapHigh);
    if (from > to) {
      return;
    }
    if (!baseLines) {
      needsFile = true;
      return;
    }
    const shift = side === 'old' ? 0 : gap.oldStart - gap.newStart;
    const oldFrom = from + shift;
    const oldTo = Math.min(to + shift, baseLines.length);
    result.push(...createContextLines(baseLines, oldFrom, oldTo, gap.newStart - gap.oldStart));
  }

  if (hunks.length === 0) {
    // A file the diff does not change reads the same at the base and the head.
    if (!baseLines) {
      return { lines: [], needsFile: true };
    }
    return { lines: createContextLines(baseLines, low, Math.min(high, baseLines.length), 0), needsFile: false };
  }

  const gaps = computeGaps(hunks, baseLines?.length ?? baseLineCount);
  
function gapAt(position: number) {
    return gaps.find(gap => gap.id === (position === -1 ? 'top' : `between-${position}`));
  }

  const top = gapAt(-1);
  if (top) {
    takeGap(top);
  }
  hunks.forEach((hunk, index) => {
    let last = (side === 'old' ? hunk.oldStart : hunk.newStart) - 1;
    for (const line of hunk.lines) {
      const number = numberOf(line);
      const position = number ?? last + 0.5;
      if (number !== null) {
        last = number;
      }
      // A row of the other side before this side's first line sits at 0.5, still inside a window from line 1.
      if ((position >= low || low === 1) && position <= high) {
        result.push(line);
      }
    }
    const between = gapAt(index);
    if (between) {
      takeGap(between);
    }
  });
  const bottom = gaps.find(gap => gap.id === 'bottom');
  if (bottom) {
    takeGap(bottom);
  } else if (baseLineCount === null && !baseLines) {
    const lastHunk = hunks[hunks.length - 1];
    const lastLine = side === 'old' ? lastHunk.oldStart + lastHunk.oldCount - 1 : lastHunk.newStart + lastHunk.newCount - 1;
    if (high > lastLine && lastHunk.oldStart > 0) {
      needsFile = true;
    }
  }
  return { lines: result, needsFile };
}
