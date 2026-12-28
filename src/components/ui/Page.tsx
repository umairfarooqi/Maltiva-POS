import React from 'react';

/** Scrolling page body with the same gutters on every screen. */
export function Page({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  return <div className={`min-h-0 min-w-0 relative flex-1 overflow-y-auto bg-pos-canvas ${className}`.trim()}><div className="space-y-5 p-4 sm:px-6 sm:py-5">{children}</div></div>;
}

/** Page title, one plain sentence, and the page's actions. */
export function PageHeader({ title, titleId, description, children }: { title: string; titleId?: string; description?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <header className="flex min-h-pos-touch flex-wrap items-center justify-between gap-x-6 gap-y-3">
      <div className="min-w-0">
        <h1 id={titleId} className="text-xl font-semibold text-pos-text">{title}</h1>
        {description && <p className="mt-0.5 text-sm text-pos-muted">{description}</p>}
      </div>
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </header>
  );
}

/** Heading row at the top of a panel. */
export function PanelHeader({ title, titleId, description, children }: { title: React.ReactNode; titleId?: string; description?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b border-pos-divider px-4 py-3">
      <div className="min-w-0">
        <h2 id={titleId} className="text-base font-semibold text-pos-text">{title}</h2>
        {description && <p className="mt-0.5 text-xs text-pos-muted">{description}</p>}
      </div>
      {children}
    </div>
  );
}

export type Stat = { label: string; value: string; note?: React.ReactNode };

/** Key figures in one panel. The first is the answer the page exists for, so it is larger. */
export function StatStrip({ stats }: { stats: Stat[] }) {
  return (
    <dl className="pos-panel flex flex-wrap overflow-hidden">
      {stats.map((stat, index) => (
        <div key={stat.label} data-stat className={`-ml-px -mt-px border-l border-t border-pos-divider px-5 py-4 ${index ? 'min-w-36 flex-1' : 'min-w-60 flex-[1.8]'}`}>
          <dt className="text-xs text-pos-muted">{stat.label}</dt>
          <dd className={`mt-1 whitespace-nowrap font-semibold tabular-nums text-pos-text ${index ? 'text-lg leading-8' : 'text-2xl'}`}>{stat.value}</dd>
          {Boolean(stat.note) && <dd className="mt-1 text-xs text-pos-muted">{stat.note}</dd>}
        </div>
      ))}
    </dl>
  );
}

/** What to show, and what to do next, when there is nothing to list. */
export function EmptyState({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
      <p className="text-sm font-medium text-pos-secondary">{title}</p>
      {children && <p className="mt-1 max-w-sm text-sm text-pos-muted">{children}</p>}
    </div>
  );
}
