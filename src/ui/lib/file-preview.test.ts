import { describe, it, expect } from 'vitest'
import { parseDiff } from '../../shared/parser/index.js'
import type { DiffFile, DiffLineType } from '../../shared/parser/index.js'
import { IN_PLACE_LINE_LIMIT, changeLines, opensInPlace } from './file-preview.js'

const RAW_DIFF = `diff --git a/src/a.ts b/src/a.ts
index 1111111..2222222 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,5 +1,6 @@
 const a = 1;
-if (de.isEmpty()) {
+if (!de.hasLoggedData()) {
   run();
+  log();
 }
 const z = 2;
@@ -20,3 +21,3 @@
 const m = 1;
-const n = 2;
+const n = 3;
 const o = 4;
@@ -40,4 +41,4 @@
 const p = 1;
-const q = 2;
-const r = 3;
+const q = 20;
+const r = 30;
 const s = 4;
`

const [file] = parseDiff(RAW_DIFF).files

function sized(additions: number, deletions: number, overrides: Partial<DiffFile> = {}): DiffFile {
  return { ...file, additions, deletions, ...overrides }
}

describe('opensInPlace', () => {
  it.each([
    ['a small change', sized(3, 2), true],
    ['exactly at the limit', sized(IN_PLACE_LINE_LIMIT - 10, 10), true],
    ['one line over the limit', sized(IN_PLACE_LINE_LIMIT - 10, 11), false],
    ['a binary file', sized(0, 0, { isBinary: true }), false],
    ['a rename with no hunks', sized(0, 0, { hunks: [], status: 'renamed' }), false],
    ['a file the diff does not have', undefined, false],
  ])('%s: %s', (_case, entry, expected) => {
    expect(opensInPlace(entry)).toBe(expected)
  })
})

describe('changeLines', () => {
  function shown(start: number, end: number) {
    return (
      changeLines(file.hunks, start, end)?.map(
        line => `${LINE_PREFIXES[line.type]}${line.content}`,
      ) ?? null
    )
  }

  it('keeps the removed lines of the change, with no context around it', () => {
    expect(shown(2, 2)).toEqual(['-if (de.isEmpty()) {', '+if (!de.hasLoggedData()) {'])
    expect(shown(22, 22)).toEqual(['-const n = 2;', '+const n = 3;'])
  })

  it('keeps all the removed lines of a replacement for any of the lines that replaced them', () => {
    expect(shown(43, 43)).toEqual(['-const q = 2;', '-const r = 3;', '+const r = 30;'])
    expect(shown(42, 43)).toEqual([
      '-const q = 2;',
      '-const r = 3;',
      '+const q = 20;',
      '+const r = 30;',
    ])
    expect(shown(44, 44)).toEqual([' const s = 4;'])
  })

  it('takes the unchanged lines inside the range', () => {
    expect(shown(2, 4)).toEqual([
      '-if (de.isEmpty()) {',
      '+if (!de.hasLoggedData()) {',
      '   run();',
      '+  log();',
    ])
  })

  it('is null for lines outside the hunks', () => {
    expect(shown(10, 10)).toBeNull()
    expect(shown(6, 8)).toBeNull()
  })
})

const LINE_PREFIXES: Record<DiffLineType, string> = { add: '+', delete: '-', context: ' ' }
