import { useLayoutEffect, useCallback } from 'react';
import { usePreference } from './use-preference';

export function useWrapLines() {
  const [stored, setStored] = usePreference('wrapLines');
  const wrapLines = stored ?? true;

  useLayoutEffect(() => {
    document.documentElement.setAttribute('data-wrap-lines', String(wrapLines));
  }, [wrapLines]);

  const toggleWrapLines = useCallback(() => {
    setStored(!wrapLines);
  }, [wrapLines, setStored]);

  return { wrapLines, toggleWrapLines };
}
