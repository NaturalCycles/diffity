import { describe, it, expect, beforeEach } from 'vitest';
import { evictOldest, loadDecided, saveDecided } from '../src/lib/flow-progress';

describe('flow progress in localStorage', () => {
  let store: Map<string, string>;

  beforeEach(() => {
    store = new Map<string, string>();
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
      removeItem: (key: string) => void store.delete(key),
    };
  });

  it('round-trips the decided items of each session apart', () => {
    saveDecided('s1', ['finding:a', 'step:b']);
    saveDecided('s2', new Set(['finding:c']));

    expect(loadDecided('s1')).toEqual(new Set(['finding:a', 'step:b']));
    expect(loadDecided('s2')).toEqual(new Set(['finding:c']));
    expect(loadDecided('s3')).toEqual(new Set());
  });

  it('drops a session’s entry once nothing is decided', () => {
    saveDecided('s1', ['finding:a']);
    saveDecided('s1', []);

    expect(loadDecided('s1')).toEqual(new Set());
    expect(JSON.parse(store.get('diffity-flow') ?? '{}').entries).toEqual({});
  });

  it('reads garbage, another version or a wrong shape as nothing decided', () => {
    store.set('diffity-flow', '{not json');
    expect(loadDecided('s1')).toEqual(new Set());

    store.set('diffity-flow', JSON.stringify({ version: 99, seq: 1, entries: { s1: { seq: 1, updatedAt: 1, decided: ['x'] } } }));
    expect(loadDecided('s1')).toEqual(new Set());

    store.set('diffity-flow', JSON.stringify({ version: 1, seq: 1, entries: { s1: { seq: 1, updatedAt: 1, decided: 'x' } } }));
    expect(loadDecided('s1')).toEqual(new Set());
  });

  it('keeps only the most recently written sessions', () => {
    for (let i = 0; i < 25; i++) {
      saveDecided(`s${i}`, [`finding:${i}`]);
    }

    expect(loadDecided('s0')).toEqual(new Set());
    expect(loadDecided('s4')).toEqual(new Set());
    expect(loadDecided('s5')).toEqual(new Set(['finding:5']));
    expect(loadDecided('s24')).toEqual(new Set(['finding:24']));
  });

  it('survives storage that throws', () => {
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('full');
      },
    };

    expect(() => saveDecided('s1', ['finding:a'])).not.toThrow();
    expect(loadDecided('s1')).toEqual(new Set());
  });
});

describe('evictOldest', () => {
  it('keeps the entries with the highest write counter', () => {
    const entry = (seq: number) => ({ seq, updatedAt: 0, decided: [] });
    expect(Object.keys(evictOldest({ a: entry(3), b: entry(1), c: entry(2) }, 2)).sort()).toEqual(['a', 'c']);
  });
});
