import { useMutation, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { repoInfoOptions } from '../queries/info.js';
import { requestReview, retryRoutineCall } from '../lib/api.js';
import { liveStatusOptions } from '../queries/live.js';
import { goToSession } from '../lib/session-head.js';

export function useInfo() {
  const { data, error } = useSuspenseQuery(repoInfoOptions());

  return {
    data,
    error: error?.message ?? null,
  };
}

/** Hands the session to the listening agent for a review; the banner follows from the answer. */
export function useRequestReview() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: requestReview,
    onSuccess: ({ sessionId, ...review }) => {
      // The request called the user's routine, so whether that call went through is news.
      void queryClient.invalidateQueries({ queryKey: ['live-status'] });
      const info = queryClient.getQueryData(repoInfoOptions().queryKey);
      // The review was asked for on the pull request's current head, which is another session.
      if (sessionId && info && sessionId !== info.sessionId) {
        goToSession(sessionId);
        return;
      }
      queryClient.setQueryData(repoInfoOptions().queryKey, current => (current ? { ...current, review } : current));
    },
  });
}

/** Calls the user's routine again for the questions waiting on the session; the answer is the session's new live status. */
export function useRetryRoutineCall(sessionId: string | null) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: retryRoutineCall,
    onSuccess: status => {
      queryClient.setQueryData(liveStatusOptions(sessionId).queryKey, status);
    },
  });
}
