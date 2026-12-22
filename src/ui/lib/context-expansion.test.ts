import { describe, it, expect } from 'vitest'
import type { DiffHunk, DiffLine } from '../../shared/parser/index.js'
import {
  computeGaps,
  createContextLines,
  getExpandRange,
  gapForLine,
  canAutoExpand,
  AUTO_EXPAND_GAP_LIMIT,
  excerptLines,
} from './context-expansion.js'
import type { ExpandableGap } from './context-expansion.js'

function makeHunk(
  oldStart: number,
  oldCount: number,
  newStart: number,
  newCount: number,
): DiffHunk {
  return {
    oldStart,
    oldCount,
    newStart,
    newCount,
    header: '',
    lines: [],
  }
}

describe('computeGaps', () => {
  it('returns empty for no hunks', () => {
    expect(computeGaps([], null)).toEqual([])
  })

  it('creates a top gap when first hunk does not start at line 1', () => {
    const hunks = [makeHunk(10, 5, 10, 5)]
    const gaps = computeGaps(hunks, null)

    expect(gaps).toHaveLength(1)
    expect(gaps[0]).toMatchObject({
      id: 'top',
      position: 'top',
      oldStart: 1,
      oldEnd: 9,
      totalLines: 9,
    })
  })

  it('does not create a top gap when first hunk starts at line 1', () => {
    const hunks = [makeHunk(1, 5, 1, 5)]
    const gaps = computeGaps(hunks, null)

    expect(gaps).toHaveLength(0)
  })

  it('creates a between gap for non-adjacent hunks', () => {
    const hunks = [makeHunk(1, 10, 1, 10), makeHunk(50, 5, 50, 5)]
    const gaps = computeGaps(hunks, null)

    expect(gaps).toHaveLength(1)
    expect(gaps[0]).toMatchObject({
      id: 'between-0',
      position: 'between',
      oldStart: 11,
      oldEnd: 49,
      totalLines: 39,
    })
  })

  it('does not create a between gap for adjacent hunks', () => {
    const hunks = [makeHunk(1, 10, 1, 10), makeHunk(11, 5, 11, 5)]
    const gaps = computeGaps(hunks, null)

    expect(gaps).toHaveLength(0)
  })

  it('creates a bottom gap when file has lines after last hunk', () => {
    const hunks = [makeHunk(1, 10, 1, 10)]
    const gaps = computeGaps(hunks, 50)

    expect(gaps).toHaveLength(1)
    expect(gaps[0]).toMatchObject({
      id: 'bottom',
      position: 'bottom',
      oldStart: 11,
      oldEnd: 50,
      totalLines: 40,
    })
  })

  it('does not create a bottom gap when fileLineCount is null', () => {
    const hunks = [makeHunk(1, 10, 1, 10)]
    const gaps = computeGaps(hunks, null)

    expect(gaps).toHaveLength(0)
  })

  it('creates top, between, and bottom gaps together', () => {
    const hunks = [makeHunk(20, 5, 20, 5), makeHunk(50, 5, 50, 5)]
    const gaps = computeGaps(hunks, 100)

    expect(gaps).toHaveLength(3)
    expect(gaps[0].position).toBe('top')
    expect(gaps[1].position).toBe('between')
    expect(gaps[2].position).toBe('bottom')
  })

  it('creates multiple between gaps for multiple non-adjacent hunks', () => {
    const hunks = [makeHunk(1, 5, 1, 5), makeHunk(20, 5, 20, 5), makeHunk(50, 5, 50, 5)]
    const gaps = computeGaps(hunks, null)

    expect(gaps).toHaveLength(2)
    expect(gaps[0].id).toBe('between-0')
    expect(gaps[0].oldStart).toBe(6)
    expect(gaps[0].oldEnd).toBe(19)
    expect(gaps[1].id).toBe('between-1')
    expect(gaps[1].oldStart).toBe(25)
    expect(gaps[1].oldEnd).toBe(49)
  })
})

