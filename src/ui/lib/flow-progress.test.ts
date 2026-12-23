import { describe, it, expect, beforeEach, vi } from 'vitest'
import { makeComment, makeThread } from '../test/wire.js'
import type { Finding } from './findings.js'
import {
  evictOldest,
  loadDecided,
  loadCachedDecisions,
  onPrReadKey,
  saveDecided,
} from './flow-progress.js'

describe('flow progress in localStorage', () => {
  let store: Map<string, string>

  beforeEach(() => {
    store = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
      removeItem: (key: string) => void store.delete(key),
    })
  })

  it('round-trips the decided items of each session apart', () => {
    saveDecided('s1', ['finding:a', 'step:b'])
    saveDecided('s2', new Set(['finding:c']))

    expect(loadDecided('s1')).toEqual(new Set(['finding:a', 'step:b']))
    expect(loadDecided('s2')).toEqual(new Set(['finding:c']))
    expect(loadDecided('s3')).toEqual(new Set())
  })

  it('keeps a session’s emptied entry, so that earlier decisions are not taken up again', () => {
    saveDecided('old', ['finding:a'])
    saveDecided('s1', ['finding:a'])
    saveDecided('s1', [])

    expect(Object.keys(JSON.parse(store.get('diffity-flow') ?? '{}').entries)).toEqual([
      'old',
      's1',
    ])
    expect(loadCachedDecisions('s1', ['old']).decided).toEqual(new Set())
  })

  it('keeps an empty set carried from an earlier session, whatever is decided there later', () => {
    saveDecided('old', ['finding:a'])
    saveDecided('old', [])
    expect(loadCachedDecisions('s1', ['old']).decided).toEqual(new Set())

    saveDecided('old', ['finding:a'])
    expect(loadCachedDecisions('s1', ['old']).decided).toEqual(new Set())
  })

  it('writes nothing for a session that never had a decision', () => {
    saveDecided('s1', [])

    expect(store.has('diffity-flow')).toBe(false)
    saveDecided('old', ['finding:a'])
    expect(loadCachedDecisions('s1', ['old']).decided).toEqual(new Set(['finding:a']))
  })

  it('reads garbage, another version or a wrong shape as nothing decided', () => {
    store.set('diffity-flow', '{not json')
    expect(loadDecided('s1')).toEqual(new Set())

    store.set(
      'diffity-flow',
      JSON.stringify({
        version: 99,
        seq: 1,
        entries: { s1: { seq: 1, updatedAt: 1, decided: ['x'] } },
      }),
    )
    expect(loadDecided('s1')).toEqual(new Set())

    store.set(
      'diffity-flow',
      JSON.stringify({
        version: 1,
        seq: 1,
        entries: { s1: { seq: 1, updatedAt: 1, decided: 'x' } },
      }),
    )
    expect(loadDecided('s1')).toEqual(new Set())
  })

  it('keeps only the most recently written sessions', () => {
    for (let i = 0; i < 25; i++) {
      saveDecided(`s${i}`, [`finding:${i}`])
    }

    expect(loadDecided('s0')).toEqual(new Set())
    expect(loadDecided('s4')).toEqual(new Set())
    expect(loadDecided('s5')).toEqual(new Set(['finding:5']))
    expect(loadDecided('s24')).toEqual(new Set(['finding:24']))
  })

  it('survives storage that throws', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('denied')
      },
      setItem: () => {
        throw new Error('full')
      },
    })

    expect(() => saveDecided('s1', ['finding:a'])).not.toThrow()
    expect(loadDecided('s1')).toEqual(new Set())
  })
})

describe('evictOldest', () => {
  it('keeps the entries with the highest write counter', () => {
    function entry(seq: number) {
      return { seq, updatedAt: 0, decided: [] }
    }

    expect(Object.keys(evictOldest({ a: entry(3), b: entry(1), c: entry(2) }, 2)).sort()).toEqual([
      'a',
      'c',
    ])
  })
})

describe('onPrReadKey', () => {
  it('changes when a thread is swapped for another at the same count', () => {
    expect(onPrReadKey([onPr('a', 1)])).not.toBe(onPrReadKey([onPr('b', 1)]))
  })

  it('changes when a thread gets a reply', () => {
    expect(onPrReadKey([onPr('a', 1), onPr('b', 1)])).not.toBe(
      onPrReadKey([onPr('a', 1), onPr('b', 2)]),
    )
  })

  it('is the same for the same threads in another order', () => {
    expect(onPrReadKey([onPr('a', 1), onPr('b', 2)])).toBe(
      onPrReadKey([onPr('b', 2), onPr('a', 1)]),
    )
    expect(onPrReadKey([onPr('a', 1)])).toMatch(/^on-pr:[0-9a-z]+$/)
  })
})

/** A thread from GitHub with `comments` comments, as the flow reads it. */
function onPr(id: string, comments: number): Finding {
  const thread = makeThread({
    id,
    comments: Array.from({ length: comments }, (_, index) => makeComment({ id: `${id}-${index}` })),
    githubCommentId: 1,
  })
  return {
    thread,
    origin: 'github',
    author: 'reviewer',
    severity: null,
    rank: 0,
    title: id,
    detail: '',
  }
}
