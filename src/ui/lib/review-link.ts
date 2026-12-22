import { appBase } from './base.js';

/**
 * The session's address in the flow, without a step, for a link from the pull request; null when
 * the page is not served by the hosted server, where the session has no address to share.
 */
export function sessionFlowUrl(): string | null {
  const base = appBase();
  return base === '' ? null : new URL(`${base}/diff?mode=flow`, globalThis.location.origin).href;
}

/** The review's body: the reader's summary, then the link line when a link is given. */
export function reviewBody(summary: string, link: string | null): string {
  if (link === null) {
    return summary;
  }
  const line = reviewLinkLine(link);
  return summary.trim() === '' ? line : `${summary.trimEnd()}\n\n${line}`;
}

export function reviewLinkLine(url: string): string {
  return `Walkthrough and discussion in diffity: ${url}`;
}
