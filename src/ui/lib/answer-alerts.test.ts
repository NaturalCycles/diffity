import { describe, it, expect, vi } from 'vitest'
import type { Comment } from '../components/comments/types.js'
import { makeComment, makeThread } from '../test/wire.js'
import {
  addAlerts,
  alertLabel,
  answeredThreads,
  dropSeenAlerts,
  isAnswerOnScreen,
  isThreadOnScreen,
  overlaps,
} from './answer-alerts.js'
import type { AnswerAlert } from './answer-alerts.js'
import { addBadge, titleWithCount, toHref } from './favicon-badge.js'

function question(ask: Comment['ask']) {
  return makeComment({
    id: 'q',
    author: { name: 'You', type: 'user' },
    kind: 'aside',
    body: 'why?',
    ask,
  })
}

function reply(id = 'r', type: 'agent' | 'user' = 'agent') {
  return makeComment({
    id,
    author: { name: type === 'agent' ? 'Agent' : 'You', type },
    kind: 'aside',
    body: 'because',
  })
}

function ids(threads: { id: string }[]) {
  return threads.map(thread => thread.id)
}

describe('answeredThreads', () => {
  it('finds a pending question that turned answered', () => {
    const before = [makeThread({ comments: [question('pending')] })]
    const after = [makeThread({ comments: [question('answered'), reply()] })]

    expect(ids(answeredThreads(before, after))).toEqual(['t1'])
  })

  it('finds one an agent was working on', () => {
    const before = [makeThread({ comments: [question('working')] })]
    const after = [makeThread({ comments: [question('answered')] })]

    expect(ids(answeredThreads(before, after))).toEqual(['t1'])
  })

  it('counts an agent reply under an open question even before the ask settles', () => {
    const before = [makeThread({ comments: [question('working')] })]
    const after = [makeThread({ comments: [question('working'), reply()] })]

    expect(ids(answeredThreads(before, after))).toEqual(['t1'])
  })

  it('ignores the reader replying to their own question', () => {
    const before = [makeThread({ comments: [question('pending')] })]
    const after = [makeThread({ comments: [question('pending'), reply('r', 'user')] })]

    expect(answeredThreads(before, after)).toEqual([])
  })

  it('says nothing on the first look', () => {
    expect(
      answeredThreads(null, [makeThread({ comments: [question('answered'), reply()] })]),
    ).toEqual([])
  })

  it('says nothing for a question that was already answered', () => {
    const same = [makeThread({ comments: [question('answered'), reply()] })]

    expect(answeredThreads(same, [...same])).toEqual([])
  })

  it('says nothing about an agent reply on a thread with no question', () => {
    const before = [makeThread({ comments: [makeComment({ id: 'f' })] })]
    const after = [makeThread({ comments: [makeComment({ id: 'f' }), reply()] })]

    expect(answeredThreads(before, after)).toEqual([])
  })

  it('ignores a thread that was not there before', () => {
    const after = [makeThread({ id: 'new', comments: [question('answered'), reply()] })]

    expect(answeredThreads([makeThread()], after)).toEqual([])
  })

  it('finds several at once', () => {
    const before = [
      makeThread({ id: 'a', comments: [question('pending')] }),
      makeThread({ id: 'b', comments: [question('working')] }),
      makeThread({ id: 'c', comments: [question('pending')] }),
    ]
    const after = [
      makeThread({ id: 'a', comments: [question('answered')] }),
      makeThread({ id: 'b', comments: [question('answered')] }),
      makeThread({ id: 'c', comments: [question('pending')] }),
    ]

    expect(ids(answeredThreads(before, after))).toEqual(['a', 'b'])
  })
})

function alert(threadId: string, whileHidden = false): AnswerAlert {
  return { threadId, filePath: 'src/a.ts', startLine: 3, whileHidden }
}

describe('addAlerts', () => {
  it('keeps one entry per thread', () => {
    expect(addAlerts([alert('a')], [alert('a'), alert('b')]).map(a => a.threadId)).toEqual([
      'a',
      'b',
    ])
  })

  it('remembers that a thread got an answer while the tab was hidden', () => {
    expect(addAlerts([alert('a', true)], [alert('a', false)])[0].whileHidden).toBe(true)
    expect(addAlerts([alert('a', false)], [alert('a', true)])[0].whileHidden).toBe(true)
  })
})

describe('dropSeenAlerts', () => {
  const alerts = [alert('a'), alert('b')]

  it('drops the thread now on screen', () => {
    expect(dropSeenAlerts(alerts, id => id === 'a').map(a => a.threadId)).toEqual(['b'])
  })

  it('returns the same array when nothing is on screen', () => {
    expect(dropSeenAlerts(alerts, () => false)).toBe(alerts)
  })
})

describe('alertLabel', () => {
  it('names the file and line', () => {
    expect(alertLabel({ ...alert('a'), filePath: 'src/deep/path/file.ts', startLine: 42 })).toBe(
      'file.ts:42',
    )
  })

  it('calls a general thread General', () => {
    expect(alertLabel({ ...alert('a'), filePath: '__general__' })).toBe('General')
  })
})

describe('overlaps', () => {
  const viewport = { top: 50, bottom: 650 }

  it('is on screen when any of it is inside the viewport', () => {
    expect(overlaps({ top: 100, bottom: 200 }, viewport)).toBe(true)
    expect(overlaps({ top: 0, bottom: 60 }, viewport)).toBe(true)
    expect(overlaps({ top: 640, bottom: 900 }, viewport)).toBe(true)
  })

  it('is off screen above or below', () => {
    expect(overlaps({ top: -300, bottom: 50 }, viewport)).toBe(false)
    expect(overlaps({ top: 650, bottom: 800 }, viewport)).toBe(false)
  })
})

