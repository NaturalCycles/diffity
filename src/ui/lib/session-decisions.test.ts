import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DecisionsUpdate } from '../../shared/api/index.js'
import { bodyText } from '../test/wire.js'
import {
  decisionsCacheKey,
  loadCachedDecisions,
  loadDecided,
  saveDecided,
} from './flow-progress.js'
import { SessionDecisions } from './session-decisions.js'

/** The row the stubbed server holds. */
let stored: string[] | null
let down: boolean
let patches: DecisionsUpdate[]
let reads: number
/** What the next answer waits for; see `holdNextAnswer`. */
let gate: Promise<void> | null
let close: () => void

beforeEach(() => {
  stored = null
  down = false
  patches = []
  reads = 0
  gate = null
  close = () => {}
  vi.stubGlobal('fetch', stubbedFetch)
})

afterEach(() => {
  close()
  localStorage.clear()
  vi.unstubAllGlobals()
})

describe('the decisions of a session', () => {
  it('should show the cached ones first and the server’s once it answers, and cache those', async () => {
    saveDecided('s1', ['finding:cached'], { synced: true })
    stored = ['finding:server']
    const decisions = open()
    expect(shown(decisions)).toEqual(['finding:cached'])

    await settled()
    expect(shown(decisions)).toEqual(['finding:server'])
    expect(loadDecided('s1')).toEqual(new Set(['finding:server']))
    expect(patches).toEqual([])
  })

  it('should keep the cached ones when the server does not answer', async () => {
    saveDecided('s1', ['finding:cached'])
    down = true
    const decisions = open()
    await settled()
    expect(shown(decisions)).toEqual(['finding:cached'])
  })

  it('should upload the ones made before the server kept any, once', async () => {
    saveDecided('s1', ['finding:a', 'step:b'])
    const decisions = open()
    await settled()
    expect(patches).toEqual([{ add: ['finding:a', 'step:b'], remove: [] }])
    expect(shown(decisions)).toEqual(['finding:a', 'step:b'])
    close()

    open()
    await settled()
    expect(patches).toHaveLength(1)
  })

  it('should upload the ones this browser kept for an earlier session on a first visit', async () => {
    saveDecided('older', ['finding:a'])
    open(['older'])
    await settled()
    expect(patches).toEqual([{ add: ['finding:a'], remove: [] }])
  })

  it('should add the old ones to a row the server inherited from an older session', async () => {
    // The server copied the older session's row when this session was read; this browser had decided more here.
    saveDecided('older', ['finding:a'], { synced: true })
    saveDecided('s1', ['finding:a', 'finding:b'])
    stored = ['finding:a']
    const decisions = open(['older'])
    await settled()
    expect(patches).toEqual([{ add: ['finding:b'], remove: [] }])
    expect(shown(decisions)).toEqual(['finding:a', 'finding:b'])
    expect(stored).toEqual(['finding:a', 'finding:b'])
  })

  it('should keep the old ones of two browsers that decided different items', async () => {
    saveDecided('s1', ['finding:first'])
    open()
    await settled()
    close()
    localStorage.clear()

    saveDecided('s1', ['finding:second'])
    const second = open()
    await settled()
    expect(shown(second)).toEqual(['finding:first', 'finding:second'])
    expect(stored).toEqual(['finding:first', 'finding:second'])
  })

  it('should not add the old ones a second time, so one taken back elsewhere stays taken back', async () => {
    saveDecided('s1', ['finding:old'])
    stored = ['finding:server']
    open()
    await settled()
    expect(stored).toEqual(['finding:server', 'finding:old'])
    close()

    stored = ['finding:server']
    const reloaded = open()
    await settled()
    expect(shown(reloaded)).toEqual(['finding:server'])
    expect(stored).toEqual(['finding:server'])
    expect(patches).toHaveLength(1)
  })

  it('should upload a large set in several requests', async () => {
    const keys = Array.from({ length: 700 }, (_, index) => `finding:${index}`)
    saveDecided('s1', keys)
    open()
    await settled()
    expect(patches.map(patch => patch.add?.length)).toEqual([500, 200])
    expect(stored).toEqual(keys)
  })

  it('should not upload cached ones that were merged before, also when the server has none', async () => {
    saveDecided('s1', ['finding:theirs'], { synced: true })
    const decisions = open()
    await settled()
    expect(shown(decisions)).toEqual([])
    expect(patches).toEqual([])
  })

  it('should send only the key that changed, for a decision and for taking it back', async () => {
    stored = ['finding:a']
    const decisions = open()
    await settled()
    decisions.change('finding:b', true)
    expect(shown(decisions)).toEqual(['finding:a', 'finding:b'])
    expect(loadDecided('s1')).toEqual(new Set(['finding:a', 'finding:b']))
    await settled()
    decisions.change('finding:a', false)
    decisions.change('finding:a', false)
    await settled()

    expect(patches).toEqual([
      { add: ['finding:b'], remove: [] },
      { add: [], remove: ['finding:a'] },
    ])
    expect(stored).toEqual(['finding:b'])
  })

  it('should send all the keys that change together in one request, or none when none changes', async () => {
    stored = ['step:a']
    const decisions = open()
    await settled()
    // The reader's other browser, which this one has not heard of.
    stored = ['step:a', 'questioned:step:a']
    decisions.changeAll([
      ['step:a', true],
      ['agreed:step:a', true],
      ['questioned:step:a', false],
    ])
    expect(shown(decisions)).toEqual(['step:a', 'agreed:step:a'])
    await settled()

    const sent = { add: ['step:a', 'agreed:step:a'], remove: ['questioned:step:a'] }
    expect(patches).toEqual([sent])
    expect(stored).toEqual(['step:a', 'agreed:step:a'])

    decisions.changeAll([
      ['step:a', true],
      ['questioned:step:a', false],
    ])
    await settled()
    expect(patches).toEqual([sent])
  })

  it('should send a failed change again with the next one', async () => {
    stored = []
    const decisions = open()
    await settled()
    down = true
    decisions.change('finding:a', true)
    await settled()
    expect(shown(decisions)).toEqual(['finding:a'])
    expect(patches).toEqual([])

    down = false
    decisions.change('finding:b', true)
    await settled()
    expect(patches).toEqual([{ add: ['finding:a', 'finding:b'], remove: [] }])
  })

  it('should send a failed change again on the next page load, on top of what the server holds by then', async () => {
    stored = ['finding:old']
    const decisions = open()
    await settled()
    down = true
    decisions.change('finding:a', true)
    decisions.change('finding:old', false)
    await settled()
    close()

    down = false
    stored = ['finding:old', 'finding:elsewhere']
    const reloaded = open()
    await settled()
    expect(patches).toEqual([{ add: ['finding:a'], remove: ['finding:old'] }])
    expect(shown(reloaded)).toEqual(['finding:elsewhere', 'finding:a'])
    expect(loadCachedDecisions('s1', []).unsent).toEqual(new Map())
  })

  it('should send the unsent changes of an earlier session on a first visit to the newer one', async () => {
    const older = 'older'
    saveDecided(older, ['finding:kept', 'finding:offline'], {
      synced: true,
      changed: [
        ['finding:offline', true],
        ['finding:undone', false],
      ],
    })
    // The older row as the server has it, without the changes it never got, copied to the newer session.
    stored = ['finding:kept', 'finding:undone']
    const decisions = open([older])
    await settled()

    expect(patches).toEqual([{ add: ['finding:offline'], remove: ['finding:undone'] }])
    expect(shown(decisions)).toEqual(['finding:kept', 'finding:offline'])
    expect(stored).toEqual(['finding:kept', 'finding:offline'])
  })

  it('should neither show nor send another user’s cached decisions and unsent changes, and keep them for that user', async () => {
    stored = ['finding:a']
    const alices = open([], 'alice')
    await settled()
    down = true
    alices.change('finding:b', true)
    await settled()
    close()

    down = false
    stored = null
    const bobs = open([], 'bob')
    expect(shown(bobs)).toEqual([])
    await settled()
    bobs.change('finding:c', true)
    await settled()
    expect(patches).toEqual([{ add: ['finding:c'], remove: [] }])
    expect(stored).toEqual(['finding:c'])
    close()

    stored = ['finding:a']
    const again = open([], 'alice')
    expect(shown(again)).toEqual(['finding:a', 'finding:b'])
    await settled()
    expect(stored).toEqual(['finding:a', 'finding:b'])
  })

  it('should give old cached ones that name no user to the first user who opens the session, and to nobody after', async () => {
    saveDecided('s1', ['finding:old'])
    const alices = open([], 'alice')
    await settled()
    expect(shown(alices)).toEqual(['finding:old'])
    expect(stored).toEqual(['finding:old'])
    expect(loadDecided(decisionsCacheKey('s1', 'alice'))).toEqual(new Set(['finding:old']))
    close()

    stored = null
    const bobs = open([], 'bob')
    expect(shown(bobs)).toEqual([])
    await settled()
    expect(stored).toBeNull()
  })

  it('should upload the old ones before a change when the first read failed', async () => {
    saveDecided('s1', ['finding:old'])
    down = true
    const decisions = open()
    await settled()
    down = false
    decisions.change('finding:new', true)
    await settled()
    expect(stored?.toSorted()).toEqual(['finding:new', 'finding:old'])
  })

  it('should read again when the window gets the focus', async () => {
    stored = []
    const decisions = open()
    await settled()
    stored = ['finding:elsewhere']

    globalThis.dispatchEvent(new Event('focus'))
    document.dispatchEvent(new Event('visibilitychange'))
    await settled()
    expect(shown(decisions)).toEqual(['finding:elsewhere'])
    expect(reads).toBe(2)
    close()

    globalThis.dispatchEvent(new Event('focus'))
    await settled()
    expect(reads).toBe(2)
  })

  it('should not let an answer to an earlier read undo a change made meanwhile', async () => {
    stored = ['finding:a']
    const decisions = open()
    await settled()
    const release = holdNextAnswer()
    globalThis.dispatchEvent(new Event('focus'))
    decisions.change('finding:b', true)
    decisions.change('finding:a', false)
    release()
    await settled()

    expect(shown(decisions)).toEqual(['finding:b'])
    expect(stored).toEqual(['finding:b'])
  })

  it('should keep a change that is reversed while it is being sent', async () => {
    stored = []
    const decisions = open()
    await settled()
    const release = holdNextAnswer()
    decisions.change('finding:a', true)
    decisions.change('finding:a', false)
    release()
    await settled()

    expect(shown(decisions)).toEqual([])
    expect(stored).toEqual([])
    expect(patches).toHaveLength(2)
  })

  it('should show and send decisions without a working localStorage', async () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('denied')
      },
      setItem: () => {
        throw new Error('full')
      },
      clear: () => {},
    })
    const decisions = open()
    decisions.change('finding:a', true)
    await settled()
    expect(shown(decisions)).toEqual(['finding:a'])
    expect(stored).toEqual(['finding:a'])
  })
})

