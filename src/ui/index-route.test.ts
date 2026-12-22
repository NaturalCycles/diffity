import { waitFor } from '@testing-library/react'
import { createMemoryRouter } from 'react-router'
import { describe, expect, it } from 'vitest'
import { clientLoader } from './routes/_index.js'

describe('the session root', () => {
  it.each([
    ['http://localhost/', '/diff'],
    ['http://localhost/?mode=diff', '/diff?mode=diff'],
  ])('sends %s on to %s', (url, location) => {
    let thrown: unknown
    try {
      clientLoader({ request: new Request(url), params: {}, context: {} } as Parameters<
        typeof clientLoader
      >[0])
    } catch (err) {
      thrown = err
    }
    expect(thrown).toBeInstanceOf(Response)
    expect((thrown as Response).headers.get('Location')).toBe(location)
    // Replacing the entry lets Back leave the review instead of landing on the root and coming back.
    expect((thrown as Response).headers.get('X-Remix-Replace')).toBe('true')
  })
})

describe('Back from the review', () => {
  it('leaves for the page before the session instead of returning to the review', async () => {
    const router = createMemoryRouter(
      [
        {
          path: '/',
          loader: ({ request }) =>
            clientLoader({ request, params: {}, context: {} } as Parameters<
              typeof clientLoader
            >[0]),
        },
        { path: '/diff', element: null },
        { path: '/before', element: null },
      ],
      { initialEntries: ['/before', '/'], initialIndex: 1 },
    )
    router.initialize()
    await waitFor(() => expect(router.state.location.pathname).toBe('/diff'))

    await router.navigate(-1)

    await waitFor(() => expect(router.state.location.pathname).toBe('/before'))
    router.dispose()
  })
})
