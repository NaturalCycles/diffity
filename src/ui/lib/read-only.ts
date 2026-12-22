import { createContext, useContext } from 'react';

/** The tooltip of a control a guest cannot use. */
export const READ_ONLY_TITLE = 'Copy the session to do this';

/**
 * True when the signed-in user sees another user's session through its link. The page then shows
 * every control that changes the session greyed out, and sends nothing but a copy request.
 */
export const ReadOnlyContext = createContext(false);

export function useReadOnly(): boolean {
  return useContext(ReadOnlyContext);
}
