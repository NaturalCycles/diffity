import { describe, expect, it } from 'vitest'
import { itemsToDecide, originOf, pickActiveTour, reviewProgress } from './review-items.js'
import type { StepFacts, ThreadFacts } from './review-items.js'

const WRITTEN = '2026-12-01T10:00:00.000Z'

function finding(id: string, overrides: Partial<ThreadFacts> = {}): ThreadFacts {
  return {
    id,
    filePath: 'a.ts',
    status: 'open',
    submittedAt: null,
    githubCommentId: null,
    comments: [{ kind: 'review', author: { type: 'agent' }, createdAt: WRITTEN }],
    ...overrides,
  }
}

function step(id: string, kind: StepFacts['kind'], revision: string | null = null): StepFacts {
  return { id, kind, revision, createdAt: WRITTEN }
}

const POSTED = { submittedAt: '2026-12-02T10:00:00.000Z', githubCommentId: 7 }

describe('what there is to decide in a review', () => {
  it.each([
    { name: 'an open finding of the agent', thread: {}, counted: { total: 1, decided: 0 } },
    {
      name: 'one marked not a problem',
      thread: { status: 'dismissed' },
      counted: { total: 1, decided: 1 },
    },
    { name: 'one posted from here', thread: POSTED, counted: { total: 1, decided: 1 } },
    {
      name: 'one posted from here and resolved since',
      thread: { ...POSTED, status: 'resolved' },
      counted: { total: 0, decided: 0 },
    },
    {
      name: 'one brought in from GitHub',
      thread: { githubCommentId: 7 },
      counted: { total: 0, decided: 0 },
    },
    {
      name: 'a comment the reader wrote',
      thread: { comments: [{ kind: 'review', author: { type: 'user' }, createdAt: WRITTEN }] },
      counted: { total: 0, decided: 0 },
    },
    {
      name: 'a conversation with the agent',
      thread: { comments: [{ kind: 'aside', author: { type: 'agent' }, createdAt: WRITTEN }] },
      counted: { total: 0, decided: 0 },
    },
    {
      name: 'the general comment',
      thread: { filePath: '__general__' },
      counted: { total: 0, decided: 0 },
    },
  ] satisfies {
    name: string
    thread: Partial<ThreadFacts>
    counted: { total: number; decided: number }
  }[])('should count $name as $counted', ({ thread, counted }) => {
    expect(reviewProgress([finding('f', thread)], null, new Set()).finding).toEqual(counted)
  })

  it('should count what is decided in each part, not the answers, and the findings that left the queue', () => {
    const threads = [
      finding('first'),
      finding('late'),
      finding('posted', POSTED),
      finding('dismissed', { status: 'dismissed' }),
    ]
    const steps = [
      step('d1', 'decision'),
      step('d2', 'decision'),
      step('i1', 'interface'),
      step('s1', 'stop'),
    ]
    const decided = new Set([
      'step:d1',
      'agreed:step:d1',
      'finding:late',
      'kept:finding:late',
      'step:s1',
      'viewed:a.ts',
    ])
    expect(reviewProgress(threads, { steps }, decided)).toEqual({
      decision: { total: 2, decided: 1 },
      interface: { total: 1, decided: 0 },
      finding: { total: 4, decided: 3 },
    })
  })

  it('should keep the decision on an item under its latest revision', () => {
    const revision = 'abcdef1234567890'
    const items = itemsToDecide([finding('f', { revision })], {
      steps: [step('d', 'decision', revision), step('i', 'interface')],
    })
    expect(items.map(item => item.decidedKey)).toEqual([
      'finding:f@abcdef1',
      'step:d@abcdef1',
      'step:i',
    ])
  })
})

describe('originOf', () => {
  it.each([
    ['a finding not sent anywhere', {}, 'local'],
    ['a thread brought in from GitHub', { githubCommentId: 7 }, 'github'],
    ['a finding posted from here', POSTED, 'posted'],
    [
      'a finding posted before GitHub gave it an id',
      { submittedAt: '2026-12-01T00:00:00Z' },
      'posted',
    ],
  ] as const)('reads %s as %s', (_name, fields, origin) => {
    expect(originOf(finding('f', fields))).toBe(origin)
  })
})

describe('pickActiveTour', () => {
  const older = { id: 'old', createdAt: '2026-08-21T09:00:00.000Z', status: 'ready' }
  const newer = { id: 'new', createdAt: '2026-08-21T11:00:00.000Z', status: 'building' }

  it('takes the most recent walkthrough', () => {
    expect(pickActiveTour([older, newer])?.id).toBe('new')
    expect(pickActiveTour([newer, older])?.id).toBe('new')
  })

  it('includes one that is still being written', () => {
    expect(pickActiveTour([newer])?.id).toBe('new')
  })

  it('returns null when there is none', () => {
    expect(pickActiveTour([])).toBeNull()
    expect(pickActiveTour(undefined)).toBeNull()
  })
})
