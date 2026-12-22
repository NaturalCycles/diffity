import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { UserPreferences } from '../../shared/api/index.js';
import { usePreference } from './use-preference.js';
import { useTheme } from './use-theme.js';
import { bodyText, requestUrl } from '../test/wire.js';

let store: Map<string, string>;
let server: UserPreferences | null;
let patches: UserPreferences[];
/** Holds the GET until the test lets it answer. */
let release: () => void;

 async function stubbedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  if (server === null) {
    return Response.json({ error: 'Not found' }, { status: 404 });
  }
  if (init?.method === 'PATCH') {
    const update = JSON.parse(bodyText(init)) as UserPreferences;
    patches.push(update);
    server = requestUrl(input).includes('missing=1') ? { ...update, ...server } : { ...server, ...update };
    return Response.json(server, { status: 200 });
  }
  const answer = JSON.stringify(server);
  return new Promise(resolve => {
    release = () => resolve(new Response(answer, { status: 200 }));
  });
}

function mount<T>(hook: () => T) {
  const queryClient = new QueryClient();
  return renderHook(hook, {
    wrapper: ({ children }) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>,
  });
}

beforeEach(() => {
  store = new Map();
  server = {};
  patches = [];
  release = () => {};
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => void store.set(key, value),
    removeItem: (key: string) => void store.delete(key),
  });
  vi.stubGlobal('fetch', vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(stubbedFetch));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('a preference', () => {
  it('shows the browser\'s copy until the server answers, then the server\'s value, and keeps that copy', async () => {
    store.set('diffity-flow-section-order', JSON.stringify(['interface', 'finding', 'decision']));
    server = { flowSectionOrder: ['decision', 'interface', 'finding'] };
    const { result } = mount(() => usePreference('flowSectionOrder'));

    expect(result.current[0]).toEqual(['interface', 'finding', 'decision']);
    act(() => release());
    await waitFor(() => expect(result.current[0]).toEqual(['decision', 'interface', 'finding']));
    expect(store.get('diffity-flow-section-order')).toBe('["decision","interface","finding"]');
    expect(store.get('diffity-flow-section-order-synced')).toBe('1');
    expect(patches).toEqual([]);
  });

  it('writes a change to the browser and to the server', async () => {
    const { result } = mount(() => usePreference('wrapLines'));
    act(() => release());
    await waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1));

    act(() => result.current[1](false));
    expect(result.current[0]).toBe(false);
    expect(store.get('diffity-wrap-lines')).toBe('false');
    await waitFor(() => expect(patches).toEqual([{ wrapLines: false }]));
  });

  it('sends a value only this browser has to the server, as for a choice made before the server kept them', async () => {
    store.set('diffity-theme', 'dark');
    const { result } = mount(() => useTheme());
    expect(result.current.theme).toBe('dark');
    expect(document.documentElement.dataset['theme']).toBe('dark');

    act(() => release());
    await waitFor(() => expect(patches).toEqual([{ theme: 'dark' }]));
    expect(result.current.theme).toBe('dark');
    await waitFor(() => expect(store.get('diffity-theme-synced')).toBe('1'));
  });

  it('drops a cached value that was in step with a server when the server now has none, as for another user of this browser', async () => {
    store.set('diffity-theme', 'dark');
    store.set('diffity-theme-synced', '1');
    const { result } = mount(() => usePreference('theme'));
    expect(result.current[0]).toBe('dark');

    act(() => release());
    await waitFor(() => expect(result.current[0]).toBeNull());
    expect(store.has('diffity-theme')).toBe(false);
    expect(store.has('diffity-theme-synced')).toBe(false);
    await act(() => Promise.resolve());
    expect(patches).toEqual([]);
  });

  it('sends the values only this browser has together and once, whatever number of components use them', async () => {
    store.set('diffity-theme', 'dark');
    store.set('diffity-wrap-lines', 'true');
    mount(() => [usePreference('theme'), usePreference('theme'), usePreference('wrapLines')] as const);

    act(() => release());
    await waitFor(() => expect(store.get('diffity-wrap-lines-synced')).toBe('1'));
    await act(() => Promise.resolve());
    expect(patches).toEqual([{ theme: 'dark', wrapLines: true }]);
  });

  it('keeps a value the server got elsewhere while it was answering, over the one only this browser has', async () => {
    store.set('diffity-theme', 'dark');
    const { result } = mount(() => usePreference('theme'));
    server = { theme: 'light' };

    act(() => release());
    await waitFor(() => expect(result.current[0]).toBe('light'));
    expect(server).toEqual({ theme: 'light' });
    await waitFor(() => expect(store.get('diffity-theme')).toBe('light'));
    expect(store.get('diffity-theme-synced')).toBe('1');
  });

  it('drops such a cached value for every component that uses it, and sends none of them', async () => {
    store.set('diffity-theme', 'dark');
    store.set('diffity-theme-synced', '1');
    const { result } = mount(() => [usePreference('theme'), usePreference('theme')] as const);

    act(() => release());
    await waitFor(() => expect(result.current[1][0]).toBeNull());
    expect(result.current[0][0]).toBeNull();
    await act(() => Promise.resolve());
    expect(patches).toEqual([]);
    expect(store.has('diffity-theme')).toBe(false);
  });

  it('never drops a choice made on this page load', async () => {
    store.set('diffity-wrap-lines', 'true');
    store.set('diffity-wrap-lines-synced', '1');
    const { result } = mount(() => usePreference('wrapLines'));

    act(() => result.current[1](false));
    act(() => release());
    await waitFor(() => expect(patches).toEqual([{ wrapLines: false }]));
    expect(result.current[0]).toBe(false);
    expect(store.get('diffity-wrap-lines')).toBe('false');
  });

  it('keeps a choice made before the server answered, although the answer is older', async () => {
    server = { wrapLines: true };
    const { result } = mount(() => usePreference('wrapLines'));

    act(() => result.current[1](false));
    act(() => release());
    await waitFor(() => expect(patches).toEqual([{ wrapLines: false }]));

    expect(result.current[0]).toBe(false);
    expect(store.get('diffity-wrap-lines')).toBe('false');
  });

  it('sends changes one after another, so the last choice is the one the server keeps', async () => {
    const { result } = mount(() => usePreference('wrapLines'));
    act(() => release());
    await waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1));
    const answers: (() => void)[] = [];
    vi.mocked(fetch).mockImplementation((_input, init) => new Promise(resolve => {
      patches.push(JSON.parse(bodyText(init)) as UserPreferences);
      answers.push(() => resolve(new Response('{}', { status: 200 })));
    }));

    act(() => result.current[1](false));
    act(() => result.current[1](true));
    await waitFor(() => expect(patches).toEqual([{ wrapLines: false }]));

    act(() => answers[0]());
    await waitFor(() => expect(patches).toEqual([{ wrapLines: false }, { wrapLines: true }]));
  });

  it('ignores a value in the browser that is not valid', () => {
    store.set('diffity-hide-whitespace', 'maybe');
    store.set('diffity-flow-section-order', '["finding","finding","decision"]');
    expect(mount(() => usePreference('hideWhitespace')).result.current[0]).toBeNull();
    expect(mount(() => usePreference('flowSectionOrder')).result.current[0]).toBeNull();
  });

  it('lives in the browser alone when the server cannot be reached, with nothing shown', async () => {
    server = null;
    store.set('diffity-hide-whitespace', 'false');
    const { result } = mount(() => usePreference('hideWhitespace'));
    await waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1));

    expect(result.current[0]).toBe(false);
    act(() => result.current[1](true));
    expect(result.current[0]).toBe(true);
    expect(store.get('diffity-hide-whitespace')).toBe('true');
    expect(document.querySelector('[data-sonner-toast]')).toBeNull();

    store.set('diffity-theme', 'dark');
    store.set('diffity-theme-synced', '1');
    const theme = mount(() => usePreference('theme'));
    await act(() => Promise.resolve());
    expect(theme.result.current[0]).toBe('dark');
    expect(store.get('diffity-theme')).toBe('dark');
  });
});