describe('createContextLines', () => {
  const fileLines = Array.from({ length: 100 }, (_, i) => `line ${i + 1}`)

  it('creates context lines for a given range', () => {
    const lines = createContextLines(fileLines, 5, 8, 0)

    expect(lines).toHaveLength(4)
    expect(lines[0]).toMatchObject({
      type: 'context',
      content: 'line 5',
      oldLineNumber: 5,
      newLineNumber: 5,
    })
    expect(lines[3]).toMatchObject({
      type: 'context',
      content: 'line 8',
      oldLineNumber: 8,
      newLineNumber: 8,
    })
  })

  it('applies new line number offset', () => {
    const lines = createContextLines(fileLines, 5, 7, 3)

    expect(lines[0]).toMatchObject({ oldLineNumber: 5, newLineNumber: 8 })
    expect(lines[2]).toMatchObject({ oldLineNumber: 7, newLineNumber: 10 })
  })

  it('handles single line range', () => {
    const lines = createContextLines(fileLines, 10, 10, 0)

    expect(lines).toHaveLength(1)
    expect(lines[0].content).toBe('line 10')
  })

  it('returns empty string for out-of-bounds lines', () => {
    const lines = createContextLines(['a', 'b'], 3, 3, 0)

    expect(lines).toHaveLength(1)
    expect(lines[0].content).toBe('')
  })
})

describe('getExpandRange', () => {
  const gap: ExpandableGap = {
    id: 'between-0',
    position: 'between',
    oldStart: 20,
    oldEnd: 100,
    newStart: 20,
    newEnd: 100,
    totalLines: 81,
  }

  const noExpansion = { fromTop: 0, fromBottom: 0 }

  describe('direction: all', () => {
    it('returns the full remaining range', () => {
      const range = getExpandRange(gap, 'all', noExpansion)

      expect(range).toEqual({ oldStart: 20, oldEnd: 100 })
    })

    it('returns the remaining range after partial expansion', () => {
      const range = getExpandRange(gap, 'all', { fromTop: 10, fromBottom: 5 })

      expect(range).toEqual({ oldStart: 30, oldEnd: 95 })
    })
  })

  describe('direction: down (expand from top of gap)', () => {
    it('returns a chunk from the start of the gap', () => {
      const range = getExpandRange(gap, 'down', noExpansion)

      expect(range).toEqual({ oldStart: 20, oldEnd: 39 })
    })

    it('continues from where previous expansion left off', () => {
      const range = getExpandRange(gap, 'down', { fromTop: 20, fromBottom: 0 })

      expect(range).toEqual({ oldStart: 40, oldEnd: 59 })
    })

    it('clamps to remaining end', () => {
      const range = getExpandRange(gap, 'down', { fromTop: 70, fromBottom: 0 })

      expect(range).toEqual({ oldStart: 90, oldEnd: 100 })
    })
  })

  describe('direction: up (expand from bottom of gap)', () => {
    it('returns a chunk from the end of the gap', () => {
      const range = getExpandRange(gap, 'up', noExpansion)

      expect(range).toEqual({ oldStart: 81, oldEnd: 100 })
    })

    it('continues from where previous expansion left off', () => {
      const range = getExpandRange(gap, 'up', { fromTop: 0, fromBottom: 20 })

      expect(range).toEqual({ oldStart: 61, oldEnd: 80 })
    })

    it('clamps to remaining start', () => {
      const range = getExpandRange(gap, 'up', { fromTop: 0, fromBottom: 70 })

      expect(range).toEqual({ oldStart: 20, oldEnd: 30 })
    })
  })

  describe('edge cases', () => {
    it('returns null when fully expanded', () => {
      const range = getExpandRange(gap, 'down', { fromTop: 81, fromBottom: 0 })

      expect(range).toBeNull()
    })

    it('returns null when top and bottom overlap', () => {
      const range = getExpandRange(gap, 'up', { fromTop: 50, fromBottom: 40 })

      expect(range).toBeNull()
    })

    it('expands all when remaining fits in one chunk', () => {
      const smallGap: ExpandableGap = { ...gap, oldStart: 20, oldEnd: 30, totalLines: 11 }

      const rangeDown = getExpandRange(smallGap, 'down', noExpansion)
      expect(rangeDown).toEqual({ oldStart: 20, oldEnd: 30 })

      const rangeUp = getExpandRange(smallGap, 'up', noExpansion)
      expect(rangeUp).toEqual({ oldStart: 20, oldEnd: 30 })
    })

    it('handles top gap expanding upward', () => {
      const topGap: ExpandableGap = {
        id: 'top',
        position: 'top',
        oldStart: 1,
        oldEnd: 50,
        newStart: 1,
        newEnd: 50,
        totalLines: 50,
      }

      const range = getExpandRange(topGap, 'up', noExpansion)

      expect(range).toEqual({ oldStart: 31, oldEnd: 50 })
    })

    it('handles bottom gap expanding downward', () => {
      const bottomGap: ExpandableGap = {
        id: 'bottom',
        position: 'bottom',
        oldStart: 80,
        oldEnd: 120,
        newStart: 80,
        newEnd: 120,
        totalLines: 41,
      }

      const range = getExpandRange(bottomGap, 'down', noExpansion)

      expect(range).toEqual({ oldStart: 80, oldEnd: 99 })
    })

    it('handles simultaneous expansion from both directions', () => {
      const rangeDown = getExpandRange(gap, 'down', { fromTop: 20, fromBottom: 20 })
      expect(rangeDown).toEqual({ oldStart: 40, oldEnd: 59 })

      const rangeUp = getExpandRange(gap, 'up', { fromTop: 20, fromBottom: 20 })
      expect(rangeUp).toEqual({ oldStart: 61, oldEnd: 80 })
    })
  })
})

