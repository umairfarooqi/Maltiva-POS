import { businessDate, DEFAULT_STORE_TIME_ZONE } from '../shared/businessDate';
import { rupeeText } from '../shared/money';
import { ORDER_CORRECTION_REASON, orderRefundedPaisa, refundReasonLabel } from '../shared/refundMath';
import { safeCsvText, toCsv } from './csv';
import { receiptTimestamp } from './receiptDateTime';
import { matchesReportPayment, type reportActivity, type ReportPaymentFilter } from './reportActivity';

const HEADERS = ['Business Date', 'Date', 'Time', 'Type', 'Order #', 'Token #', 'Cashier', 'Items', 'Payment',
  'Subtotal (PKR)', 'Tax (PKR)', 'Amount (PKR)', 'Reason'];

/**
 * One row per sale, refund and correction. Money given back is negative, so the
 * Amount column adds up to the net sales shown on screen for the same filters.
 */
export function salesCsv(activity: ReturnType<typeof reportActivity>, filter: ReportPaymentFilter, timeZone = DEFAULT_STORE_TIME_ZONE, cutoffHour = 0): string {
  const dateFormat = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const timeFormat = new Intl.DateTimeFormat('en-GB', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const entries: Array<{ time: number; amount: number; row: Array<string | number> }> = [];
  const add = (order: typeof activity[number]['order'], entry: { createdAt: string; businessDate?: string | null }, type: string, cashier: string,
    items: Array<{ quantity: number; productName: string }>, payment: string, subtotal: number | null, tax: number | null, amount: number, reason = '') => {
    const instant = new Date(receiptTimestamp(entry.createdAt));
    entries.push({ time: instant.getTime(), amount, row: [
      entry.businessDate || businessDate(instant, timeZone, cutoffHour), dateFormat.format(instant), timeFormat.format(instant),
      type, safeCsvText(order.orderNumber), order.tokenNumber, safeCsvText(cashier),
      safeCsvText(items.map(item => `${item.quantity}x ${item.productName}`).join('; ')), payment,
      subtotal === null ? '' : rupeeText(subtotal), tax === null ? '' : rupeeText(tax), rupeeText(amount), safeCsvText(reason),
    ] });
  };

  for (const { order, saleInRange, refunds } of activity) {
    if (saleInRange && matchesReportPayment(filter, order.paymentMethod)) {
      add(order, order, 'Sale', order.cashierName, order.items, order.paymentMethod, order.subtotalPaisa, order.taxPaisa, order.totalPaisa);
      // Older refunds stored only a total on the sale.
      const legacyRefund = order.refunds?.length ? 0 : orderRefundedPaisa(order);
      if (legacyRefund) add(order, order, 'Refund', order.cashierName, [], order.paymentMethod, null, null, -legacyRefund);
    }
    for (const refund of refunds) {
      if (!matchesReportPayment(filter, refund.payoutMethod)) continue;
      const reason = [refundReasonLabel(refund.reasonCode), refund.reasonNote].filter(Boolean).join(': ');
      add(order, refund, refund.reasonCode === ORDER_CORRECTION_REASON ? 'Correction' : 'Refund', refund.requestedByName, refund.items,
        refund.payoutMethod, -refund.subtotalPaisa, -refund.taxPaisa, -refund.totalPaisa, reason);
    }
  }
  entries.sort((left, right) => left.time - right.time);
  const total = entries.reduce((sum, entry) => sum + entry.amount, 0);
  return toCsv([HEADERS, ...entries.map(entry => entry.row), ['Net total', '', '', '', '', '', '', '', '', '', '', rupeeText(total), '']]);
}
