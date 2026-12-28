import React from 'react';

/** Status tag for stock, deals, table and order states. Pair color with a text label. */
export const badgeTones = {
  neutral: 'bg-pos-raised text-pos-secondary',
  accent: 'bg-pos-selected text-pos-accent',
  success: 'bg-pos-success-bg text-pos-success-text',
  warning: 'bg-pos-warning-bg text-pos-warning-text',
  danger: 'bg-pos-danger-bg text-pos-danger-text',
  info: 'bg-pos-info-bg text-pos-info-text',
  reserved: 'bg-pos-reserved-bg text-pos-reserved-text',
} as const;

export type BadgeTone = keyof typeof badgeTones;

export function badgeClasses(tone: BadgeTone = 'neutral', className = '') {
  return `inline-flex items-center gap-1 rounded-pos-inner px-2 py-0.5 text-xs font-medium whitespace-nowrap tabular-nums ${badgeTones[tone]} ${className}`.trim();
}

export function Badge({ tone = 'neutral', className, ...props }: React.HTMLAttributes<HTMLSpanElement> & { tone?: BadgeTone }) {
  return <span className={badgeClasses(tone, className)} {...props} />;
}
