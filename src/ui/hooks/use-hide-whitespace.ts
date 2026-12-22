import { usePreference } from './use-preference.js';

/**
 * On by default: whitespace is the formatter's business, so it should not spend a reviewer's
 * attention. The toolbar shows when it is on, because a filtered diff renders fewer lines than
 * the forge does and that must never be silent.
 */
export function useHideWhitespace() {
  const [stored, setHideWhitespace] = usePreference('hideWhitespace');
  return { hideWhitespace: stored ?? true, setHideWhitespace };
}
