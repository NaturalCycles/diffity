import { describe, it, expect } from 'vitest'
import type { Tour, TourStep } from '../../shared/api/index.js'
import { makeComment, makeThread } from '../test/wire.js'
import { buildFindings } from './findings.js'
import {
  agentAnswers,
  answerChanges,
  answerTo,
  asidesAt,
  buildFlowItems,
  countFlowItems,
  firstItemKey,
  firstToDecideKey,
  nextItemKey,
  nextToDecideKey,
  positionOf,
  previousItemKey,
  questionOn,
  stepThreads,
  threadsOnPr,
} from './flow-items.js'
import type { FlowItemKind, KnownAnswer } from './flow-items.js'
import { resolveMode } from './review-mode.js'

function step(id: string, sortOrder: number, kind: TourStep['kind'], annotation = id): TourStep {
  return {
    id,
    tourId: 'tour',
    sortOrder,
    filePath: 'a.ts',
    startLine: sortOrder,
    endLine: sortOrder + 1,
    body: '',
    annotation,
    kind,
    createdAt: '',
  }
}

function tour(steps: TourStep[], status: Tour['status'] = 'ready'): Tour {
  return {
    id: 'tour',
    sessionId: 's',
    topic: 'Walkthrough',
    body: '',
    status,
    createdAt: '',
    steps,
  }
}

const findings = buildFindings(
  [
    makeThread({ id: 'late', startLine: 30, comments: [makeComment({ body: 'P2: second.' })] }),
    makeThread({
      id: 'first',
      startLine: 3,
      endLine: 5,
      comments: [makeComment({ id: 'c2', body: 'P1: first. More.' })],
    }),
  ],
  ['P1', 'P2'],
  ['src/a.ts'],
)

const walkthrough = tour([
  step('i1', 4, 'interface'),
  step('d2', 3, 'decision'),
  step('s1', 1, 'stop'),
  step('d1', 2, 'decision'),
])

const items = buildFlowItems(findings, walkthrough)

describe('buildFlowItems', () => {
  it('queues the decisions, then the interface changes, then the findings, leaving out reading stops', () => {
    expect(items.map(item => item.key)).toEqual([
      'step:d1',
      'step:d2',
      'step:i1',
      'finding:first',
      'finding:late',
    ])
    expect(items[0]).toMatchObject({
      kind: 'decision',
      filePath: 'a.ts',
      startLine: 2,
      endLine: 3,
      title: 'd1',
    })
    expect(items[3]).toMatchObject({
      kind: 'finding',
      filePath: 'src/a.ts',
      side: 'new',
      startLine: 3,
      endLine: 5,
      title: 'first.',
    })
  })

  it.each([
    [
      ['finding', 'decision', 'interface'],
      ['finding:first', 'finding:late', 'step:d1', 'step:d2', 'step:i1'],
    ],
    [
      ['interface', 'finding', 'decision'],
      ['step:i1', 'finding:first', 'finding:late', 'step:d1', 'step:d2'],
    ],
    [
      ['finding', 'interface', 'decision'],
      ['finding:first', 'finding:late', 'step:i1', 'step:d1', 'step:d2'],
    ],
  ] satisfies [FlowItemKind[], string[]][])(
    'queues the sections in the order %j',
    (order, keys) => {
      const ordered = buildFlowItems(findings, walkthrough, order)
      expect(ordered.map(item => item.key)).toEqual(keys)
      expect(nextItemKey(ordered, null)).toBe(keys[0])
      expect(previousItemKey(ordered, 'finding:first')).toBe(
        order[0] === 'finding' ? null : keys[keys.indexOf('finding:first') - 1],
      )
      expect(positionOf(ordered, 'step:d2')).toEqual({ index: 2, total: 2 })
    },
  )

  it('finds the next item still to decide after one, past the decided ones, and none past the last', () => {
    expect(nextToDecideKey(items, 'step:d2', new Set(['step:i1']))).toBe('finding:first')
    expect(nextToDecideKey(items, 'step:d2', new Set())).toBe('step:i1')
    expect(nextToDecideKey(items, 'finding:first', new Set(['finding:late']))).toBeNull()
    expect(nextToDecideKey(items, 'finding:late', new Set())).toBeNull()
  })

  it('names a step without a title by its file', () => {
    expect(buildFlowItems([], tour([step('d', 1, 'decision', '')]))[0].title).toBe('a.ts')
  })

  it('has only the findings without a walkthrough', () => {
    expect(buildFlowItems(findings, null).map(item => item.kind)).toEqual(['finding', 'finding'])
  })
})

