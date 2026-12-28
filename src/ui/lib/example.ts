import { createContext, useContext } from 'react'
import { READ_ONLY_TITLE, useReadOnly } from './read-only.js'
import { navigation } from './session-head.js'

export const EXAMPLE_ASK_TITLE =
  'This is an example, so no agent answers. In a real review you ask your agent here.'

export const EXAMPLE_POST_NOTE =
  'This is an example, so nothing is posted. In a real review this button posts to the pull request.'

/** True on the invented example, where the controls that would reach GitHub or an agent do nothing. */
export const ExampleContext = createContext(false)

export function useExample(): boolean {
  return useContext(ExampleContext)
}

/** Why the reader cannot ask the agent on this session, for the disabled button's tooltip; undefined where they can. */
export function useAskLockedTitle(): string | undefined {
  const readOnly = useReadOnly()
  const example = useExample()
  if (readOnly) {
    return READ_ONLY_TITLE
  }
  return example ? EXAMPLE_ASK_TITLE : undefined
}

/**
 * Opens the reader's example review in a new tab. The tab opens in the click itself, before the request, so that a
 * pop-up blocker lets it through; without one, the example opens in this tab.
 */
export async function openExample(): Promise<void> {
  const tab = window.open('about:blank', '_blank')
  if (tab) {
    tab.opener = null
  }
  try {
    // Answered with a redirect to the session, which `fetch` follows.
    const res = await fetch('/example', { method: 'POST' })
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`)
    }
    if (tab) {
      tab.location.href = res.url
    } else {
      navigation.assign(res.url)
    }
  } catch (err) {
    tab?.close()
    throw err
  }
}

/** Goes to the getting-started guide on the Sessions page, and shows it again to a reader who has hidden it. */
export async function openSetUp(): Promise<void> {
  // The answer redirects to the Sessions page, which would otherwise load twice. That page is the place to go also
  // when the request fails.
  await fetch('/getting-started/show', { method: 'POST', redirect: 'manual' }).catch(() => {})
  navigation.assign('/#getting-started')
}
