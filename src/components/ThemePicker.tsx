import React from 'react';
import { Check } from 'lucide-react';
import { Theme, useTheme } from '../services/theme';

const choices: { value: Theme; label: string }[] = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

/** Light or dark, each shown as a small picture of the till. Applies as soon as it is chosen. */
export function ThemePicker() {
  const { theme, setTheme } = useTheme();
  return (
    <div role="radiogroup" aria-label="Theme" className="grid max-w-sm grid-cols-2 gap-2">
      {choices.map(({ value, label }) => {
        const selected = theme === value;
        return (
          <label key={value}
            className={`flex cursor-pointer items-center gap-3 rounded-pos-control border p-1.5 pr-3 transition-colors duration-[var(--pos-transition-fast)] has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-pos-accent ${selected
              ? 'border-pos-accent bg-pos-selected'
              : 'border-pos-border hover:border-pos-control'}`}>
            <input type="radio" name="theme" value={value} checked={selected} onChange={() => setTheme(value)}
              className="sr-only" />
            <img src={`/theme-${value}.svg`} alt="" className="h-9 w-16 shrink-0 rounded-pos-inner object-cover ring-1 ring-pos-border" />
            <span className="flex-1 text-sm font-medium text-pos-text">{label}</span>
            {selected && <Check className="size-4 shrink-0 text-pos-accent" aria-hidden="true" />}
          </label>
        );
      })}
    </div>
  );
}
