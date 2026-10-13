/**
 * Light / Dark / System for the dashboard. The choice is remembered in this browser
 * and applied as <html data-theme="light|dark"> (none = follow the computer).
 * The stylesheets read it (see styles.css / theme.css dark blocks).
 */

export type ThemeMode = 'system' | 'light' | 'dark';
const KEY = 'africart.admin.theme';

export function storedThemeMode(): ThemeMode {
  try {
    const v = window.localStorage.getItem(KEY);
    return v === 'light' || v === 'dark' ? v : 'system';
  } catch {
    return 'system'; // storage blocked (private window): follow the computer
  }
}

export function applyThemeMode(mode: ThemeMode) {
  const root = document.documentElement;
  if (mode === 'system') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', mode);
  root.style.colorScheme = mode === 'system' ? '' : mode;
}

export function saveThemeMode(mode: ThemeMode) {
  try {
    if (mode === 'system') window.localStorage.removeItem(KEY);
    else window.localStorage.setItem(KEY, mode);
  } catch {
    // not remembered; it still applies for this visit
  }
  applyThemeMode(mode);
}
