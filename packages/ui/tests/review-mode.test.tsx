import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, cleanup, screen, act } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { useReviewMode } from '../src/hooks/use-flow';

let store: Map<string, string>;
let setMode: ((mode: 'flow' | 'diff') => void) | null;
let currentUrl: () => string;

describe('the mode the review page opens in', () => {
  it('waits until the page is ready', () => {
    mount('/diff', { ready: false });
    expect(mode()).toBe('pending');
  });

  it('is the flow for a session the reader made no choice on', () => {
    mount('/diff', { ready: true });
    expect(mode()).toBe('flow');
  });

  it('is the diff for a page without a session', () => {
    mount('/diff', { ready: true, sessionId: null });
    expect(mode()).toBe('diff');
  });

  it('writes the settled mode into the URL', () => {
    mount('/diff', { ready: true });
    expect(currentUrl()).toContain('mode=flow');
  });

  it('follows the reader’s last choice on the session over the default', () => {
    store.set('diffity:mode:s1', 'diff');
    mount('/diff', { ready: true });
    expect(mode()).toBe('diff');
  });

  it('follows the URL over the last choice', () => {
    store.set('diffity:mode:s1', 'flow');
    mount('/diff?mode=diff', { ready: true });
    expect(mode()).toBe('diff');
  });

  it('follows the URL before the page is ready', () => {
    mount('/diff?mode=diff', { ready: false });
    expect(mode()).toBe('diff');
  });

  it('remembers a switch for the next visit', () => {
    mount('/diff', { ready: true });
    act(() => setMode?.('diff'));
    expect(mode()).toBe('diff');
    expect(store.get('diffity:mode:s1')).toBe('diff');
  });
});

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

function Harness(props: { ready: boolean; sessionId?: string | null }) {
  const review = useReviewMode({ sessionId: props.sessionId === undefined ? 's1' : props.sessionId, ready: props.ready, reveal: () => true });
  setMode = review.setMode;
  return <div data-testid="mode">{review.mode ?? 'pending'}</div>;
}

function mount(url: string, props: Parameters<typeof Harness>[0]) {
  const router = createMemoryRouter([{ path: '/diff', element: <Harness {...props} /> }], { initialEntries: [url] });
  currentUrl = () => router.state.location.pathname + router.state.location.search;
  return render(<RouterProvider router={router} />);
}

function mode(): string {
  return screen.getByTestId('mode').textContent ?? '';
}
