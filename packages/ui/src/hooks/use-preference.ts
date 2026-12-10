import { useCallback, useEffect, useState } from 'react';
import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import type { UserPreferences } from '@diffity/api';
import {
  readCachedPreference,
  savePreferences,
  writeCachedPreference,
  type PreferenceName,
  type PreferenceValue,
} from '../lib/preferences';
import { PREFERENCES_KEY, preferencesOptions } from '../queries/preferences';

/**
 * One of the reader's preferences, kept per user on the server, with a copy in this browser that
 * answers until the server does, and alone when there is no server or no signed-in user. The
 * server's value wins once it arrives. A value only this browser has, such as one chosen before the
 * server kept preferences, is sent to the server. Null until the reader has chosen one.
 */
export function usePreference<K extends PreferenceName>(name: K): [PreferenceValue<K> | null, (value: PreferenceValue<K>) => void] {
  const queryClient = useQueryClient();
  const { data } = useQuery(preferencesOptions());
  const { data: edits } = useQuery(editsOptions());
  const [cached, setCached] = useState<PreferenceValue<K> | null>(() => readCachedPreference(name));
  const edited = edits[name] as PreferenceValue<K> | undefined;
  const fromServer = data?.[name] as PreferenceValue<K> | undefined;

  useEffect(() => {
    if (data === undefined || edited !== undefined) {
      return;
    }
    if (fromServer !== undefined) {
      writeCachedPreference(name, fromServer);
    } else if (cached !== null) {
      sendToServer({ [name]: cached }, () => queryClient.setQueryData<UserPreferences>(
        PREFERENCES_KEY,
        prev => (prev && prev[name] === undefined ? { ...prev, [name]: cached } : prev),
      ));
    }
  }, [data, edited, fromServer, cached, name, queryClient]);

  const set = useCallback((value: PreferenceValue<K>) => {
    setCached(value);
    writeCachedPreference(name, value);
    queryClient.setQueryData<UserPreferences>(EDITS_KEY, prev => ({ ...prev, [name]: value }));
    sendToServer({ [name]: value });
  }, [name, queryClient]);

  return [edited ?? fromServer ?? cached, set];
}

const EDITS_KEY = ['preference-edits'] as const;

/**
 * What the reader chose on this page load. It wins over the server's answer, which can be older:
 * the first request can still be under way when the reader makes a choice.
 */
function editsOptions() {
  return queryOptions<UserPreferences>({
    queryKey: EDITS_KEY,
    queryFn: () => ({}),
    initialData: {},
    staleTime: Infinity,
    gcTime: Infinity,
  });
}

let lastWrite: Promise<unknown> = Promise.resolve();

/**
 * Writes go one after another, so the last choice is the one the server keeps. A failure is
 * silent: the browser's copy holds the value meanwhile.
 */
function sendToServer(update: UserPreferences, onSaved?: () => void): void {
  lastWrite = lastWrite.then(() => savePreferences(update)).then(onSaved, () => {});
}
