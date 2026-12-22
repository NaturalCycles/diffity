import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query'
import type { QueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useReducer } from 'react'
import type { UserPreferences } from '../../shared/api/index.js'
import {
  clearCachedPreference,
  isCachedPreferenceSynced,
  markCachedPreferenceSynced,
  PREFERENCE_NAMES,
  readCachedPreference,
  readCachedPreferences,
  savePreferences,
  writeCachedPreference,
} from '../lib/preferences.js'
import type { PreferenceName, PreferenceValue } from '../lib/preferences.js'
import { PREFERENCES_KEY, preferencesOptions } from '../queries/preferences.js'

/**
 * One of the reader's preferences, kept per user on the server, with a copy in this browser that
 * answers until the server does, and alone when there is no server or no signed-in user. The
 * server's value wins once it arrives. Null until the reader has chosen one.
 */
export function usePreference<K extends PreferenceName>(
  name: K,
): [PreferenceValue<K> | null, (value: PreferenceValue<K>) => void] {
  const queryClient = useQueryClient()
  const { data } = useQuery(preferencesOptions())
  const { data: edits } = useQuery(editsOptions())
  const { data: cache } = useQuery(cachedOptions())
  const edited = edits[name] as PreferenceValue<K> | undefined
  const fromServer = data?.[name] as PreferenceValue<K> | undefined
  const cached = cache[name] as PreferenceValue<K> | undefined
  // The query cache tells its readers of a change a moment later; the choice shows at once.
  const [, showNow] = useReducer((count: number) => count + 1, 0)

  useEffect(() => {
    if (data !== undefined) {
      reconcile(queryClient, data)
    }
  }, [data, queryClient])

  const set = useCallback(
    (value: PreferenceValue<K>) => {
      writeCachedPreference(name, value)
      queryClient.setQueryData<UserPreferences>(CACHED_KEY, prev => ({ ...prev, [name]: value }))
      queryClient.setQueryData<UserPreferences>(EDITS_KEY, prev => ({ ...prev, [name]: value }))
      enqueue(
        () => savePreferences({ [name]: value }),
        () => markCachedPreferenceSynced(name),
      )
      showNow()
    },
    [name, queryClient],
  )

  return [edited ?? fromServer ?? cached ?? null, set]
}

/**
 * Brings the browser's copies in step with the server's answer. The server's values are copied to
 * the browser. For a preference the server has none of, the first answer of a page load decides
 * once, for every component that uses it: a cached value that was never in step with a server,
 * such as one chosen before the server kept preferences, is offered to the server, which keeps it
 * only if it still has none; a cached value that was in step is dropped, since it belongs to an
 * earlier state or to another user of this browser.
 */
function reconcile(queryClient: QueryClient, server: UserPreferences): void {
  const edits = queryClient.getQueryData<UserPreferences>(EDITS_KEY) ?? {}
  const first = !reconciled.has(queryClient)
  reconciled.add(queryClient)
  const unsaved: UserPreferences = {}
  for (const name of PREFERENCE_NAMES) {
    if (edits[name] !== undefined) {
      continue
    }
    if (server[name] !== undefined) {
      copyToCache(name, server)
    } else if (first && readCachedPreference(name) !== null) {
      if (isCachedPreferenceSynced(name)) {
        clearCachedPreference(name)
        queryClient.setQueryData<UserPreferences>(CACHED_KEY, prev => ({
          ...prev,
          [name]: undefined,
        }))
      } else {
        Object.assign(unsaved, { [name]: readCachedPreference(name) })
      }
    }
  }
  if (Object.keys(unsaved).length > 0) {
    enqueue(
      () => savePreferences(unsaved, { onlyMissing: true }),
      saved => queryClient.setQueryData<UserPreferences>(PREFERENCES_KEY, saved),
    )
  }
}

function copyToCache<K extends PreferenceName>(name: K, server: UserPreferences): void {
  const value = server[name] as PreferenceValue<K> | undefined
  if (value !== undefined) {
    writeCachedPreference(name, value)
    markCachedPreferenceSynced(name)
  }
}

/** The query clients whose first server answer has been reconciled: one per page load. */
const reconciled = new WeakSet<QueryClient>()

const EDITS_KEY = ['preference-edits'] as const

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
  })
}

const CACHED_KEY = ['preference-cache'] as const

/** The browser's copies, shared by every component, so a dropped copy is dropped for all of them. */
function cachedOptions() {
  return queryOptions<UserPreferences>({
    queryKey: CACHED_KEY,
    queryFn: readCachedPreferences,
    initialData: readCachedPreferences,
    staleTime: Infinity,
    gcTime: Infinity,
  })
}

let lastWrite: Promise<unknown> = Promise.resolve()

/**
 * Writes go one after another, so the last choice is the one the server keeps. A failure is
 * silent: the browser's copy holds the value meanwhile.
 */
function enqueue<T>(write: () => Promise<T>, onSaved: (saved: T) => void): void {
  lastWrite = lastWrite.then(write).then(onSaved, () => {})
}
