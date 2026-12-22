import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { render, cleanup, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { describe, it, expect, afterEach, vi } from 'vitest'
import type { ReviewRun, ReviewState } from '../../../shared/api/index.js'
import { useRequestReview } from '../../hooks/use-info.js'
import { ARRIVAL_QUERY_KEYS, useHeld, useReviewArrival } from '../../hooks/use-review-arrival.js'
import type * as BaseModule from '../../lib/base.js'
import { repoInfoOptions } from '../../queries/info.js'
import { requestUrl } from '../../test/wire.js'
import { ReviewBanner } from './review-banner.js'
// The hosted server serves each session under its own path; a test sets one where it needs to.
const served = vi.hoisted(() => ({ base: '' }))
vi.mock('../../lib/base.js', async importOriginal => ({
  ...(await importOriginal<typeof BaseModule>()),
  appBase: () => served.base,
}))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  served.base = ''
})

function run(state: ReviewState, fields: Partial<ReviewRun> = {}): ReviewRun {
  return { state, queuedAt: null, startedAt: null, doneAt: null, note: '', ...fields }
}

function banner(review: ReviewRun, ready = false, findings = 0) {
  return render(
    <ReviewBanner
      review={review}
      findings={findings}
      ready={ready}
      unreviewed
      onOpenReview={() => {}}
    />,
  )
}

