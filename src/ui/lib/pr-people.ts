import type { GitHubDetails, PrReview } from '../../shared/api/index.js'
import type { Finding } from './findings.js'

/** The GitHub logins the flow tells apart; null while the pull request's details are not known. */
export interface PrPeople {
  author: string | null
  reader: string | null
  /** The reader opened a session shared by another user, whose review the posted threads come from. */
  guest: boolean
}

export function prPeople(details: GitHubDetails | null, guest = false): PrPeople {
  return { author: details?.prAuthor || null, reader: details?.viewerLogin ?? null, guest }
}

/** Who wrote a thread that is on the pull request, in a few words. */
export function whoWrote(finding: Finding, people: PrPeople): string {
  if (finding.origin === 'posted') {
    return people.guest ? 'posted from this review' : 'posted by you'
  }
  if (isLogin(finding.author, people.reader)) {
    return 'by you'
  }
  if (isByAuthor(finding, people)) {
    return `by ${finding.author}, the author`
  }
  return finding.author ? `by ${finding.author}` : 'on GitHub'
}

/** A thread the pull request's author wrote on GitHub. The reader's own are theirs first, also when they are the author. */
export function isByAuthor(finding: Finding, people: PrPeople): boolean {
  return (
    finding.origin === 'github' &&
    isLogin(finding.author, people.author) &&
    !isLogin(finding.author, people.reader)
  )
}

/** What one person or bot said in their reviews of the pull request. */
export interface ReviewerVerdict {
  /** The review that says where they stand. */
  review: PrReview
  /** The reader's own. */
  own: boolean
  /** What they wrote in that review and in later ones, oldest first. */
  texts: string[]
}

/**
 * One verdict per reviewer, the latest first. An approval or a request for changes stands until the
 * next one, as on GitHub: a comment after it does not take it back. Of reviews that only comment, the
 * latest with a text counts. The pull request's author is left out, because GitHub makes a review of
 * each of their replies.
 */
export function latestVerdicts(reviews: PrReview[], people: PrPeople): ReviewerVerdict[] {
  const byReviewer = new Map<string, PrReview[]>()
  for (const review of reviews.filter(({ author }) => !isLogin(author, people.author))) {
    const login = review.author.toLowerCase()
    byReviewer.set(login, [...(byReviewer.get(login) ?? []), review])
  }
  return [...byReviewer.values()]
    .map(theirs => {
      const since = theirs.slice(standingIndex(theirs))
      return {
        review: since[0],
        own: isLogin(since[0].author, people.reader),
        texts: since.map(({ body }) => body.trim()).filter(Boolean),
      }
    })
    .toSorted((a, b) => b.review.submittedAt.localeCompare(a.review.submittedAt))
}

/** Where the review is that says where the reviewer stands; -1 is the last one. */
function standingIndex(reviews: PrReview[]): number {
  const verdict = reviews.findLastIndex(({ state }) => state !== 'COMMENTED')
  return verdict === -1 ? reviews.findLastIndex(({ body }) => body.trim() !== '') : verdict
}

function isLogin(login: string, other: string | null): boolean {
  return other !== null && login.toLowerCase() === other.toLowerCase()
}
