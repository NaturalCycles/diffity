import { readFileSync } from 'node:fs'

const sources = new Map<string, string>()

/**
 * The MCP server's instructions. An agent reads them and the tool descriptions, but not a prompt it was not given, so
 * they say what a review needs and which call returns the method.
 */
export function serverInstructions(sessionScoped: boolean): string {
  const opening = sessionScoped
    ? ['This token works on one review session. The session stays empty until an agent reviews it.']
    : [
        '`create_session` only opens a review session. The session stays empty until an agent reviews it.',
      ]
  return [
    'diffity holds code reviews that the user reads in the browser.',
    ...opening,
    `When you are asked to review, call \`${methodCall(sessionScoped)}\` first and follow the method it returns.`,
    'A review has these parts: `review_start`; the findings, each left with `comment`; a walkthrough ' +
      '(`tour_start`, `tour_step` with kind `decision` and `interface`, `tour_done`); the file groups with `set_groups`; ' +
      'and `review_done` at the end, always.',
    'When the review is done, give the user the session URL.',
  ].join('\n')
}

/** The call that returns the review method: `get_method` for a session token, which has no `review_method`. */
export function methodCall(sessionScoped: boolean): string {
  return sessionScoped ? 'get_method { session }' : 'review_method {}'
}

/** Beside the module: the build copies the markdown into dist. */
function source(name: string): string {
  let text = sources.get(name)
  if (text === undefined) {
    text = readFileSync(new URL(`./${name}`, import.meta.url), 'utf8')
    sources.set(name, text)
  }
  return text
}

/** How a review is written, the same for an agent in a chat and for the routine's attendant. */
export function reviewSteps(): string {
  return source('review-steps.md').trimEnd()
}

/** How a review carried from an older head is updated; `review_start` returns it too. */
export function reviewUpdateSteps(): string {
  return source('review-update-steps.md').trimEnd()
}

/** The method behind the MCP `review` prompt: an agent that reads the code through diffity's tools. */
export function reviewPromptMethod(): string {
  return source('review-prompt.md')
    .replace('{{reviewSteps}}', reviewSteps())
    .replace('{{reviewUpdateSteps}}', reviewUpdateSteps())
}

/** The method `get_method` serves to the routine's attendant for one session. */
export function attendantMethod(publicUrl: URL, sessionId: string): string {
  return source('attendant-method.md')
    .replace('{{reviewSteps}}', reviewSteps())
    .replace('{{reviewUpdateSteps}}', reviewUpdateSteps())
    .replaceAll('{{awaitUrl}}', new URL('/live/await', publicUrl).href)
    .replaceAll('{{session}}', sessionId)
}
