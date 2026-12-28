import type { FlowItemKind, ReviewProgress } from './flow-items.js'

/** What the reader decided of what there is, or null when the review has nothing to decide. */
export function decidedSentence(progress: ReviewProgress): string | null {
  const parts = PARTS.filter(({ kind }) => progress[kind].total > 0).map(({ kind, noun }) => {
    const { decided, total } = progress[kind]
    return `${decided.toLocaleString('en-US')} of ${plural(total, noun)}`
  })
  return parts.length > 0 ? `You decided ${LIST.format(parts)}.` : null
}

/** What an approval leaves open, or null when it leaves nothing open. */
export function approveSentence(progress: ReviewProgress, filesNotShown: number): string | null {
  const undecided = PARTS.map(({ kind, noun }) => ({
    noun,
    open: progress[kind].total - progress[kind].decided,
  })).filter(({ open }) => open > 0)
  const open = [
    undecided.length > 0 &&
      `${LIST.format(undecided.map(part => plural(part.open, part.noun)))} undecided`,
    filesNotShown > 0 && `${plural(filesNotShown, 'file')} not shown`,
  ].filter(Boolean)
  return open.length > 0 ? `You approve with ${open.join(', and ')}.` : null
}

const PARTS: { kind: FlowItemKind; noun: string }[] = [
  { kind: 'finding', noun: 'finding' },
  { kind: 'decision', noun: 'decision' },
  { kind: 'interface', noun: 'interface change' },
]

const LIST = new Intl.ListFormat('en-US', { type: 'conjunction' })

function plural(count: number, noun: string): string {
  return `${count.toLocaleString('en-US')} ${noun}${count === 1 ? '' : 's'}`
}
