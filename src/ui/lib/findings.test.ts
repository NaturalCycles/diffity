import { describe, it, expect } from 'vitest'
import { makeComment, makeThread } from '../test/wire.js'
import {
  buildFindings,
  countBySeverity,
  countOwnAgentFindings,
  findingBody,
  originOf,
  parseSeverity,
  splitTitle,
} from './findings.js'

const SEVERITIES = ['P1', 'P2', 'P3']

describe('parseSeverity', () => {
  it.each([
    ['P1: Two tabs move the findings twice.', 'P1', 'Two tabs move the findings twice.'],
    ['p2: lower case still counts', 'P2', 'lower case still counts'],
    ['[P3] bracketed', 'P3', 'bracketed'],
    ['**P1:** bold label', 'P1', 'bold label'],
    ['**P2**: bold label, colon outside', 'P2', 'bold label, colon outside'],
    ['P2 - dashed', 'P2', 'dashed'],
    ['P3 — em dash', 'P3', 'em dash'],
    ['  P1:   padded  ', 'P1', 'padded'],
    ['P1', 'P1', ''],
    ['P10: not a label', null, 'P10: not a label'],
    ['P1x: glued to a word', null, 'P1x: glued to a word'],
    ['blocker: not one of these labels', null, 'blocker: not one of these labels'],
    ['No label at all', null, 'No label at all'],
    ['The P1 label is not at the start', null, 'The P1 label is not at the start'],
  ])('reads %j as %j', (body, severity, text) => {
    expect(parseSeverity(body, SEVERITIES)).toEqual({ severity, text })
  })

  it('matches the session’s own labels, spelled as they are configured', () => {
    expect(parseSeverity('BLOCKER: stop', ['blocker', 'nit'])).toEqual({
      severity: 'blocker',
      text: 'stop',
    })
    expect(parseSeverity('nit: tidy', ['blocker', 'nit'])).toEqual({
      severity: 'nit',
      text: 'tidy',
    })
  })

  it('takes a label with pattern characters literally', () => {
    expect(parseSeverity('P1.5: odd', ['P1.5'])).toEqual({ severity: 'P1.5', text: 'odd' })
    expect(parseSeverity('P1x5: odd', ['P1.5'])).toEqual({ severity: null, text: 'P1x5: odd' })
  })
})

describe('splitTitle', () => {
  it.each([
    ['One sentence. And the rest.', 'One sentence.', 'And the rest.'],
    ['Does it break? It does.', 'Does it break?', 'It does.'],
    ['First line\nsecond. line', 'First line', 'second. line'],
    ['`a.b()` is called twice. Fix it.', '`a.b()` is called twice.', 'Fix it.'],
    ['No full stop', 'No full stop', ''],
    ['', '', ''],
  ])('splits %j', (text, title, detail) => {
    expect(splitTitle(text)).toEqual({ title, detail })
  })
})

describe('findingBody', () => {
  it('is the first review comment, by an agent or a person', () => {
    expect(findingBody(makeThread({ comments: [makeComment({ body: 'P1: x' })] }))).toBe('P1: x')
    expect(
      findingBody(
        makeThread({
          comments: [
            makeComment({ kind: 'aside', body: 'aside first' }),
            makeComment({
              id: 'c2',
              body: 'P2: the finding',
              author: { name: 'You', type: 'user' },
            }),
          ],
        }),
      ),
    ).toBe('P2: the finding')
  })

  it('is none for the general thread or a thread of asides only', () => {
    expect(
      findingBody(
        makeThread({ filePath: '__general__', comments: [makeComment({ body: 'Summary' })] }),
      ),
    ).toBeNull()
    expect(
      findingBody(makeThread({ comments: [makeComment({ kind: 'aside', body: 'x' })] })),
    ).toBeNull()
    expect(findingBody(makeThread({ comments: [] }))).toBeNull()
  })
})

