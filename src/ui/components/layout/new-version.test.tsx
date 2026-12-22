import { act, cleanup, render, screen } from '@testing-library/react'
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { apiRequest } from '../../lib/request.js'
import { holdUnsavedWork, resetSignInForTests } from '../../lib/sign-in.js'
import {
  newVersionAvailable,
  noteServedVersion,
  pageIdle,
  reloadForNewVersion,
  resetVersionCheckForTests,
} from '../../lib/version-check.js'
import { NEW_VERSION_RETRY_MS, NewVersionBar } from './new-version-bar.js'

beforeEach(() => {
  resetSignInForTests()
  resetVersionCheckForTests('1.0.0+aaaaaaa')
  globalThis.sessionStorage.clear()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})

function memoryStorage(): Pick<Storage, 'getItem' | 'setItem'> {
  const values = new Map<string, string>()
  return {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
  }
}

describe('noticing a new version', () => {
  it('takes the version from every API answer, and ignores the page’s own or none', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(new Response('{}', { headers: { 'X-Version': '1.0.0+aaaaaaa' } }))
        .mockResolvedValueOnce(new Response('{}'))
        .mockResolvedValueOnce(new Response('{}', { headers: { 'X-Version': '1.0.0+bbbbbbb' } })),
    )

    await apiRequest('/api/info')
    await apiRequest('/api/info')
    expect(newVersionAvailable()).toBeNull()
    await apiRequest('/api/info')
    expect(newVersionAvailable()).toBe('1.0.0+bbbbbbb')
  })

  it('never reports one on a page served without a version', () => {
    resetVersionCheckForTests(null)
    noteServedVersion('1.0.0+bbbbbbb')
    expect(newVersionAvailable()).toBeNull()
  })
})

describe('reloading for a new version', () => {
  it('reloads an idle page in place, once per version', () => {
    const reload = vi.fn<() => void>()
    render(<NewVersionBar reload={reload} />)

    act(() => noteServedVersion('1.0.0+bbbbbbb'))
    expect(reload).toHaveBeenCalledOnce()
    expect(globalThis.sessionStorage.getItem('diffity.reloaded-for-version')).toBe(
      '["1.0.0+bbbbbbb"]',
    )

    // The page came back still outdated: it offers the reload instead of reloading again.
    cleanup()
    resetVersionCheckForTests('1.0.0+aaaaaaa')
    render(<NewVersionBar reload={reload} />)
    act(() => noteServedVersion('1.0.0+bbbbbbb'))
    expect(reload).toHaveBeenCalledOnce()
    expect(screen.getByTestId('new-version-bar').textContent).toContain(
      'A new version of diffity is available',
    )

    // A later version reloads once more.
    act(() => noteServedVersion('1.0.0+ccccccc'))
    expect(reload).toHaveBeenCalledTimes(2)
  })

  it('shows the bar while a comment form is open, and reloads once it is closed', () => {
    vi.useFakeTimers()
    const reload = vi.fn<() => void>()
    const form = document.createElement('textarea')
    document.body.append(form)
    render(<NewVersionBar reload={reload} />)

    act(() => noteServedVersion('1.0.0+bbbbbbb'))
    expect(reload).not.toHaveBeenCalled()
    expect(screen.getByTestId('new-version-bar').textContent).toContain(
      'A new version of diffity is available',
    )

    act(() => {
      vi.advanceTimersByTime(NEW_VERSION_RETRY_MS * 3)
    })
    expect(reload).not.toHaveBeenCalled()

    form.remove()
    act(() => {
      vi.advanceTimersByTime(NEW_VERSION_RETRY_MS)
    })
    expect(reload).toHaveBeenCalledOnce()
    act(() => {
      vi.advanceTimersByTime(NEW_VERSION_RETRY_MS * 3)
    })
    expect(reload).toHaveBeenCalledOnce()
  })

  it('reloads from the bar’s button', () => {
    const reload = vi.fn<() => void>()
    document.body.append(document.createElement('textarea'))
    render(<NewVersionBar reload={reload} />)
    act(() => noteServedVersion('1.0.0+bbbbbbb'))

    act(() => screen.getByRole('button', { name: 'Reload' }).click())
    expect(reload).toHaveBeenCalledOnce()
  })

  it('counts typed text, a focused field and an open dialog as busy', () => {
    expect(pageIdle()).toBe(true)
    const input = document.createElement('input')
    document.body.append(input)
    input.value = 'half a filter'
    expect(pageIdle()).toBe(false)
    input.value = ''
    input.focus()
    expect(pageIdle()).toBe(false)
    input.blur()
    expect(pageIdle()).toBe(true)
    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    document.body.append(dialog)
    expect(pageIdle()).toBe(false)
  })

  it('reloads once for each version, also when the server answers two versions in turn', () => {
    const storage = memoryStorage()
    const reload = vi.fn<() => void>()
    noteServedVersion('1.0.0+bbbbbbb')
    expect(reloadForNewVersion(reload, true, storage)).toBe(true)
    noteServedVersion('1.0.0+ccccccc')
    expect(reloadForNewVersion(reload, true, storage)).toBe(true)
    noteServedVersion('1.0.0+bbbbbbb')
    expect(reloadForNewVersion(reload, true, storage)).toBe(false)
    expect(reload).toHaveBeenCalledTimes(2)
  })

  it('counts unsaved work held away from any field as busy', () => {
    const release = holdUnsavedWork()
    expect(pageIdle()).toBe(false)
    release()
    expect(pageIdle()).toBe(true)
  })

  it('never reloads on its own without session storage to remember it by', () => {
    noteServedVersion('1.0.0+bbbbbbb')
    const reload = vi.fn<() => void>()
    expect(reloadForNewVersion(reload, true, null)).toBe(false)
    const throwing = {
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {},
    }
    expect(reloadForNewVersion(reload, true, throwing)).toBe(false)
    expect(reload).not.toHaveBeenCalled()

    const storage = memoryStorage()
    expect(reloadForNewVersion(reload, true, storage)).toBe(true)
    expect(reloadForNewVersion(reload, true, storage)).toBe(false)
    expect(reload).toHaveBeenCalledOnce()
  })
})
