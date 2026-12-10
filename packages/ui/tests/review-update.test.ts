import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { ReviewRun, Tour, TourStep } from '@diffity/api';
import { buildFindings } from '../src/lib/findings';
import { buildChanges, isUnchanged } from '../src/lib/flow-changes';
import { buildFlowItems, countFlowItems, findingDecidedKey, type FlowSession } from '../src/lib/flow-items';
import { carryDecided, changesSeenKey, loadDecided, saveDecided } from '../src/lib/flow-progress';
import { reviewStatus } from '../src/lib/review-status';
import { advanceAndGo, navigation } from '../src/lib/session-head';
import { makeComment, makeThread } from './helpers/wire';

const HEAD = 'b'.repeat(40);
const UPDATED: FlowSession = { headSha: HEAD, updated: true };

function step(id: string, sortOrder: number, kind: TourStep['kind'], change: TourStep['change'] = null): TourStep {
  return { id, tourId: 'tour', sortOrder, filePath: 'src/a.ts', startLine: sortOrder, endLine: sortOrder, body: '', annotation: id, kind, createdAt: '', change };
}

function tour(steps: TourStep[]): Tour {
  return { id: 'tour', sessionId: 's', topic: 'Walkthrough', body: '', status: 'ready', createdAt: '', steps };
}

function findingsOf(status: 'open' | 'resolved' = 'open') {
  return buildFindings([
    makeThread({ id: 'kept', startLine: 1, carried: true, recheck: { verdict: 'kept', note: null, previousBody: null }, comments: [makeComment({ body: 'P2: Kept.' })] }),
    makeThread({ id: 'reworded', startLine: 2, carried: true, recheck: { verdict: 'changed', note: null, previousBody: 'P2: Old.' }, comments: [makeComment({ body: 'P2: Reworded.' })] }),
    makeThread({ id: 'unchecked', startLine: 3, carried: true, comments: [makeComment({ body: 'P3: Unchecked.' })] }),
    makeThread({ id: 'added', startLine: 4, comments: [makeComment({ body: 'P1: Added.' })] }),
    makeThread({ id: 'gone', startLine: 5, status: 'resolved', carried: true, recheck: { verdict: 'fixed', note: 'Removed in abc', previousBody: null }, comments: [makeComment({ body: 'P1: Gone.' })] }),
  ], ['P1', 'P2', 'P3'], ['src/a.ts'], status);
}

let store: Map<string, string>;

beforeEach(() => {
  store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the flow items of an updated review', () => {
  it('marks new and changed items, and gives a changed one a decided key at this head', () => {
    const items = buildFlowItems(findingsOf(), tour([step('d1', 1, 'decision', 'new'), step('d2', 2, 'decision', 'changed'), step('d3', 3, 'decision')]), undefined, UPDATED);
    const byKey = new Map(items.map(item => [item.key, item]));

    expect(byKey.get('finding:added')).toMatchObject({ change: 'new', decidedKey: 'finding:added' });
    expect(byKey.get('finding:reworded')).toMatchObject({ change: 'changed', decidedKey: 'finding:reworded@bbbbbbb' });
    expect(byKey.get('finding:kept')).toMatchObject({ change: null, decidedKey: 'finding:kept' });
    expect(byKey.get('step:d1')).toMatchObject({ change: 'new', decidedKey: 'step:d1' });
    expect(byKey.get('step:d2')).toMatchObject({ change: 'changed', decidedKey: 'step:d2@bbbbbbb' });
    expect(byKey.get('step:d3')).toMatchObject({ change: null, decidedKey: 'step:d3' });
  });

  it('asks again about a changed finding the reader decided at the older head, and not about the others', () => {
    const items = buildFlowItems(findingsOf(), null, undefined, UPDATED);
    const decidedEarlier = new Set(['finding:kept', 'finding:reworded', 'finding:unchecked']);

    expect(countFlowItems(items, decidedEarlier).decided).toBe(2);
    const reworded = findingsOf().find(finding => finding.thread.id === 'reworded');
    expect(reworded && findingDecidedKey(reworded, UPDATED)).toBe('finding:reworded@bbbbbbb');
  });

  it('marks nothing new before the update is done', () => {
    const items = buildFlowItems(findingsOf(), null, undefined, { headSha: HEAD, updated: false });
    expect(items.find(item => item.key === 'finding:added')?.change).toBeNull();
  });
});

describe('what the update changed', () => {
  it('sorts the findings into fixed, changed and new, and counts the rest', () => {
    const changes = buildChanges(findingsOf(), findingsOf('resolved'), tour([step('s1', 1, 'stop', 'new'), step('d1', 2, 'decision')]), UPDATED);

    expect(changes.fixed.map(finding => finding.thread.id)).toEqual(['gone']);
    expect(changes.changed.map(finding => finding.thread.id)).toEqual(['reworded']);
    expect(changes.added.map(finding => finding.thread.id)).toEqual(['added']);
    expect(changes.steps.map(item => item.id)).toEqual(['s1']);
    expect(changes.kept).toBe(1);
    expect(changes.notRechecked).toBe(1);
    expect(isUnchanged(changes)).toBe(false);
  });

  it('is unchanged when every carried finding was kept', () => {
    const kept = buildFindings([
      makeThread({ id: 'kept', carried: true, recheck: { verdict: 'kept', note: null, previousBody: null }, comments: [makeComment({ body: 'P2: Kept.' })] }),
    ], ['P2'], ['src/a.ts']);
    expect(isUnchanged(buildChanges(kept, [], null, UPDATED))).toBe(true);
  });
});

describe('decisions carried to a newer session', () => {
  it('adds the older session’s decisions to the newer one’s own', () => {
    saveDecided('old', ['finding:a', 'step:b']);
    saveDecided('new', ['finding:c']);

    carryDecided('old', 'new');

    expect(loadDecided('new')).toEqual(new Set(['finding:a', 'step:b', 'finding:c']));
    expect(loadDecided('old')).toEqual(new Set(['finding:a', 'step:b']));
  });

  it('go along when the page moves to the newer session', async () => {
    saveDecided('old', ['finding:a']);
    vi.stubGlobal('fetch', async () => Response.json({ sessionId: 'new', headSha: HEAD }));
    const replace = vi.spyOn(navigation, 'replace').mockImplementation(() => {});

    expect(await advanceAndGo('old')).toBe(true);

    expect(replace).toHaveBeenCalledWith('/s/new/');
    expect(loadDecided('new')).toEqual(new Set(['finding:a']));
  });

  it('names the head in the key of the seen "What changed" screen', () => {
    expect(changesSeenKey(HEAD)).toBe('changes:bbbbbbb');
  });
});

describe('the status of an update', () => {
  const update = { previousHead: 'a'.repeat(40) };
  const quiet = { findings: 0, agentCalled: false, ready: false };

  function run(state: ReviewRun['state']): ReviewRun {
    return { state, queuedAt: null, startedAt: null, doneAt: null, note: '', update };
  }

  it('says the review is being updated while it is queued, claimed or under way', () => {
    for (const state of ['queued', 'claimed', 'reviewing'] as const) {
      expect(reviewStatus(run(state), quiet)?.label).toBe('Updating the review for the new commits');
    }
    expect(reviewStatus(run('reviewing'), { ...quiet, findings: 2 })?.detail).toBe('2 findings so far');
  });
});