describe('findings to decide on, and threads already on the pull request', () => {
  const mixed = buildFindings(
    [
      makeThread({ id: 'local', comments: [makeComment({ body: 'P2: ours.' })] }),
      makeThread({
        id: 'posted',
        submittedAt: '2026-12-02T00:00:00Z',
        comments: [makeComment({ body: 'P2: sent.' })],
      }),
      makeThread({
        id: 'copilot',
        githubCommentId: 1,
        comments: [makeComment({ body: 'P1: theirs.', author: { name: 'Copilot', type: 'user' } })],
      }),
      makeThread({
        id: 'author',
        githubCommentId: 2,
        comments: [makeComment({ body: 'Done.', author: { name: 'Octo', type: 'user' } })],
      }),
    ],
    ['P1', 'P2', 'P3'],
    ['src/a.ts'],
  )

  it('should queue only the local ones and list the rest for reading', () => {
    expect(buildFlowItems(mixed, null).map(item => item.key)).toEqual(['finding:local'])
    expect(threadsOnPr(mixed).map(finding => finding.thread.id)).toEqual([
      'copilot',
      'posted',
      'author',
    ])
  })
})

describe('moving through the queue', () => {
  it('goes forward and back, and stops at the ends', () => {
    expect(nextItemKey(items, null)).toBe('step:d1')
    expect(nextItemKey(items, 'step:i1')).toBe('finding:first')
    expect(nextItemKey(items, 'finding:late')).toBeNull()
    expect(previousItemKey(items, 'finding:first')).toBe('step:i1')
    expect(previousItemKey(items, 'step:d1')).toBeNull()
    expect(previousItemKey(items, 'missing')).toBeNull()
  })

  it('finds the start of each part, and where an item stands in its part', () => {
    expect(firstItemKey(items, 'decision')).toBe('step:d1')
    expect(firstItemKey(buildFlowItems(findings, null), 'interface')).toBeNull()
    expect(positionOf(items, 'step:d2')).toEqual({ index: 2, total: 2 })
    expect(positionOf(items, 'finding:first')).toEqual({ index: 1, total: 2 })
    expect(positionOf(items, 'missing')).toBeNull()
  })

  it('counts each part and what is decided', () => {
    expect(countFlowItems(items, new Set(['finding:late', 'step:i1', 'step:gone']))).toEqual({
      findings: 2,
      decisions: 2,
      interfaces: 1,
      decided: 2,
    })
  })
})

describe('the answer on an item', () => {
  const [item] = items

  it.each([
    ['nothing is decided', [], null],
    ['only another item is answered', ['step:d2', 'agreed:step:d2'], null],
    ['its answer is left without its decided key', ['agreed:step:d1'], null],
    ['it was decided before answers were kept', ['step:d1'], 'decided'],
    ['the reader agreed', ['step:d1', 'agreed:step:d1'], 'agreed'],
    ['the reader questioned the author', ['step:d1', 'questioned:step:d1'], 'questioned'],
    ['the reader kept it', ['step:d1', 'kept:step:d1'], 'kept'],
  ] satisfies [string, string[], KnownAnswer | null][])(
    'should be read when %s',
    (_case, decided, expected) => {
      expect(answerTo(item, new Set(decided))).toBe(expected)
    },
  )

  it.each([
    [null, []],
    ['decided', ['step:d1']],
    ['agreed', ['step:d1', 'agreed:step:d1']],
    ['questioned', ['step:d1', 'questioned:step:d1']],
    ['kept', ['step:d1', 'kept:step:d1']],
  ] satisfies [KnownAnswer | null, string[]][])(
    'should replace every other one: %s',
    (answer, keys) => {
      const decided = new Set(['step:d1', 'agreed:step:d1', 'questioned:step:d1', 'kept:step:d1'])
      for (const [key, isDecided] of answerChanges(item.decidedKey, answer)) {
        if (isDecided) {
          decided.add(key)
        } else {
          decided.delete(key)
        }
      }
      expect(answerTo(item, decided)).toBe(answer)
      expect([...decided]).toEqual(keys)
    },
  )
})

