import { useCallback, useEffect, useState } from 'react';
import { queryOptions, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { UserPreferences } from '@diffity/api';
import {
  clearCachedPreference,
  isCachedPreferenceSynced,
  markCachedPreferenceSynced,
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
 * server's value wins once it arrives. A cached value that was never in step with a server, such as
 * one chosen before the server kept preferences, is sent to it once; a cached value that was, while
 * the server has none, is dropped, since it belongs to an earlier state or to another user of this
 * browser. Null until the reader has chosen one.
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
      markCachedPreferenceSynced(name);
    } else if (cached !== null && isCachedPreferenceSynced(name)) {
      clearCachedPreference(name);
      setCached(null);
    } else if (cached !== null && !migratingIn(queryClient).has(name)) {
      migratingIn(queryClient).add(name);
      sendToServer({ [name]: cached }, () => {
        markCachedPreferenceSynced(name);
        queryClient.setQueryData<UserPreferences>(
          PREFERENCES_KEY,
          prev => (prev && prev[name] === undefined ? { ...prev, [name]: cached } : prev),
        );
      }, () => migratingIn(queryClient).delete(name));
    }
  }, [data, edited, fromServer, cached, name, queryClient]);

  const set = useCallback((value: PreferenceValue<K>) => {
    setCached(value);
    writeCachedPreference(name, value);
    queryClient.setQueryData<UserPreferences>(EDITS_KEY, prev => ({ ...prev, [name]: value }));
    sendToServer({ [name]: value }, () => markCachedPreferenceSynced(name));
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

/**
 * The cached values already sent, or being sent, to a server that had none. The server's answer
 * changes with each saved value while the others are still under way, and several components can
 * use one preference; without this each such change would send them again.
 */
function migratingIn(queryClient: QueryClient): Set<PreferenceName> {
  let names = migrating.get(queryClient);
  if (!names) {
    names = new Set();
    migrating.set(queryClient, names);
  }
  return names;
}

const migrating = new WeakMap<QueryClient, Set<PreferenceName>>();

let lastWrite: Promise<unknown> = Promise.resolve();

/**
 * Writes go one after another, so the last choice is the one the server keeps. A failure is
 * silent: the browser's copy holds the value meanwhile.
 */
function sendToServer(update: UserPreferences, onSaved?: () => void, onFailed?: () => void): void {
  lastWrite = lastWrite.then(() => savePreferences(update)).then(onSaved, () => onFailed?.());
}
