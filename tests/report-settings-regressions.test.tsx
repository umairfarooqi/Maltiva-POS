import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ProfitLossView } from '../src/components/ProfitLossView';
import { DashboardView } from '../src/components/DashboardView';
import { SettingsView } from '../src/components/SettingsView';
import { INITIAL_PRINTER_SETTINGS, INITIAL_USERS } from '../src/data/initialData';
import { saleFixture } from './helpers/sale-fixtures';
import { computeRefundPreview } from '../src/shared/refundMath';
import type { Order, OrderRefund } from '../src/types/pos';
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const orders: Order[] = [
  { ...saleFixture('mixed'), persistenceState: 'saved', createdAt: new Date().toISOString(), totalPaisa: 33000, items: [
    { ...saleFixture().items[0], productId: 'a', productName: 'Deal #1, "Special"', categoryId: 'a', categoryName: 'A "quoted"', totalPricePaisa: 11000, netRevenuePaisa: 10000, totalCostPaisa: 4000 },
    { ...saleFixture().items[0], productId: 'b', productName: 'Other', categoryId: 'b', totalPricePaisa: 22000, netRevenuePaisa: 20000, totalCostPaisa: 8000 },
  ] },
  { ...saleFixture('unrelated'), paymentMethod: 'card', persistenceState: 'saved', createdAt: new Date().toISOString(), items: [{ ...saleFixture().items[0], categoryId: 'b' }] },
  { ...saleFixture('cancelled'), status: 'cancelled', persistenceState: 'saved', createdAt: new Date().toISOString() },
];
const report = () => render(<ProfitLossView orders={orders} products={[]} categories={[{ id: 'a', name: 'A', icon: '', itemCount: 1, order: 1 }]} userRole="admin" />);
it('category filter scopes order count and payment revenue to the selected line snapshots', () => {
  report(); fireEvent.change(screen.getByLabelText('Profit category filter'), { target: { value: 'a' } });
  expect(screen.getByText('Revenue excluding tax across 1 orders')).toBeInTheDocument();
  const payments = screen.getByLabelText('Revenue by payment method');
  expect(within(payments).getByText('cash').parentElement).toHaveTextContent('100');
  expect(within(payments).getByText('card').parentElement).toHaveTextContent('0');
  fireEvent.change(screen.getByLabelText('Profit payment filter'), { target: { value: 'card' } });
  expect(screen.getByText('Revenue excluding tax across 0 orders')).toBeInTheDocument();
});

function crossDayCashRefund(): Order {
  const sale: Order = {
    ...saleFixture('night-sale'), persistenceState: 'saved', status: 'completed', paymentMethod: 'card',
    createdAt: '2026-11-14T20:00:00Z', businessDate: '2026-11-14', taxPaisa: 9000, totalPaisa: 108000,
  };
  sale.items[0] = { ...sale.items[0], categoryId: 'night-menu', categoryName: 'Night Menu' };
  const preview = computeRefundPreview(sale, [{ orderItemId: sale.items[0].id, quantity: 1, stockDisposition: 'restock' }]);
  const refund: OrderRefund = {
    ...preview, id: 'cash-return', orderId: sale.id, refundNumber: 'RF-NIGHT', idempotencyKey: 'cash-return',
    reasonCode: 'wrong_item', payoutMethod: 'cash', createdAt: '2026-11-15T20:00:00Z', businessDate: '2026-11-15',
    requestedById: 'cashier', requestedByName: 'Cashier', approvedById: 'manager', approvedByName: 'Manager', approvedByRole: 'manager',
    items: preview.items.map(item => ({ ...item, id: 'cash-return-line', refundId: 'cash-return' })),
  };
  return { ...sale, status: 'refunded', refundedPaisa: refund.totalPaisa, refundCount: 1, refunds: [refund] };
}

it('keeps the late-night sale and next-day cash refund on their business dates in Daily Sales', () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-16T20:00:00Z'));
  const sale = crossDayCashRefund();
  render(<DashboardView orders={[sale]} products={[]} currentUser={INITIAL_USERS[0]} onNavigateToTab={vi.fn()}
    timeZone="Asia/Karachi" dayCutoffHour={4} />);
  fireEvent.click(screen.getByRole('button', { name: 'Custom Dates' }));
  const selectDay = (date: string) => {
    fireEvent.change(screen.getByLabelText(/From Date/), { target: { value: date } });
    fireEvent.change(screen.getByLabelText(/To Date/), { target: { value: date } });
  };
  selectDay('2026-11-14');
  expect(screen.getByText('Filtered Orders Register (1)')).toBeInTheDocument();
  expect(screen.getByText('Card Terminal').closest('.pos-panel')).toHaveTextContent('Rs. 1,080');
  expect(screen.queryByText(/Refunds: -/)).not.toBeInTheDocument();

  selectDay('2026-11-15');
  fireEvent.click(screen.getByRole('button', { name: 'Cash Only' }));
  expect(screen.getByText('Filtered Orders Register (0)')).toBeInTheDocument();
  expect(screen.getByText('Cash Drawer').closest('.pos-panel')).toHaveTextContent('Rs. -1,080');
  expect(screen.getByText(/Refunds: -Rs\. 1,080/)).toBeInTheDocument();
});

