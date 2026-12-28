import { describe, expect, it } from 'vitest'
import type { PrReview } from '../../shared/api/index.js'
import { latestVerdicts } from './pr-people.js'

const PEOPLE = { author: 'dana-k', reader: 'regular', guest: false }

function review(author: string, state: string, day: number, body = ''): PrReview {
  return {
    author,
    isBot: author.endsWith('[bot]'),
    state,
    body,
    submittedAt: `2026-12-0${day}T00:00:00Z`,
  }
}

/** Each verdict as "who state day: texts". */
function verdicts(reviews: PrReview[]): string[] {
  return latestVerdicts(reviews, PEOPLE).map(({ review: standing, own, texts }) =>
    [
      `${own ? 'you' : standing.author} ${standing.state} ${standing.submittedAt.slice(9, 10)}`,
      ...texts,
    ].join(' | '),
  )
}

describe('the verdicts of the reviewers', () => {
  it.each([
    {
      name: 'the latest verdict of each reviewer, the latest first',
      reviews: [
        review('carol', 'CHANGES_REQUESTED', 1, 'Please add a test.'),
        review('sam', 'APPROVED', 2),
        review('carol', 'APPROVED', 3),
      ],
      expected: ['carol APPROVED 3', 'sam APPROVED 2'],
    },
    {
      name: 'a verdict that a later comment does not take back, with the text of that comment',
      reviews: [
        review('sam', 'CHANGES_REQUESTED', 1, 'Please add a test.'),
        review('Sam', 'COMMENTED', 2),
        review('sam', 'COMMENTED', 3, 'The test is still missing.'),
      ],
      expected: ['sam CHANGES_REQUESTED 1 | Please add a test. | The test is still missing.'],
    },
    {
      name: 'the latest comment with a text of a reviewer without a verdict',
      reviews: [
        review('lee', 'COMMENTED', 1, 'First.'),
        review('lee', 'COMMENTED', 2, 'Second.'),
        review('lee', 'COMMENTED', 3),
      ],
      expected: ['lee COMMENTED 2 | Second.'],
    },
    {
      name: 'a reviewer who commented on the lines only',
      reviews: [review('lee', 'COMMENTED', 1), review('lee', 'COMMENTED', 2)],
      expected: ['lee COMMENTED 2'],
    },
    {
      name: 'the reader as you, and never the author, whose replies GitHub lists as reviews',
      reviews: [review('Regular', 'APPROVED', 1), review('Dana-K', 'COMMENTED', 2, 'Fixed.')],
      expected: ['you APPROVED 1'],
    },
  ])('should be $name', ({ reviews, expected }) => {
    expect(verdicts(reviews)).toEqual(expected)
  })
})
