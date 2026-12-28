import React, { useEffect, useState } from 'react';
import { UserPlus, KeyRound, Check } from 'lucide-react';
import { StaffEvent, User, UserRole } from '../types/pos';
import { Dialog, DialogHeader, dialogBody, dialogFooter } from './ui/Dialog';
import { Button } from './ui/Button';
import { Input, Select } from './ui/Field';
import { alertClasses } from './ui/Alert';
import { Avatar } from './ui/Avatar';
import { Badge } from './ui/Badge';
import { Page, PageHeader, PanelHeader } from './ui/Page';

interface StaffManagementViewProps {
  users: User[];
  currentUser: User;
  onAddUser: (user: Partial<User> & { password: string; pin: string }) => Promise<void>;
  onToggleUserActive: (userId: string, active: boolean) => Promise<void>;
  onResetUserPin?: (userId: string, pin: string, password?: string, currentPassword?: string) => Promise<void>;
  /** Loads the account change history. The panel is hidden when not provided. */
  loadStaffEvents?: () => Promise<StaffEvent[]>;
}

const ACTION_TEXT: Record<StaffEvent['action'], string> = {
  created: 'created',
  renamed: 'renamed',
  role_changed: 'changed the role of',
  suspended: 'suspended',
  reactivated: 'reactivated',
  password_changed: 'changed the password of',
  pin_changed: 'changed the PIN of',
  reset_by_cli: 'reset',
};

function eventDetail(event: StaffEvent) {
  if (!event.detail) return '';
  return event.action === 'created' ? `as ${event.detail}` : event.detail;
}

