import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { SettingsView } from '../src/components/SettingsView';
import { ThermalReceiptModal } from '../src/components/ThermalReceiptModal';
import { INITIAL_PRINTER_SETTINGS, INITIAL_USERS } from '../src/data/initialData';
import { receiptText } from '../src/utils/receiptText';
import type { PrinterSettings } from '../src/types/pos';
import { saleFixture } from './helpers/sale-fixtures';

const order = { ...saleFixture('lines'), persistenceState: 'saved' as const };
const base = { ...INITIAL_PRINTER_SETTINGS, storeName: 'Test Shop', tagline: 'Hot food', whatsApp: '0300' } as PrinterSettings;
const slip = (settings: PrinterSettings) => {
  cleanup();
  render(<ThermalReceiptModal order={order} settings={settings} initialTab="customer" onClose={vi.fn()} />);
  return [screen.getByRole('region', { name: 'Receipt contents' }).textContent!, receiptText(order, settings, '80mm', 'customer')];
};

describe('editable receipt lines', () => {
  it('keeps the original wording until a line is edited', () => {
    for (const text of slip(base)) {
      expect(text).toMatch(/counter takeaway/i);
      expect(text).toContain('Thank you for ordering at Test Shop!');
      expect(text).toContain('Order / WhatsApp: 0300');
      expect(text).toContain('Hot food');
    }
  });

  it('prints and copies edited lines, and leaves out cleared ones', () => {
    for (const text of slip({ ...base, tagline: '', receiptHeading: 'Drive Through', receiptThankYou: 'See you soon', receiptContact: '' })) {
      expect(text).toMatch(/drive through/i);
      expect(text).toContain('See you soon');
      expect(text).not.toMatch(/counter takeaway|Thank you for ordering|Order \/ WhatsApp|Fresh food/i);
    }
  });

  it('saves only the lines that were edited', async () => {
    const save = vi.fn();
    render(<SettingsView settings={base} currentUser={INITIAL_USERS[0]} onSaveSettings={save} onOpenTestPrint={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Store name'), { target: { value: 'New Shop' } });
    expect(screen.getByLabelText('Thank-you message')).toHaveValue('Thank you for ordering at New Shop!');
    fireEvent.change(screen.getByLabelText('Last line'), { target: { value: 'Call 111' } });
    await userEvent.setup().click(screen.getByRole('button', { name: 'Save settings' }));
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0][0]).toMatchObject({ storeName: 'New Shop', receiptContact: 'Call 111' });
    expect(save.mock.calls[0][0].receiptThankYou).toBeUndefined();
  });
});
