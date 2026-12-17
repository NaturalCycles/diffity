import { describe, it, expect } from 'vitest';
import type { Tour, TourStep } from '@diffity/api';
import { buildFindings } from '../src/lib/findings';
import {
  buildFlowItems,
  countFlowItems,
  firstItemKey,
  nextItemKey,
  nextToDecideKey,
  positionOf,
  previousItemKey,
  threadsOnPr,
  type FlowItemKind,
} from '../src/lib/flow-items';
import { resolveMode } from '../src/lib/review-mode';
import { makeComment, makeThread } from './helpers/wire';

function step(id: string, sortOrder: number, kind: TourStep['kind'], annotation = id): TourStep {
  return { id, tourId: 'tour', sortOrder, filePath: 'a.ts', startLine: sortOrder, endLine: sortOrder + 1, body: '', annotation, kind, createdAt: '' };
}

function tour(steps: TourStep[], status: Tour['status'] = 'ready'): Tour {
  return { id: 'tour', sessionId: 's', topic: 'Walkthrough', body: '', status, createdAt: '', steps };
}

const findings = buildFindings([
  makeThread({ id: 'late', startLine: 30, comments: [makeComment({ body: 'P2: second.' })] }),
  makeThread({ id: 'first', startLine: 3, endLine: 5, comments: [makeComment({ id: 'c2', body: 'P1: first. More.' })] }),
], ['P1', 'P2'], ['src/a.ts']);

const walkthrough = tour([
  step('i1', 4, 'interface'),
  step('d2', 3, 'decision'),
  step('s1', 1, 'stop'),
  step('d1', 2, 'decision'),
]);

const items = buildFlowItems(findings, walkthrough);

describe('buildFlowItems', () => {
  it('queues the decisions, then the interface changes, then the findings, leaving out reading stops', () => {
    expect(items.map(item => item.key)).toEqual(['step:d1', 'step:d2', 'step:i1', 'finding:first', 'finding:late']);
    expect(items[0]).toMatchObject({ kind: 'decision', filePath: 'a.ts', startLine: 2, endLine: 3, title: 'd1' });
    expect(items[3]).toMatchObject({ kind: 'finding', filePath: 'src/a.ts', side: 'new', startLine: 3, endLine: 5, title: 'first.' });
  });

  it.each([
    [['finding', 'decision', 'interface'], ['finding:first', 'finding:late', 'step:d1', 'step:d2', 'step:i1']],
    [['interface', 'finding', 'decision'], ['step:i1', 'finding:first', 'finding:late', 'step:d1', 'step:d2']],
    [['finding', 'interface', 'decision'], ['finding:first', 'finding:late', 'step:i1', 'step:d1', 'step:d2']],
  ] satisfies [FlowItemKind[], string[]][])('queues the sections in the order %j', (order, keys) => {
    const ordered = buildFlowItems(findings, walkthrough, order);
    expect(ordered.map(item => item.key)).toEqual(keys);
    expect(nextItemKey(ordered, null)).toBe(keys[0]);
    expect(previousItemKey(ordered, 'finding:first')).toBe(order[0] === 'finding' ? null : keys[keys.indexOf('finding:first') - 1]);
    expect(positionOf(ordered, 'step:d2')).toEqual({ index: 2, total: 2 });
  });

  it('finds the next item still to decide after one, past the decided ones, and none past the last', () => {
    expect(nextToDecideKey(items, 'step:d2', new Set(['step:i1']))).toBe('finding:first');
    expect(nextToDecideKey(items, 'step:d2', new Set())).toBe('step:i1');
    expect(nextToDecideKey(items, 'finding:first', new Set(['finding:late']))).toBeNull();
    expect(nextToDecideKey(items, 'finding:late', new Set())).toBeNull();
  });

  it('names a step without a title by its file', () => {
    expect(buildFlowItems([], tour([step('d', 1, 'decision', '')]))[0].title).toBe('a.ts');
  });

  it('has only the findings without a walkthrough', () => {
    expect(buildFlowItems(findings, null).map(item => item.kind)).toEqual(['finding', 'finding']);
  });
});

describe('findings to decide on, and threads already on the pull request', () => {
  const mixed = buildFindings([
    makeThread({ id: 'local', comments: [makeComment({ body: 'P2: ours.' })] }),
    makeThread({ id: 'posted', submittedAt: '2026-12-02T00:00:00Z', comments: [makeComment({ body: 'P2: sent.' })] }),
    makeThread({ id: 'copilot', githubCommentId: 1, comments: [makeComment({ body: 'P1: theirs.', author: { name: 'Copilot', type: 'user' } })] }),
    makeThread({ id: 'author', githubCommentId: 2, comments: [makeComment({ body: 'Done.', author: { name: 'Octo', type: 'user' } })] }),
  ], ['P1', 'P2', 'P3'], ['src/a.ts']);

  it.each([
    ['without a pull request author', null, ['finding:local'], ['copilot', 'posted', 'author']],
    ['with the author, matched without regard to case', 'octo', ['finding:local'], ['copilot', 'posted']],
    ['with someone else as the author', 'Copilot', ['finding:local'], ['posted', 'author']],
  ])('queues only the local ones and lists the rest for reading, %s', (_case, prAuthor, queued, onPr) => {
    expect(buildFlowItems(mixed, null).map(item => item.key)).toEqual(queued);
    expect(threadsOnPr(mixed, prAuthor).map(finding => finding.thread.id)).toEqual(onPr);
  });
});

describe('moving through the queue', () => {
  it('goes forward and back, and stops at the ends', () => {
    expect(nextItemKey(items, null)).toBe('step:d1');
    expect(nextItemKey(items, 'step:i1')).toBe('finding:first');
    expect(nextItemKey(items, 'finding:late')).toBeNull();
    expect(previousItemKey(items, 'finding:first')).toBe('step:i1');
    expect(previousItemKey(items, 'step:d1')).toBeNull();
    expect(previousItemKey(items, 'missing')).toBeNull();
  });

  it('finds the start of each part, and where an item stands in its part', () => {
    expect(firstItemKey(items, 'decision')).toBe('step:d1');
    expect(firstItemKey(buildFlowItems(findings, null), 'interface')).toBeNull();
    expect(positionOf(items, 'step:d2')).toEqual({ index: 2, total: 2 });
    expect(positionOf(items, 'finding:first')).toEqual({ index: 1, total: 2 });
    expect(positionOf(items, 'missing')).toBeNull();
  });

  it('counts each part and what is decided', () => {
    expect(countFlowItems(items, new Set(['finding:late', 'step:i1', 'step:gone']))).toEqual({
      findings: 2, decisions: 2, interfaces: 1, decided: 2,
    });
  });
});

describe('resolveMode', () => {
  it.each([
    ['the URL', 'diff', 'flow', true, 'diff'],
    ['the URL over nothing', 'flow', null, true, 'flow'],
    ['the stored choice', null, 'diff', true, 'diff'],
    ['the stored choice over a bad URL value', 'weird', 'diff', true, 'diff'],
    ['the flow for a session with no choice made, reviewed or not', null, null, true, 'flow'],
    ['the diff for a page without a session', null, null, false, 'diff'],
  ] satisfies [string, string | null, string | null, boolean, string][])('follows %s', (_case, fromUrl, stored, hasSession, expected) => {
    expect(resolveMode(fromUrl, stored, hasSession)).toBe(expected);
  });
});
