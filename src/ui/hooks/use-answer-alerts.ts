import { useCallback, useEffect, useRef, useState } from 'react';
import type { CommentThread } from '../components/comments/types.js';
import { addAlerts, answeredThreads, dropSeenAlerts, toAlert } from '../lib/answer-alerts.js';
import type { AnswerAlert } from '../lib/answer-alerts.js';

/**
 * How often a waiting alert is checked against the screen. The reader can reach the answer without
 * scrolling, by opening another screen of the flow or a collapsed file, and no event tells of that.
 */
const SEEN_CHECK_MS = 1000;

function tabHidden(): boolean {
  return document.visibilityState === 'hidden';
}

/**
 * Answers to the reader's questions that landed somewhere they are not looking. `threads` is
 * undefined until the first load, which is the baseline every later poll is compared with.
 */
export function useAnswerAlerts(
  threads: CommentThread[] | undefined,
  isOnScreen: (threadId: string) => boolean,
) {
  const previous = useRef<CommentThread[] | null>(null);
  const [alerts, setAlerts] = useState<AnswerAlert[]>([]);

  useEffect(() => {
    if (!threads) {
      return;
    }
    const answered = answeredThreads(previous.current, threads);
    previous.current = threads;

    const hidden = tabHidden();
    const fresh = answered
      .filter(thread => hidden || !isOnScreen(thread.id))
      .map(thread => toAlert(thread, hidden));
    if (fresh.length > 0) {
      setAlerts(prev => addAlerts(prev, fresh));
    }
  }, [threads, isOnScreen]);

  const pending = alerts.length > 0;
  useEffect(() => {
    if (!pending) {
      return;
    }

    let frame = 0;
    
function check() {
      frame = 0;
      if (!tabHidden()) {
        setAlerts(prev => dropSeenAlerts(prev, isOnScreen));
      }
    }
    
function schedule() {
      frame ||= requestAnimationFrame(check);
    }

    document.addEventListener('scroll', schedule, { capture: true, passive: true });
    document.addEventListener('visibilitychange', schedule);
    const timer = setInterval(schedule, SEEN_CHECK_MS);
    return () => {
      clearInterval(timer);
      document.removeEventListener('scroll', schedule, { capture: true });
      document.removeEventListener('visibilitychange', schedule);
      if (frame) {
        cancelAnimationFrame(frame);
      }
    };
  }, [pending, isOnScreen]);

  const clear = useCallback((threadId: string) => {
    setAlerts(prev => prev.filter(alert => alert.threadId !== threadId));
  }, []);

  const dismiss = useCallback(() => setAlerts([]), []);

  return {
    alerts,
    unseenWhileHidden: alerts.filter(alert => alert.whileHidden).length,
    clear,
    dismiss,
  };
}
