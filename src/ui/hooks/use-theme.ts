import { useState, useEffect, useLayoutEffect, useCallback } from 'react';
import type { Theme } from '../../shared/api';
import { usePreference } from './use-preference';

export function getTheme(): Theme {
  return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
}

const DARK_QUERY = '(prefers-color-scheme: dark)';

function prefersDark(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia?.(DARK_QUERY).matches;
}

export function resolveInitialTheme(
  stored: Theme | null,
  initial: Theme | null | undefined,
  systemPrefersDark: boolean,
): Theme {
  return stored ?? initial ?? (systemPrefersDark ? 'dark' : 'light');
}

export function useTheme(initialTheme?: Theme | null) {
  const [stored, setStored] = usePreference('theme');
  const [systemDark, setSystemDark] = useState(prefersDark);
  const theme = resolveInitialTheme(stored, initialTheme, systemDark);

  useLayoutEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  // The theme follows the system until the reader picks one themselves.
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) {
      return;
    }
    const query = window.matchMedia(DARK_QUERY);
    const onChange = (event: MediaQueryListEvent): void => {
      setSystemDark(event.matches);
    };
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);

  const toggleTheme = useCallback(() => {
    setStored(theme === 'light' ? 'dark' : 'light');
  }, [theme, setStored]);

  return { theme, toggleTheme };
}
