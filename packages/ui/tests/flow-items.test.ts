import { describe, it, expect } from 'vitest';
import type { CommentThread, ReviewState, Tour, TourStep } from '@diffity/api';
import { buildFindings } from '../src/lib/findings';
import {
  buildFlowItems,
  countFlowItems,
  firstItemKey,
  nextItemKey,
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
  it('queues the findings, then the decisions, then the interface changes, leaving out reading stops', () => {
    expect(items.map(item => item.key)).toEqual(['finding:first', 'finding:late', 'step:d1', 'step:d2', 'step:i1']);
    expect(items[0]).toMatchObject({ kind: 'finding', filePath: 'src/a.ts', side: 'new', startLine: 3, endLine: 5, title: 'first.' });
    expect(items[2]).toMatchObject({ kind: 'decision', filePath: 'a.ts', startLine: 2, endLine: 3, title: 'd1' });
  });

  it.each([
    [['decision', 'interface', 'finding'], ['step:d1', 'step:d2', 'step:i1', 'finding:first', 'finding:late']],
    [['interface', 'finding', 'decision'], ['step:i1', 'finding:first', 'finding:late', 'step:d1', 'step:d2']],
    [['finding', 'interface', 'decision'], ['finding:first', 'finding:late', 'step:i1', 'step:d1', 'step:d2']],
  ] satisfies [FlowItemKind[], string[]][])('queues the sections in the order %j', (order, keys) => {
    const ordered = buildFlowItems(findings, walkthrough, order);
    expect(ordered.map(item => item.key)).toEqual(keys);
    expect(nextItemKey(ordered, null)).toBe(keys[0]);
    expect(previousItemKey(ordered, 'finding:first')).toBe(order[0] === 'finding' ? null : keys[keys.indexOf('finding:first') - 1]);
    expect(positionOf(ordered, 'step:d2')).toEqual({ index: 2, total: 2 });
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
    expect(nextItemKey(items, null)).toBe('finding:first');
    expect(nextItemKey(items, 'finding:late')).toBe('step:d1');
    expect(nextItemKey(items, 'step:i1')).toBeNull();
    expect(previousItemKey(items, 'step:d1')).toBe('finding:late');
    expect(previousItemKey(items, 'finding:first')).toBeNull();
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
  const agentFinding = makeThread({ comments: [makeComment({ body: 'P1: x' })] });
  const ownNote = makeThread({ comments: [makeComment({ body: 'mine', author: { name: 'You', type: 'user' } })] });
  const general = makeThread({ filePath: '__general__', comments: [makeComment({ body: 'No issues found.' })] });

  it.each([
    ['the URL', 'diff', 'flow', [agentFinding], undefined, undefined, 'diff'],
    ['the URL over nothing', 'flow', null, [], undefined, undefined, 'flow'],
    ['the URL over a review under way', 'diff', null, [], undefined, 'reviewing', 'diff'],
    ['the stored choice', null, 'diff', [agentFinding], undefined, undefined, 'diff'],
    ['the stored choice over a review under way', null, 'diff', [], undefined, 'queued', 'diff'],
    ['the stored choice over a bad URL value', 'weird', 'flow', [], undefined, undefined, 'flow'],
    ['an open agent finding', null, null, [agentFinding], undefined, undefined, 'flow'],
    ['a ready walkthrough', null, null, [], [tour([])], undefined, 'flow'],
    ['a walkthrough still being built', null, null, [], [tour([], 'building')], undefined, 'diff'],
    ['only the reader’s own notes', null, null, [ownNote], undefined, undefined, 'diff'],
    ['only a general comment', null, null, [general], undefined, undefined, 'diff'],
    ['a dismissed agent finding', null, null, [{ ...agentFinding, status: 'dismissed' as const }], undefined, undefined, 'diff'],
    ['a queued review with nothing to walk through yet', null, null, [], undefined, 'queued', 'flow'],
    ['a review the agent picked up', null, null, [], undefined, 'claimed', 'flow'],
    ['a review under way', null, null, [ownNote], undefined, 'reviewing', 'flow'],
    ['a review nobody picked up', null, null, [], undefined, 'stale', 'diff'],
    ['a finished review with nothing to walk through', null, null, [], undefined, 'done', 'diff'],
  ] satisfies [string, string | null, string | null, CommentThread[], Tour[] | undefined, ReviewState | undefined, string][])('follows %s', (_case, fromUrl, stored, threads, tours, reviewState, expected) => {
    expect(resolveMode(fromUrl, stored, threads, tours, reviewState)).toBe(expected);
  });
});
