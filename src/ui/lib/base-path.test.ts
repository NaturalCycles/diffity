import { afterEach, describe, expect, it, vi } from 'vitest'
import { normaliseBase, prefixApiPath } from './base.js'

describe('normaliseBase', () => {
  it('keeps an absolute path without its trailing slash', () => {
    expect(normaliseBase('/s/abc')).toBe('/s/abc')
    expect(normaliseBase('/s/abc/')).toBe('/s/abc')
  })

  it('treats anything else as no base', () => {
    expect(normaliseBase(undefined)).toBe('')
    expect(normaliseBase('')).toBe('')
    expect(normaliseBase('/')).toBe('')
    expect(normaliseBase('https://evil.example')).toBe('')
    expect(normaliseBase(42)).toBe('')
  })
})

describe('prefixApiPath', () => {
  it('prefixes API paths only, and nothing without a base', () => {
    expect(prefixApiPath('/s/abc', '/api/diff?ref=work')).toBe('/s/abc/api/diff?ref=work')
    expect(prefixApiPath('/s/abc', '/favicon.svg')).toBe('/favicon.svg')
    expect(prefixApiPath('', '/api/diff')).toBe('/api/diff')
  })
})

describe('the API client', () => {
  afterEach(() => {
    globalThis.__DIFFITY_BASE__ = undefined
    vi.unstubAllGlobals()
    vi.resetModules()
  })

  async function requestedUrls(base: string | undefined): Promise<string[]> {
    if (base !== undefined) {
      globalThis.__DIFFITY_BASE__ = base
    }
    vi.resetModules()
    const fetchMock = vi.fn<() => Promise<Response>>(
      async () =>
        new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const api = await import('./api')
    await api.fetchRepoInfo()
    await api.fetchThreads('sid')
    await api.fetchGitHubDetails()
    await api.updateThreadStatus('t1', 'resolved')
    return fetchMock.mock.calls.map(call => String((call as unknown[])[0]))
  }

  it('fails a threads request the server refused, so a cached list is not replaced by an empty one', async () => {
    vi.resetModules()
    vi.stubGlobal(
      'fetch',
      vi.fn<() => Promise<Response>>(
        async () =>
          new Response('{"error":"down"}', {
            status: 500,
            headers: { 'Content-Type': 'application/json' },
          }),
      ),
    )
    const api = await import('./api')
    await expect(api.fetchThreads('sid')).rejects.toThrow('down')
  })

  it('asks the server at the root when the page has no base', async () => {
    expect(await requestedUrls(undefined)).toEqual([
      '/api/info',
      '/api/threads?session=sid',
      '/api/github/details',
      '/api/threads/t1/status',
    ])
  })

  it('asks under the base the hosted server injected', async () => {
    expect(await requestedUrls('/s/abc')).toEqual([
      '/s/abc/api/info',
      '/s/abc/api/threads?session=sid',
      '/s/abc/api/github/details',
      '/s/abc/api/threads/t1/status',
    ])
  })
})
