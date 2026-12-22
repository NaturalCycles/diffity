import { queryOptions } from '@tanstack/react-query';
import { fetchPreferences } from '../lib/preferences.js';

export const PREFERENCES_KEY = ['preferences'] as const;

/** Read once per page: only this page changes them, and it changes the cached copy as it does. */
export function preferencesOptions() {
  return queryOptions({
    queryKey: PREFERENCES_KEY,
    queryFn: fetchPreferences,
    retry: false,
    staleTime: Infinity,
    gcTime: Infinity,
  });
}
