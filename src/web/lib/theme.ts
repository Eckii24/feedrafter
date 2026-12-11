import { useEffect, useState } from 'react';

export type ThemeMode = 'system' | 'light' | 'dark';

const key = 'feedrafter.theme';
const colors = { light: '#173d34', dark: '#0f2620' };
const query = () => window.matchMedia('(prefers-color-scheme: dark)');

export const themeText: Record<ThemeMode, string> = { system: 'Automatisch', light: 'Hell', dark: 'Dunkel' };
/** Order of the switch: each click moves on to the next mode. */
export const nextTheme: Record<ThemeMode, ThemeMode> = { system: 'light', light: 'dark', dark: 'system' };

function saved(): ThemeMode {
  try {
    const value = localStorage.getItem(key);
    return value === 'light' || value === 'dark' ? value : 'system';
  } catch { return 'system'; }
}

function apply(mode: ThemeMode) {
  const dark = mode === 'dark' || (mode === 'system' && query().matches);
  document.documentElement.classList.toggle('dark', dark);
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? colors.dark : colors.light);
}

/**
 * Light, dark or following the device, saved per device. /theme.js applies the same choice before the
 * first paint; this hook keeps it current when the choice or, in the automatic mode, the device setting changes.
 */
export function useTheme(): [ThemeMode, (mode: ThemeMode) => void] {
  const [mode, setMode] = useState<ThemeMode>(saved);
  useEffect(() => {
    apply(mode);
    if (mode !== 'system') return;
    const media = query();
    const change = () => apply('system');
    media.addEventListener('change', change);
    return () => media.removeEventListener('change', change);
  }, [mode]);
  function choose(next: ThemeMode) {
    try { if (next === 'system') localStorage.removeItem(key); else localStorage.setItem(key, next); } catch { /* storage blocked: applies until reload */ }
    setMode(next);
  }
  return [mode, choose];
}
