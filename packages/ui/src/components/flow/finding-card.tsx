import { toast } from 'sonner';
import type { DiffFile } from '@diffity/parser';
import type { CommentActions } from '../../hooks/use-comment-actions';
import type { FlowItem } from '../../lib/flow-items';
import { DEFAULT_AUTHOR } from '../comments/types';
import { CommentBubble } from '../comments/comment-bubble';
import { CommentForm } from '../comments/comment-form';
import { MarkdownContent } from '../layout/markdown-content';
import { CodeExcerpt } from './code-excerpt';
import { FlowButton } from './flow-button';
import { SeverityChip } from './severity-chip';

interface FindingCardProps {
  item: FlowItem;
  file: DiffFile | undefined;
  theme: 'light' | 'dark';
  commentActions: CommentActions;
  /** The reader's unsaved wording of the comment, or null while it reads as saved. */
  draft: string | null;
  onDraftChange: (body: string | null) => void;
  onSaveDraft: () => void;
  asking: boolean;
  onAskingChange: (asking: boolean) => void;
  onKeep: () => void;
  onNotAProblem: () => void;
  onLater: () => void;
  onOpenInDiff: () => void;
}

export function FindingCard(props: FindingCardProps) {
  const {
    item, file, theme, commentActions, draft, onDraftChange, onSaveDraft, asking, onAskingChange, onKeep, onNotAProblem, onLater, onOpenInDiff,
  } = props;
  const finding = item.finding;
  if (!finding) {
    return null;
  }
  const { thread } = finding;
  const first = thread.comments.find(comment => comment.kind === 'review');
  const rest = thread.comments.filter(comment => comment !== first);
  const lines = thread.startLine === thread.endLine ? `line ${thread.endLine}` : `lines ${thread.startLine}–${thread.endLine}`;
  // A finding that is on the pull request already is read here, not worded or posted again.
  const local = finding.origin === 'local';
  const replied = (saved: Promise<void>) => saved.then(() => onAskingChange(false), (err: unknown) => {
    toast.error('Could not save the reply', { description: err instanceof Error ? err.message : 'Unknown error' });
    throw err;
  });

  return (
    <article className="flex flex-col gap-6" aria-label="Finding">
      <header className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <SeverityChip severity={finding.severity} rank={finding.rank} />
          <span className="font-mono text-xs text-text-secondary break-all">{thread.filePath}</span>
          {!local && (
            <span className="text-xs text-text-secondary">
              {finding.origin === 'github' ? `On GitHub${finding.author ? ` · ${finding.author}` : ''}` : 'Already posted'}
            </span>
          )}
        </div>
        <h1 className="text-2xl font-bold leading-tight text-text">{finding.title || thread.filePath}</h1>
        {finding.detail && (
          <div className="text-text-secondary max-w-[66ch]">
            <MarkdownContent content={finding.detail} />
          </div>
        )}
      </header>

      <CodeExcerpt
        file={file}
        filePath={thread.filePath}
        side={thread.side}
        startLine={thread.startLine}
        endLine={thread.endLine}
        theme={theme}
        caption="The lines this is about"
        onOpenInDiff={onOpenInDiff}
      />

      {first && local && (
        <CommentEditor
          label={`Comment as it will appear on ${lines}`}
          body={first.body}
          draft={draft}
          onDraftChange={onDraftChange}
          onSave={onSaveDraft}
        />
      )}

      {rest.length > 0 && (
        <section className="flex flex-col gap-1 rounded-lg bg-bg-secondary" aria-label="Replies">
          {rest.map(comment => (
            <CommentBubble
              key={comment.id}
              comment={comment}
              onEdit={body => commentActions.editComment(comment.id, body)}
              onDelete={() => commentActions.deleteComment(thread.id, comment.id)}
            />
          ))}
        </section>
      )}

      {asking && (
        <CommentForm
          lineLabel="Ask the agent about this finding; it answers in the thread"
          placeholder="What do you want to know?"
          submitLabel="Reply"
          onSubmit={body => replied(commentActions.addReply(thread.id, body, DEFAULT_AUTHOR))}
          onAsk={body => replied(commentActions.addReply(thread.id, body, DEFAULT_AUTHOR, true))}
          onCancel={() => onAskingChange(false)}
        />
      )}

      <div className="flex flex-wrap items-center gap-2.5">
        <FlowButton variant="primary" shortcut="K" onClick={onKeep}>{local ? 'Keep for the PR' : 'Seen'}</FlowButton>
        {local && <FlowButton shortcut="X" onClick={onNotAProblem}>Not a problem</FlowButton>}
        <FlowButton shortcut="Q" onClick={() => onAskingChange(true)} disabled={asking}>Ask the agent</FlowButton>
        <span className="grow" />
        <FlowButton variant="quiet" shortcut="J" onClick={onLater}>Decide later</FlowButton>
      </div>
    </article>
  );
}

interface CommentEditorProps {
  label: string;
  body: string;
  draft: string | null;
  onDraftChange: (body: string | null) => void;
  onSave: () => void;
}

function CommentEditor(props: CommentEditorProps) {
  const { label, body, draft, onDraftChange, onSave } = props;
  const shown = draft ?? body;
  const changed = shown.trim() !== body.trim() && shown.trim() !== '';

  return (
    <section className="flex flex-col gap-2">
      <label className="flex flex-col gap-2">
        <span className="text-xs font-semibold text-text-secondary">{label}</span>
        <textarea
          value={shown}
          onChange={e => onDraftChange(e.target.value)}
          rows={3}
          className="w-full px-3.5 py-3 text-sm leading-relaxed rounded-lg border border-border bg-bg text-text resize-y outline-none focus:border-accent"
        />
      </label>
      {changed && (
        <div className="flex items-center gap-2 justify-end">
          <button
            type="button"
            onClick={() => onDraftChange(null)}
            className="px-3 py-1.5 text-xs font-medium rounded-md text-text-secondary hover:bg-hover cursor-pointer"
          >
            Undo
          </button>
          <button
            type="button"
            onClick={onSave}
            className="px-3 py-1.5 text-xs font-medium rounded-md bg-accent text-white hover:bg-accent-hover cursor-pointer"
          >
            Save comment
          </button>
        </div>
      )}
    </section>
  );
}
