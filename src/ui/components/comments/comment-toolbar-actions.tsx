import { useCopy } from '../../hooks/use-copy.js';
import { useThreadNavigation } from '../../hooks/use-thread-navigation.js';
import type { CommentThread } from './types.js';
import { CopyIcon } from '../icons/copy-icon.js';
import { CheckIcon } from '../icons/check-icon.js';
import { ChevronUpIcon } from '../icons/chevron-up-icon.js';
import { ChevronDownIcon } from '../icons/chevron-down-icon.js';
import { SkipToStartIcon } from '../icons/skip-to-start-icon.js';

interface CommentToolbarActionsProps {
  threads: CommentThread[];
  onScrollToThread: (threadId: string, filePath: string) => void;
  formatForCopy: () => string;
}

export function CommentToolbarActions(props: CommentToolbarActionsProps) {
  const {
    threads,
    onScrollToThread,
    formatForCopy,
  } = props;

  const { copied, copy } = useCopy();
  const { currentIndex, count: unresolvedCount, goToFirst, goToPrevious, goToNext } = useThreadNavigation(threads, onScrollToThread);

  if (unresolvedCount === 0) {
    return null;
  }

  return (
    <>
      <div className="flex items-stretch bg-bg-tertiary rounded-md overflow-hidden">
        <span className="flex items-center text-xs text-text-muted px-2 py-1 max-sm:hidden">
          {currentIndex >= 0
            ? `${currentIndex + 1} of ${unresolvedCount} ${unresolvedCount === 1 ? 'comment' : 'comments'}`
            : `${unresolvedCount} ${unresolvedCount === 1 ? 'comment' : 'comments'}`}
        </span>
        {currentIndex > 0 && (
          <button
            onClick={goToFirst}
            className="flex items-center px-1.5 text-text-muted hover:bg-hover hover:text-text transition-colors cursor-pointer"
            title="Back to the first comment"
          >
            <SkipToStartIcon className="w-3.5 h-3.5" />
          </button>
        )}
        <button
          onClick={goToPrevious}
          className="flex items-center px-1.5 text-text-muted hover:bg-hover hover:text-text transition-colors cursor-pointer"
          title="Previous comment"
        >
          <ChevronUpIcon className="w-3.5 h-3.5" />
        </button>
        <button
          onClick={goToNext}
          className="flex items-center px-1.5 text-text-muted hover:bg-hover hover:text-text transition-colors cursor-pointer"
          title="Next comment"
        >
          <ChevronDownIcon className="w-3.5 h-3.5" />
        </button>
      </div>
      <div className="flex items-stretch bg-bg-tertiary rounded-md overflow-hidden">
        <button
          onClick={() => copy(formatForCopy())}
          className="flex items-center gap-1.5 px-2.5 py-1 text-xs text-text-secondary hover:bg-hover hover:text-text transition-colors cursor-pointer"
          title="Copy unresolved comments to clipboard"
        >
          {copied ? (
            <>
              <CheckIcon className="w-3 h-3 text-added" />
              <span className="max-md:sr-only">Copied</span>
            </>
          ) : (
            <>
              <CopyIcon className="w-3 h-3" />
              <span className="max-md:sr-only">Copy comments</span>
            </>
          )}
        </button>
      </div>
    </>
  );
}
