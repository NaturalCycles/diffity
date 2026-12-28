import { describe, it, expect } from 'vitest'
import type { TourStep } from '../../shared/api/index.js'
import { makeComment, makeThread } from '../test/wire.js'
import type { Coverage } from './coverage.js'
import { coverageSentence, fileCoverage, notShownByGroup } from './coverage.js'
import { buildFindings } from './findings.js'
import { buildFlowItems } from './flow-items.js'
import type { TourFileStop } from './tour-order.js'

/** In an order other than the alphabet's, as the walkthrough can put them. */
const paths = ['src/run.ts', 'src/api.ts', 'src/extra.ts', 'tests/run.test.ts', 'docs/run.md']

const groups = [
  { title: 'Running', files: ['src/extra.ts', 'src/run.ts', 'src/api.ts'] },
  { title: 'Around it', files: ['docs/run.md', 'tests/run.test.ts'] },
]

const stops = new Map<string, TourFileStop>([
  ['src/extra.ts', { position: 1, count: 1, annotation: 'Only renames.', body: '' }],
  ['docs/run.md', { position: 2, count: 1, annotation: '', body: '' }],
])

const items = buildFlowItems(findingsOn('src/run.ts'), {
  id: 'tour',
  sessionId: 's',
  topic: '',
  body: '',
  status: 'ready',
  createdAt: '',
  steps: [step('api', 'src/api.ts', 'interface'), step('extra', 'src/extra.ts', 'stop')],
})

describe('fileCoverage', () => {
  it.each<{ name: string; gone: string[]; viewed: string[]; expected: Coverage }>([
    {
      name: 'should count the files with an item, and give the rest their group and note in the order of the paths',
      gone: [],
      viewed: [],
      expected: {
        files: 5,
        byStep: 2,
        viewedOnly: 0,
        notShown: [
          { path: 'src/extra.ts', group: 'Running', note: 'Only renames.' },
          { path: 'tests/run.test.ts', group: 'Around it', note: null },
          { path: 'docs/run.md', group: 'Around it', note: null },
        ],
      },
    },
    {
      name: 'should count the file of a finding that left the queue as shown by a step',
      gone: ['tests/run.test.ts'],
      viewed: [],
      expected: {
        files: 5,
        byStep: 3,
        viewedOnly: 0,
        notShown: [
          { path: 'src/extra.ts', group: 'Running', note: 'Only renames.' },
          { path: 'docs/run.md', group: 'Around it', note: null },
        ],
      },
    },
    {
      name: 'should leave out a file marked viewed, and count one that a step shows too only once',
      gone: [],
      viewed: ['docs/run.md', 'src/run.ts'],
      expected: {
        files: 5,
        byStep: 2,
        viewedOnly: 1,
        notShown: [
          { path: 'src/extra.ts', group: 'Running', note: 'Only renames.' },
          { path: 'tests/run.test.ts', group: 'Around it', note: null },
        ],
      },
    },
    {
      name: 'should ignore a finding and a mark on files the diff does not have',
      gone: ['src/gone.ts'],
      viewed: ['src/also-gone.ts', 'src/extra.ts', 'tests/run.test.ts', 'docs/run.md'],
      expected: { files: 5, byStep: 2, viewedOnly: 3, notShown: [] },
    },
  ])('$name', ({ gone, viewed, expected }) => {
    expect(
      fileCoverage({
        paths,
        items,
        findingsGone: findingsOn(...gone),
        viewedFiles: new Set(viewed),
        groups,
        stops,
      }),
    ).toEqual(expected)
  })
})

describe('notShownByGroup', () => {
  it('should put the files of a group together, with the groups in the order of their first file', () => {
    const [a, b, c] = ['a.ts', 'b.ts', 'c.ts'].map((path, index) => ({
      path,
      group: index === 1 ? 'Tests' : 'Running',
      note: null,
    }))

    expect(notShownByGroup([a, b, c])).toEqual([
      ['Running', [a, c]],
      ['Tests', [b]],
    ])
  })
})

describe('coverageSentence', () => {
  it.each([
    [33, 9, 0, 'The steps show parts of 9 of 33 files.'],
    [33, 9, 2, 'The steps show parts of 9 of 33 files, and you marked 2 more viewed.'],
    [33, 0, 0, 'The steps show parts of 0 of 33 files.'],
    [33, 9, 24, 'All 33 files are covered by a step or marked viewed.'],
    [1, 0, 0, 'The steps show parts of 0 of 1 file.'],
    [1, 1, 0, 'The 1 file is covered by a step or marked viewed.'],
  ])('should say of %i files, %i by a step and %i viewed: %s', (files, byStep, viewed, text) => {
    const notShown = Array.from({ length: files - byStep - viewed }, (_, index) => ({
      path: `src/${index}.ts`,
      group: 'src',
      note: null,
    }))
    expect(coverageSentence({ files, byStep, viewedOnly: viewed, notShown })).toBe(text)
  })
})

function findingsOn(...files: string[]) {
  return buildFindings(
    files.map(filePath =>
      makeThread({ id: filePath, filePath, comments: [makeComment({ body: 'P2: Check this.' })] }),
    ),
    ['P1', 'P2'],
    paths,
  )
}

function step(id: string, filePath: string, kind: TourStep['kind']): TourStep {
  return {
    id,
    tourId: 'tour',
    sortOrder: 1,
    filePath,
    startLine: 1,
    endLine: 2,
    body: '',
    annotation: id,
    kind,
    createdAt: '',
  }
}
