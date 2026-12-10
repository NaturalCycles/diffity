import type { Finding } from '../../lib/findings';
import type { FlowCounts } from '../../lib/flow-items';
import { cn } from '../../lib/cn';
import { OnPrLink } from './brief';
import { FlowButton } from './flow-button';
import { SeverityChip } from './severity-chip';

interface PostScreenProps {
  /** The findings this post sends: the ones not on the pull request yet. */
  toPost: Finding[];
  dismissed: Finding[];
  /** How many threads are already on the pull request, read on their own screen. */
  onPr: number;
  onOpenOnPr: () => void;
  /** What the reader decided on in each part of the flow. */
  decided: Pick<FlowCounts, 'findings' | 'decisions' | 'interfaces'>;
  /** Null when the session has no pull request to post to. */
  onPost: (() => void) | null;
  onBack: () => void;
}

export function PostScreen(props: PostScreenProps) {
  const { toPost, dismissed, onPr, onOpenOnPr, decided, onPost, onBack } = props;
  const ready = toPost.length;

  return (
    <div className="flex flex-col gap-7">
      <section className="flex flex-col gap-2.5">
        <div className="text-xs font-semibold uppercase tracking-wider text-text-secondary">Post</div>
        <h1 className="text-3xl font-bold leading-tight text-text">
          {ready === 0 ? 'No new comments for the PR' : `${plural(ready, 'comment')} ready for the PR`}
        </h1>
        <p className="text-text-secondary">
          You went through {plural(decided.findings, 'finding')}, {plural(decided.decisions, 'decision')} and{' '}
          {plural(decided.interfaces, 'interface change')}. You choose Comment, Approve or Request changes in the next step.
        </p>
      </section>

      {(toPost.length + dismissed.length > 0 || onPr > 0) && (
        <div className="flex flex-col gap-3">
          {toPost.length + dismissed.length > 0 && (
            <ul className="border border-border rounded-lg bg-bg-secondary overflow-hidden divide-y divide-border" aria-label="Findings">
              {[...toPost, ...dismissed].map(finding => (
                <FindingRow key={finding.thread.id} finding={finding} muted={finding.thread.status === 'dismissed'} />
              ))}
            </ul>
          )}
          {onPr > 0 && <OnPrLink count={onPr} onOpen={onOpenOnPr} />}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <FlowButton variant="primary" onClick={onPost ?? undefined} disabled={!onPost}>
          {ready === 0 ? 'Post to GitHub' : `Post ${plural(ready, 'comment')} to GitHub`}
        </FlowButton>
        <FlowButton onClick={onBack}>Back</FlowButton>
        {!onPost && <span className="text-xs text-text-secondary">Posting needs a pull request session.</span>}
      </div>
    </div>
  );
}

function FindingRow(props: { finding: Finding; muted: boolean }) {
  const { finding, muted } = props;
  const { thread } = finding;
  const lines = thread.startLine === thread.endLine ? `${thread.startLine}` : `${thread.startLine}-${thread.endLine}`;

  return (
    <li className={cn('flex flex-col gap-1.5 px-5 py-4 min-w-0', muted && 'text-text-muted')}>
      <span className="flex flex-wrap items-center gap-2">
        <SeverityChip severity={finding.severity} rank={finding.rank} className={muted ? 'opacity-60' : undefined} />
        <span className="font-mono text-xs text-text-secondary break-all">{thread.filePath}:{lines}</span>
        {muted && <span className="text-xs">marked not a problem</span>}
      </span>
      <span className={cn('text-sm break-words', !muted && 'text-text')}>{finding.title}</span>
    </li>
  );
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}
