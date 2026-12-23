import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import type { CommentThread, ReviewRun, Tour, TourStep } from '../../shared/api/index.js'
import { makeComment, makeThread } from '../test/wire.js'
import { buildFindings } from './findings.js'
import { buildChanges, isUnchanged } from './flow-changes.js'
import { buildFlowItems, countFlowItems, findingDecidedKey } from './flow-items.js'
import type { FlowSession } from './flow-items.js'
import { changesSeenKey, loadDecided, loadCachedDecisions, saveDecided } from './flow-progress.js'
import { reviewStatus } from './review-status.js'

const HEAD_B = 'b'.repeat(40)
const UPDATED: FlowSession = { updated: true }

function step(
  id: string,
  sortOrder: number,
  kind: TourStep['kind'],
  fields: Partial<TourStep> = {},
): TourStep {
  return {
    id,
    tourId: 'tour',
    sortOrder,
    filePath: 'src/a.ts',
    startLine: sortOrder,
    endLine: sortOrder,
    body: '',
    annotation: id,
    kind,
    createdAt: '',
    ...fields,
  }
}

function tour(steps: TourStep[]): Tour {
  return {
    id: 'tour',
    sessionId: 's',
    topic: 'Walkthrough',
    body: '',
    status: 'ready',
    createdAt: '',
    steps,
  }
}

function findingsOf(status: 'open' | 'resolved' = 'open') {
  return buildFindings(
    [
      makeThread({
        id: 'kept',
        startLine: 1,
        carried: true,
        recheck: { verdict: 'kept', note: null, previousBody: null },
        comments: [makeComment({ body: 'P2: Kept.' })],
      }),
      makeThread({
        id: 'reworded',
        startLine: 2,
        carried: true,
        revision: HEAD_B,
        recheck: { verdict: 'changed', note: null, previousBody: 'P2: Old.' },
        comments: [makeComment({ body: 'P2: Reworded.' })],
      }),
      makeThread({
        id: 'unchecked',
        startLine: 3,
        carried: true,
        comments: [makeComment({ body: 'P3: Unchecked.' })],
      }),
      makeThread({ id: 'added', startLine: 4, comments: [makeComment({ body: 'P1: Added.' })] }),
      makeThread({
        id: 'gone',
        startLine: 5,
        status: 'resolved',
        carried: true,
        recheck: { verdict: 'fixed', note: 'Removed in abc', previousBody: null },
        comments: [makeComment({ body: 'P1: Gone.' })],
      }),
    ],
    ['P1', 'P2', 'P3'],
    ['src/a.ts'],
    status,
  )
}

function kept(overrides: Partial<CommentThread> = {}) {
  return buildFindings(
    [
      makeThread({
        id: 'kept',
        carried: true,
        recheck: { verdict: 'kept', note: null, previousBody: null },
        comments: [makeComment({ body: 'P2: Kept.' })],
        ...overrides,
      }),
    ],
    ['P2'],
    ['src/a.ts'],
  )
}

let store: Map<string, string>

