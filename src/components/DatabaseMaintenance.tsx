import React, { useRef, useState } from 'react';
import { MaintenanceApi, BackupFile, RestorePreview } from '../services/maintenanceApi';
import { Dialog, DialogHeader, dialogBody, dialogFooter } from './ui/Dialog';
import { buttonClasses } from './ui/Button';
import { fieldClasses } from './ui/Field';
import { SettingsSection } from './ui/SettingsSection';
import { alertClasses } from './ui/Alert';

const button = buttonClasses({ variant: 'outline' });
const destructiveButton = buttonClasses({ variant: 'destructive' });
const input = fieldClasses({ className: 'mt-1 w-full' });
export function DatabaseMaintenance() {
  const [files, setFiles] = useState<BackupFile[]>([]);
  const [directory, setDirectory] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [preview, setPreview] = useState<RestorePreview | null>(null);
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);
  const run = async (action: () => Promise<void>) => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setError(''); setNotice('');
    try { await action(); }
    catch (error) { setError((error as Error).message || 'Maintenance could not finish. Keep your backup and retry.'); }
    finally { lock.current = false; setBusy(false); }
  };
  const listBackups = async () => {
    const result = await MaintenanceApi.list();
    setFiles(result.backups);
    setDirectory(result.directory);
  };
  const closePreview = () => { setPreview(null); setPassword(''); setConfirmation(''); setError(''); };
  const cancelPreview = () => {
    if (preview) void MaintenanceApi.discard(preview.token).catch(() => { /* expires automatically if the server is unavailable */ });
    closePreview();
  };
  return <SettingsSection title="Backup and restore" titleId="database-backup-title" description="Copies all sales, stock, menu, staff and settings from the server.">
    <p className="text-sm text-pos-muted">Backups hold private staff and business data, so keep a copy on another drive. Unsynced orders and linked images are not included. Files up to 64 MB can be restored.</p>
    <div className="flex flex-wrap gap-2">
      <button type="button" disabled={busy} className={button} onClick={() => void run(async () => {
        const backup = await MaintenanceApi.create();
        setDirectory(backup.directory);
        setNotice(`Backup saved on server: ${backup.filename}. Download it below.`);
        await listBackups();
      })}>Create database backup</button>
      <button type="button" disabled={busy} className={button} onClick={() => void run(listBackups)}>Show saved backups</button>
      <button type="button" disabled={busy} className={button} onClick={() => fileInput.current?.click()}>Choose backup to restore</button>
      <input ref={fileInput} type="file" accept=".db,.sqlite,.sqlite3" aria-label="Database backup file" hidden disabled={busy} onChange={event => {
        const file = event.target.files?.[0]; event.target.value = '';
        if (file) void run(async () => { const result = await MaintenanceApi.preview(file); setPassword(''); setConfirmation(''); setPreview(result); });
      }} />
    </div>
    {directory && <p className="break-all text-sm text-pos-secondary">Server backup folder <code className="font-mono text-pos-text">{directory}</code></p>}
    <div>
      <a href="/menu-data-template.json" download className={button}>Download menu data template</a>
      <p className="mt-1.5 text-xs text-pos-muted">Fill in categories and products for data mapping. Amounts use paisa (100 paisa = Rs. 1). The template is separate from database restore.</p>
    </div>
    {busy && !preview && <p role="status" className="text-sm">Checking and saving database files…</p>}
    {notice && <p role="status" className={alertClasses('success')}>{notice}</p>}
    {error && !preview && <p role="alert" className={alertClasses('danger')}>{error}</p>}
    {files.length > 0 && <div tabIndex={0} role="region" aria-label="Saved database backups" className="max-h-64 overflow-auto">
      <ul className="divide-y divide-pos-divider">
        {files.map(file => <li key={file.filename} className="flex flex-wrap items-center justify-between gap-2 py-3">
          <div className="min-w-0 text-xs"><p className="break-all font-mono">{file.filename}</p>
            <p className="text-pos-secondary">{file.safetyCopy ? 'Before restore' : 'Backup'} · {new Date(file.createdAt).toLocaleString()} · {(file.bytes / 1024).toFixed(0)} KB</p></div>
          <button type="button" disabled={busy} className={button} aria-label={`Download ${file.filename}`} onClick={() => void run(async () => MaintenanceApi.download(file.filename))}>Download</button>
        </li>)}
      </ul>
    </div>}
    {preview && <Dialog size="xl" label="Restore database backup" busy={busy} onClose={cancelPreview}>
      <DialogHeader title="Restore database backup" />
      <form className="flex min-h-0 flex-col" onSubmit={event => { event.preventDefault(); void run(async () => { await MaintenanceApi.restore(preview, password, confirmation); closePreview(); }); }}>
        <div className={`${dialogBody} space-y-4`}>
          <p className="text-sm">This replaces server data with the selected backup. Later sales will be kept in an automatic safety backup. Issued token numbers will not be reused.</p>
          <p className="text-sm">Stop checkout on all terminals first. Everyone will be signed out. Recovery copies on other devices will need administrator review.</p>
          <table className="pos-table"><caption className="sr-only">Current and backup record counts</caption>
            <thead><tr><th scope="col">Records</th><th scope="col">Current</th><th scope="col">Backup</th></tr></thead>
            <tbody>{['orders', 'payments', 'products', 'users'].map(key => <tr key={key}><th scope="row" className="px-4 py-2 font-normal capitalize">{key}</th><td>{preview.current.counts[key]}</td><td>{preview.backup.counts[key]}</td></tr>)}</tbody>
          </table>
          <p className="text-sm">After restore, sign in with a password from the backup. Administrator usernames: <strong>{preview.backup.administrators.map(admin => admin.username).join(', ')}</strong>.</p>
          <p className="break-all text-xs text-pos-secondary">File SHA-256: {preview.sha256}</p>
          <label className="block text-sm" htmlFor="restore-password">Your current administrator password
            <input id="restore-password" type="password" autoComplete="current-password" required disabled={busy} className={input} value={password} onChange={event => setPassword(event.target.value)} /></label>
          <label className="block text-sm" htmlFor="restore-confirmation">Type RESTORE to replace server data
            <input id="restore-confirmation" required disabled={busy} className={input} value={confirmation} onChange={event => setConfirmation(event.target.value)} /></label>
          {error && <p role="alert" className={alertClasses('danger')}>{error}</p>}
        </div>
        <div className={dialogFooter}>
          <button type="button" className={button} disabled={busy} onClick={cancelPreview}>Cancel restore</button>
          <button type="submit" disabled={busy || confirmation !== 'RESTORE' || !password} className={destructiveButton}>{busy ? 'Restoring…' : 'Restore database'}</button>
        </div>
      </form>
    </Dialog>}
  </SettingsSection>;
}