describe('buildFindings', () => {
  function thread(
    id: string,
    filePath: string,
    startLine: number,
    body: string,
    status: 'open' | 'dismissed' = 'open',
  ) {
    return makeThread({
      id,
      filePath,
      startLine,
      endLine: startLine,
      status,
      comments: [makeComment({ id: `c-${id}`, body })],
    })
  }

  it('orders by severity, then by the file’s place in the diff, then by line, with unlabelled findings last', () => {
    const findings = buildFindings(
      [
        thread('none', 'a.ts', 1, 'No label here.'),
        thread('p3', 'a.ts', 1, 'P3: minor.'),
        thread('p1-b', 'b.ts', 1, 'P1: in the second file.'),
        thread('p1-a-late', 'a.ts', 40, 'P1: later in the first file.'),
        thread('p1-a', 'a.ts', 5, 'P1: early in the first file.'),
        thread('p2-unknown', 'not-in-diff.ts', 1, 'P2: file the diff does not list.'),
        thread('p2', 'b.ts', 9, 'P2: middling.'),
        thread('general', '__general__', 0, 'P1: summary'),
        thread('gone', 'a.ts', 2, 'P1: dismissed', 'dismissed'),
      ],
      SEVERITIES,
      ['a.ts', 'b.ts'],
    )

    expect(findings.map(finding => finding.thread.id)).toEqual([
      'p1-a',
      'p1-a-late',
      'p1-b',
      'p2',
      'p2-unknown',
      'p3',
      'none',
    ])
    expect(findings.map(finding => finding.severity)).toEqual([
      'P1',
      'P1',
      'P1',
      'P2',
      'P2',
      'P3',
      null,
    ])
    expect(findings.at(-1)?.rank).toBe(3)
    expect(findings[0]).toMatchObject({ title: 'early in the first file.', detail: '' })
  })

  it('builds the dismissed ones when asked', () => {
    const dismissed = buildFindings(
      [thread('a', 'a.ts', 1, 'P1: open'), thread('b', 'a.ts', 2, 'P2: no', 'dismissed')],
      SEVERITIES,
      ['a.ts'],
      'dismissed',
    )
    expect(dismissed.map(finding => finding.thread.id)).toEqual(['b'])
  })

  it('counts them by severity in the labels’ order, unlabelled last', () => {
    const findings = buildFindings(
      [
        thread('x', 'a.ts', 1, 'P3: a'),
        thread('y', 'a.ts', 2, 'nothing'),
        thread('z', 'a.ts', 3, 'P1: b'),
        thread('w', 'a.ts', 4, 'P3: c'),
      ],
      SEVERITIES,
      ['a.ts'],
    )
    expect(countBySeverity(findings, SEVERITIES)).toEqual([
      { severity: 'P1', count: 1 },
      { severity: 'P3', count: 2 },
      { severity: null, count: 1 },
    ])
  })
})

describe('originOf', () => {
  it.each([
    ['a finding not sent anywhere', {}, 'local'],
    ['a thread brought in from GitHub', { githubCommentId: 7 }, 'github'],
    [
      'a finding posted from here',
      { submittedAt: '2026-12-01T00:00:00Z', githubCommentId: 7 },
      'posted',
    ],
    [
      'a finding posted before GitHub gave it an id',
      { submittedAt: '2026-12-01T00:00:00Z' },
      'posted',
    ],
  ] as const)('reads %s as %s', (_name, fields, origin) => {
    expect(originOf(makeThread({ ...fields, comments: [makeComment({ body: 'P1: x' })] }))).toBe(
      origin,
    )
  })
})

describe('countOwnAgentFindings', () => {
  it('counts the open findings an agent wrote here, and nothing else', () => {
    function agent(id: string, overrides = {}) {
      return makeThread({ id, comments: [makeComment({ body: 'P2: x' })], ...overrides })
    }

    expect(
      countOwnAgentFindings([
        agent('a'),
        agent('b'),
        agent('from-github', { githubCommentId: 7 }),
        agent('dismissed', { status: 'dismissed' }),
        agent('general', { filePath: '__general__' }),
        makeThread({
          id: 'mine',
          comments: [makeComment({ body: 'P2: x', author: { name: 'Me', type: 'user' } })],
        }),
      ]),
    ).toBe(2)
  })
})
