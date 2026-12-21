import { parseRupees } from '../shared/money';
import React, { useState, useRef, useEffect } from 'react';
import {
  Printer,
  Save,
  Check,
  Monitor,
  ShieldCheck,
  HardDrive,
  ExternalLink,
  Store,
  Phone,
  MapPin,
  BellRing,
  UserCog,
  ChefHat,
  Trash2,
  AlertTriangle,
  FileDown,
  Settings2,
} from 'lucide-react';
import { PrinterSettings, User } from '../types/pos';
import { PosStorage } from '../services/storage';
import { Dialog } from './ui/Dialog';
import { useTheme } from '../services/theme';
import { DatabaseMaintenance } from './DatabaseMaintenance';
import { Button } from './ui/Button';
import { Input } from './ui/Field';
import { SegmentedControl } from './ui/SegmentedControl';

interface SettingsViewProps {
  settings: PrinterSettings;
  onSaveSettings: (settings: PrinterSettings) => void | Promise<void>;
  currentUser: User;
  onOpenTestPrint: () => void;
  onResetCustomerDisplay?: () => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  settings,
  onSaveSettings,
  currentUser,
  onOpenTestPrint,
  onResetCustomerDisplay,
}) => {
  const { theme, setTheme } = useTheme();
  const [formData, setFormData] = useState<PrinterSettings>({ ...settings });
  useEffect(() => { setFormData({ ...settings }); }, [settings]);
  const saving = useRef(false);
  const [isSaving, setIsSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [taxError, setTaxError] = useState('');
  const [isWipeSalesDialogOpen, setIsWipeSalesDialogOpen] = useState(false);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (currentUser.role !== 'admin') return;
    if (taxError) { setSaveError(taxError); return; }
    if (saving.current) return;
    saving.current = true; setIsSaving(true);
    try { await onSaveSettings(formData); setSaveError(''); }
    catch (error) { setSaveError((error as Error).message); return; }
    finally { saving.current = false; setIsSaving(false); }
    setSaved(true);
    setTimeout(() => setSaved(false), 2500);
  };

  const handleOpenCustomerDisplay = () => {
    window.open('/customer-display', 'MaltivaCustomerDisplay', 'width=1024,height=768');
  };

  const handleExportBackup = () => {
    const data = {
      categories: PosStorage.getCategories(),
      products: PosStorage.getProducts(),
      orders: PosStorage.getOrders(),
      settings: PosStorage.getPrinterSettings(),
      exportTimestamp: new Date().toISOString(),
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `maltiva_backup_${Date.now()}.json`;
    a.click();
  };

  const handleClearDemoOrders = () => {
    PosStorage.setOrders([]);
    // Pending recovery copies (IndexedDB and legacy queue) must survive history clearing.
    window.location.reload();
  };

  return (
    <div className="min-w-0 min-h-0 flex-1 flex flex-col overflow-hidden bg-pos-canvas">
      <div className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 sm:p-6 space-y-5">
      {/* Top Header */}
      <header className="pos-panel flex flex-col md:flex-row md:items-center justify-between gap-4 p-4 sm:p-5">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <span className="text-xs font-bold uppercase px-2 py-0.5 rounded bg-pos-selected text-pos-accent">
              System Administration
            </span>
          </div>
          <h1 className="text-2xl font-bold text-pos-text tracking-tight">Management Console</h1>
          <p className="text-xs text-pos-muted">Configure your store, hardware, and professional business rules.</p>
        </div>

      </header>

      <section aria-labelledby="appearance-title" className="pos-panel p-5">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h2 id="appearance-title" className="text-sm font-bold text-pos-text">Appearance</h2>
            <p className="mt-1 text-xs text-pos-muted">Choose your theme. Changes apply immediately and are saved on this device.</p>
          </div>
          <button type="button" role="switch" aria-label="Dark mode" aria-checked={theme === 'dark'}
            onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
            className="flex shrink-0 items-center gap-3 rounded-md border border-pos-control px-3 py-2 text-sm font-semibold text-pos-text">
            <span>{theme === 'dark' ? 'Dark' : 'Light'}</span>
            <span aria-hidden="true" className={`flex h-6 w-10 items-center rounded-full p-1 ${theme === 'dark' ? 'bg-pos-action justify-end' : 'bg-pos-control justify-start'}`}>
              <span className="h-4 w-4 rounded-full bg-pos-surface theme-switch-thumb" />
            </span>
          </button>
        </div>
      </section>

      {currentUser.role !== 'admin' && <p role="status" className="text-sm text-pos-muted">Store, tax and printer settings are read-only. Ask an administrator to change them.</p>}
      <fieldset disabled={currentUser.role !== 'admin'} className="grid grid-cols-1 xl:grid-cols-2 gap-5">
        
        {/* SECTION 1: STORE IDENTITY */}
        <section className="pos-panel p-5 space-y-5">
          <div className="flex items-center gap-3 pb-4 border-b border-pos-divider">
            <div className="p-2 bg-pos-success-bg rounded-lg">
              <Store className="w-5 h-5 text-pos-accent" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-pos-text">Store Identity</h2>
              <p className="text-xs text-pos-muted">Brand details printed on receipts</p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="md:col-span-2">
              <label htmlFor="settingsview-field-1" className="text-xs font-bold text-pos-secondary block mb-1.5">Store Name</label>
              <Input id="settingsview-field-1"
                type="text"
                value={formData.storeName}
                onChange={e => setFormData({ ...formData, storeName: e.target.value })}
                className="w-full"
              />
            </div>
            <div className="md:col-span-2">
              <label htmlFor="settingsview-field-tagline" className="text-xs font-bold text-pos-secondary block mb-1.5">Tagline / Slogan</label>
              <Input id="settingsview-field-tagline"
                type="text"
                value={formData.tagline ?? ''}
                onChange={e => setFormData({ ...formData, tagline: e.target.value })}
                placeholder="e.g. Fresh food. Clear pickup."
                className="w-full"
              />
            </div>
            <div className="md:col-span-2">
              <label htmlFor="settingsview-field-2" className="text-xs font-bold text-pos-secondary block mb-1.5">Location / Address</label>
              <div className="relative">
                <MapPin className="w-4 h-4 text-pos-muted absolute left-3 top-1/2 -translate-y-1/2" />
                <Input id="settingsview-field-2"
                  type="text"
                  value={formData.address}
                  onChange={e => setFormData({ ...formData, address: e.target.value })}
                  className="w-full pl-9 pr-4"
                />
              </div>
            </div>
            <div>
              <label htmlFor="settingsview-field-3" className="text-xs font-bold text-pos-secondary block mb-1.5">WhatsApp Contact</label>
              <div className="relative">
                <Phone className="w-4 h-4 text-pos-muted absolute left-3 top-1/2 -translate-y-1/2" />
                <Input id="settingsview-field-3"
                  type="text"
                  value={formData.whatsApp}
                  onChange={e => setFormData({ ...formData, whatsApp: e.target.value })}
                  className="w-full pl-9 pr-4"
                />
              </div>
            </div>
            <div>
              <label htmlFor="settingsview-field-4" className="text-xs font-bold text-pos-secondary block mb-1.5">Sales Tax %</label>
              <Input id="settingsview-field-4"
                type="number"
                value={formData.taxBp / 100}
                step="0.01" min="0"
                onChange={e => {
                  try { setFormData({ ...formData, taxBp: parseRupees(e.target.value || '0') }); setTaxError(''); }
                  catch { setTaxError('Tax rate must have at most two decimal places.'); }
                }}
                className="w-full tabular-nums"
              />
              {taxError && <p role="alert" className="text-xs text-pos-danger-text">{taxError}</p>}
            </div>
            <label className="text-xs text-pos-secondary flex items-center gap-2">
              <input type="checkbox" checked={formData.taxInclusive ?? false} onChange={e => setFormData({ ...formData, taxInclusive: e.target.checked })} />
              Prices include tax
            </label>
          </div>
        </section>

        {/* SECTION 2: HARDWARE CONFIGURATION */}
        <section className="pos-panel p-5 space-y-5">
          <div className="flex items-center justify-between pb-4 border-b border-pos-divider">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-pos-selected rounded-md">
                <Printer className="w-5 h-5 text-pos-accent" />
              </div>
              <div>
                <h2 className="text-sm font-bold text-pos-text">Hardware & Terminal</h2>
                <p className="text-xs text-pos-muted">Printer and dual-screen optimization</p>
              </div>
            </div>
            <Button variant="secondary" size="compact"
              onClick={onOpenTestPrint}
            >
              Print Test Slip
            </Button>
          </div>

          <div className="space-y-4">
            <SegmentedControl
              label="Receipt paper width"
              size="default"
              fill
              value={formData.paperWidth}
              onChange={paperWidth => setFormData({ ...formData, paperWidth })}
              options={[{ value: '80mm', label: '80mm Standard' }, { value: '58mm', label: '58mm Compact' }] as const}
            />

            <div className="p-4 bg-pos-inset rounded-md border border-pos-border space-y-3">
              <label className="flex items-center justify-between cursor-pointer group">
                <div className="flex items-center gap-3">
                  <ChefHat className="w-4 h-4 text-pos-muted group-hover:text-pos-info-text transition-colors" />
                  <div>
                    <p className="text-xs font-bold text-pos-secondary">Kitchen Printer</p>
                    <p className="text-xs text-pos-muted">Send separate slips to the kitchen</p>
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={formData.kitchenPrinterEnabled}
                  onChange={e => setFormData({ ...formData, kitchenPrinterEnabled: e.target.checked })}
                  className="w-4 h-4 accent-pos-action"
                />
              </label>

              <p className="text-xs text-pos-muted">Orders open a receipt preview. Print or tap Done to return to the order screen.</p>
            </div>

            <div className="flex items-center justify-between p-4 bg-pos-selected border border-pos-success-border rounded-md">
              <div className="flex items-center gap-3">
                <Monitor className="w-4 h-4 text-pos-accent" />
                <span className="text-xs font-bold text-pos-text">Customer Facing Display</span>
              </div>
              {onResetCustomerDisplay && <Button variant="link" size="inline" type="button" onClick={onResetCustomerDisplay}>Reset confirmation</Button>}
              <Button variant="outline" size="icon"
                aria-label="Open customer display"
                onClick={handleOpenCustomerDisplay}
              >
                <ExternalLink className="w-4 h-4" />
              </Button>
            </div>
          </div>
        </section>

        {/* SECTION 3: BUSINESS RULES (The KFC Level) */}
        <section className="pos-panel p-5 space-y-5">
          <div className="flex items-center gap-3 pb-4 border-b border-pos-divider">
              <div className="p-2 bg-pos-selected rounded-md">
                <ShieldCheck className="w-5 h-5 text-pos-accent" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-pos-text">Business Operations</h2>
              <p className="text-xs text-pos-muted">Permissions, shifts, and inventory rules</p>
            </div>
          </div>

          <div className="space-y-4">
            <div className="p-4 bg-pos-inset rounded-md border border-pos-border space-y-4">
              <div>
                <label className="text-xs font-bold text-pos-secondary block mb-2">Order Refund Permission</label>
                <div className="grid grid-cols-3 gap-2">
                  {(['admin', 'manager', 'cashier'] as const).map(role => (
                    <button
                      type="button"
                      disabled={currentUser.role !== 'admin'}
                      key={role}
                      onClick={() => setFormData({ ...formData, voidOrderPermission: role })}
                      className={`py-2 px-1 rounded-lg border text-xs font-bold capitalize transition-all cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed ${
                        (formData.voidOrderPermission ?? 'manager') === role
                          ? 'border-pos-accent bg-pos-selected text-pos-accent'
                          : 'border-pos-control text-pos-secondary hover:bg-pos-inset'
                      }`}
                    >
                      {role}
                    </button>
                  ))}
                </div>
              </div>

              <div className="pt-4 border-t border-pos-border">
                <label className="flex items-center justify-between cursor-pointer group">
                  <div className="flex items-center gap-3">
                    <Settings2 className="w-4 h-4 text-pos-muted group-hover:text-pos-accent transition-colors" />
                    <div>
                      <p className="text-xs font-bold text-pos-secondary">Shift Tracking (unavailable)</p>
                      <p className="text-xs text-pos-muted">Shift sessions are not implemented yet.</p>
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    disabled
                    checked={false}
                    onChange={e => setFormData({ ...formData, enableShiftTracking: e.target.checked })}
                    className="w-4 h-4 accent-pos-accent"
                  />
                </label>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div>
                <label htmlFor="settingsview-field-5" className="text-xs font-bold text-pos-secondary block mb-1.5">Default low-stock threshold</label>
                <div className="relative">
                  <BellRing className="w-4 h-4 text-pos-muted absolute left-3 top-1/2 -translate-y-1/2" />
                  <Input id="settingsview-field-5"
                    type="number"
                    min="0"
                    step="1"
                    aria-label="Default low-stock threshold"
                    value={formData.globalLowStockThreshold ?? 5}
                    onChange={e => setFormData({ ...formData, globalLowStockThreshold: parseInt(e.target.value) || 0 })}
                    className="w-full pl-9 pr-4 tabular-nums"
                  />
                </div>
              </div>
              <div className="flex items-end">
                <p className="text-xs text-pos-muted italic">Used for new dishes and deals. Existing per-product thresholds take precedence.</p>
              </div>
            </div>
          </div>
        </section>

        {/* Staff accounts are managed from the Staff tab (admin only). */}
      </fieldset>

      {currentUser.role === 'admin' && <DatabaseMaintenance />}
      {/* DATABASE MAINTENANCE (Bottom Bar) */}
      <footer className="pos-panel p-5 flex flex-col md:flex-row items-center justify-between gap-5">
        <div className="flex items-center gap-3">
          <div className="p-2 bg-pos-raised rounded-lg">
            <HardDrive className="w-5 h-5 text-pos-secondary" />
          </div>
          <div>
            <h3 className="text-sm font-bold text-pos-text">System Maintenance</h3>
            <p className="text-xs text-pos-muted">Export or clear the browser cache. Server sales remain intact.</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-3">
          <Button variant="outline" size="compact"
            onClick={handleExportBackup}
          >
            <FileDown className="w-4 h-4 text-pos-accent" />
            <span>Export cached data</span>
          </Button>
          <Button variant="soft-destructive" size="compact"
            onClick={() => setIsWipeSalesDialogOpen(true)}
          >
            <Trash2 className="w-4 h-4" />
            <span>Clear cached sales</span>
          </Button>
        </div>
      </footer>

      </div>
      <div className="shrink-0 flex flex-wrap items-center justify-end gap-3 border-t border-pos-border bg-pos-chrome p-3">
        {saveError && <p role="alert" className="flex-1 text-sm text-pos-danger-text">{saveError}</p>}
        <Button variant="primary"
          disabled={isSaving || currentUser.role !== 'admin'}
          onClick={handleSave}
        >
          {saved ? <Check className="w-4 h-4" /> : <Save className="w-4 h-4" />}
          <span>{isSaving ? 'Saving...' : saved ? 'Settings Applied!' : 'Apply All Changes'}</span>
        </Button>
      </div>
      {isWipeSalesDialogOpen && (
        <Dialog size="sm" role="alertdialog" label="Clear cached sales?" onClose={() => setIsWipeSalesDialogOpen(false)} className="p-6 text-center">
            <div className="w-12 h-12 rounded-md bg-pos-danger-bg text-pos-danger-text flex items-center justify-center mx-auto mb-4">
              <AlertTriangle className="w-6 h-6" />
            </div>
            <h2 id="wipe-sales-title" className="text-lg font-bold text-pos-text mb-2">
              Clear cached sales?
            </h2>
            <p id="wipe-sales-description" className="text-xs text-pos-muted mb-6">
              Clear cached sales history on this device. Pending sales remain available for recovery; saved sales reload from the server.
            </p>
            <div className="flex items-center justify-center gap-3">
              <Button variant="ghost"
                type="button"
                onClick={() => setIsWipeSalesDialogOpen(false)}
              >
                Cancel
              </Button>
              <Button variant="destructive"
                type="button"
                onClick={handleClearDemoOrders}
              >
                Clear cached sales
              </Button>
            </div>
        </Dialog>
      )}
    </div>
  );
};
