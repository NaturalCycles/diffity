import { useCallback, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import type { DiffResponse, RepoInfoResponse } from '@diffity/api';
import type { CommentThread } from '../comments/types';
import { DEFAULT_AUTHOR } from '../comments/types';
import type { GitHubDetails, Tour } from '../../lib/api';
import type { CommentActions } from '../../hooks/use-comment-actions';
import { useFlow, type DiffTarget, type FlowScreen } from '../../hooks/use-flow';
import { useFlowKeyboard } from '../../hooks/use-keyboard';
import { buildFindings, countBySeverity } from '../../lib/findings';
import { buildFlowItems, findingKey, isPrAuthors, isToDecide, positionOf, threadsOnPr, type FlowItem } from '../../lib/flow-items';
import { resolveFileGroups, summariseGroups } from '../../lib/file-groups';
import { extractLinesFromDiff, getFilePath } from '../../lib/diff-utils';
import { pickActiveTour } from '../../lib/tour-order';
import { GitHubDialog } from '../layout/github-dialog';
import { Brief } from './brief';
import { FindingCard } from './finding-card';
import { FlowRail } from './flow-rail';
import { OnPrScreen } from './on-pr-screen';
import { PostScreen } from './post-screen';
import { StepCard } from './step-card';

interface FlowPageProps {
  diff: DiffResponse;
  info: RepoInfoResponse;
  sessionId: string;
  threads: CommentThread[];
  tours: Tour[] | undefined;
  githubDetails: GitHubDetails | null;
  theme: 'light' | 'dark';
  commentActions: CommentActions;
  reviewInProgress: boolean;
  /** What bringing in the pull request's GitHub threads did on this page load, in words. */
  pullNote: string | null;
  onOpenInDiff: (target: DiffTarget) => void;
  onGitHubPulled: () => void;
}

const KIND_LABELS: Record<FlowItem['kind'], string> = {
  finding: 'Finding',
  decision: 'Decision',
  interface: 'Interface change',
};

const SCREEN_LABELS: Record<FlowScreen['kind'], string> = {
  brief: 'Brief',
  item: 'Brief',
  onPr: 'Already on the PR',
  post: 'Post',
};

/** The review as a short queue: the brief, then each item with only the code it needs, then posting. */
export function FlowPage(props: FlowPageProps) {
  const {
    diff, info, sessionId, threads, tours, githubDetails, theme, commentActions, reviewInProgress, pullNote, onOpenInDiff, onGitHubPulled,
  } = props;
  const severities = info.severities;
  const diffPaths = useMemo(() => diff.files.map(getFilePath), [diff]);
  const filesByPath = useMemo(() => new Map(diff.files.map(file => [getFilePath(file), file])), [diff]);
  const prAuthor = (info.github && githubDetails?.prAuthor) || null;
  const findings = useMemo(
    () => buildFindings(threads, severities, diffPaths).filter(finding => !isPrAuthors(finding, prAuthor)),
    [threads, severities, diffPaths, prAuthor],
  );
  const toDecide = useMemo(() => findings.filter(isToDecide), [findings]);
  const onPr = useMemo(() => threadsOnPr(findings, prAuthor), [findings, prAuthor]);
  const onPrKeys = useMemo(() => onPr.map(findingKey), [onPr]);
  const dismissed = useMemo(() => buildFindings(threads, severities, diffPaths, 'dismissed'), [threads, severities, diffPaths]);
  const items = useMemo(() => buildFlowItems(findings, pickActiveTour(tours)), [findings, tours]);
  const groups = useMemo(
    () => summariseGroups(resolveFileGroups(diffPaths, info.fileGroups), diff.files, toDecide, getFilePath, onPr),
    [diffPaths, info.fileGroups, diff.files, toDecide, onPr],
  );
  const flow = useFlow(sessionId, items, onPrKeys);
  const { current, decided } = flow;
  const [formFor, setFormFor] = useState<string | null>(null);
  const [posting, setPosting] = useState(false);
  /** The reader's unsaved wording of the shown finding's comment. */
  const [draft, setDraft] = useState<{ key: string; body: string } | null>(null);
  const formOpen = !!current && formFor === current.key;
  const draftBody = current && draft?.key === current.key ? draft.body : null;

  const openInDiff = useCallback((item: FlowItem) => {
    onOpenInDiff({ filePath: item.filePath, line: item.startLine, threadId: item.finding?.thread.id });
  }, [onOpenInDiff]);

  const saving = useRef(false);
  const edit = useMemo(() => {
    const comment = current?.finding?.thread.comments.find(candidate => candidate.kind === 'review');
    const body = draftBody?.trim();
    return current && comment && body && body !== comment.body.trim() ? { key: current.key, commentId: comment.id, body } : null;
  }, [current, draftBody]);

  /** Settles false when the save failed, and the draft is kept for another try. */
  const saveDraft = useCallback(async (): Promise<boolean> => {
    if (!edit) {
      setDraft(null);
      return true;
    }
    if (saving.current) {
      return false;
    }
    saving.current = true;
    try {
      await commentActions.editComment(edit.commentId, edit.body);
      setDraft(prev => (prev?.key === edit.key && prev.body.trim() === edit.body ? null : prev));
      return true;
    } catch (err) {
      toast.error('Could not save the comment', { description: err instanceof Error ? err.message : 'Unknown error' });
      return false;
    } finally {
      saving.current = false;
    }
  }, [edit, commentActions]);

  /** Keeping a finding keeps it as the reader last worded it. */
  const keep = useCallback(() => {
    if (!current || formOpen) {
      return;
    }
    if (!edit) {
      setDraft(null);
      flow.decide();
      return;
    }
    void saveDraft().then(saved => {
      if (saved) {
        flow.decide();
      }
    });
  }, [current, formOpen, edit, saveDraft, flow]);

  const notAProblem = useCallback(async () => {
    if (current?.finding?.origin !== 'local' || formOpen || saving.current) {
      return;
    }
    saving.current = true;
    try {
      await commentActions.dismissThread(current.finding.thread.id);
    } catch (err) {
      toast.error('Could not dismiss the finding', { description: err instanceof Error ? err.message : 'Unknown error' });
      return;
    } finally {
      saving.current = false;
    }
    setDraft(null);
    flow.decide();
  }, [current, formOpen, commentActions, flow]);

  const question = useCallback(async (body: string) => {
    if (!current) {
      return;
    }
    const file = filesByPath.get(current.filePath);
    const anchor = file ? extractLinesFromDiff(file.hunks, 'new', current.startLine, current.endLine) : '';
    try {
      await commentActions.addThread(current.filePath, 'new', current.startLine, current.endLine, body, DEFAULT_AUTHOR, anchor || undefined);
      setFormFor(null);
      flow.decide();
    } catch (err) {
      toast.error('Could not save the question', { description: err instanceof Error ? err.message : 'Unknown error' });
      throw err;
    }
  }, [current, filesByPath, commentActions, flow]);

  useFlowKeyboard({
    onKeep: keep,
    onNotAProblem: notAProblem,
    onQuestion: () => {
      if (current) {
        setFormFor(current.key);
      }
    },
    onNext: flow.next,
    onPrevious: flow.previous,
  }, !posting);

  const decidedCounts = useMemo(() => ({
    findings: items.filter(item => item.kind === 'finding' && decided.has(item.key)).length + dismissed.filter(finding => decided.has(`finding:${finding.thread.id}`)).length,
    decisions: items.filter(item => item.kind === 'decision' && decided.has(item.key)).length,
    interfaces: items.filter(item => item.kind === 'interface' && decided.has(item.key)).length,
  }), [items, dismissed, decided]);

  const position = current ? positionOf(items, current.key) : null;
  const where = current && position ? `${KIND_LABELS[current.kind]} ${position.index} of ${position.total}` : SCREEN_LABELS[flow.screen.kind];

  return (
    <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden" data-testid="review-flow">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 sm:px-6 py-2 border-b border-border text-xs text-text-secondary">
        <span className="grow">{where}</span>
        {pullNote && <span>{pullNote}</span>}
      </div>
      <div className="flex flex-col lg:flex-row gap-8 max-w-6xl mx-auto px-4 sm:px-6 py-6 sm:py-8">
        <FlowRail
          items={items}
          screen={flow.screen}
          currentKey={current?.key ?? null}
          decided={decided}
          onPr={{ count: onPr.length, read: flow.onPrRead }}
          onSelect={flow.setScreen}
        />
        <main className="flex-1 min-w-0">
          {flow.screen.kind === 'brief' && (
            <Brief
              title={(info.github && githubDetails?.prTitle) || info.description}
              summary={info.github && githubDetails ? firstParagraph(githubDetails.prBody) : ''}
              files={diff.stats.filesChanged}
              linesChanged={diff.stats.totalAdditions + diff.stats.totalDeletions}
              severityCounts={countBySeverity(toDecide, severities)}
              severities={severities}
              findings={toDecide.length}
              decisions={items.filter(item => item.kind === 'decision').length}
              interfaces={items.filter(item => item.kind === 'interface').length}
              onPr={onPr.length}
              groups={groups}
              filesByPath={filesByPath}
              theme={theme}
              onStart={flow.start}
              onOpenFile={path => onOpenInDiff({ filePath: path })}
              onReviewFinding={key => flow.setScreen({ kind: 'item', key })}
              onOpenOnPr={() => flow.setScreen({ kind: 'onPr' })}
            />
          )}
          {flow.screen.kind === 'onPr' && (
            <OnPrScreen
              threads={onPr}
              diffPaths={diffPaths}
              filesByPath={filesByPath}
              theme={theme}
              commentActions={commentActions}
              onOpenInDiff={onOpenInDiff}
            />
          )}
          {current?.kind === 'finding' && (
            <FindingCard
              key={current.key}
              item={current}
              file={filesByPath.get(current.filePath)}
              theme={theme}
              commentActions={commentActions}
              draft={draftBody}
              onDraftChange={body => setDraft(body === null ? null : { key: current.key, body })}
              onSaveDraft={saveDraft}
              asking={formOpen}
              onAskingChange={asking => setFormFor(asking ? current.key : null)}
              onKeep={keep}
              onNotAProblem={notAProblem}
              onLater={flow.next}
              onOpenInDiff={() => openInDiff(current)}
            />
          )}
          {current && current.kind !== 'finding' && (
            <StepCard
              key={current.key}
              item={current}
              file={filesByPath.get(current.filePath)}
              theme={theme}
              questioning={formOpen}
              onQuestioningChange={questioning => setFormFor(questioning ? current.key : null)}
              onQuestion={question}
              onAgree={flow.decide}
              onLater={flow.next}
              onOpenInDiff={() => openInDiff(current)}
            />
          )}
          {flow.screen.kind === 'post' && (
            <PostScreen
              open={findings}
              dismissed={dismissed}
              decided={decidedCounts}
              onPost={githubDetails ? () => setPosting(true) : null}
              onBack={flow.previous}
            />
          )}
        </main>
      </div>
      {posting && githubDetails && (
        <GitHubDialog
          details={githubDetails}
          threads={threads}
          sessionId={sessionId}
          reviewInProgress={reviewInProgress}
          onPulled={onGitHubPulled}
          onClose={() => setPosting(false)}
        />
      )}
    </div>
  );
}

/** The description up to its first blank line, as one line of text. */
function firstParagraph(body: string): string {
  return (body.trim().split(/\r?\n\s*\r?\n/)[0] ?? '').replace(/\s+/g, ' ').trim();
}