/** Opens the session as a page load does; `close` leaves the page. */
function open(earlierSessions: string[] = [], userId: string | null = null): SessionDecisions {
  const decisions = new SessionDecisions('s1', earlierSessions, userId)
  close = decisions.subscribe(() => {})
  return decisions
}

/** The next answer is taken from the stub at once, and reaches the page when the result is called. */
function holdNextAnswer(): () => void {
  let release: () => void
  gate = new Promise(resolve => {
    release = resolve
  })
  return () => release()
}

function shown(decisions: SessionDecisions): string[] {
  return [...decisions.snapshot()]
}

/** Every request so far has been answered: the stub needs no timer, only a turn of the event loop per answer. */
async function settled(): Promise<void> {
  for (let turn = 0; turn < 10; turn++) {
    await new Promise(resolve => setTimeout(resolve))
  }
}

async function stubbedFetch(_input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  if (down) {
    return Response.json({ error: 'down' }, { status: 503 })
  }
  if (init?.method === 'PATCH') {
    const update = JSON.parse(bodyText(init)) as DecisionsUpdate
    patches.push(update)
    const kept = [...new Set([...(stored ?? []), ...(update.add ?? [])])]
    stored = kept.filter(key => !update.remove?.includes(key))
  } else {
    reads++
  }
  const answer = Response.json({ decided: stored })
  const wait = gate
  gate = null
  await wait
  return answer
}