it('shows a cash refund from an earlier card sale in the selected category and subtracts its restocked cost', () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-16T20:00:00Z'));
  const sale = crossDayCashRefund();
  render(<ProfitLossView orders={[sale]} products={[]} categories={[{ id: 'night-menu', name: 'Night Menu', icon: '', itemCount: 1, order: 1 }]}
    userRole="admin" timeZone="Asia/Karachi" dayCutoffHour={4} />);
  fireEvent.click(screen.getByRole('button', { name: 'Custom Dates' }));
  fireEvent.change(screen.getByLabelText('Profit start date'), { target: { value: '2026-11-15' } });
  fireEvent.change(screen.getByLabelText('Profit end date'), { target: { value: '2026-11-15' } });
  fireEvent.change(screen.getByLabelText('Profit payment filter'), { target: { value: 'cash' } });
  fireEvent.change(screen.getByLabelText('Profit category filter'), { target: { value: 'night-menu' } });

  const payments = screen.getByLabelText('Revenue by payment method');
  expect(within(payments).getByText('cash').parentElement).toHaveTextContent('Rs. -990');
  expect(within(payments).getByText('card').parentElement).toHaveTextContent('Rs. 0');
  expect(screen.getByText('Customer Selling Revenue').closest('.pos-panel')).toHaveTextContent('Rs. -990');
  expect(screen.getByText('Raw Material Food Cost').closest('.pos-panel')).toHaveTextContent('Rs. -550');
  const row = screen.getByText(sale.items[0].productName).closest('tr')!;
  expect(within(row).getByText('-1')).toBeInTheDocument();
  expect(row).toHaveTextContent('Rs. -440');
});
it('exports complete CSV through a Blob, preserving hash, comma, quotes and category names', async () => {
  let blob!: Blob;
  vi.stubGlobal('URL', { createObjectURL: vi.fn((data: Blob) => { blob = data; return 'blob:report'; }), revokeObjectURL: vi.fn() });
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  report(); fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
  const text = await new Promise<string>(done => { const reader = new FileReader(); reader.onload = () => done(String(reader.result)); reader.readAsText(blob); });
  expect(click).toHaveBeenCalledOnce(); expect(blob.type).toBe('text/csv;charset=utf-8');
  expect(text).toContain('"Deal #1, ""Special"""'); expect(text).toContain('"A ""quoted"""');
  expect(text).toContain('"Other"'); expect(text.split('\r\n')).toHaveLength(4);
});
it('manager settings are read-only while local appearance remains usable', () => {
  const save = vi.fn();
  render(<SettingsView settings={INITIAL_PRINTER_SETTINGS} currentUser={{ ...INITIAL_USERS[0], role: 'manager' }} onSaveSettings={save} onOpenTestPrint={vi.fn()} />);
  expect(screen.getByText(/Store, tax and printer settings are read-only/)).toBeInTheDocument();
  expect(screen.getByLabelText('Store Name')).toBeDisabled();
  expect(screen.getByLabelText('Sales Tax %')).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Apply All Changes' })).toBeDisabled();
  expect(screen.getByRole('switch', { name: 'Dark mode' })).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: 'Apply All Changes' })); expect(save).not.toHaveBeenCalled();
});

it('CSV escapes formula-like names while preserving negative financial values', async () => {
  let blob!: Blob;
  vi.stubGlobal('URL', { createObjectURL: vi.fn((data: Blob) => { blob = data; return 'blob:loss'; }), revokeObjectURL: vi.fn() });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  const free = { ...orders[0], items: [{ ...orders[0].items[0], productName: '=SUM(1,2)', categoryName: '@category', netRevenuePaisa: 0, totalPricePaisa: 0, totalCostPaisa: 500 }] };
  render(<ProfitLossView orders={[free]} products={[]} categories={[]} userRole="admin" />);
  expect(screen.getByText('=SUM(1,2)').closest('tr')).not.toHaveTextContent('+Rs. -');
  fireEvent.click(screen.getByRole('button', { name: 'Export CSV' }));
  const text = await new Promise<string>(done => { const reader = new FileReader(); reader.onload = () => done(String(reader.result)); reader.readAsText(blob); });
  expect(text).toContain("'=SUM(1,2)"); expect(text).toContain("'@category");
  expect(text).toContain('"-5.00"'); expect(text).not.toContain("'-5.00");
});
