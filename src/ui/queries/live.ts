import { queryOptions } from '@tanstack/react-query'
import { fetchLiveStatus } from '../lib/api.js'

export function liveStatusOptions(sessionId: string | null) {
  return queryOptions({
    queryKey: ['live-status', sessionId],
    queryFn: () => fetchLiveStatus(),
    enabled: sessionId !== null,
    refetchInterval: 5000,
    // The toolbar shows whether the agent is working, and the tab badge reads it while the tab is hidden.
    refetchIntervalInBackground: true,
  })
}
