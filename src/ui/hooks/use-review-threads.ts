import { useQuery } from '@tanstack/react-query';
import { fetchThreads } from '../lib/api.js';
import type { CommentThread } from '../components/comments/types.js';

export function useReviewThreads(sessionId: string | null | undefined) {
  return useQuery<CommentThread[]>({
    queryKey: ['threads', sessionId],
    queryFn: () => fetchThreads(sessionId!),
    enabled: !!sessionId,
    refetchInterval: 2000,
    // The tab title counts the open findings, and it is read while the tab is hidden.
    refetchIntervalInBackground: true,
  });
}
