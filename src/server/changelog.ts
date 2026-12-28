/**
 * What changed for the user, newest first. Every user-visible change adds an entry at the top, with the next id.
 * `title` is a few words; `text` is one or two plain sentences in the user's terms.
 */
export interface ChangelogEntry {
  id: number
  /** YYYY-MM-DD */
  date: string
  title: string
  text: string
}

export const CHANGELOG: ChangelogEntry[] = [
  {
    id: 56,
    date: '2026-12-28',
    title: 'Answers you have not read',
    text: 'When the agent answers a question after you have left, the Sessions page, the Brief, and the list of steps say so until you have read the answer. The step it belongs to has a link that takes you to it.',
  },
  {
    id: 55,
    date: '2026-12-28',
    title: 'Your progress on Sessions',
    text: 'Each session on the Sessions page says how far you are: ready to read, how many items you have decided, ready to post, or what you posted. After you post a review, the Post screen names the next pull request that is waiting for you and opens it with one click.',
  },
  {
    id: 54,
    date: '2026-12-28',
    title: 'The pull request on the brief',
    text: 'The Brief shows the author’s description, what each reviewer decided, links to the pull request and its checks on GitHub, and the agent’s summary. Already on the PR lists the author’s comments too, and What changed says when there are comments you have not read.',
  },
  {
    id: 53,
    date: '2026-12-28',
    title: 'See what the steps leave out',
    text: 'The Brief says how many of the files the steps show parts of, and leads to the others in the diff. The Post screen lists what is still open, and says it once more when you choose Approve. Files you mark Viewed are now saved with your account.',
  },
  {
    id: 52,
    date: '2026-12-28',
    title: 'Try an example review',
    text: 'The Sessions page can open a finished review of an invented change, so you can try every step before you set anything up. Nothing in it reaches GitHub, and you can delete it like any session.',
  },
  {
    id: 51,
    date: '2026-12-28',
    title: 'Continue where you stopped',
    text: 'The Brief says how much of each part you have decided, and Continue opens the first item still to decide. The list and each item say whether you agreed, asked the author, or kept a finding, and Undo takes it back.',
  },
  {
    id: 50,
    date: '2026-12-28',
    title: 'A clearer start',
    text: 'Getting started opens one step at a time, and ticks a step only when you have done it. After you save a GitHub token, Settings says how many repositories GitHub lists for it, warns you when there are none, and links to the next step.',
  },
  {
    id: 49,
    date: '2026-12-28',
    title: 'Steps open at the top',
    text: 'An updated review opens on What changed again, each step opens at its top, and the buttons of a decision stay visible while you scroll. A group on the Brief says how many comments are on the PR already.',
  },
  {
    id: 48,
    date: '2026-12-23',
    title: 'Decisions follow you between browsers',
    text: 'What you decided in a review is saved with your account, so you can go on in another browser or on your phone. Decisions you already made in this browser are kept.',
  },
  {
    id: 47,
    date: '2026-12-22',
    title: 'Easier to read on phones and with a screen reader',
    text: 'On a phone the review steps fold into one Contents button, and file paths wrap instead of being cut off. File headers are headings, icon buttons have names, and dimmed lines and some code colours have more contrast.',
  },
  {
    id: 46,
    date: '2026-12-22',
    title: 'Clearer decisions and posting',
    text: 'Not a problem can be undone with Undo or the z key, and dismissed findings stay in the list to open again. Your own comments are listed apart from the agent’s findings. The Diff has a Post review… button, and its dialog leaves a finding you have not kept unchecked, as the Post screen does.',
  },
  {
    id: 45,
    date: '2026-12-22',
    title: 'Clearer setup',
    text: 'Getting started and Settings say which GitHub token to create and which permissions it needs, and show the command to connect your agent with a Copy button. Settings lists the setup steps first, and an error appears in the section it belongs to, with what you typed kept.',
  },
  {
    id: 44,
    date: '2026-12-22',
    title: 'See and revoke connected agents',
    text: 'Settings lists the agents you connected and your automation tokens, each with a Revoke button. When you connect an agent, the page shows where its access goes and warns you when that address is not one this server knows.',
  },
  {
    id: 43,
    date: '2026-12-22',
    title: 'Editing a comment in the unified diff',
    text: 'Saving an edit to a comment did nothing in the unified diff, which is the layout on a phone. It saves now.',
  },
  {
    id: 42,
    date: '2026-12-18',
    title: 'Old sessions are deleted',
    text: 'Sessions not updated for 14 days are deleted, unless you change the number of days or turn this off on Settings. The waste basket on a session in the Sessions list deletes it right away. Sessions from before this change count as updated on the day it arrived.',
  },
  {
    id: 41,
    date: '2026-12-18',
    title: 'Continue a review on GitHub',
    text: 'The Post screen has a second button, Continue on GitHub. It adds the chosen comments and the summary to a review on GitHub without submitting it, and opens the pull request there, where you add more and choose Comment, Approve or Request changes.',
  },
  {
    id: 40,
    date: '2026-12-17',
    title: 'Clearer words on the review page',
    text: 'On the brief of a session no agent has reviewed, Ask your agent to review shows once. Dismissed, Resolve and the bot badge say what they mean when you point at them, and a failed routine call links to Settings only where Settings exists.',
  },
  {
    id: 39,
    date: '2026-12-17',
    title: 'Easier to read, and fits a phone',
    text: 'Grey text, and the blue buttons in dark mode, have more contrast. On a phone the review page fits the screen: the toolbar leaves out the branch and file counts, and the diff starts unified with the file list closed.',
  },
  {
    id: 38,
    date: '2026-12-17',
    title: 'Which repositories Settings lists',
    text: 'Settings says that the repositories to skip are the ones with an open pull request in your lists, so a repository appears there once it has one.',
  },
  {
    id: 37,
    date: '2026-12-17',
    title: 'Headings for screen readers',
    text: 'The Sessions page and the diff have a main heading, and the diff’s file list is announced as navigation.',
  },
  {
    id: 36,
    date: '2026-12-17',
    title: 'Tidier review page',
    text: 'Delete all comments is the last item of the options menu, and Keyboard shortcuts lists the keys of the mode you are in first. A session with no changes keeps its toolbar, and a review nobody picked up says how to ask an agent for one in a chat.',
  },
  {
    id: 35,
    date: '2026-12-17',
    title: 'Posted review on the brief',
    text: 'The brief says when the review of this session is on GitHub, with a link to it.',
  },
  {
    id: 34,
    date: '2026-12-17',
    title: 'Restore a dismissed finding',
    text: 'On the post screen, Restore puts a finding you marked not a problem back among the findings to decide.',
  },
  {
    id: 33,
    date: '2026-12-17',
    title: 'Settings says what happened',
    text: 'Settings shows “Saved.” next to the part you saved, shows errors on the page itself, and fits a phone screen. A pasted GitHub token is checked with GitHub first, and a token GitHub refuses is not saved.',
  },
  {
    id: 32,
    date: '2026-12-17',
    title: 'Clearer counts on Sessions',
    text: 'One review counts once in “Agent working on”, and drafts left out of the pull requests awaiting your review are counted apart from the filters you set. Comments brought in from GitHub show when they were written.',
  },
  {
    id: 31,
    date: '2026-12-17',
    title: 'Ask the agent',
    text: 'The button that sends a question to the agent is called “Ask the agent” everywhere. When nobody can answer, the reason shows next to it.',
  },
  {
    id: 30,
    date: '2026-12-17',
    title: 'Next step for an unreviewed session',
    text: 'The brief of a session no agent has reviewed offers to ask your agent, or says how to get one, and links to the plain diff.',
  },
  {
    id: 29,
    date: '2026-12-17',
    title: 'Routine calls you can see',
    text: 'The review page says when diffity calls your routine, rather than that an agent is listening. When a call for a review or a question fails, it says so, points to the fire URL and key on Settings, and offers to call again.',
  },
  {
    id: 28,
    date: '2026-12-17',
    title: 'A link to diffity in the posted review',
    text: 'The post screen has a checkbox that adds a link to this review in diffity to the review’s summary on GitHub. Your choice is kept for the next review.',
  },
  {
    id: 27,
    date: '2026-12-17',
    title: 'Back and unknown addresses',
    text: 'Back on the review page goes to the page you came from. An address with no page shows “Page not found” with a link to your sessions, or to the review inside a session.',
  },
  {
    id: 26,
    date: '2026-12-17',
    title: 'Hide whitespace changes',
    text: 'The options menu item now always reads “Hide whitespace changes” and shows On or Off, as Wrap lines does.',
  },
  {
    id: 25,
    date: '2026-12-17',
    title: 'Sessions and Settings from a review',
    text: 'The review page’s options menu links to Sessions and Settings. Its link to diffity’s own repository is now called “diffity on GitHub”.',
  },
  {
    id: 24,
    date: '2026-12-17',
    title: 'Undecided findings are not posted',
    text: 'On the post screen, a finding you have neither kept nor dismissed is unchecked and marked “not decided”. Check it to post it anyway.',
  },
  {
    id: 23,
    date: '2026-12-17',
    title: 'Changelog',
    text: 'This page lists what changed in diffity. The number next to Changelog counts the entries you have not read yet, and open pages reload themselves when a new version is out.',
  },
  {
    id: 22,
    date: '2026-12-17',
    title: 'Share a step',
    text: 'Copy link to share now opens the step or finding you are on, with its discussion. A first-time visitor is asked to connect GitHub and then returns to the link.',
  },
  {
    id: 21,
    date: '2026-12-17',
    title: 'Full comments before posting',
    text: 'The post screen shows each comment as it will be posted. Long comments are cut to four lines with Show more.',
  },
  {
    id: 20,
    date: '2026-12-17',
    title: 'Deciding moves to the next open item',
    text: 'After Keep or “Not a problem”, the flow goes to the next item you have not decided, or to the post screen when none is left.',
  },
  {
    id: 19,
    date: '2026-12-17',
    title: 'Questions stay on their step',
    text: 'A question you ask the agent on a decision shows on that decision only, not on other steps that cover the same lines.',
  },
  {
    id: 18,
    date: '2026-12-17',
    title: 'Review again moved',
    text: 'A session that already has a review no longer shows “Ask your agent to review”. Review again is in the toolbar’s options menu.',
  },
  {
    id: 17,
    date: '2026-12-17',
    title: 'Getting started',
    text: 'The Sessions page shows a short guide to your first review. Close it with ×; Settings can show it again.',
  },
  {
    id: 16,
    date: '2026-12-17',
    title: 'Clearer pull request rows',
    text: 'Each pull request on the Sessions page shows where its review stands, such as Reviewing, Reviewed or New commits, and one Review or Open button.',
  },
  {
    id: 15,
    date: '2026-12-17',
    title: 'Skip repositories and hide pull requests',
    text: 'The ⋯ menu on a pull request row hides that pull request or skips its whole repository. Settings lists both, so you can bring them back.',
  },
  {
    id: 14,
    date: '2026-12-17',
    title: 'Share a session',
    text: 'Copy link to share gives a session’s link to anyone who can read the repository; they see it read-only. Copy session gives them their own copy of the review to work on.',
  },
  {
    id: 13,
    date: '2026-12-17',
    title: 'Wider review flow',
    text: 'The flow uses the window’s width for code, so long lines wrap less.',
  },
  {
    id: 12,
    date: '2026-12-14',
    title: '“Not a problem” moves forward',
    text: '“Not a problem” on the last finding now goes on to the post screen instead of back to the finding before it.',
  },
  {
    id: 11,
    date: '2026-12-14',
    title: 'Agents finish the review',
    text: 'An agent asked to review with diffity now writes the whole review, instead of stopping at an empty session.',
  },
  {
    id: 10,
    date: '2026-12-11',
    title: 'Sessions open in the flow',
    text: 'A session opens in the flow by default, also before an agent has reviewed it.',
  },
  {
    id: 9,
    date: '2026-12-11',
    title: 'Unread answers in the tab title',
    text: 'The tab title’s unread mark for an agent’s answer now clears when you read the answer in the flow.',
  },
  {
    id: 8,
    date: '2026-12-11',
    title: 'Decisions before findings',
    text: 'The flow shows the author’s decisions and interface changes before the findings. An order you already chose is kept.',
  },
  {
    id: 7,
    date: '2026-12-10',
    title: 'Reviews follow new commits',
    text: 'When a pull request gets new commits, the agent updates its review: it checks each earlier finding and reviews only the new commits. The flow opens on a “What changed” screen and keeps your earlier choices.',
  },
  {
    id: 6,
    date: '2026-12-10',
    title: 'Your order and preferences',
    text: 'Drag Findings, Decisions and Interface changes in the flow’s left rail to set their order. This order, the theme, line wrapping and hidden whitespace are kept with your account.',
  },
  {
    id: 5,
    date: '2026-12-10',
    title: 'Post from the flow',
    text: 'The flow’s last screen posts the review to GitHub: choose the comments, the review type and an optional summary. Afterwards it links to the posted review.',
  },
  {
    id: 4,
    date: '2026-12-10',
    title: 'Review state in the tab title',
    text: 'The browser tab names the pull request and shows ◌ while the agent works, ● when the review is ready, and ✓ once you posted it.',
  },
  {
    id: 3,
    date: '2026-12-10',
    title: 'Existing comments and questions',
    text: 'Comments already on the pull request get a screen of their own, so the findings are only what is new. Decisions and interface changes have “Ask the agent”.',
  },
  {
    id: 2,
    date: '2026-12-10',
    title: 'Review flow',
    text: 'A review reads as a flow before the diff: a brief, the change by group, one finding at a time with its code, then decisions and interface changes. While the agent works, the flow waits and opens when the review is done.',
  },
  {
    id: 1,
    date: '2026-12-04',
    title: 'Sessions follow the pull request',
    text: 'A session moves to the pull request’s current head and keeps its open findings. Posting to an outdated head asks whether to update first.',
  },
]

const FIRST_VISIT_NEW_DAYS = 14

/** How many entries are newer than the last one the user saw. */
export function unreadCount(changelog: ChangelogEntry[], seenId: number): number {
  return changelog.filter(entry => entry.id > seenId).length
}

/**
 * What a user who never opened the changelog counts as seen: everything except the entries of the last
 * FIRST_VISIT_NEW_DAYS days, so a new user is not shown the whole backlog as new. An entry dated on or before
 * the day the user joined, `joinedAt`, is not new to them either.
 */
export function firstVisitSeenId(
  changelog: ChangelogEntry[],
  now: number,
  joinedAt: string | null = null,
): number {
  const cutoff = now - FIRST_VISIT_NEW_DAYS * 24 * 60 * 60 * 1000
  const joinedDay = joinedAt === null ? '' : joinedAt.slice(0, 10)
  const older = changelog.filter(
    entry => Date.parse(`${entry.date}T00:00:00Z`) < cutoff || entry.date <= joinedDay,
  )
  return older.length > 0 ? Math.max(...older.map(entry => entry.id)) : 0
}

export function newestId(changelog: ChangelogEntry[]): number {
  return changelog.length > 0 ? Math.max(...changelog.map(entry => entry.id)) : 0
}
