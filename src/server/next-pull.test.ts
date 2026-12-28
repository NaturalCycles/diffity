import { describe, expect, it } from 'vitest'
import { chooseNextPull } from './next-pull.js'
import type { NextPullCandidate } from './next-pull.js'

describe('chooseNextPull', () => {
  it.each([
    { name: 'nothing waits', candidates: [], next: undefined, more: 0 },
    {
      name: 'only the one just reviewed waits, written in another case',
      candidates: [{ ...pull(1), row: { ...pull(1).row, owner: 'ACME' } }],
      next: undefined,
      more: 0,
    },
    {
      name: 'none has a session',
      candidates: [pull(1), pull(5), pull(3)],
      next: 5,
      more: 1,
    },
    {
      name: 'a later one has a review to read',
      candidates: [pull(5), pull(3, 'ready-to-read'), pull(4, 'in-progress')],
      next: 3,
      more: 2,
    },
    {
      name: 'a later one is in progress',
      candidates: [pull(5), pull(4, 'in-progress')],
      next: 4,
      more: 1,
    },
    {
      name: 'a later one is ready to post',
      candidates: [pull(5), pull(4, 'ready-to-post')],
      next: 4,
      more: 1,
    },
    {
      name: 'the others are reviewed by an agent now, were not picked up, or have new commits',
      candidates: [pull(5, 'reviewing'), pull(6, 'not-picked-up'), pull(7, 'new-commits'), pull(8)],
      next: 5,
      more: 3,
    },
    {
      name: 'the first was posted on at its current head',
      candidates: [pull(5, 'posted', { posted: true }), pull(3)],
      next: 3,
      more: 0,
    },
    {
      name: 'the first was posted on and has something new to decide',
      candidates: [pull(5, 'in-progress', { posted: true }), pull(3)],
      next: 3,
      more: 0,
    },
    {
      name: 'the first has new commits since the post',
      candidates: [pull(5, 'new-commits', { posted: true, moved: true }), pull(3)],
      next: 5,
      more: 1,
    },
  ] satisfies {
    name: string
    candidates: NextPullCandidate[]
    next: number | undefined
    more: number
  }[])('should choose $next and count $more more when $name', ({ candidates, next, more }) => {
    const chosen = chooseNextPull(candidates, { owner: 'acme', repo: 'widgets', prNumber: 1 })
    expect({ next: chosen.next?.number, more: chosen.more }).toEqual({ next, more })
  })

  it('should leave none out for a session that is on no pull request', () => {
    const chosen = chooseNextPull([pull(1), pull(5)], {
      owner: 'acme',
      repo: 'widgets',
      prNumber: null,
    })
    expect({ next: chosen.next?.number, more: chosen.more }).toEqual({ next: 1, more: 1 })
  })
})

/** A pull request that waits for the user's review; with a `badge`, the user has a session on it. */
function pull(
  number: number,
  badge: NextPullCandidate['badge'] = null,
  { posted = false, moved = false } = {},
): NextPullCandidate {
  return {
    badge,
    row: {
      owner: 'acme',
      repo: 'widgets',
      number,
      title: `Pull request ${number}`,
      author: 'octocat',
      draft: false,
      updatedAt: '2026-12-10T00:00:00Z',
      url: `https://github.com/acme/widgets/pull/${number}`,
      movedTo: moved ? 'b'.repeat(40) : null,
      session: badge && {
        id: `session-${number}`,
        headSha: 'a'.repeat(40),
        createdAt: '2026-12-10T00:00:00Z',
        review: 'done',
        postedReview: posted ? { url: null, event: 'APPROVE', at: '2026-12-11T00:00:00Z' } : null,
        carried: false,
      },
    },
  }
}