beforeEach(() => {
  store = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('the flow items of an updated review', () => {
  it('marks new and changed items, and keys a revised one by its revision', () => {
    const steps = [
      step('d1', 1, 'decision', { change: 'new' }),
      step('d2', 2, 'decision', { change: 'changed', revision: HEAD_B }),
      step('d3', 3, 'decision'),
    ]
    const items = buildFlowItems(findingsOf(), tour(steps), undefined, UPDATED)
    const byKey = new Map(items.map(item => [item.key, item]))

    expect(byKey.get('finding:added')).toMatchObject({ change: 'new', decidedKey: 'finding:added' })
    expect(byKey.get('finding:reworded')).toMatchObject({
      change: 'changed',
      decidedKey: 'finding:reworded@bbbbbbb',
    })
    expect(byKey.get('finding:kept')).toMatchObject({ change: null, decidedKey: 'finding:kept' })
    expect(byKey.get('step:d1')).toMatchObject({ change: 'new', decidedKey: 'step:d1' })
    expect(byKey.get('step:d2')).toMatchObject({ change: 'changed', decidedKey: 'step:d2@bbbbbbb' })
    expect(byKey.get('step:d3')).toMatchObject({ change: null, decidedKey: 'step:d3' })
  })

  it('asks again about a changed finding the reader decided at the older head, and not about the others', () => {
    const items = buildFlowItems(findingsOf(), null, undefined, UPDATED)
    const decidedEarlier = new Set(['finding:kept', 'finding:reworded', 'finding:unchecked'])

    expect(countFlowItems(items, decidedEarlier).decided).toBe(2)
  })

  it('keeps the revision as the decided key at a later head where the item is kept', () => {
    const atLaterHead = kept({ revision: HEAD_B })
    const laterStep = step('d2', 1, 'decision', { revision: HEAD_B })
    const items = buildFlowItems(atLaterHead, tour([laterStep]), undefined, UPDATED)

    expect(items.map(item => [item.change, item.decidedKey])).toEqual([
      [null, 'step:d2@bbbbbbb'],
      [null, 'finding:kept@bbbbbbb'],
    ])
    expect(findingDecidedKey(atLaterHead[0])).toBe('finding:kept@bbbbbbb')
    expect(countFlowItems(items, new Set(['finding:kept', 'step:d2'])).decided).toBe(0)
    expect(
      countFlowItems(items, new Set(['finding:kept@bbbbbbb', 'step:d2@bbbbbbb'])).decided,
    ).toBe(2)
  })

  it('marks nothing new before the update is done', () => {
    const items = buildFlowItems(findingsOf(), null, undefined, { updated: false })
    expect(items.find(item => item.key === 'finding:added')?.change).toBeNull()
  })
})

describe('what the update changed', () => {
  it('sorts the findings into fixed, changed and new, and counts the rest', () => {
    const changes = buildChanges(
      findingsOf(),
      findingsOf('resolved'),
      tour([step('s1', 1, 'stop', { change: 'new' }), step('d1', 2, 'decision')]),
      UPDATED,
      0,
    )

    expect(changes.fixed.map(finding => finding.thread.id)).toEqual(['gone'])
    expect(changes.changed.map(finding => finding.thread.id)).toEqual(['reworded'])
    expect(changes.added.map(finding => finding.thread.id)).toEqual(['added'])
    expect(changes.steps.map(item => item.id)).toEqual(['s1'])
    expect(changes.kept).toBe(1)
    expect(changes.notRechecked).toBe(1)
    expect(isUnchanged(changes)).toBe(false)
  })

  it('is unchanged when every carried finding was kept and no step was removed', () => {
    expect(isUnchanged(buildChanges(kept(), [], null, UPDATED, 0))).toBe(true)
  })

  it('is not unchanged when a step was removed', () => {
    const changes = buildChanges(kept(), [], null, UPDATED, 2)
    expect(changes.stepsRemoved).toBe(2)
    expect(isUnchanged(changes)).toBe(false)
  })

  it('is not unchanged while a carried finding has no verdict', () => {
    const changes = buildChanges(kept({ recheck: null }), [], null, UPDATED, 0)
    expect(changes.notRechecked).toBe(1)
    expect(isUnchanged(changes)).toBe(false)
  })
})

describe('decisions on a first visit to a session', () => {
  it('start as those of the newest earlier session that has any, and are kept for this one', () => {
    saveDecided('oldest', ['finding:a'])
    saveDecided('older', ['finding:b', 'step:c'])

    expect(loadCachedDecisions('new', ['missing', 'older', 'oldest']).decided).toEqual(
      new Set(['finding:b', 'step:c']),
    )
    expect(loadDecided('new')).toEqual(new Set(['finding:b', 'step:c']))
  })

  it('are the session’s own once it has any', () => {
    saveDecided('older', ['finding:b'])
    saveDecided('new', ['finding:own'])

    expect(loadCachedDecisions('new', ['older']).decided).toEqual(new Set(['finding:own']))
  })

  it('are none without an earlier session that has any', () => {
    expect(loadCachedDecisions('new', ['older']).decided).toEqual(new Set())
    expect(loadDecided('new')).toEqual(new Set())
  })

  it('name the head in the key of the seen "What changed" screen', () => {
    expect(changesSeenKey(HEAD_B)).toBe('changes:bbbbbbb')
  })
})

describe('the status of an update', () => {
  const update = { previousHead: 'a'.repeat(40) }
  const quiet = { findings: 0, agentCalled: false, ready: false }

  function run(state: ReviewRun['state']): ReviewRun {
    return { state, queuedAt: null, startedAt: null, doneAt: null, note: '', update }
  }

  it('says the review is being updated while it is queued, claimed or under way', () => {
    for (const state of ['queued', 'claimed', 'reviewing'] as const) {
      expect(reviewStatus(run(state), quiet)?.label).toBe('Updating the review for the new commits')
    }
    expect(reviewStatus(run('reviewing'), { ...quiet, findings: 2 })?.detail).toBe(
      '2 findings so far',
    )
  })
})
