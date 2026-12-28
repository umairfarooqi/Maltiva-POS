import { parseRupees } from '../shared/money';
import React, { useState, useRef, useEffect } from 'react';
import { Check, ExternalLink } from 'lucide-react';
import { PrinterSettings, User } from '../types/pos';
import { PosStorage } from '../services/storage';
import { ConfirmDialog } from './ui/Dialog';
import { Page, PageHeader } from './ui/Page';
import { SettingsSection, SwitchRow } from './ui/SettingsSection';
import { RECEIPT_LINE_MAX_LENGTH, receiptLines } from '../utils/receiptLines';
import { ThemePicker } from './ThemePicker';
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

  const hasChanges = JSON.stringify(formData) !== JSON.stringify(settings);
  const readOnly = currentUser.role !== 'admin';

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-pos-canvas">
      <Page>
        <PageHeader title="Settings" description={readOnly
          ? 'Store, tax and printer settings are read-only. Ask an administrator to change them.'
          : 'Store details, printing, tax and selling rules.'} />

        <div className="pos-panel">
          <SettingsSection title="Appearance" description="Saved on this device.">
            <ThemePicker />
          </SettingsSection>
        </div>

        <fieldset disabled={readOnly} className="pos-panel min-w-0 divide-y divide-pos-divider">
          <SettingsSection title="Store details" description="Printed on every receipt.">
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label htmlFor="settingsview-field-1" className="pos-label">Store name</label>
                <Input id="settingsview-field-1" type="text" value={formData.storeName} className="w-full"
                  onChange={e => setFormData({ ...formData, storeName: e.target.value })} />
              </div>
              <div>
                <label htmlFor="settingsview-field-tagline" className="pos-label">Tagline</label>
                <Input id="settingsview-field-tagline" type="text" value={formData.tagline ?? ''} className="w-full"
                  onChange={e => setFormData({ ...formData, tagline: e.target.value })} placeholder="e.g. Fresh food. Clear pickup." />
              </div>
              <div>
                <label htmlFor="settingsview-field-2" className="pos-label">Address</label>
                <Input id="settingsview-field-2" type="text" value={formData.address} className="w-full"
                  onChange={e => setFormData({ ...formData, address: e.target.value })} />
              </div>
              <div>
                <label htmlFor="settingsview-field-3" className="pos-label">WhatsApp number</label>
                <Input id="settingsview-field-3" type="text" value={formData.whatsApp} className="w-full tabular-nums"
                  onChange={e => setFormData({ ...formData, whatsApp: e.target.value })} />
              </div>
            </div>
          </SettingsSection>

          <SettingsSection title="Receipt text" description="Lines on the customer slip. Clear a line to leave it off.">
            <div className="grid gap-4 sm:grid-cols-2">
              {([
                ['receiptHeading', 'Line under the store name'],
                ['receiptThankYou', 'Thank-you message'],
                ['receiptContact', 'Last line'],
              ] as const).map(([key, label]) => (
                <div key={key}>
                  <label htmlFor={`settingsview-${key}`} className="pos-label">{label}</label>
                  <Input id={`settingsview-${key}`} type="text" maxLength={RECEIPT_LINE_MAX_LENGTH} className="w-full"
                    value={receiptLines(formData)[key]}
                    onChange={e => setFormData({ ...formData, [key]: e.target.value })} />
                </div>
              ))}
            </div>
            <p className="text-xs text-pos-muted">Once you edit the thank-you message or last line, it stops following the store name and WhatsApp number. Save, then use Print test slip to check.</p>
          </SettingsSection>

          <SettingsSection title="Sales tax" description="Applied to every new order.">
            <div className="max-w-40">
              <label htmlFor="settingsview-field-4" className="pos-label">Tax rate (%)</label>
              <Input id="settingsview-field-4" type="number" value={formData.taxBp / 100} step="0.01" min="0" className="w-full tabular-nums"
                onChange={e => {
                  try { setFormData({ ...formData, taxBp: parseRupees(e.target.value || '0') }); setTaxError(''); }
                  catch { setTaxError('Tax rate must have at most two decimal places.'); }
                }} />
            </div>
            {taxError && <p role="alert" className="text-sm text-pos-danger-text">{taxError}</p>}
            <SwitchRow label="Prices include tax" description="Menu prices already contain the tax."
              checked={formData.taxInclusive ?? false} onChange={taxInclusive => setFormData({ ...formData, taxInclusive })} />
          </SettingsSection>

          <SettingsSection title="Receipt printing" description="A preview opens after each order.">
            <div>
              <span className="pos-label">Paper width</span>
              <div className="flex flex-wrap items-center gap-2">
                <SegmentedControl
                  label="Receipt paper width"
                  size="default"
                  value={formData.paperWidth}
                  onChange={paperWidth => setFormData({ ...formData, paperWidth })}
                  options={[{ value: '80mm', label: '80 mm' }, { value: '58mm', label: '58 mm' }] as const}
                />
                <Button variant="outline" onClick={onOpenTestPrint}>Print test slip</Button>
              </div>
            </div>
            <SwitchRow label="Kitchen slip" description="Print a separate slip for the kitchen."
              checked={formData.kitchenPrinterEnabled ?? false} onChange={kitchenPrinterEnabled => setFormData({ ...formData, kitchenPrinterEnabled })} />
          </SettingsSection>

          <SettingsSection title="Customer display" description="A second screen that shows the order as it is taken.">
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" aria-label="Open customer display" onClick={handleOpenCustomerDisplay}>
                <ExternalLink className="size-4" aria-hidden="true" />
                <span>Open display</span>
              </Button>
              {onResetCustomerDisplay && <Button variant="ghost" onClick={onResetCustomerDisplay}>Reset confirmation</Button>}
            </div>
          </SettingsSection>

          <SettingsSection title="Selling rules" description="Refund approval and stock alerts.">
            <div>
              <span className="pos-label">Lowest role that can approve a refund</span>
              <SegmentedControl
                label="Order refund permission"
                size="default"
                disabled={readOnly}
                value={formData.voidOrderPermission ?? 'manager'}
                onChange={voidOrderPermission => setFormData({ ...formData, voidOrderPermission })}
                options={[{ value: 'cashier', label: 'Cashier' }, { value: 'manager', label: 'Manager' }, { value: 'admin', label: 'Admin' }] as const}
              />
            </div>
            <div>
              <label htmlFor="settingsview-field-5" className="pos-label">Low-stock alert at</label>
              <Input id="settingsview-field-5" type="number" min="0" step="1" aria-label="Default low-stock threshold"
                value={formData.globalLowStockThreshold ?? 5} className="w-40 tabular-nums"
                onChange={e => setFormData({ ...formData, globalLowStockThreshold: parseInt(e.target.value) || 0 })} />
              <p className="mt-1.5 text-xs text-pos-muted">Used for new dishes and deals. A dish with its own alert level keeps it.</p>
            </div>
          </SettingsSection>
        </fieldset>

        <div className="pos-panel divide-y divide-pos-divider">
          <SettingsSection title="This device" description="Sales copies kept on this device.">
            <div>
              <span className="pos-label">Cached sales</span>
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" onClick={handleExportBackup}>Export cached data</Button>
                <Button variant="ghost-destructive" onClick={() => setIsWipeSalesDialogOpen(true)}>Clear cached sales</Button>
              </div>
              <p className="mt-1.5 text-xs text-pos-muted">Sales saved on the server are not affected.</p>
            </div>
          </SettingsSection>
          {!readOnly && <DatabaseMaintenance />}
        </div>
      </Page>

      {!readOnly && <div className="flex shrink-0 flex-wrap items-center justify-end gap-3 border-t border-pos-divider bg-pos-chrome px-4 py-3 sm:px-6">
        {saveError && <p role="alert" className="flex-1 text-sm text-pos-danger-text">{saveError}</p>}
        {hasChanges && !saveError && !isSaving && <p role="status" className="text-sm text-pos-secondary">You have unsaved changes.</p>}
        <Button variant="primary" disabled={isSaving} onClick={handleSave}>
          {saved && <Check className="size-4" aria-hidden="true" />}
          <span>{isSaving ? 'Saving…' : saved ? 'Settings saved' : 'Save settings'}</span>
        </Button>
      </div>}

      {isWipeSalesDialogOpen && (
        <ConfirmDialog title="Clear cached sales?" confirmLabel="Clear cached sales"
          onClose={() => setIsWipeSalesDialogOpen(false)} onConfirm={handleClearDemoOrders}>
          Clear cached sales history on this device. Pending sales remain available for recovery; saved sales reload from the server.
        </ConfirmDialog>
      )}
    </div>
  );
};
