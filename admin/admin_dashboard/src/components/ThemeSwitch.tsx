import { useState } from 'react';
import { saveThemeMode, storedThemeMode, type ThemeMode } from '../lib/themeMode';

const MODES: { mode: ThemeMode; icon: string; label: string }[] = [
  { mode: 'light', icon: '☀', label: 'Light' },
  { mode: 'dark', icon: '☾', label: 'Dark' },
  { mode: 'system', icon: '◐', label: 'System' },
];

/** Light / Dark / System, as a small segmented control. */
export function ThemeSwitch() {
  const [mode, setMode] = useState<ThemeMode>(storedThemeMode);
  return (
    <div className="theme-switch" role="radiogroup" aria-label="Colour theme">
      {MODES.map((m) => (
        <button
          key={m.mode}
          type="button"
          role="radio"
          aria-checked={mode === m.mode}
          title={`${m.label} theme`}
          className={`theme-switch__btn ${mode === m.mode ? 'theme-switch__btn--on' : ''}`}
          onClick={() => {
            saveThemeMode(m.mode);
            setMode(m.mode);
          }}
        >
          <span aria-hidden="true">{m.icon}</span>
          <span className="theme-switch__label">{m.label}</span>
        </button>
      ))}
    </div>
  );
}