describe('coming back to a review', () => {
  it.each([
    ['nothing decided', [], undefined, 'step:d1'],
    ['the first ones decided', ['step:d1', 'step:d2'], undefined, 'step:i1'],
    ['a later one decided', ['step:d2'], undefined, 'step:d1'],
    ['one part, with items before it', [], 'finding', 'finding:first'],
    ['one part, partly decided', ['finding:first'], 'finding', 'finding:late'],
    ['one part, all decided', ['step:i1'], 'interface', null],
    ['everything decided', items.map(item => item.decidedKey), undefined, null],
  ] satisfies [string, string[], FlowItemKind | undefined, string | null][])(
    'should start at the first item still to decide: %s',
    (_case, decided, kind, expected) => {
      expect(firstToDecideKey(items, new Set(decided), kind)).toBe(expected)
    },
  )
})

describe('questionOn', () => {
  const asked = makeThread({
    id: 'asked',
    filePath: 'a.ts',
    startLine: 2,
    endLine: 3,
    createdAt: '2026-12-02T00:00:00Z',
    comments: [makeComment({ body: 'Why?', author: { name: 'You', type: 'user' } })],
  })
  const agents = { ...asked, comments: [makeComment({ body: 'P2: x.' })] }
  const aside = { ...asked, comments: [{ ...asked.comments[0], kind: 'aside' as const }] }
  const earlier = {
    ...asked,
    createdAt: '2026-12-01T00:00:00Z',
    comments: [{ ...asked.comments[0], body: 'What?' }],
  }

  it.each([
    ['the reader’s comment on its lines', [asked], 'Why?'],
    ['the latest of two', [asked, earlier], 'Why?'],
    ['one posted since', [{ ...asked, submittedAt: '2026-12-03', githubCommentId: 1 }], 'Why?'],
    ['none left out of the review', [{ ...asked, status: 'dismissed' as const }], null],
    ['none brought in from GitHub', [{ ...asked, githubCommentId: 1 }], null],
    ['none on other lines', [{ ...asked, endLine: 4 }], null],
    ['none on the old side', [{ ...asked, side: 'old' as const }], null],
    ['none asked on another step with the same lines', [{ ...asked, stepId: 'd2' }], null],
    ['no finding of the agent', [agents], null],
    ['no question to the agent', [aside], null],
  ])('should find %s', (_case, threads, expected) => {
    const first = step('d1', 2, 'decision')
    const second = step('d2', 3, 'decision')
    const steps = stepThreads([first, second], [tour([first, second])])
    expect(questionOn(first, threads, steps)).toBe(expected)
  })
})

describe('agentAnswers', () => {
  function conversation(id: string, overrides: Parameters<typeof makeThread>[0] = {}) {
    return makeThread({
      id,
      filePath: 'a.ts',
      comments: [
        makeComment({ id: `${id}-q`, kind: 'aside', author: { name: 'You', type: 'user' } }),
        makeComment({ id: `${id}-a`, kind: 'aside' }),
      ],
      ...overrides,
    })
  }

  it('should list the answers of the items in the flow’s order, and then those that belong to none', () => {
    const [finding] = findings
    const asked = {
      ...finding.thread,
      comments: [...finding.thread.comments, ...conversation('finding').comments],
    }
    const threads = [
      conversation('stop', { stepId: 's1' }),
      conversation('elsewhere', { startLine: 90, endLine: 90 }),
      conversation('general', { filePath: '__general__' }),
      asked,
      conversation('interface', { stepId: 'i1' }),
      conversation('decision', { stepId: 'd2' }),
      conversation('decision-lines', { startLine: 3, endLine: 4 }),
      makeThread({ id: 'waiting', stepId: 'd2', comments: [conversation('w').comments[0]] }),
    ]
    const items = buildFlowItems([{ ...finding, thread: asked }], walkthrough, [
      'decision',
      'finding',
      'interface',
    ])
    const steps = stepThreads(
      items.flatMap(item => (item.step ? [item.step] : [])),
      [walkthrough],
    )

    expect(
      agentAnswers(items, threads, steps).map(({ commentId, itemKey }) => [commentId, itemKey]),
    ).toEqual([
      ['decision-a', 'step:d2'],
      ['decision-lines-a', 'step:d2'],
      ['finding-a', `finding:${asked.id}`],
      ['interface-a', 'step:i1'],
      ['stop-a', null],
      ['elsewhere-a', null],
      ['general-a', null],
    ])
  })
})

