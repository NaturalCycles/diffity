import { describe, expect, it } from 'vitest'
import { gettingStarted, nextStep } from './getting-started.js'

describe('the steps of the getting-started guide', () => {
  it.each([
    {
      name: 'nothing done',
      steps: { gitHub: false, agent: false, review: false },
      routine: false,
      states: { gitHub: 'next', agent: 'later', routine: 'later', review: 'later' },
    },
    {
      name: 'GitHub connected',
      steps: { gitHub: true, agent: false, review: false },
      routine: false,
      states: { gitHub: 'done', agent: 'next', routine: 'later', review: 'later' },
    },
    {
      name: 'an agent connected before GitHub',
      steps: { gitHub: false, agent: true, review: false },
      routine: false,
      states: { gitHub: 'next', agent: 'done', routine: 'later', review: 'later' },
    },
    {
      name: 'the optional routine is never next',
      steps: { gitHub: true, agent: true, review: false },
      routine: false,
      states: { gitHub: 'done', agent: 'done', routine: 'later', review: 'next' },
    },
    {
      name: 'the routine set up early',
      steps: { gitHub: true, agent: false, review: false },
      routine: true,
      states: { gitHub: 'done', agent: 'next', routine: 'done', review: 'later' },
    },
    {
      name: 'every required step done',
      steps: { gitHub: true, agent: true, review: true },
      routine: false,
      states: { gitHub: 'done', agent: 'done', routine: 'later', review: 'done' },
    },
  ])('should open only the next step: $name', ({ steps, routine, states }) => {
    const html = gettingStarted({
      steps,
      routine,
      gitHubApp: false,
      examplePull: null,
      mcpUrl: 'https://diffity.example/mcp',
    })
    const shown = [...html.matchAll(/<details data-step="(\w+)" data-state="(\w+)"( open)?>/g)].map(
      ([, id, state, open]) => ({ id, state, open: !!open }),
    )
    expect(shown).toEqual(
      Object.entries(states).map(([id, state]) => ({ id, state, open: state === 'next' })),
    )
    expect(nextStep(steps)).toBe(shown.find(step => step.open)?.id ?? null)
  })
})
