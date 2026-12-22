import type { CommentAuthor, CommentSide, CommentThread } from '../../../shared/api/index.js';
import type { TourMark } from '../../lib/tour-marks.js';

export { GENERAL_THREAD_FILE_PATH } from '../../../shared/api/index.js';
export type {
  Comment,
  CommentAuthor,
  CommentKind,
  CommentSide,
  CommentThread,
  ThreadStatus,
} from '../../../shared/api/index.js';

export const DEFAULT_AUTHOR: CommentAuthor = { name: 'You', type: 'user' };

export function isThreadResolved(thread: CommentThread): boolean {
  return thread.status === 'resolved' || thread.status === 'dismissed';
}

/** Adds a thread on a line range; `ask` puts it to the agent as a question. */
// oxlint-disable-next-line max-params -- the line range travels positionally through the diff components
export type AddThread = (filePath: string, side: CommentSide, startLine: number, endLine: number, body: string, author: CommentAuthor, ask?: boolean) => void;

export interface LineSelection {
  filePath: string;
  side: CommentSide;
  startLine: number;
  endLine: number;
}

export interface LineRenderProps {
  isLineSelected?: (line: number, side: CommentSide) => boolean;
  onLineMouseDown?: (line: number, side: CommentSide, shiftKey?: boolean) => void;
  onLineMouseEnter?: (line: number, side: CommentSide) => void;
  onCommentClick?: (line: number, side: CommentSide) => void;
  threads?: CommentThread[];
  pendingSelection?: LineSelection | null;
  currentAuthor?: CommentAuthor;
  onAddThread?: AddThread;
  onCancelPending?: () => void;
  filePath?: string;
  onReply?: (threadId: string, body: string, author: CommentAuthor, ask?: boolean) => void;
  onResolve?: (threadId: string) => void;
  onUnresolve?: (threadId: string) => void;
  onEditComment?: (commentId: string, body: string) => void;
  onDeleteComment?: (threadId: string, commentId: string) => void;
  onDeleteThread?: (threadId: string) => void;
  getOriginalCode?: (side: CommentSide, startLine: number, endLine: number) => string;
  tourMarks?: TourMark[];
  activeStepIndex?: number;
  onTourMarkClick?: (stepIndex: number) => void;
}
