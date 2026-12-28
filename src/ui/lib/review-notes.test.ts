import { describe, it, expect } from 'vitest'
import type { ReviewProgress } from './flow-items.js'
import { approveSentence, decidedSentence } from './review-notes.js'

type Part = [decided: number, total: number]

describe('decidedSentence', () => {
  it.each<[string, Part, Part, Part, string | null]>([
    [
      'every part',
      [3, 3],
      [2, 5],
      [0, 4],
      'You decided 3 of 3 findings, 2 of 5 decisions, and 0 of 4 interface changes.',
    ],
    [
      'two parts',
      [1, 1],
      [0, 0],
      [1, 2],
      'You decided 1 of 1 finding and 1 of 2 interface changes.',
    ],
    ['one part', [0, 0], [0, 1], [0, 0], 'You decided 0 of 1 decision.'],
    ['nothing to decide', [0, 0], [0, 0], [0, 0], null],
  ])(
    'should name the parts that have items, with %s',
    (_, findings, decisions, interfaces, text) => {
      expect(decidedSentence(progress(findings, decisions, interfaces))).toBe(text)
    },
  )
})

describe('approveSentence', () => {
  it.each<{ open: string; parts: [Part, Part, Part]; files: number; text: string | null }>([
    {
      open: 'everything',
      parts: [
        [0, 3],
        [2, 5],
        [0, 4],
      ],
      files: 24,
      text: 'You approve with 3 findings, 3 decisions, and 4 interface changes undecided, and 24 files not shown.',
    },
    {
      open: 'two parts and one file',
      parts: [
        [1, 2],
        [5, 5],
        [3, 4],
      ],
      files: 1,
      text: 'You approve with 1 finding and 1 interface change undecided, and 1 file not shown.',
    },
    {
      open: 'one part',
      parts: [
        [3, 3],
        [4, 5],
        [0, 0],
      ],
      files: 0,
      text: 'You approve with 1 decision undecided.',
    },
    {
      open: 'only files',
      parts: [
        [3, 3],
        [5, 5],
        [4, 4],
      ],
      files: 24,
      text: 'You approve with 24 files not shown.',
    },
    {
      open: 'nothing',
      parts: [
        [3, 3],
        [5, 5],
        [0, 0],
      ],
      files: 0,
      text: null,
    },
  ])('should name what is open: $open', ({ parts, files, text }) => {
    expect(approveSentence(progress(...parts), files)).toBe(text)
  })
})

function progress(finding: Part, decision: Part, interfaces: Part): ReviewProgress {
  const [findings, decisions, changes] = [finding, decision, interfaces].map(
    ([decided, total]) => ({ decided, total }),
  )
  return { finding: findings, decision: decisions, interface: changes }
}
