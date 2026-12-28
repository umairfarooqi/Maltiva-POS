import React, { useId } from 'react';

/** One settings group: what it is on the left, its controls on the right. */
export function SettingsSection({ title, titleId, description, children }: { title: string; titleId?: string; description?: React.ReactNode; children: React.ReactNode }) {
  const generatedId = useId();
  const id = titleId ?? generatedId;
  return (
    <section aria-labelledby={id} className="grid gap-x-10 gap-y-4 p-5 lg:grid-cols-[15rem_minmax(0,1fr)]">
      <div>
        <h2 id={id} className="text-base font-semibold text-pos-text">{title}</h2>
        {description && <p className="mt-1 text-sm text-pos-muted">{description}</p>}
      </div>
      <div className="min-w-0 max-w-3xl space-y-5">{children}</div>
    </section>
  );
}

/** On/off setting. The whole row is the touch target. */
export function SwitchRow({ label, description, checked, onChange, role }: {
  label: string; description?: string; checked: boolean; onChange: (checked: boolean) => void; role?: 'switch';
}) {
  const id = useId();
  return (
    <label className="flex min-h-pos-touch max-w-md cursor-pointer items-center justify-between gap-6">
      <span>
        <span className="block text-sm font-medium text-pos-text">{label}</span>
        {description && <span id={id} className="block text-xs text-pos-muted">{description}</span>}
      </span>
      <input type="checkbox" role={role} aria-label={label} aria-describedby={description ? id : undefined}
        aria-checked={role ? checked : undefined} checked={checked} onChange={event => onChange(event.target.checked)} className="pos-switch" />
    </label>
  );
}
