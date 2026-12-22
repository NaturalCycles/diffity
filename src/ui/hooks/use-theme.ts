import { useState, useEffect, useLayoutEffect, useCallback } from 'react';
import type { Theme } from '../../shared/api/index.js';
import { usePreference } from './use-preference.js';

export function getTheme(): Theme {
  return document.documentElement.dataset['theme'] === 'dark' ? 'dark' : 'light';
}

const DARK_QUERY = '(prefers-color-scheme: dark)';

function prefersDark(): boolean {
  return typeof window !== 'undefined' && typeof globalThis.matchMedia === 'function' && globalThis.matchMedia(DARK_QUERY).matches;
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
    document.documentElement.dataset['theme'] = theme;
  }, [theme]);

  // The theme follows the system until the reader picks one themselves.
  useEffect(() => {
    if (typeof window === 'undefined' || !globalThis.matchMedia) {
      return;
    }
    const query = globalThis.matchMedia(DARK_QUERY);
    
function onChange(event: MediaQueryListEvent): void {
      setSystemDark(event.matches);
    }
    
query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);

  const toggleTheme = useCallback(() => {
    setStored(theme === 'light' ? 'dark' : 'light');
  }, [theme, setStored]);

  return { theme, toggleTheme };
}