describe('gapForLine', () => {
  const gaps = [
    {
      id: 'top',
      position: 'top' as const,
      oldStart: 1,
      oldEnd: 9,
      newStart: 1,
      newEnd: 9,
      totalLines: 9,
    },
    {
      id: 'between-0',
      position: 'between' as const,
      oldStart: 13,
      oldEnd: 39,
      newStart: 13,
      newEnd: 39,
      totalLines: 27,
    },
  ]

  // A walkthrough stop can point at unchanged code, which lives in a gap rather than a hunk.
  it('finds the gap holding a line', () => {
    expect(gapForLine(gaps, 20)?.id).toBe('between-0')
    expect(gapForLine(gaps, 5)?.id).toBe('top')
  })

  it('includes the gap boundaries', () => {
    expect(gapForLine(gaps, 13)?.id).toBe('between-0')
    expect(gapForLine(gaps, 39)?.id).toBe('between-0')
  })

  it('returns nothing for a line the diff already renders', () => {
    expect(gapForLine(gaps, 41)).toBeNull()
    expect(gapForLine(gaps, 11)).toBeNull()
  })
})

describe('canAutoExpand', () => {
  function gap(totalLines: number) {
    return {
      id: 'g',
      position: 'between' as const,
      oldStart: 1,
      oldEnd: totalLines,
      newStart: 1,
      newEnd: totalLines,
      totalLines,
    }
  }

  // Reaching a stop in the middle of a gap means expanding the whole gap, so a huge one is left
  // alone rather than loading a thousand lines nobody asked for.
  it('expands a gap small enough to be worth it', () => {
    expect(canAutoExpand(gap(1))).toBe(true)
    expect(canAutoExpand(gap(AUTO_EXPAND_GAP_LIMIT))).toBe(true)
  })

  it('leaves a large gap alone', () => {
    expect(canAutoExpand(gap(AUTO_EXPAND_GAP_LIMIT + 1))).toBe(false)
  })
})

