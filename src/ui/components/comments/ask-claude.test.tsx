import { render, cleanup, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, it, expect, afterEach, vi } from 'vitest'
import {
  AgentCallFailedContext,
  AgentListeningContext,
  AgentReachableContext,
} from '../../lib/agent-listening.js'
import { makeComment, makeThread } from '../../test/wire.js'
import { CommentForm } from './comment-form.js'
import { ThreadCard } from './thread-card.js'

afterEach(cleanup)

function form(
  listening: boolean,
  onAsk?: (body: string) => void,
  onSubmit = vi.fn<(body: string) => void>(),
) {
  render(
    <AgentListeningContext.Provider value={listening}>
      <CommentForm onSubmit={onSubmit} onCancel={() => {}} onAsk={onAsk} />
    </AgentListeningContext.Provider>,
  )
  return onSubmit
}

describe('Ask the agent on the comment box', () => {
  it('hands the text to the agent while one is listening', async () => {
    const user = userEvent.setup({ delay: null })
    const onAsk = vi.fn<(body: string) => void>()
    const onSubmit = form(true, onAsk)

    const ask = screen.getByRole('button', { name: 'Ask the agent' })
    expect(ask).toHaveProperty('disabled', true)
    expect(screen.queryByTestId('ask-note')).toBeNull()
    await user.type(screen.getByPlaceholderText('Leave a comment'), 'why this?')
    expect(ask).toHaveProperty('disabled', false)
    await user.click(ask)

    expect(onAsk).toHaveBeenCalledWith('why this?')
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('is there but disabled, saying why, while no agent is listening', async () => {
    const user = userEvent.setup({ delay: null })
    form(false, vi.fn<(body: string) => void>())

    await user.type(screen.getByPlaceholderText('Leave a comment'), 'why this?')
    const ask = screen.getByRole('button', { name: 'Ask the agent' })
    expect(ask).toHaveProperty('disabled', true)
    expect(screen.getByTestId('ask-note').textContent).toBe(
      'No agent is listening on this review, and no routine is set up to call one.',
    )
  })

  it('asks with nobody listening when diffity has a routine to call', async () => {
    const user = userEvent.setup({ delay: null })
    const onAsk = vi.fn<(body: string) => void>()
    render(
      <AgentReachableContext.Provider value={true}>
        <CommentForm onSubmit={vi.fn<(body: string) => void>()} onCancel={() => {}} onAsk={onAsk} />
      </AgentReachableContext.Provider>,
    )

    await user.type(screen.getByPlaceholderText('Leave a comment'), 'why this?')
    const ask = screen.getByRole('button', { name: 'Ask the agent' })
    expect(screen.getByTestId('ask-note').textContent).toBe('Diffity calls your routine to answer.')
    await user.click(ask)
    expect(onAsk).toHaveBeenCalledWith('why this?')
  })

  it('is not offered where nothing can be asked', () => {
    form(true)
    expect(screen.queryByRole('button', { name: 'Ask the agent' })).toBeNull()
  })

  it('asks from a reply', async () => {
    const user = userEvent.setup({ delay: null })
    const onAskReply = vi.fn<(body: string) => void>()
    render(
      <AgentListeningContext.Provider value={true}>
        <ThreadCard
          thread={makeThread({ comments: [makeComment({ body: 'P2: x' })] })}
          onReply={vi.fn<(body: string) => void>()}
          onAskReply={onAskReply}
          onEditComment={() => {}}
          onDeleteComment={() => {}}
          onDeleteThread={() => {}}
        />
      </AgentListeningContext.Provider>,
    )

    await user.click(screen.getByText('Reply'))
    await user.type(screen.getByPlaceholderText('Reply...'), 'really?')
    await user.click(screen.getByRole('button', { name: 'Ask the agent' }))

    expect(onAskReply).toHaveBeenCalledWith('really?')
  })
})

describe('a failed call to the routine', () => {
  it('shows on a question still waiting, with a way to call the routine again, and not on an answered one', async () => {
    const user = userEvent.setup({ delay: null })
    const retry = vi.fn<() => void>()

    function card(ask: 'pending' | 'answered') {
      return render(
        <AgentCallFailedContext.Provider value={{ failed: true, retry }}>
          <ThreadCard
            thread={makeThread({
              comments: [
                makeComment({
                  id: 'q',
                  body: 'why?',
                  kind: 'aside',
                  ask,
                  author: { name: 'You', type: 'user' },
                }),
              ],
            })}
            onEditComment={() => {}}
            onDeleteComment={() => {}}
            onDeleteThread={() => {}}
          />
        </AgentCallFailedContext.Provider>,
      )
    }

    card('pending')
    expect(screen.getByRole('alert').textContent).toContain(
      'Diffity could not call your routine. Check the routine URL and API key on Settings.',
    )
    await user.click(screen.getByRole('button', { name: 'Call the routine again' }))
    expect(retry).toHaveBeenCalledTimes(1)
    cleanup()

    card('answered')
    expect(screen.queryByTestId('routine-call-failed')).toBeNull()
  })

  it('shows in the comment box in place of the note on how the question is answered', () => {
    render(
      <AgentReachableContext.Provider value={true}>
        <AgentCallFailedContext.Provider value={{ failed: true }}>
          <CommentForm
            onSubmit={vi.fn<(body: string) => void>()}
            onCancel={() => {}}
            onAsk={vi.fn<(body: string) => void>()}
          />
        </AgentCallFailedContext.Provider>
      </AgentReachableContext.Provider>,
    )
    expect(screen.getByTestId('routine-call-failed').textContent).toContain(
      'Diffity could not call your routine.',
    )
    expect(screen.queryByTestId('ask-note')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Call the routine again' })).toBeNull()
  })
})

describe('a question’s badge', () => {
  it.each([
    ['pending', 'asked'],
    ['working', 'agent working…'],
    ['answered', 'answered'],
  ] as const)('shows a %s question as "%s"', (ask, label) => {
    render(
      <ThreadCard
        thread={makeThread({
          comments: [
            makeComment({
              id: 'q',
              body: 'why?',
              kind: 'aside',
              ask,
              author: { name: 'You', type: 'user' },
            }),
          ],
        })}
        onEditComment={() => {}}
        onDeleteComment={() => {}}
        onDeleteThread={() => {}}
      />,
    )
    expect(screen.getByText(label)).toBeTruthy()
  })

  it('spins only while the agent works on it', () => {
    function badge(ask: 'pending' | 'working' | 'answered') {
      render(
        <ThreadCard
          thread={makeThread({
            comments: [
              makeComment({
                id: 'q',
                body: 'why?',
                kind: 'aside',
                ask,
                author: { name: 'You', type: 'user' },
              }),
            ],
          })}
          onEditComment={() => {}}
          onDeleteComment={() => {}}
          onDeleteThread={() => {}}
        />,
      )
      const spins = !!screen.getByText(ASK_TEXT[ask]).querySelector('.animate-spin')
      cleanup()
      return spins
    }

    expect([badge('pending'), badge('working'), badge('answered')]).toEqual([false, true, false])
  })
})

const ASK_TEXT = { pending: 'asked', working: 'agent working…', answered: 'answered' } as const