describe('the review banner', () => {
  it('says a queued review waits for the agent', () => {
    banner(run('queued', { queuedAt: new Date().toISOString() }))
    expect(screen.getByTestId('review-banner').textContent).toContain('Queued for your agent')
  })

  it('says the agent picked it up before it starts', () => {
    banner(run('claimed', { queuedAt: new Date().toISOString() }))
    const shown = screen.getByTestId('review-banner')
    expect(shown.dataset['state']).toBe('claimed')
    expect(shown.textContent).toContain('Your agent picked this up…')
  })

  it('counts the findings while the agent reviews', () => {
    banner(run('reviewing', { note: 'first pass' }), false, 3)
    const text = screen.getByTestId('review-banner').textContent
    expect(text).toContain('Reviewing…')
    expect(text).toContain('3 findings so far')
    expect(text).toContain('first pass')
  })

  it('says nobody picked a stale one up, and how to ask an agent for the review in a chat', () => {
    const prUrl = 'https://github.com/acme/widgets/pull/7'
    render(
      <ReviewBanner
        review={run('stale')}
        findings={0}
        ready={false}
        unreviewed
        onOpenReview={() => {}}
        prUrl={prUrl}
      />,
    )
    const text = screen.getByTestId('review-banner').textContent
    expect(text).toContain('No agent picked this up')
    expect(text).toContain(
      `ask an agent that has the diffity connector, in a chat: “Review ${prUrl} with diffity”`,
    )
  })

  it('offers a first review to a listening agent, and again on a stale one', () => {
    const onRequestReview = vi.fn<() => void>()

    function offered(review: ReviewRun, agentListening: boolean, unreviewed = true) {
      return render(
        <ReviewBanner
          review={review}
          findings={0}
          ready={false}
          unreviewed={unreviewed}
          onOpenReview={() => {}}
          agentListening={agentListening}
          onRequestReview={onRequestReview}
        />,
      )
    }

    offered(run('none'), true)
    fireEvent.click(screen.getByRole('button', { name: 'Ask your agent to review' }))
    cleanup()
    offered(run('none'), false)
    expect(screen.queryByTestId('review-banner')).toBeNull()
    cleanup()
    offered(run('stale'), true)
    fireEvent.click(screen.getByRole('button', { name: 'Ask again' }))
    cleanup()
    offered(run('stale'), false)
    expect(screen.queryByRole('button', { name: 'Ask again' })).toBeNull()
    cleanup()
    for (const state of ['queued', 'claimed', 'reviewing'] as const) {
      offered(run(state), true)
      expect(screen.queryByRole('button')).toBeNull()
      cleanup()
    }
    expect(onRequestReview).toHaveBeenCalledTimes(2)
  })

  it('shows no request on a session that holds a review, so the review does not look outdated', () => {
    const onRequestReview = vi.fn<() => void>()

    function reviewed(review: ReviewRun) {
      return render(
        <ReviewBanner
          review={review}
          findings={2}
          ready={false}
          unreviewed={false}
          onOpenReview={() => {}}
          agentListening
          agentReachable
          onRequestReview={onRequestReview}
        />,
      )
    }

    reviewed(run('done'))
    expect(screen.queryByTestId('review-banner')).toBeNull()
    cleanup()
    reviewed(run('none'))
    expect(screen.queryByTestId('review-banner')).toBeNull()
    expect(onRequestReview).not.toHaveBeenCalled()
  })

  it('offers an update of a review carried from an older head', () => {
    const onRequestReview = vi.fn<() => void>()
    render(
      <ReviewBanner
        review={run('none', { update: { previousHead: 'a'.repeat(40) } })}
        findings={0}
        ready={false}
        unreviewed={false}
        onOpenReview={() => {}}
        agentListening
        onRequestReview={onRequestReview}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Ask your agent to update the review' }))
    expect(onRequestReview).toHaveBeenCalledTimes(1)
    cleanup()

    banner(run('reviewing', { update: { previousHead: 'a'.repeat(40) } }), false, 1)
    expect(screen.getByTestId('review-banner').textContent).toContain(
      'Updating the review for the new commits',
    )
  })

  it('offers a review with nobody listening when diffity has a routine to call, and says the routine is called', () => {
    const onRequestReview = vi.fn<() => void>()
    render(
      <ReviewBanner
        review={run('none')}
        findings={0}
        ready={false}
        unreviewed
        onOpenReview={() => {}}
        agentReachable
        onRequestReview={onRequestReview}
      />,
    )
    expect(screen.getByTestId('review-banner').textContent).toContain(
      'Diffity calls your routine when you ask.',
    )
    expect(screen.getByTestId('review-banner').textContent).not.toContain('An agent is listening')
    fireEvent.click(screen.getByRole('button', { name: 'Ask your agent to review' }))
    expect(onRequestReview).toHaveBeenCalledTimes(1)
  })

  it('says a queued review called the routine rather than waiting on a listening agent', () => {
    render(
      <ReviewBanner
        review={run('queued')}
        findings={0}
        ready={false}
        unreviewed
        onOpenReview={() => {}}
        agentReachable
        agentCalled
      />,
    )
    expect(screen.getByTestId('review-banner').textContent).toContain('Agent called, starting…')
  })

  it('says a failed routine call, what to check on Settings, and offers to ask again', () => {
    served.base = '/s/s1'
    const onRequestReview = vi.fn<() => void>()
    for (const state of ['queued', 'stale'] as const) {
      render(
        <ReviewBanner
          review={run(state)}
          findings={0}
          ready={false}
          unreviewed
          onOpenReview={() => {}}
          agentReachable
          callFailed
          onRequestReview={onRequestReview}
        />,
      )
      const shown = screen.getByRole('alert')
      expect(shown.dataset['state']).toBe('call-failed')
      expect(shown.textContent).toContain('Diffity could not call your routine')
      expect(shown.textContent).toContain('Check the routine URL and API key')
      expect(within(shown).getByRole('link', { name: 'Settings' }).getAttribute('href')).toBe(
        '/settings#call-agent',
      )
      fireEvent.click(within(shown).getByRole('button', { name: 'Ask again' }))
      cleanup()
    }
    expect(onRequestReview).toHaveBeenCalledTimes(2)
  })

  it('names Settings without a link where the page is not served by the hosted server, which alone has the page', () => {
    render(
      <ReviewBanner
        review={run('stale')}
        findings={0}
        ready={false}
        unreviewed
        onOpenReview={() => {}}
        agentReachable
        callFailed
      />,
    )
    const shown = screen.getByRole('alert')
    expect(shown.textContent).toContain(
      'Check the routine URL and API key under “Call an agent” on Settings, then ask again.',
    )
    expect(within(shown).queryByRole('link')).toBeNull()
  })

  it('keeps saying who listens but leaves the first review to the brief when the brief offers it', () => {
    render(
      <ReviewBanner
        review={run('none')}
        findings={0}
        ready={false}
        unreviewed
        briefOffersReview
        onOpenReview={() => {}}
        agentListening
        onRequestReview={() => {}}
      />,
    )
    const shown = screen.getByTestId('review-banner')
    expect(shown.textContent).toBe('An agent is listening. Ask it to review this change.')
    expect(within(shown).queryByRole('button')).toBeNull()
  })

  it('offers to open only a review that finished while the page was open', () => {
    banner(run('done'), true)
    expect(screen.getByRole('button', { name: 'Open the review' })).toBeTruthy()
    cleanup()
    banner(run('done'), false)
    expect(screen.queryByTestId('review-banner')).toBeNull()
    cleanup()
    banner(run('none'))
    expect(screen.queryByTestId('review-banner')).toBeNull()
  })
})

function Harness(props: { review: ReviewRun; order: string }) {
  const arrival = useReviewArrival(props.review.state)
  const order = useHeld(props.order, arrival.watching)
  return (
    <>
      <ReviewBanner
        review={props.review}
        findings={1}
        ready={arrival.ready}
        unreviewed={false}
        onOpenReview={arrival.reload}
      />
      <span data-testid="order">{order}</span>
    </>
  )
}

describe('a review arriving on an open page', () => {
  it('keeps the reading order until the reader opens the review, which refetches what the review changed', () => {
    const client = new QueryClient()
    const invalidate = vi.spyOn(client, 'invalidateQueries').mockResolvedValue()

    function page(review: ReviewRun, order: string) {
      return (
        <QueryClientProvider client={client}>
          <Harness review={review} order={order} />
        </QueryClientProvider>
      )
    }

    const { rerender } = render(page(run('queued'), 'diff order'))
    expect(screen.getByTestId('review-banner').dataset['state']).toBe('queued')
    rerender(page(run('reviewing'), 'reading order'))
    expect(screen.getByTestId('review-banner').dataset['state']).toBe('reviewing')
    rerender(page(run('done'), 'reading order'))
    expect(screen.getByTestId('order').textContent).toBe('diff order')

    fireEvent.click(screen.getByRole('button', { name: 'Open the review' }))

    expect(invalidate.mock.calls.map(([filters]) => filters?.queryKey)).toEqual(ARRIVAL_QUERY_KEYS)
    expect(screen.queryByTestId('review-banner')).toBeNull()
    expect(screen.getByTestId('order').textContent).toBe('reading order')
  })

  it('leaves a page opened on a finished review alone', () => {
    const client = new QueryClient()
    render(
      <QueryClientProvider client={client}>
        <Harness review={run('done')} order="reading order" />
      </QueryClientProvider>,
    )
    expect(screen.queryByTestId('review-banner')).toBeNull()
    expect(screen.getByTestId('order').textContent).toBe('reading order')
  })
})

function RequestHarness() {
  const { data } = useQuery(repoInfoOptions())
  const request = useRequestReview()
  return data?.review ? (
    <ReviewBanner
      review={data.review}
      findings={0}
      ready={false}
      unreviewed
      onOpenReview={() => {}}
      agentListening
      onRequestReview={() => request.mutate()}
    />
  ) : null
}

describe('asking for a review from the page', () => {
  it('posts the request and shows the review queued', async () => {
    const posted: string[] = []
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = requestUrl(input)
      if (url.endsWith('/api/review-request')) {
        posted.push(init?.method ?? 'GET')
        return Response.json(run('queued', { queuedAt: new Date().toISOString() }))
      }
      return Response.json({ sessionId: 's', review: run('none') })
    })
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <RequestHarness />
      </QueryClientProvider>,
    )

    fireEvent.click(await screen.findByRole('button', { name: 'Ask your agent to review' }))
    await waitFor(() => expect(screen.getByTestId('review-banner').dataset['state']).toBe('queued'))
    expect(posted).toEqual(['POST'])
    client.clear()
  })
})

describe('the info poll', () => {
  it('runs every 3 s while a review is queued, taken or under way, and every 30 s otherwise', () => {
    const interval = repoInfoOptions().refetchInterval as (query: {
      state: { data: unknown }
    }) => number

    function pollFor(state: ReviewState) {
      return interval({ state: { data: { review: run(state) } } })
    }

    expect(pollFor('queued')).toBe(3000)
    expect(pollFor('claimed')).toBe(3000)
    expect(pollFor('reviewing')).toBe(3000)
    expect(pollFor('done')).toBe(30_000)
    expect(pollFor('stale')).toBe(30_000)
    expect(pollFor('none')).toBe(30_000)
    expect(interval({ state: { data: undefined } })).toBe(30_000)
  })
})
