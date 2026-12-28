import { describe, it, expect } from 'vitest'
import type { DiffFile } from '../../shared/parser/index.js'
import { makeComment, makeThread } from '../test/wire.js'
import { isDocPath, isTestPath, resolveFileGroups, summariseGroups } from './file-groups.js'
import { buildFindings } from './findings.js'

describe('resolveFileGroups without the agent’s groups', () => {
  it('groups by the top two directories in diff order, then tests, then docs', () => {
    const groups = resolveFileGroups(
      [
        'packages/server/src/service.ts',
        'packages/ui/src/app.tsx',
        'packages/server/tests/service.test.ts',
        'README.md',
        'packages/server/src/db.ts',
        'docs/setup.txt',
        'src/a.spec.ts',
        'package.json',
        'packages/ui/src/__tests__/x.ts',
        'lib/util.ts',
      ],
      null,
    )

    expect(groups).toEqual([
      {
        title: 'packages/server',
        files: ['packages/server/src/service.ts', 'packages/server/src/db.ts'],
      },
      { title: 'packages/ui', files: ['packages/ui/src/app.tsx'] },
      { title: 'Top level', files: ['package.json'] },
      { title: 'lib', files: ['lib/util.ts'] },
      {
        title: 'Tests',
        files: [
          'packages/server/tests/service.test.ts',
          'src/a.spec.ts',
          'packages/ui/src/__tests__/x.ts',
        ],
      },
      { title: 'Docs', files: ['README.md', 'docs/setup.txt'] },
    ])
  })

  it.each([
    ['tests/a.ts', true],
    ['packages/x/test/a.ts', true],
    ['src/__tests__/a.ts', true],
    ['src/a.test.ts', true],
    ['src/a.spec.tsx', true],
    ['src/contest/a.ts', false],
    ['src/attestation.ts', false],
  ])('takes %s as a test: %s', (path, expected) => {
    expect(isTestPath(path)).toBe(expected)
  })

  it.each([
    ['README.md', true],
    ['docs/a.txt', true],
    ['packages/docs/a.ts', true],
    ['src/mydocs/a.ts', false],
    ['src/a.mdx', false],
  ])('takes %s as a doc: %s', (path, expected) => {
    expect(isDocPath(path)).toBe(expected)
  })
})

describe('resolveFileGroups with the agent’s groups', () => {
  it('keeps them, drops files the diff does not have and empty groups, and puts what they leave out under Other', () => {
    const groups = resolveFileGroups(
      ['a.ts', 'b.ts', 'c.ts', 'd.ts'],
      [
        { title: 'Core', files: ['b.ts', 'gone.ts', 'a.ts'] },
        { title: 'Vanished', files: ['gone.ts'] },
        { title: 'Repeat', files: ['a.ts', 'c.ts'] },
      ],
    )

    expect(groups).toEqual([
      { title: 'Core', files: ['b.ts', 'a.ts'] },
      { title: 'Repeat', files: ['c.ts'] },
      { title: 'Other', files: ['d.ts'] },
    ])
  })

  it("keeps a group's note, and its example only while the example's file is in the group", () => {
    const groups = resolveFileGroups(
      ['a.ts', 'b.ts'],
      [
        {
          title: 'Rename',
          files: ['a.ts', 'b.ts'],
          note: 'Callers switch name.',
          example: { file: 'b.ts', line: 3 },
        },
        { title: 'Gone', files: ['gone.ts'], example: { file: 'gone.ts', line: 1 } },
      ],
    )
    expect(groups).toEqual([
      {
        title: 'Rename',
        files: ['a.ts', 'b.ts'],
        note: 'Callers switch name.',
        example: { file: 'b.ts', line: 3 },
      },
    ])

    expect(
      resolveFileGroups(
        ['a.ts'],
        [{ title: 'Moved', files: ['a.ts', 'gone.ts'], example: { file: 'gone.ts', line: 1 } }],
      ),
    ).toEqual([{ title: 'Moved', files: ['a.ts'] }])
  })

  it('falls back when the agent set none', () => {
    expect(resolveFileGroups(['src/a.ts'], [])).toEqual([{ title: 'src', files: ['src/a.ts'] }])
  })
})

describe('summariseGroups', () => {
  function file(path: string, additions: number, deletions: number) {
    return {
      oldPath: path,
      newPath: path,
      status: 'modified',
      additions,
      deletions,
      isBinary: false,
      hunks: [],
    } as DiffFile
  }

  it('adds up the lines, and names the open findings’ severities most severe first', () => {
    const findings = buildFindings(
      [
        makeThread({ id: 'x', filePath: 'b.ts', comments: [makeComment({ body: 'P3: minor' })] }),
        makeThread({
          id: 'y',
          filePath: 'a.ts',
          comments: [makeComment({ id: 'c2', body: 'P1: major' })],
        }),
        makeThread({
          id: 'z',
          filePath: 'a.ts',
          startLine: 20,
          comments: [makeComment({ id: 'c3', body: 'P3: again' })],
        }),
      ],
      ['P1', 'P2', 'P3'],
      ['a.ts', 'b.ts', 'c.ts'],
    )

    const onPr = buildFindings(
      [
        makeThread({
          id: 'gh',
          filePath: 'c.ts',
          githubCommentId: 1,
          comments: [makeComment({ id: 'c4', body: 'P1: from Copilot' })],
        }),
      ],
      ['P1', 'P2', 'P3'],
      ['a.ts', 'b.ts', 'c.ts'],
    )

    const summary = summariseGroups(
      [
        { title: 'Core', files: ['a.ts', 'b.ts'] },
        { title: 'Quiet', files: ['c.ts'] },
      ],
      [file('a.ts', 10, 2), file('b.ts', 1, 1), file('c.ts', 0, 7)],
      findings,
      entry => entry.newPath,
      { onPr },
    )

    function ids(held: { thread: { id: string } }[]) {
      return held.map(finding => finding.thread.id)
    }

    expect(
      summary.map(({ findings: held, onPr: read, ...rest }) => ({
        ...rest,
        findings: ids(held),
        onPr: ids(read),
      })),
    ).toEqual([
      {
        title: 'Core',
        files: ['a.ts', 'b.ts'],
        lines: 14,
        severities: ['P1', 'P3'],
        hasFinding: true,
        findings: ['y', 'z', 'x'],
        onPr: [],
        dismissed: 0,
        decisions: 0,
        interfaces: 0,
      },
      {
        title: 'Quiet',
        files: ['c.ts'],
        lines: 7,
        severities: [],
        hasFinding: false,
        findings: [],
        onPr: ['gh'],
        dismissed: 0,
        decisions: 0,
        interfaces: 0,
      },
    ])
  })
})
