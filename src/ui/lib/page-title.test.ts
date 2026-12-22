import { describe, it, expect } from 'vitest'
import { pageTitle } from './page-title.js'
import type { PageTitleInput } from './page-title.js'

const pullRequest: PageTitleInput = {
  reviewState: 'none',
  agentWorking: false,
  reviewStartedAt: null,
  postedAt: null,
  prTitle: 'fix: a session follows the head',
  description: 'PR #126',
  github: { owner: 'NaturalCycles', repo: 'diffity' },
  prNumber: 126,
  repoName: 'diffity',
}

const local: PageTitleInput = {
  ...pullRequest,
  prTitle: null,
  description: 'Unstaged changes',
  github: null,
  prNumber: null,
  repoName: 'repo',
}

const where = 'NaturalCycles/diffity#126'
const done = { reviewState: 'done', reviewStartedAt: '2026-12-10T10:00:00.000Z' } as const
const postedAfter = '2026-12-10T10:05:00.000Z'
const postedBefore = '2026-12-10T09:55:00.000Z'

describe('the review page title', () => {
  it.each<[string, PageTitleInput | null, string]>([
    ['nothing loaded', null, 'diffity'],
    ['no review asked for', pullRequest, `fix: a session follows the head · ${where}`],
    [
      'queued',
      { ...pullRequest, reviewState: 'queued' },
      `◌ fix: a session follows the head · ${where}`,
    ],
    [
      'claimed',
      { ...pullRequest, reviewState: 'claimed' },
      `◌ fix: a session follows the head · ${where}`,
    ],
    [
      'reviewing',
      { ...pullRequest, reviewState: 'reviewing', postedAt: postedBefore },
      `◌ fix: a session follows the head · ${where}`,
    ],
    [
      'stale',
      { ...pullRequest, reviewState: 'stale' },
      `◌ fix: a session follows the head · ${where}`,
    ],
    [
      'agent answering a request',
      { ...pullRequest, agentWorking: true },
      `◌ fix: a session follows the head · ${where}`,
    ],
    [
      'done, nothing posted',
      { ...pullRequest, ...done },
      `● fix: a session follows the head · ${where}`,
    ],
    [
      'done, posted after it started',
      { ...pullRequest, ...done, postedAt: postedAfter },
      `✓ fix: a session follows the head · ${where}`,
    ],
    [
      'run again after the last post',
      { ...pullRequest, ...done, postedAt: postedBefore },
      `● fix: a session follows the head · ${where}`,
    ],
    [
      'done with no start time, posted',
      { ...pullRequest, reviewState: 'done', postedAt: postedBefore },
      `✓ fix: a session follows the head · ${where}`,
    ],
    [
      'done, agent answering',
      { ...pullRequest, ...done, postedAt: postedAfter, agentWorking: true },
      `◌ fix: a session follows the head · ${where}`,
    ],
    [
      'posted with no review asked for',
      { ...pullRequest, postedAt: postedAfter },
      `fix: a session follows the head · ${where}`,
    ],
    [
      'review state not known',
      { ...pullRequest, reviewState: undefined },
      `fix: a session follows the head · ${where}`,
    ],
    [
      'pull request details not loaded',
      { ...pullRequest, prTitle: null, prNumber: null },
      'PR #126 · NaturalCycles/diffity',
    ],
    ['pull request without any title', { ...pullRequest, prTitle: null, description: '' }, where],
    [
      'pull request without any title, done',
      { ...pullRequest, prTitle: null, description: '', ...done },
      `● ${where}`,
    ],
    ['no pull request', local, 'Unstaged changes · repo'],
    [
      'no pull request, reviewing',
      { ...local, reviewState: 'reviewing' },
      '◌ Unstaged changes · repo',
    ],
    ['no pull request, done', { ...local, ...done }, '● Unstaged changes · repo'],
    ['no pull request, no title', { ...local, description: '' }, 'repo'],
    ['no pull request, no repository name', { ...local, repoName: '' }, 'Unstaged changes'],
    ['nothing to name', { ...local, description: '', repoName: '' }, 'diffity'],
    [
      'nothing to name, done and posted',
      { ...local, description: '', repoName: '', ...done, postedAt: postedAfter },
      '✓ diffity',
    ],
  ])('%s', (_name, input, expected) => {
    expect(pageTitle(input)).toBe(expected)
  })
})