describe('excerptLines', () => {
  function line(
    type: DiffLine['type'],
    content: string,
    oldLineNumber: number | null,
    newLineNumber: number | null,
  ): DiffLine {
    return { type, content, oldLineNumber, newLineNumber }
  }

  // Base has 30 lines; the hunk replaces line 10 and inserts one line after it.
  const hunk: DiffHunk = {
    header: '@@ -8,5 +8,6 @@',
    oldStart: 8,
    oldCount: 5,
    newStart: 8,
    newCount: 6,
    lines: [
      line('context', 'l8', 8, 8),
      line('context', 'l9', 9, 9),
      line('delete', 'l10', 10, null),
      line('add', 'l10 changed', null, 10),
      line('add', 'inserted', null, 11),
      line('context', 'l11', 11, 12),
      line('context', 'l12', 12, 13),
    ],
  }
  const base = Array.from({ length: 30 }, (_, i) => `l${i + 1}`)

  function show(lines: DiffLine[]) {
    return lines.map(
      entry => `${entry.type[0]}${entry.oldLineNumber ?? '-'}/${entry.newLineNumber ?? '-'}`,
    )
  }

  it('takes the range and its context from the hunk, keeping the deletion where it falls', () => {
    const { lines, needsFile } = excerptLines([hunk], 'new', 10, 11, 1, 1, null, 30)
    expect(needsFile).toBe(false)
    expect(show(lines)).toEqual(['c9/9', 'd10/-', 'a-/10', 'a-/11', 'c11/12'])
  })

  it('asks for the file when the context reaches past the hunk, and fills it from the base once given', () => {
    expect(excerptLines([hunk], 'new', 10, 10, 3, 4, null, 30).needsFile).toBe(true)

    const { lines, needsFile } = excerptLines([hunk], 'new', 10, 10, 3, 4, base, 30)
    expect(needsFile).toBe(false)
    expect(show(lines)).toEqual([
      'c7/7',
      'c8/8',
      'c9/9',
      'd10/-',
      'a-/10',
      'a-/11',
      'c11/12',
      'c12/13',
      'c13/14',
    ])
    expect(lines.at(-1)?.content).toBe('l13')
  })

  it('shows unchanged lines away from any hunk from the base, at their new numbers', () => {
    const { lines } = excerptLines([hunk], 'new', 20, 20, 1, 1, base, 30)
    expect(show(lines)).toEqual(['c18/19', 'c19/20', 'c20/21'])
    expect(lines.map(entry => entry.content)).toEqual(['l18', 'l19', 'l20'])
  })

  it('stops at the file’s ends', () => {
    expect(show(excerptLines([hunk], 'new', 1, 1, 3, 1, base, 30).lines)).toEqual(['c1/1', 'c2/2'])
    expect(show(excerptLines([hunk], 'new', 31, 31, 0, 5, base, 30).lines)).toEqual(['c30/31'])
  })

  it('reads the old side by old numbers, keeping the additions where they fall', () => {
    expect(show(excerptLines([hunk], 'old', 10, 10, 0, 1, null, 30).lines)).toEqual([
      'd10/-',
      'a-/10',
      'a-/11',
      'c11/12',
    ])
  })

  it('needs the file for a file the diff does not change, and then reads it as it is', () => {
    expect(excerptLines([], 'new', 5, 5, 1, 1, null, null)).toEqual({ lines: [], needsFile: true })
    expect(show(excerptLines([], 'new', 5, 5, 1, 1, base, null).lines)).toEqual([
      'c4/4',
      'c5/5',
      'c6/6',
    ])
  })

  it('keeps a replacement’s deletions in a window from the first line, and only there', () => {
    const replaced: DiffHunk = {
      header: '@@ -1,3 +1,3 @@',
      oldStart: 1,
      oldCount: 3,
      newStart: 1,
      newCount: 3,
      lines: [
        line('delete', 'old', 1, null),
        line('add', 'new', null, 1),
        line('context', 'l2', 2, 2),
        line('context', 'l3', 3, 3),
      ],
    }
    expect(show(excerptLines([replaced], 'new', 1, 1, 0, 1, null, 3).lines)).toEqual([
      'd1/-',
      'a-/1',
      'c2/2',
    ])
    expect(show(excerptLines([replaced], 'new', 1, 1, 3, 0, null, 3).lines)).toEqual([
      'd1/-',
      'a-/1',
    ])
    expect(show(excerptLines([replaced], 'new', 2, 2, 0, 1, null, 3).lines)).toEqual([
      'c2/2',
      'c3/3',
    ])
  })

  it('keeps an insertion above the first line in an old-side window from line 1', () => {
    const inserted: DiffHunk = {
      header: '@@ -1,2 +1,3 @@',
      oldStart: 1,
      oldCount: 2,
      newStart: 1,
      newCount: 3,
      lines: [
        line('add', 'top', null, 1),
        line('context', 'l1', 1, 2),
        line('context', 'l2', 2, 3),
      ],
    }
    expect(show(excerptLines([inserted], 'old', 1, 1, 0, 0, null, 2).lines)).toEqual([
      'a-/1',
      'c1/2',
    ])
  })

  it('needs nothing more for an added file', () => {
    const added: DiffHunk = {
      header: '@@ -0,0 +1,2 @@',
      oldStart: 0,
      oldCount: 0,
      newStart: 1,
      newCount: 2,
      lines: [line('add', 'a', null, 1), line('add', 'b', null, 2)],
    }
    expect(excerptLines([added], 'new', 1, 1, 3, 10, null, null)).toEqual({
      lines: added.lines,
      needsFile: false,
    })
  })
})