function eventTime(iso: string) {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

const ROLE_SUMMARY = [
  ['Cashier', 'Takes orders, prints and corrects receipts, and views or downloads daily sales. Cannot see cost or profit.'],
  ['Manager', 'Everything a cashier can do, plus dishes, stock and refund approval. Can view settings but not change store details.'],
  ['Admin', 'Everything, including profit and loss, staff accounts, settings and database backup.'],
] as const;

export const StaffManagementView: React.FC<StaffManagementViewProps> = ({
  users,
  currentUser,
  onAddUser,
  onToggleUserActive,
  onResetUserPin,
  loadStaffEvents,
}) => {
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [name, setName] = useState('');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<UserRole>('cashier');
  const [pin, setPin] = useState('');
  const [password, setPassword] = useState('');
  const [usernameError, setUsernameError] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [listError, setListError] = useState('');
  const [listSuccess, setListSuccess] = useState('');

  // Reset PIN / Password Modal State
  const [resetTarget, setResetTarget] = useState<User | null>(null);
  const [resetPin, setResetPin] = useState('');
  const [resetPassword, setResetPassword] = useState('');
  const [resetCurrentPassword, setResetCurrentPassword] = useState('');
  const [resetError, setResetError] = useState('');
  const [isResetting, setIsResetting] = useState(false);
  const resettingSelf = resetTarget?.id === currentUser.id;

  // Account history reloads whenever the staff list changes (every change updates it).
  const [events, setEvents] = useState<StaffEvent[] | null>(null);
  const [eventsError, setEventsError] = useState('');
  useEffect(() => {
    if (!loadStaffEvents) return;
    let cancelled = false;
    loadStaffEvents()
      .then(next => { if (!cancelled) { setEvents(next); setEventsError(''); } })
      .catch(error => { if (!cancelled) setEventsError((error as Error).message || 'Could not load account history.'); });
    return () => { cancelled = true; };
  }, [loadStaffEvents, users]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || isSaving) return;

    const cleanUsername = (username.trim() || name.toLowerCase().replace(/\s+/g, '')).toLowerCase();
    if (users.some(u => u.username?.toLowerCase() === cleanUsername)) {
      setUsernameError(`Username "${cleanUsername}" is already taken. Please choose another.`);
      return;
    }
    if (password.length < 8) { setUsernameError('Password must be at least 8 characters.'); return; }
    if (!/^\d{4}$/.test(pin)) { setUsernameError('PIN must be exactly 4 digits.'); return; }

    setIsSaving(true);
    try {
      await onAddUser({
        name: name.trim(),
        username: cleanUsername,
        email: email.trim() || `${cleanUsername}@maltivacrust.com`,
        role,
        pin,
        password,
        active: true,
      });
    } catch (error) {
      setUsernameError((error as Error).message);
      setIsSaving(false);
      return;
    }
    setIsSaving(false);

    setName('');
    setUsername('');
    setEmail('');
    setRole('cashier');
    setPin('');
    setPassword('');
    setUsernameError('');
    setIsModalOpen(false);
  };

  const handleToggle = async (u: User) => {
    setListError('');
    setListSuccess('');
    try { await onToggleUserActive(u.id, !u.active); }
    catch (error) { setListError((error as Error).message); }
  };

  const handleOpenReset = (u: User) => {
    setResetTarget(u);
    setResetPin('');
    setResetPassword('');
    setResetCurrentPassword('');
    setResetError('');
    setListError('');
    setListSuccess('');
  };

  const handleResetSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetTarget || !onResetUserPin || isResetting) return;
    if (!/^\d{4}$/.test(resetPin)) {
      setResetError('New PIN must be exactly 4 digits.');
      return;
    }
    if (resetPassword && resetPassword.length < 8) {
      setResetError('New password must be at least 8 characters (or leave blank to keep current password).');
      return;
    }
    if (resettingSelf && !resetCurrentPassword) {
      setResetError('Enter your current password to change your own PIN or password.');
      return;
    }
    setIsResetting(true);
    setResetError('');
    try {
      await onResetUserPin(resetTarget.id, resetPin, resetPassword || undefined, resettingSelf ? resetCurrentPassword : undefined);
      setListSuccess(`Credentials updated and account unlocked for ${resetTarget.name}.`);
      setResetTarget(null);
    } catch (error) {
      setResetError((error as Error).message);
    } finally {
      setIsResetting(false);
    }
  };

  return (
    <Page>
      <PageHeader title="Staff" description="Accounts, roles and sign-in details.">
        <Button variant="primary" onClick={() => setIsModalOpen(true)}>
          <UserPlus className="size-4" aria-hidden="true" />
          <span>Add staff member</span>
        </Button>
      </PageHeader>

      {listError && (
        <div role="alert" className={alertClasses('danger')}>{listError}</div>
      )}
      {listSuccess && (
        <div role="status" className={alertClasses('success', 'flex items-center gap-2')}>
          <Check className="w-4 h-4 shrink-0" />
          <span>{listSuccess}</span>
        </div>
      )}

      <div className="pos-panel relative overflow-x-auto">
        <table className="pos-table">
          <thead>
            <tr>
              <th>Name</th>
              <th>Role</th>
              <th>Branch</th>
              <th>Status</th>
              <th><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {users.map(u => (
              <tr key={u.id}>
                <td>
                  <div className="flex items-center gap-3">
                    <Avatar name={u.name} src={u.avatar} size="md" />
                    <div className="min-w-0">
                      <p className="font-medium text-pos-text">{u.name}</p>
                      <p className="text-xs text-pos-muted">
                        @{u.username || u.name.toLowerCase().replace(/\s+/g, '')}{u.email ? ` · ${u.email}` : ''}
                      </p>
                    </div>
                  </div>
                </td>
                <td className="capitalize text-pos-secondary">{u.role}</td>
                <td className="text-pos-secondary">{u.branch || 'Branch #01'}</td>
                <td><Badge tone={u.active ? 'success' : 'neutral'}>{u.active ? 'Active' : 'Suspended'}</Badge></td>
                <td className="py-1.5!">
                  <div className="flex items-center justify-end gap-1">
                    {onResetUserPin && (
                      <Button variant="ghost" size="compact" onClick={() => handleOpenReset(u)}>
                        <KeyRound className="size-4" aria-hidden="true" />
                        <span>Reset PIN</span>
                      </Button>
                    )}
                    <Button variant={u.active ? 'ghost-destructive' : 'ghost'} size="compact"
                      onClick={() => void handleToggle(u)}
                      disabled={u.id === currentUser.id}
                      title={u.id === currentUser.id ? 'You cannot suspend your own account' : undefined}
                    >
                      {u.active ? 'Suspend' : 'Activate'}
                    </Button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <section aria-labelledby="staff-roles-heading" className="pos-panel overflow-hidden">
        <PanelHeader title="What each role can do" titleId="staff-roles-heading" />
        <dl className="grid md:grid-cols-3 md:divide-x md:divide-pos-divider">
          {ROLE_SUMMARY.map(([role, summary]) => (
            <div key={role} className="px-4 py-3">
              <dt className="text-sm font-medium text-pos-text">{role}</dt>
              <dd className="mt-1 text-sm leading-relaxed text-pos-muted">{summary}</dd>
            </div>
          ))}
        </dl>
      </section>

      {/* Account change history */}
      {loadStaffEvents && (
        <section aria-labelledby="staff-history-heading" className="pos-panel overflow-hidden">
          <PanelHeader title="Account history" titleId="staff-history-heading" description="Who created, changed or suspended each account. Kept through database restores." />
          {eventsError ? (
            <div role="alert" className={alertClasses('danger', 'm-4')}>{eventsError}</div>
          ) : events === null ? (
            <p className="px-4 py-3 text-sm text-pos-muted">Loading account history…</p>
          ) : events.length === 0 ? (
            <p className="px-4 py-3 text-sm text-pos-muted">No account changes recorded yet.</p>
          ) : (
            <ol className="divide-y divide-pos-divider max-h-80 overflow-y-auto">
              {events.map(event => (
                <li key={event.id} className="flex items-start justify-between gap-4 px-4 py-2.5 text-sm">
                  <p className="text-pos-secondary min-w-0">
                    <span className="font-medium text-pos-text">{event.actorId ? `@${event.actorUsername}` : event.actorUsername}</span>
                    {' '}{ACTION_TEXT[event.action] ?? event.action}{' '}
                    <span className="font-medium text-pos-text">@{event.targetUsername}</span>
                    {eventDetail(event) && <span className="text-pos-muted"> · {eventDetail(event)}</span>}
                  </p>
                  <time dateTime={event.createdAt} className="shrink-0 text-pos-muted tabular-nums">{eventTime(event.createdAt)}</time>
                </li>
              ))}
            </ol>
          )}
        </section>
      )}

      {/* MODAL: Add New Staff */}
      {isModalOpen && (
        <Dialog size="md" label="Add staff member" busy={isSaving} onClose={() => setIsModalOpen(false)}>
            <DialogHeader title="Add Staff Member" onClose={() => setIsModalOpen(false)} closeLabel="Close staff editor" closeDisabled={isSaving} />

            {usernameError && (
              <div role="alert" className={alertClasses('danger', 'mx-5 mt-4 shrink-0')}>
                {usernameError}
              </div>
            )}

            <form onSubmit={handleSubmit} className="min-h-0 flex flex-col overflow-hidden">
              <fieldset disabled={isSaving} className="contents">
              <div className={`${dialogBody} space-y-4`}>
              <div>
                <label htmlFor="staffmanagementview-field-1" className="pos-label">
                  Full Name *
                </label>
                <Input id="staffmanagementview-field-1"
                  type="text"
                  required
                  value={name}
                  onChange={e => {
                    setName(e.target.value);
                    if (!username) {
                      setUsername(e.target.value.toLowerCase().replace(/\s+/g, ''));
                    }
                  }}
                  placeholder="e.g. Jordan Smith"
                  className="w-full"
                />
              </div>

              <div>
                <label htmlFor="staffmanagementview-field-2" className="pos-label">
                  Unique Username * (Used for Sign In)
                </label>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-pos-muted">@</span>
                  <Input id="staffmanagementview-field-2"
                    type="text"
                    required
                    value={username}
                    onChange={e => {
                      setUsername(e.target.value);
                      setUsernameError('');
                    }}
                    placeholder="e.g. jordansmith or cashier2"
                    className="w-full pl-7 pr-3 tabular-nums"
                  />
                </div>
                <p className="mt-1.5 text-xs text-pos-muted">
                  Staff will use this unique username to sign in to their terminal role.
                </p>
              </div>

              <div>
                <label htmlFor="staffmanagementview-field-3" className="pos-label">
                  Email Address
                </label>
                <Input id="staffmanagementview-field-3"
                  type="email"
                  value={email}
                  onChange={e => setEmail(e.target.value)}
                  placeholder="jordan@maltivacrust.com"
                  className="w-full"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="col-span-2">
                  <label htmlFor="staffmanagementview-field-4" className="pos-label">
                    System Role *
                  </label>
                  <Select id="staffmanagementview-field-4"
                    value={role}
                    onChange={e => setRole(e.target.value as UserRole)}
                    className="w-full"
                  >
                    <option value="cashier">Cashier</option>
                    <option value="manager">Manager</option>
                    <option value="admin">Admin</option>
                  </Select>
                </div>

                <div>
                  <label htmlFor="staffmanagementview-field-5" className="pos-label">
                    Password * (8 or more)
                  </label>
                  <Input id="staffmanagementview-field-5"
                    type="password"
                    required
                    minLength={8}
                    autoComplete="new-password"
                    value={password}
                    onChange={e => setPassword(e.target.value)}
                    className="w-full"
                  />
                </div>

                <div>
                  <label htmlFor="staffmanagementview-field-6" className="pos-label">
                    4-digit PIN *
                  </label>
                  <Input id="staffmanagementview-field-6"
                    type="password"
                    inputMode="numeric"
                    required
                    maxLength={4}
                    autoComplete="off"
                    value={pin}
                    onChange={e => setPin(e.target.value.replace(/\D/g, ''))}
                    placeholder="4-digit PIN"
                    className="w-full tabular-nums"
                  />
                </div>
              </div>

              </div>
              <div className={dialogFooter}>
                <Button variant="outline"
                  type="button"
                  disabled={isSaving} onClick={() => setIsModalOpen(false)}
                >
                  Cancel
                </Button>
                <Button variant="primary"
                  type="submit"
                  disabled={isSaving}
                >
                  {isSaving ? 'Creating…' : 'Create Staff Account'}
                </Button>
              </div>
              </fieldset>
            </form>
        </Dialog>
      )}

      {/* MODAL: Reset Staff PIN / Password */}
      {resetTarget && (
        <Dialog size="sm" label="Reset staff PIN" busy={isResetting} onClose={() => setResetTarget(null)}>
            <DialogHeader title="Reset PIN & Unlock" description={`${resetTarget.name} (@${resetTarget.username})`}
              onClose={() => setResetTarget(null)} closeLabel="Close PIN reset" closeDisabled={isResetting} />

            {resetError && (
              <div role="alert" className={alertClasses('danger', 'mx-5 mt-4 shrink-0')}>
                {resetError}
              </div>
            )}

            <form onSubmit={handleResetSubmit} className="min-h-0 flex flex-col overflow-hidden">
              <fieldset disabled={isResetting} className="contents">
              <div className={`${dialogBody} space-y-4`}>
              <div>
                <label htmlFor="staffmanagementview-field-7" className="pos-label">
                  New 4-Digit PIN *
                </label>
                <Input id="staffmanagementview-field-7"
                  type="password"
                  inputMode="numeric"
                  required
                  maxLength={4}
                  autoComplete="off"
                  value={resetPin}
                  onChange={e => setResetPin(e.target.value.replace(/\D/g, ''))}
                  placeholder="4-digit PIN"
                  className="w-full tabular-nums"
                />
              </div>

              <div>
                <label htmlFor="staffmanagementview-field-8" className="pos-label">
                  New Password (optional, min 8 characters)
                </label>
                <Input id="staffmanagementview-field-8"
                  type="password"
                  autoComplete="new-password"
                  value={resetPassword}
                  onChange={e => setResetPassword(e.target.value)}
                  placeholder="Leave blank to keep existing password"
                  className="w-full"
                />
              </div>

              {resettingSelf && (
                <div>
                  <label htmlFor="staffmanagementview-field-9" className="pos-label">
                    Your Current Password *
                  </label>
                  <Input id="staffmanagementview-field-9"
                    type="password"
                    required
                    autoComplete="current-password"
                    value={resetCurrentPassword}
                    onChange={e => setResetCurrentPassword(e.target.value)}
                    className="w-full"
                  />
                  <p className="mt-1.5 text-xs text-pos-muted">
                    Changing your own sign-in details signs you out on every till.
                  </p>
                </div>
              )}

              </div>
              <div className={dialogFooter}>
                <Button variant="outline"
                  type="button"
                  disabled={isResetting} onClick={() => setResetTarget(null)}
                >
                  Cancel
                </Button>
                <Button variant="primary"
                  type="submit"
                  disabled={isResetting}
                >
                  {isResetting ? 'Updating…' : 'Save New PIN'}
                </Button>
              </div>
              </fieldset>
            </form>
        </Dialog>
      )}
    </Page>
  );
};