describe('tab badge text', () => {
  it('prefixes the title with the count', () => {
    expect(titleWithCount('diffity', 1)).toBe('(1) diffity')
  })

  it('replaces rather than stacks an existing count', () => {
    expect(titleWithCount('(1) diffity', 2)).toBe('(2) diffity')
  })

  it('takes the count off at zero', () => {
    expect(titleWithCount('(3) diffity', 0)).toBe('diffity')
  })

  it('puts the mark inside the icon', () => {
    const badged = addBadge('<svg><path d="M0 0"/></svg>')

    expect(badged).toContain('<path d="M0 0"/>')
    expect(badged.indexOf('<circle')).toBeLessThan(badged.indexOf('</svg>'))
  })

  it('leaves something that is not an icon alone', () => {
    expect(addBadge('not an svg')).toBe('not an svg')
  })

  it('makes a data href without raw quotes', () => {
    expect(toHref('<svg a="b"/>')).toMatch(/^data:image\/svg\+xml,[^"]+$/)
  })
})

function rect(top: number, bottom: number) {
  return {
    top,
    bottom,
    left: 0,
    right: 0,
    width: 0,
    height: bottom - top,
    x: 0,
    y: top,
    toJSON: () => ({}),
  }
}

describe('isAnswerOnScreen', () => {
  // The answer shows from 100 to 600: a header covers it above, and the buttons of the item below.
  it.each([
    { name: 'a short answer in view', top: 300, bottom: 360, seen: true },
    { name: 'a short answer down to the buttons', top: 540, bottom: 600, seen: true },
    { name: 'a short answer partly behind the buttons', top: 550, bottom: 610, seen: false },
    { name: 'a short answer partly behind the header', top: 90, bottom: 150, seen: false },
    { name: 'a long answer whose first lines show', top: 520, bottom: 1500, seen: true },
    { name: 'a long answer of which one line shows', top: 570, bottom: 1500, seen: false },
    { name: 'a long answer that fills the view', top: -500, bottom: 1500, seen: true },
    { name: 'an answer behind the buttons', top: 620, bottom: 680, seen: false },
    { name: 'an answer behind the header', top: 20, bottom: 90, seen: false },
    { name: 'an answer scrolled out sideways', top: 300, bottom: 360, left: -900, seen: false },
    { name: 'an answer that is not laid out', top: 0, bottom: 0, seen: false },
  ])('should be $seen for $name', ({ top, bottom, left = 0, seen }) => {
    document.body.innerHTML = '<div data-comment-id="a"><p>Yes.</p></div>'
    const answer = document.querySelector('[data-comment-id="a"]')
    if (!answer) {
      throw new Error('No answer in the fixture')
    }
    answer.getBoundingClientRect = () => ({ ...rect(top, bottom), left })
    document.elementFromPoint = (x, y) =>
      x >= 0 && y >= 100 && y < 600 ? answer.querySelector('p') : document.body
    expect(isAnswerOnScreen('a')).toBe(seen)
  })

  it.each([
    { name: 'below the window', top: 5000, looks: 0 },
    { name: 'above the window', top: -90_000, looks: 0 },
    { name: 'around the window, behind something', top: -40_000, looks: window.innerHeight / 8 },
  ])('should look inside the window only for a very long answer $name', ({ top, looks }) => {
    document.body.innerHTML = '<div data-comment-id="a"></div>'
    const answer = document.querySelector('[data-comment-id="a"]')
    if (!answer) {
      throw new Error('No answer in the fixture')
    }
    answer.getBoundingClientRect = () => rect(top, top + 80_000)
    const elementFromPoint = vi.fn<Document['elementFromPoint']>(() => document.body)
    document.elementFromPoint = elementFromPoint
    expect(isAnswerOnScreen('a')).toBe(false)
    expect(elementFromPoint).toHaveBeenCalledTimes(looks)
  })

  it('should be false for an answer that is not rendered, as in a collapsed thread', () => {
    document.body.innerHTML = '<div data-thread-id="t1">2 comments</div>'
    expect(isAnswerOnScreen('a')).toBe(false)
  })
})

describe('isThreadOnScreen', () => {
  function mountThread(
    scroller: { top: number; bottom: number },
    thread: { top: number; bottom: number },
  ) {
    document.body.innerHTML =
      '<div id="scroller" style="overflow-y: auto"><main><div data-thread-id="t1"></div></main></div>'
    const scrollerElement = document.getElementById('scroller')
    const threadElement = document.querySelector<HTMLElement>('[data-thread-id="t1"]')
    if (!scrollerElement || !threadElement) {
      throw new Error('The fixture did not render')
    }
    scrollerElement.getBoundingClientRect = () => rect(scroller.top, scroller.bottom)
    threadElement.getBoundingClientRect = () => rect(thread.top, thread.bottom)
  }

  it('is false for a thread that is not rendered', () => {
    document.body.innerHTML = ''
    expect(isThreadOnScreen('t1')).toBe(false)
  })

  it('is true for a thread that shows inside its scrolling container', () => {
    mountThread({ top: 100, bottom: 700 }, { top: 300, bottom: 400 })
    expect(isThreadOnScreen('t1')).toBe(true)
  })

  it('is false for a thread scrolled out of its container, although it is inside the window', () => {
    mountThread({ top: 100, bottom: 700 }, { top: 20, bottom: 90 })
    expect(isThreadOnScreen('t1')).toBe(false)
  })
})
