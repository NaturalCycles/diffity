import { queryOptions } from '@tanstack/react-query';
import { fetchLiveStatus } from '../lib/api.js';

export function liveStatusOptions(sessionId: string | null) {
  return queryOptions({
    queryKey: ['live-status', sessionId],
    queryFn: () => fetchLiveStatus(),
    enabled: sessionId !== null,
    refetchInterval: 5000,
    // The tab title shows whether the agent is working, and it is read while the tab is hidden.
    refetchIntervalInBackground: true,
  });
}
