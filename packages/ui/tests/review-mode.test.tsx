import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup, screen, act } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import type { CommentThread, Tour } from '@diffity/api';
import { useReviewMode } from '../src/hooks/use-flow';
import { makeComment, makeThread } from './helpers/wire';

const agentFinding = makeThread({ id: 'f1', comments: [makeComment({ body: 'P2: The range resets.' })] });
const userFinding = makeThread({
  id: 'u1',
  comments: [makeComment({ body: 'P2: The range resets.', author: { name: 'Me', type: 'user' } })],
});
const readyTour: Tour = { id: 'tour', sessionId: 's1', topic: 'Walkthrough', body: '', status: 'ready', steps: [], createdAt: '' };

let store: Map<string, string>;
let setMode: ((mode: 'flow' | 'diff') => void) | null;

function Harness(props: { ready: boolean; threads: CommentThread[]; tours?: Tour[] }) {
  const review = useReviewMode({ sessionId: 's1', ready: props.ready, threads: props.threads, tours: props.tours, reveal: () => true });
  setMode = review.setMode;
  return <div data-testid="mode">{review.mode ?? 'pending'}</div>;
}

function mount(url: string, props: Parameters<typeof Harness>[0]) {
  const router = createMemoryRouter([{ path: '/diff', element: <Harness {...props} /> }], { initialEntries: [url] });
  return render(<RouterProvider router={router} />);
}

function mode(): string {
  return screen.getByTestId('mode').textContent ?? '';
}

beforeEach(() => {
  store = new Map();
  setMode = null;
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the mode the review page opens in', () => {
  it('waits until the threads and walkthroughs are in', () => {
    mount('/diff', { ready: false, threads: [agentFinding] });
    expect(mode()).toBe('pending');
  });

  it('is the flow when an agent left an open finding', () => {
    mount('/diff', { ready: true, threads: [agentFinding] });
    expect(mode()).toBe('flow');
  });

  it('is the flow when a walkthrough is ready', () => {
    mount('/diff', { ready: true, threads: [], tours: [readyTour] });
    expect(mode()).toBe('flow');
  });

  it('is the diff when only the reader commented', () => {
    mount('/diff', { ready: true, threads: [userFinding] });
    expect(mode()).toBe('diff');
  });

  it('follows the reader’s last choice on the session over the default', () => {
    store.set('diffity:mode:s1', 'diff');
    mount('/diff', { ready: true, threads: [agentFinding] });
    expect(mode()).toBe('diff');
  });

  it('follows the URL over the last choice', () => {
    store.set('diffity:mode:s1', 'diff');
    mount('/diff?mode=flow', { ready: true, threads: [] });
    expect(mode()).toBe('flow');
  });

  it('remembers a switch for the next visit', () => {
    mount('/diff', { ready: true, threads: [agentFinding] });
    act(() => setMode?.('diff'));
    expect(mode()).toBe('diff');
    expect(store.get('diffity:mode:s1')).toBe('diff');
  });
});
