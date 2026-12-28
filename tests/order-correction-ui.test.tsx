import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CorrectOrderModal } from '../src/components/CorrectOrderModal';
import { DashboardView } from '../src/components/DashboardView';
import { ThermalReceiptModal } from '../src/components/ThermalReceiptModal';
import { INITIAL_PRINTER_SETTINGS, INITIAL_USERS } from '../src/data/initialData';
import { ReceiptsApi, RefundUnconfirmedError } from '../src/services/receiptsApi';
import { businessDate } from '../src/shared/businessDate';
import { computeTotals } from '../src/shared/money';
import { computeRefundPreview, correctedOrder } from '../src/shared/refundMath';
import { dateRange } from '../src/utils/dateRange';
import { receiptText } from '../src/utils/receiptText';
import { reportActivity } from '../src/utils/reportActivity';
import { salesCsv } from '../src/utils/salesCsv';
import type { Order, OrderRefund, RefundReasonCode } from '../src/types/pos';
import { saleFixture } from './helpers/sale-fixtures';

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

/** Two burgers and one drink with 16% tax, paid in cash today. */
function sale(taxInclusive = false): Order {
  const base = saleFixture('fix-1');
  const lines = [{ unitPricePaisa: 49033, unitCostPaisa: 20000, quantity: 2 }, { unitPricePaisa: 12000, unitCostPaisa: 4000, quantity: 1 }];
  const totals = computeTotals(lines, { taxBp: 1600, taxInclusive });
  return {
    ...base, persistenceState: 'saved', status: 'completed', paymentMethod: 'cash', cashierName: 'Counter Cashier',
    createdAt: new Date().toISOString(), businessDate: businessDate(new Date()), taxInclusive,
    subtotalPaisa: totals.subtotalPaisa, discountPaisa: 0, taxPaisa: totals.taxPaisa, totalPaisa: totals.totalPaisa,
    cashTenderedPaisa: 200000, changeDuePaisa: 200000 - totals.totalPaisa, refundedPaisa: 0, refundCount: 0, refunds: [],
    items: lines.map((line, index) => ({
      ...base.items[0], id: `line-${index}`, productId: `product-${index}`, productName: ['Burger', 'Drink'][index], ...line,
      totalPricePaisa: totals.linePrices[index], totalCostPaisa: totals.lineCosts[index], netRevenuePaisa: totals.lineNetRevenues[index],
      lineDiscountPaisa: 0, refundedQuantity: 0, refundedPaisa: 0,
    })),
  };
}

function withRefund(order: Order, itemId: string, quantity: number, reasonCode: RefundReasonCode): Order {
  const preview = computeRefundPreview(order, [{ orderItemId: itemId, quantity, stockDisposition: 'restock' }]);
  const count = (order.refundCount ?? 0) + 1;
  const refund: OrderRefund = {
    ...preview, id: `entry-${count}`, orderId: order.id, refundNumber: `RF-${count}`, idempotencyKey: `key-${count}`, reasonCode,
    payoutMethod: 'cash', createdAt: new Date().toISOString(), businessDate: businessDate(new Date()),
    requestedById: 'c', requestedByName: 'Counter Cashier', approvedById: 'c', approvedByName: 'Counter Cashier', approvedByRole: 'cashier',
    items: preview.items.map((item, index) => ({ ...item, id: `entry-${count}-${index}`, refundId: `entry-${count}` })),
  };
  return {
    ...order, status: 'partially_refunded', refundCount: count, refundedPaisa: (order.refundedPaisa ?? 0) + refund.totalPaisa, refunds: [...order.refunds!, refund],
    items: order.items.map(item => item.id === itemId
      ? { ...item, refundedQuantity: (item.refundedQuantity ?? 0) + quantity, refundedPaisa: (item.refundedPaisa ?? 0) + refund.totalPaisa } : item),
  };
}

