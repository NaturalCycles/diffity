import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import type { CommentThread, ReviewRun, ReviewState, Tour } from '@diffity/api';
import { firstItemKey, nextItemKey, previousItemKey, type FlowItem, type FlowItemKind } from '../lib/flow-items';
import { loadDecided, saveDecided } from '../lib/flow-progress';
import { readStoredMode, resolveMode, writeStoredMode, type ReviewMode } from '../lib/review-mode';
import { isReviewOutstanding } from '../lib/review-status';

/** Where the diff should open when the flow hands the reader over to it. */
export interface DiffTarget {
  filePath: string;
  line?: number;
  threadId?: string;
}

const REVEAL_ATTEMPTS = 60;

/**
 * Which of the two modes the review page shows. It is settled once, when the threads and the
 * walkthroughs are in; null until then. `reveal` puts the diff at a target and answers false while
 * the diff is not mounted yet, so `openInDiff` keeps asking for a while.
 */
export function useReviewMode(input: {
  sessionId: string | null;
  ready: boolean;
  threads: CommentThread[];
  tours: Tour[] | undefined;
  reviewState?: ReviewState;
  reveal: (target: DiffTarget) => boolean;
}) {
  const { sessionId, ready, threads, tours, reviewState, reveal } = input;
  const [searchParams] = useSearchParams();
  const [mode, setModeState] = useState<ReviewMode | null>(null);
  if (mode === null && ready) {
    setModeState(resolveMode(searchParams.get('mode'), sessionId ? readStoredMode(sessionId) : null, threads, tours, reviewState));
  }

  const setMode = useCallback((next: ReviewMode) => {
    setModeState(next);
    if (sessionId) {
      writeStoredMode(sessionId, next);
    }
  }, [sessionId]);

  const pending = useRef<DiffTarget | null>(null);
  const openInDiff = useCallback((target: DiffTarget) => {
    pending.current = target;
    setMode('diff');
  }, [setMode]);

  // The diff mounts after the switch, and its virtual list needs a frame or more before it can scroll.
  useEffect(() => {
    if (mode !== 'diff' || !pending.current) {
      return;
    }
    let attempts = 0;
    let frame = requestAnimationFrame(function tryReveal() {
      const target = pending.current;
      if (!target || reveal(target) || attempts++ > REVEAL_ATTEMPTS) {
        pending.current = null;
        return;
      }
      frame = requestAnimationFrame(tryReveal);
    });
    return () => cancelAnimationFrame(frame);
  }, [mode, reveal]);

  return { mode, setMode, openInDiff };
}

/**
 * The review the flow waits for in place of its content, or null when the flow can show. A review
 * that finishes while the flow waits is taken in at once, so the reader goes straight on to its
 * brief.
 */
export function useReviewWaiting(input: {
  mode: ReviewMode | null;
  review: ReviewRun | null | undefined;
  arrival: { ready: boolean; reload: () => void };
}): ReviewRun | null {
  const { mode, review, arrival: { ready, reload } } = input;
  const takeIn = mode === 'flow' && ready;
  useEffect(() => {
    if (takeIn) {
      reload();
    }
  }, [takeIn, reload]);
  return mode === 'flow' && review && (isReviewOutstanding(review.state) || takeIn) ? review : null;
}

export type FlowScreen = { kind: 'brief' } | { kind: 'item'; key: string } | { kind: 'post' };

/**
 * The reader's place in the review flow and what they have decided, which is kept in this browser
 * per session. An item that leaves the queue while it is shown, such as a finding resolved
 * elsewhere, gives way to the item that took its place.
 */
export function useFlow(sessionId: string, items: FlowItem[]) {
  const [screen, setScreen] = useState<FlowScreen>({ kind: 'brief' });
  const [decided, setDecided] = useState<Set<string>>(() => loadDecided(sessionId));
  const lastIndex = useRef(0);

  const current = useMemo((): FlowItem | null => {
    if (screen.kind !== 'item') {
      return null;
    }
    return items.find(item => item.key === screen.key) ?? items[Math.min(lastIndex.current, items.length - 1)] ?? null;
  }, [screen, items]);

  useEffect(() => {
    if (current) {
      lastIndex.current = items.indexOf(current);
    }
  }, [current, items]);

  const shown: FlowScreen = screen.kind === 'item' && !current ? { kind: 'post' } : screen;

  const goToItem = useCallback((key: string | null) => {
    setScreen(key === null ? { kind: 'post' } : { kind: 'item', key });
  }, []);

  const next = useCallback(() => {
    if (shown.kind === 'brief') {
      goToItem(nextItemKey(items, null));
    } else if (current) {
      goToItem(nextItemKey(items, current.key));
    }
  }, [shown.kind, current, items, goToItem]);

  const previous = useCallback(() => {
    if (current) {
      const before = previousItemKey(items, current.key);
      setScreen(before === null ? { kind: 'brief' } : { kind: 'item', key: before });
    } else if (shown.kind === 'post') {
      const last = items.at(-1);
      setScreen(last ? { kind: 'item', key: last.key } : { kind: 'brief' });
    }
  }, [current, shown.kind, items]);

  const markDecided = useCallback((key: string) => {
    setDecided(prev => {
      const updated = new Set(prev).add(key);
      saveDecided(sessionId, updated);
      return updated;
    });
  }, [sessionId]);

  /** Marks the shown item as decided and moves on. */
  const decide = useCallback(() => {
    if (current) {
      markDecided(current.key);
      next();
    }
  }, [current, markDecided, next]);

  const start = useCallback((kind: FlowItemKind) => {
    const key = firstItemKey(items, kind);
    if (key !== null) {
      goToItem(key);
    }
  }, [items, goToItem]);

  return { screen: shown, current, decided, setScreen, next, previous, decide, start };
}
