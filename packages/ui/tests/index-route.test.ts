import { describe, expect, it } from 'vitest';
import { clientLoader } from '../src/routes/_index';

describe('the session root', () => {
  it.each([
    ['http://localhost/', '/diff'],
    ['http://localhost/?mode=diff', '/diff?mode=diff'],
  ])('sends %s on to %s', (url, location) => {
    let thrown: unknown;
    try {
      clientLoader({ request: new Request(url), params: {}, context: {} } as Parameters<typeof clientLoader>[0]);
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(Response);
    expect((thrown as Response).headers.get('Location')).toBe(location);
  });
});
