import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Toaster } from 'sonner'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextPull, NextPullResponse } from '../../../shared/api/index.js'
import { navigation } from '../../lib/session-head.js'
import { requestUrl } from '../../test/wire.js'
import { NextPullNote } from './next-pull.js'

const NEXT: NextPull = {
  owner: 'acme',
  repo: 'widgets',
  number: 9,
  title: 'Rename the field',
  author: 'octocat',
  updatedAt: new Date(Date.now() - 3 * 3_600_000).toISOString(),
  session: null,
}

/** The forms sent to `/sessions`. */
let forms: Record<string, string>[]
/** What the server answers about the next pull request. */
let answered: () => Response
/** What the server answers when a session is made. */
let created: () => Response

beforeEach(() => {
  forms = []
  created = () => redirectedTo('http://localhost/s/made/')
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(requestUrl(input), 'http://localhost')
    if (pathname === '/sessions' && init?.method === 'POST') {
      forms.push(Object.fromEntries(init.body as URLSearchParams))
      return created()
    }
    return pathname === '/api/next-pull' ? answered() : Response.json({}, { status: 404 })
  })
  vi.spyOn(navigation, 'assign').mockImplementation(() => {})
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('what to review next', () => {
  it('should name the next pull request, and lead to the others on Sessions', async () => {
    show({ next: NEXT, more: 2 })
    expect(await screen.findByText('Next: Rename the field')).toBeTruthy()
    expect(screen.getByText('acme/widgets#9 · octocat · updated 3 hours ago')).toBeTruthy()
    expect(screen.getByRole('link', { name: '2 more on Sessions →' }).getAttribute('href')).toBe(
      '/',
    )
  })

  it.each([
    { label: 'Open', started: false },
    { label: 'Continue', started: true },
  ])(
    'should open the session in this tab with $label when started is $started',
    async ({ label, started }) => {
      show({ next: { ...NEXT, session: { id: 's9', started } } })
      const link = await screen.findByRole('link', { name: label })
      expect(link.getAttribute('href')).toBe('/s/s9/')
      expect(link.getAttribute('target')).toBeNull()
      expect(screen.queryByRole('button')).toBeNull()
      expect(screen.getByRole('link', { name: 'Sessions →' })).toBeTruthy()
    },
  )

  it.each([
    {
      label: 'Review',
      agentReachable: true,
      form: { repo: 'acme/widgets', pr: '9', review: '1' },
    },
    { label: 'Create session', agentReachable: false, form: { repo: 'acme/widgets', pr: '9' } },
  ])(
    'should create the session with $label when agentReachable is $agentReachable, and open it in this tab',
    async ({ label, agentReachable, form }) => {
      show({ next: NEXT, agentReachable })
      await userEvent.click(await screen.findByRole('button', { name: label }))
      await waitFor(() =>
        expect(navigation.assign).toHaveBeenCalledWith('http://localhost/s/made/'),
      )
      expect(forms).toEqual([form])
    },
  )

  it('should say when the session could not be created, and let the reader try again', async () => {
    created = () => new Response('<h1>No session was created</h1>', { status: 502 })
    show({ next: NEXT, agentReachable: true })
    await userEvent.click(await screen.findByRole('button', { name: 'Review' }))
    expect(await screen.findByText('Could not create the session')).toBeTruthy()
    expect(navigation.assign).not.toHaveBeenCalled()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Review' }).disabled).toBe(false)
  })

  it('should say that nothing else waits', async () => {
    show({ next: null })
    expect(await screen.findByText('Nothing else is waiting for your review.')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Sessions →' }).getAttribute('href')).toBe('/')
  })

  it('should show only the link to Sessions when the list cannot be read', async () => {
    show(Response.json({ error: 'GitHub is down' }, { status: 502 }))
    const link = await screen.findByRole('link', { name: 'Sessions →' })
    expect(screen.getByRole('region', { name: 'Next review' }).textContent).toBe(link.textContent)
    expect(screen.queryByText(/GitHub is down/)).toBeNull()
  })
})

function show(answer: Partial<NextPullResponse> | Response): void {
  answered = () =>
    answer instanceof Response
      ? answer
      : Response.json({ next: null, more: 0, agentReachable: false, ...answer })
  render(
    <QueryClientProvider client={new QueryClient()}>
      <NextPullNote postedAt="2026-12-10T00:00:00Z" />
      <Toaster />
    </QueryClientProvider>,
  )
}

/** A response as `fetch` gives it once it followed the redirect. */
function redirectedTo(url: string): Response {
  return Object.defineProperty(new Response('<html></html>'), 'url', { value: url })
}
