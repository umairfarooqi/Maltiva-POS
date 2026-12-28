import type { Order, OrderRefund, PrinterSettings } from '../types/pos';
import { correctedOrder, ORDER_CORRECTION_REASON, refundReasonLabel } from '../shared/refundMath';
import { formatPKR } from './formatCurrency';
import { assignedPickupToken } from './orderReference';
import { formatReceiptDateTime } from './receiptDateTime';
import { receiptLines } from './receiptLines';

export type ReceiptCopy = 'reprint' | 'offline';
export const OFFLINE_RECEIPT_LABEL = 'OFFLINE COPY';
export const CORRECTED_RECEIPT_LABEL = 'CORRECTED RECEIPT';
export const KITCHEN_REPRINT_LABEL = 'REPRINT — CHECK BEFORE PREPARING';

export function receiptText(savedOrder: Order, settings: PrinterSettings, paperWidth: '58mm' | '80mm', slip: 'both' | 'customer' | 'kitchen' | 'refund', refund: OrderRefund | undefined = savedOrder.refunds?.at(-1), copy?: ReceiptCopy): string {
  const order = correctedOrder(savedOrder);
  const isCorrected = order !== savedOrder;
  const columns = paperWidth === '58mm' ? 32 : 42;
  const length = (text: string) => Array.from(text).length;
  const wrap = (text: string, width: number): string[] => text.split(/\r?\n/).flatMap(paragraph => {
    const result: string[] = [];
    let line = '';
    for (const word of paragraph.trim().split(/\s+/).filter(Boolean)) {
      if (line && length(line) + length(word) + 1 > width) { result.push(line); line = ''; }
      const chars = Array.from(word);
      while (chars.length > width) { result.push(chars.splice(0, width).join('')); }
      const tail = chars.join('');
      line = line ? `${line} ${tail}` : tail;
    }
    result.push(line);
    return result;
  });
  const lines: string[] = [];
  const add = (text: string, indent = '') => lines.push(...wrap(text, columns - length(indent)).map(line => indent + line));
  const center = (text: string) => wrap(text, columns).forEach(line => lines.push(' '.repeat(Math.floor((columns - length(line)) / 2)) + line));
  const row = (label: string, value: string) => {
    if (length(value) >= columns) { add(label); add(value); return; }
    const parts = wrap(label, columns - length(value) - 1);
    lines.push(...parts.slice(0, -1));
    const last = parts.at(-1)!;
    lines.push(last + ' '.repeat(columns - length(last) - length(value)) + value);
  };
  const rule = (char = '-') => lines.push(char.repeat(columns));
  const dateTime = formatReceiptDateTime(order.createdAt, settings.timeZone);
  const assignedToken = assignedPickupToken(order);
  const token = assignedToken ?? 'Awaiting save';
  const referenceLabel = assignedToken === null ? 'REFERENCE' : 'ORDER';
  const status = order.persistenceState === 'pending' ? 'PENDING — awaiting server save'
    : order.persistenceState === 'draft' ? 'DRAFT — unpaid preview'
    : order.persistenceState === 'rejected' ? 'REJECTED — unpaid' : '';
  const details = (item: Order['items'][number], kitchen = false) => {
    item.bundledProducts?.forEach(bundle => add(`${kitchen ? '->' : '*'} ${bundle.quantity}x ${bundle.productName}`, '  '));
    item.selectedVariations?.forEach(variation => add(`+ ${variation.optionName}`, '  '));
    if (item.notes) add(`${kitchen ? 'SPECIAL' : 'Note'}: ${item.notes}`, '  ');
  };

  if (slip === 'both' || slip === 'customer') {
    const text = receiptLines(settings);
    rule('=');
    if (copy === 'offline') center(OFFLINE_RECEIPT_LABEL);
    if (status) add(status);
    if (isCorrected) center(CORRECTED_RECEIPT_LABEL);
    center(settings.storeName || 'Maltiva Crust');
    if (text.receiptHeading) center(text.receiptHeading.toUpperCase());
    if (text.tagline) center(text.tagline);
    if (settings.address) center(settings.address);
    if (settings.whatsApp) center(`WhatsApp: ${settings.whatsApp}`);
    rule();
    add(`TOKEN #: ${token} [TAKEAWAY]`);
    add(`${referenceLabel}: ${order.orderNumber}`);
    add(`DATE: ${dateTime}`);
    add(`CASHIER: ${order.cashierName}`);
    rule(); row('QTY ITEM', 'AMOUNT'); rule();
    order.items.forEach(item => { row(`${item.quantity}x ${item.productName}`, formatPKR(item.totalPricePaisa)); details(item); });
    rule(); row('SUBTOTAL:', formatPKR(order.subtotalPaisa));
    if (order.taxPaisa > 0) row('TAX:', formatPKR(order.taxPaisa));
    row('TOTAL PAYABLE:', formatPKR(order.totalPaisa));
    if (isCorrected) row('BEFORE CORRECTION:', formatPKR(savedOrder.totalPaisa));
    row('PAYMENT MODE:', order.paymentMethod.toUpperCase());
    if (order.persistenceState === 'saved' && order.paymentMethod === 'cash' && order.cashTenderedPaisa != null) {
      row('CASH RECEIVED:', formatPKR(order.cashTenderedPaisa));
      if (order.changeDuePaisa != null) row('CHANGE:', formatPKR(order.changeDuePaisa));
    }
    if ((order.refundedPaisa ?? 0) > 0) {
      row('REFUNDED:', `-${formatPKR(order.refundedPaisa!)}`);
      row('NET PAID:', formatPKR(Math.max(0, order.totalPaisa - order.refundedPaisa!)));
    }
    rule();
    if (text.receiptThankYou) center(text.receiptThankYou);
    if (text.tagline) center(text.tagline);
    if (text.receiptContact) center(text.receiptContact);
    rule('=');
  }
  if (slip === 'refund' && refund) {
    const isCorrection = refund.reasonCode === ORDER_CORRECTION_REASON;
    rule('=');
    if (copy === 'offline') center(OFFLINE_RECEIPT_LABEL);
    center(settings.storeName || 'Maltiva Crust');
    center(isCorrection ? '*** ORDER CORRECTION ***' : '*** REFUND CREDIT NOTE ***');
    rule();
    add(`${isCorrection ? 'CORRECTION' : 'REFUND'} #: ${refund.refundNumber}`);
    add(`ORIG ORDER: ${order.orderNumber}`);
    add(`DATE: ${formatReceiptDateTime(refund.createdAt, settings.timeZone)}`);
    add(`${isCorrection ? 'CORRECTED' : 'REQUESTED'} BY: ${refund.requestedByName}`);
    if (!isCorrection) add(`APPROVED BY: ${refund.approvedByName}`);
    add(`REASON: ${refundReasonLabel(refund.reasonCode)}`);
    if (refund.reasonNote) add(`NOTE: ${refund.reasonNote}`);
    rule(); row(isCorrection ? 'QTY REMOVED' : 'QTY RETURNED', 'CREDIT'); rule();
    refund.items.forEach(ri => row(`${ri.quantity}x ${ri.productName}`, `-${formatPKR(ri.totalPaisa)}`));
    rule();
    row(isCorrection ? 'GIVEN BACK:' : 'REFUND TOTAL:', `-${formatPKR(refund.totalPaisa)}`);
    row('PAYOUT MODE:', refund.payoutMethod.toUpperCase());
    rule('=');
  }
  if (slip === 'both' || slip === 'kitchen') {
    if (slip === 'both') { lines.push(''); center('--- TEAR HERE ---'); lines.push(''); }
    rule('=');
    if (copy === 'offline') center(OFFLINE_RECEIPT_LABEL);
    if (status) add(status);
    if (isCorrected) center(CORRECTED_RECEIPT_LABEL);
    center('*** KITCHEN SLIP - TAKEAWAY ***');
    if (copy) center(KITCHEN_REPRINT_LABEL);
    center(`TOKEN #: ${token}`);
    add(`${referenceLabel}: ${order.orderNumber}`);
    add(`DATE: ${dateTime}`);
    add(`CASHIER: ${order.cashierName}`);
    rule(); add('QTY PREPARATION ITEM'); rule();
    order.items.forEach(item => { add(`[ ] ${item.quantity}x ${item.productName.toUpperCase()}`); details(item, true); });
    rule(); center('READY FOR COUNTER PICKUP'); rule('=');
  }
  return lines.join('\n');
}
