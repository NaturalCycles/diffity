import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import NotFound, { clientLoader } from '../src/routes/$';

afterEach(cleanup);

describe('an address the session has no page at', () => {
  it('says the page is not found and links to the session\'s review', async () => {
    const router = createMemoryRouter(
      [
        { path: '/diff', element: null },
        { path: '*', loader: clientLoader, Component: NotFound },
      ],
      { initialEntries: ['/s/abc/nonsense'], basename: '/s/abc' },
    );
    render(<RouterProvider router={router} />);

    expect((await screen.findByRole('heading', { name: 'Page not found' })).tagName).toBe('H1');
    expect(screen.getByRole('link', { name: 'Open the review' }).getAttribute('href')).toBe('/s/abc/diff');
  });
});
