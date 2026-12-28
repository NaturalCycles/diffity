// @vitest-environment jsdom
import { runInThisContext } from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { gettingStarted } from './getting-started.js'
import type { SetUpSteps } from './getting-started.js'
import { SECTIONS_SCRIPT, SESSIONS_SCRIPT, sessionsStatus } from './html.js'

// The server's TypeScript configuration has no DOM types.
const { document } = globalThis as any

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('refreshing the Sessions page', () => {
  it('should keep a step of the guide as the reader left it until the step is done', async () => {
    document.body.innerHTML = `${sessionsStatus(Date.now(), Date.now())}<div id="sessions">${guide({ gitHub: true, agent: false, review: false })}</div>`
    let answer = guide({ gitHub: true, agent: false, review: false })
    vi.stubGlobal('fetch', async () => new Response(answer))
    runInThisContext(SECTIONS_SCRIPT)
    runInThisContext(SESSIONS_SCRIPT)
    expect(openSteps()).toEqual(['agent'])

    document.querySelector('[data-step=agent]').open = false
    document.querySelector('[data-step=routine]').open = true
    await refresh()
    expect(openSteps()).toEqual(['routine'])

    answer = guide({ gitHub: true, agent: true, review: false })
    await refresh()
    expect(openSteps()).toEqual(['routine', 'review'])
  })
})

function guide(steps: SetUpSteps): string {
  return gettingStarted({
    steps,
    gitHubApp: false,
    routine: false,
    examplePull: null,
    mcpUrl: 'https://diffity.example/mcp',
  })
}

function openSteps(): string[] {
  return [...document.querySelectorAll('details[data-step][open]')].map(step => step.dataset.step)
}

async function refresh(): Promise<void> {
  const before = document.querySelector('[data-step]')
  document.getElementById('sessions-reload').click()
  await vi.waitFor(() => expect(document.querySelector('[data-step]')).not.toBe(before))
}
