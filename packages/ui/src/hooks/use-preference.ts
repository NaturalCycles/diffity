import { useCallback, useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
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
  const [cached, setCached] = useState<PreferenceValue<K> | null>(() => readCachedPreference(name));
  const fromServer = data?.[name] as PreferenceValue<K> | undefined;

  useEffect(() => {
    if (data === undefined) {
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
  }, [data, fromServer, cached, name, queryClient]);

  const set = useCallback((value: PreferenceValue<K>) => {
    setCached(value);
    writeCachedPreference(name, value);
    queryClient.setQueryData<UserPreferences>(PREFERENCES_KEY, prev => (prev ? { ...prev, [name]: value } : prev));
    sendToServer({ [name]: value });
  }, [name, queryClient]);

  return [fromServer ?? cached, set];
}

/** A failure is silent: the browser's copy holds the value meanwhile. */
function sendToServer(update: UserPreferences, onSaved?: () => void): void {
  savePreferences(update).then(onSaved, () => {});
}
