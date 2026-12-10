import { readFileSync } from 'node:fs';

const sources = new Map<string, string>();

/** Beside the module: the build copies the markdown into dist. */
function source(name: string): string {
  let text = sources.get(name);
  if (text === undefined) {
    text = readFileSync(new URL(`./${name}`, import.meta.url), 'utf-8');
    sources.set(name, text);
  }
  return text;
}

/** How a review is written, the same for an agent in a chat and for the routine's attendant. */
export function reviewSteps(): string {
  return source('review-steps.md').trimEnd();
}

/** How a review carried from an older head is updated; `review_start` returns it too. */
export function reviewUpdateSteps(): string {
  return source('review-update-steps.md').trimEnd();
}

/** The method behind the MCP `review` prompt: an agent that reads the code through diffity's tools. */
export function reviewPromptMethod(): string {
  return source('review-prompt.md').replace('{{reviewSteps}}', reviewSteps()).replace('{{reviewUpdateSteps}}', reviewUpdateSteps());
}

/** The method `get_method` serves to the routine's attendant for one session. */
export function attendantMethod(publicUrl: URL, sessionId: string): string {
  return source('attendant-method.md')
    .replace('{{reviewSteps}}', reviewSteps())
    .replace('{{reviewUpdateSteps}}', reviewUpdateSteps())
    .replaceAll('{{awaitUrl}}', new URL('/live/await', publicUrl).href)
    .replaceAll('{{session}}', sessionId);
}
