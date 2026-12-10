import type { DiffFile } from '@diffity/parser';
import type { FlowItem } from '../../lib/flow-items';
import { CommentForm } from '../comments/comment-form';
import { MarkdownContent } from '../layout/markdown-content';
import { CodeExcerpt } from './code-excerpt';
import { FlowButton } from './flow-button';

interface StepCardProps {
  item: FlowItem;
  file: DiffFile | undefined;
  theme: 'light' | 'dark';
  questioning: boolean;
  onQuestioningChange: (questioning: boolean) => void;
  /** Settles once the question is saved as a thread, and rejects when it could not be. */
  onQuestion: (body: string) => Promise<void>;
  onAgree: () => void;
  onLater: () => void;
  onOpenInDiff: () => void;
}

/** A decision or an interface change from the walkthrough. */
export function StepCard(props: StepCardProps) {
  const { item, file, theme, questioning, onQuestioningChange, onQuestion, onAgree, onLater, onOpenInDiff } = props;
  const step = item.step;
  if (!step) {
    return null;
  }
  const decision = item.kind === 'decision';
  const lines = step.startLine === step.endLine ? `line ${step.endLine}` : `lines ${step.startLine}–${step.endLine}`;

  return (
    <article className="flex flex-col gap-6" aria-label={decision ? 'Decision' : 'Interface change'}>
      <header className="flex flex-col gap-3">
        <div className="text-xs text-text-secondary">
          {decision ? 'Decision' : 'Interface change'} · <span className="font-mono break-all">{step.filePath}</span>
        </div>
        <h1 className="text-2xl font-bold leading-tight text-text">{item.title}</h1>
        {step.body && (
          <div className="text-text-secondary max-w-[66ch]">
            <MarkdownContent content={step.body} />
          </div>
        )}
      </header>

      <CodeExcerpt
        file={file}
        filePath={step.filePath}
        side="new"
        startLine={step.startLine}
        endLine={step.endLine}
        theme={theme}
        caption={decision ? 'Where the decision is made' : 'Where the interface changes'}
        onOpenInDiff={onOpenInDiff}
      />

      {questioning && (
        <CommentForm
          lineLabel={`Question the author on ${step.filePath}, ${lines}`}
          placeholder="What should the author explain or change?"
          submitLabel="Comment"
          onSubmit={onQuestion}
          onCancel={() => onQuestioningChange(false)}
        />
      )}

      <div className="flex flex-wrap items-center gap-2.5">
        <FlowButton variant="primary" shortcut="K" onClick={onAgree}>Agree</FlowButton>
        <FlowButton shortcut="Q" onClick={() => onQuestioningChange(true)} disabled={questioning}>Question the author</FlowButton>
        <span className="grow" />
        <FlowButton variant="quiet" shortcut="J" onClick={onLater}>Decide later</FlowButton>
      </div>
    </article>
  );
}
