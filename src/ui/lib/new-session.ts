import type { NextPull } from '../../shared/api/index.js'
import { navigation } from './session-head.js'

/**
 * Creates the reader's session of a pull request and opens it in this tab. The page's Content-Security-Policy allows
 * no form post, so this sends what the form on the Sessions page sends.
 */
export async function openNewSession(
  pull: Pick<NextPull, 'owner' | 'repo' | 'number'>,
  askForReview: boolean,
): Promise<void> {
  const form = new URLSearchParams({ repo: `${pull.owner}/${pull.repo}`, pr: String(pull.number) })
  if (askForReview) {
    form.set('review', '1')
  }
  // Answered with a redirect to the session, which `fetch` follows.
  const res = await fetch('/sessions', { method: 'POST', body: form })
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`)
  }
  navigation.assign(res.url)
}