describe('order correction', () => {
  it.each([false, true])('prints a corrected order whose lines, tax and total agree (tax inclusive: %s)', taxInclusive => {
    const saved = withRefund(sale(taxInclusive), 'line-0', 1, 'order_correction');
    const fixed = correctedOrder(saved);
    const right = computeTotals([{ unitPricePaisa: 49033, unitCostPaisa: 0, quantity: 1 }, { unitPricePaisa: 12000, unitCostPaisa: 0, quantity: 1 }], { taxBp: 1600, taxInclusive });
    expect(fixed.items.map(item => item.quantity)).toEqual([1, 1]);
    expect(fixed.subtotalPaisa).toBe(right.subtotalPaisa);
    // Splitting the tax between lines can move one paisa.
    expect(Math.abs(fixed.totalPaisa - right.totalPaisa)).toBeLessThanOrEqual(1);
    expect(fixed.totalPaisa).toBe(fixed.subtotalPaisa + (taxInclusive ? 0 : fixed.taxPaisa));
    expect(fixed).toMatchObject({ status: 'completed', refundedPaisa: 0, changeDuePaisa: 200000 - fixed.totalPaisa });
    const text = receiptText(saved, INITIAL_PRINTER_SETTINGS, '58mm', 'both');
    expect(text).toContain('CORRECTED RECEIPT');
    expect(text).toContain('1x Burger');
    expect(text).not.toContain('2x Burger');
    expect(text).not.toContain('REFUNDED:');
  });

  it('drops a removed line and keeps a later real refund separate', () => {
    const saved = withRefund(withRefund(sale(), 'line-1', 1, 'order_correction'), 'line-0', 1, 'food_quality');
    const fixed = correctedOrder(saved);
    expect(fixed.items).toHaveLength(1);
    expect(fixed.items[0]).toMatchObject({ productName: 'Burger', quantity: 2, refundedQuantity: 1 });
    expect(fixed.refundedPaisa).toBe(saved.refunds![1].totalPaisa);
    expect(fixed.totalPaisa - fixed.refundedPaisa!).toBe(saved.totalPaisa - saved.refundedPaisa!);
  });

  it('offers Correct Order only for saved orders from the current business day with more than one unit left', () => {
    const show = (order: Order) => {
      cleanup();
      render(<ThermalReceiptModal order={order} settings={INITIAL_PRINTER_SETTINGS} onClose={vi.fn()} onRequestCorrection={vi.fn()} />);
      return screen.queryByRole('button', { name: 'Correct Order' });
    };
    expect(show(sale())).toBeInTheDocument();
    expect(show({ ...sale(), businessDate: '2026-01-01' })).not.toBeInTheDocument();
    expect(show({ ...sale(), persistenceState: 'pending' })).not.toBeInTheDocument();
    expect(show({ ...sale(), paymentMethod: 'mixed' })).not.toBeInTheDocument();
    expect(show(withRefund(withRefund(sale(), 'line-0', 1, 'order_correction'), 'line-1', 1, 'order_correction'))).not.toBeInTheDocument();
  });

  it('sends only the removed units, keeps one item, and retries a lost response with the same key', async () => {
    const order = sale();
    const updated = withRefund(order, 'line-0', 1, 'order_correction');
    const correct = vi.spyOn(ReceiptsApi, 'correct').mockRejectedValueOnce(new RefundUnconfirmedError('correction'))
      .mockResolvedValueOnce({ success: true, refund: updated.refunds![0], order: updated });
    const onCorrected = vi.fn();
    render(<CorrectOrderModal order={order} onClose={vi.fn()} onCorrected={onCorrected} onReceiptRefreshed={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Save Correction' })).toBeDisabled();
    const lower = screen.getByRole('button', { name: 'Lower quantity of Burger' });
    fireEvent.click(lower); fireEvent.click(lower);
    expect(screen.getByText('Removed (was 2)')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Lower quantity of Drink' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Raise quantity of Burger' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save Correction' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Retry Correction' }));
    await waitFor(() => expect(onCorrected).toHaveBeenCalledOnce());
    expect(correct.mock.calls[0][1]).toMatchObject({ items: [{ orderItemId: 'line-0', quantity: 1 }], expectedRefundCount: 0 });
    expect(correct.mock.calls[1].slice(0, 3)).toEqual(correct.mock.calls[0].slice(0, 3));
  });
});

describe('daily sales download', () => {
  it('adds up to the net sales on screen and lets a cashier download it', async () => {
    const order = withRefund(withRefund(sale(), 'line-0', 1, 'order_correction'), 'line-1', 1, 'food_quality');
    order.cashierName = '=HYPERLINK("x")';
    let blob!: Blob;
    vi.stubGlobal('URL', { createObjectURL: vi.fn((data: Blob) => { blob = data; return 'blob:sales'; }), revokeObjectURL: vi.fn() });
    let filename = '';
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { filename = this.download; });
    render(<DashboardView orders={[order]} products={[]} currentUser={{ ...INITIAL_USERS[0], role: 'cashier' }} onNavigateToTab={vi.fn()} />);
    expect(screen.queryByText('Admin Executive Sales')).not.toBeInTheDocument();
    expect(screen.getByText(/Corrections: -/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Download Sales (Excel)' }));
    expect(filename).toBe(`maltiva_daily_sales_${businessDate(new Date())}.csv`);
    const text = await new Promise<string>(done => { const reader = new FileReader(); reader.onload = () => done(String(reader.result)); reader.readAsText(blob); });
    const rows = text.split('\r\n').map(row => row.slice(1, -1).split('","'));
    expect(rows.map(row => row[3])).toEqual(['Type', 'Sale', 'Correction', 'Refund', '']);
    const net = (order.totalPaisa - order.refundedPaisa!) / 100;
    expect(rows.slice(1, 4).reduce((sum, row) => sum + Number(row[11]), 0)).toBeCloseTo(net, 2);
    expect(rows[4][0]).toBe('Net total');
    expect(Number(rows[4][11])).toBeCloseTo(net, 2);
    expect(text).toContain("'=HYPERLINK");
    expect(text).not.toMatch(/cost|profit/i);
  });

  it('follows the payment filter and is disabled when there is nothing to download', () => {
    const activity = reportActivity([sale()], dateRange('today'));
    expect(salesCsv(activity, 'card').split('\r\n')).toHaveLength(2);
    expect(salesCsv(activity, 'cash').split('\r\n')).toHaveLength(3);
    render(<DashboardView orders={[]} products={[]} currentUser={INITIAL_USERS[0]} onNavigateToTab={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'Download Sales (Excel)' })).toBeDisabled();
  });
});
