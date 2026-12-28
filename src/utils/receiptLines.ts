import type { PrinterSettings } from '../types/pos';

export const RECEIPT_LINE_MAX_LENGTH = 200;

/**
 * Editable customer-slip lines, shared by printing, copied text and Settings.
 * An unset line uses its default, which follows the store name and WhatsApp number.
 * An empty line is left off the slip.
 */
export function receiptLines(settings: PrinterSettings) {
  return {
    receiptHeading: settings.receiptHeading ?? 'Counter Takeaway',
    tagline: settings.tagline ?? 'Fresh food. Clear pickup.',
    receiptThankYou: settings.receiptThankYou ?? `Thank you for ordering at ${settings.storeName || 'Maltiva Crust'}!`,
    receiptContact: settings.receiptContact ?? (settings.whatsApp ? `Order / WhatsApp: ${settings.whatsApp}` : ''),
  };
}