describe('asidesAt', () => {
  function at(id: string, sortOrder: number, startLine: number, endLine: number): TourStep {
    return { ...step(id, sortOrder, 'decision'), startLine, endLine }
  }

  // Decision 1 and 2 overlap on line 4; decision 3 has decision 2's lines exactly.
  const first = at('d1', 1, 3, 5)
  const second = at('d2', 2, 4, 6)
  const third = at('d3', 3, 4, 6)
  const walk = tour([first, second, third])
  const steps = stepThreads(
    buildFlowItems([], walk).flatMap(item => (item.step ? [item.step] : [])),
    [walk],
  )

  function aside(id: string, startLine: number, endLine: number, stepId: string | null) {
    return makeThread({
      id,
      filePath: 'a.ts',
      startLine,
      endLine,
      stepId,
      comments: [
        makeComment({ kind: 'aside', body: 'Why?', author: { name: 'You', type: 'user' } }),
      ],
    })
  }

  function shownOn(threads: ReturnType<typeof aside>[]) {
    return [first, second, third].map(candidate =>
      asidesAt(threads, candidate, steps).map(thread => thread.id),
    )
  }

  it('shows a question asked on a step on that step only, whatever lines it shares with others', () => {
    expect(shownOn([aside('q', 3, 5, 'd1')])).toEqual([['q'], [], []])
    expect(shownOn([aside('q', 4, 6, 'd3')])).toEqual([[], [], ['q']])
  })

  it('shows a thread without a step only on the first step with exactly its lines', () => {
    expect(shownOn([aside('legacy', 3, 5, null)])).toEqual([['legacy'], [], []])
    expect(shownOn([aside('same', 4, 6, null)])).toEqual([[], ['same'], []])
    expect(shownOn([aside('inside', 4, 5, null)])).toEqual([[], [], []])
  })

  it('places a thread whose step is gone by its lines, as one without a step', () => {
    expect(
      shownOn([aside('stale', 4, 6, 'rewritten'), aside('stale-elsewhere', 4, 5, 'rewritten')]),
    ).toEqual([[], ['stale'], []])
  })

  it('keeps a finding, an empty thread and the old side out of the conversation', () => {
    const finding = makeThread({
      id: 'finding',
      filePath: 'a.ts',
      startLine: 3,
      endLine: 5,
      stepId: 'd1',
      comments: [makeComment({ body: 'P2: x.' })],
    })
    const empty = makeThread({
      id: 'empty',
      filePath: 'a.ts',
      startLine: 3,
      endLine: 5,
      stepId: 'd1',
    })
    const old = { ...aside('old', 3, 5, null), side: 'old' as const }
    expect(shownOn([finding, empty, old])).toEqual([[], [], []])
  })
})

describe('resolveMode', () => {
  it.each([
    ['the URL', 'diff', 'flow', true, 'diff'],
    ['the URL over nothing', 'flow', null, true, 'flow'],
    ['the stored choice', null, 'diff', true, 'diff'],
    ['the stored choice over a bad URL value', 'weird', 'diff', true, 'diff'],
    ['the flow for a session with no choice made, reviewed or not', null, null, true, 'flow'],
    ['the diff for a page without a session', null, null, false, 'diff'],
  ] satisfies [string, string | null, string | null, boolean, string][])(
    'follows %s',
    (_case, fromUrl, stored, hasSession, expected) => {
      expect(resolveMode(fromUrl, stored, hasSession)).toBe(expected)
    },
  )
})
