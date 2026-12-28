import { rupeeText } from '../shared/money';
import React, { useState } from 'react';
import { Download, Printer } from 'lucide-react';
import { Order, OrderItem, Product, Category, UserRole } from '../types/pos';
import { dateRange } from '../utils/dateRange';
import { matchesReportPayment, reportActivity, reportPaymentMethod, reportPaymentMethods, type ReportPaymentFilter } from '../utils/reportActivity';
import { downloadCsv, safeCsvText as safeText, toCsv } from '../utils/csv';
import { formatPKR } from '../utils/formatCurrency';
import { Button } from './ui/Button';
import { SegmentedControl } from './ui/SegmentedControl';
import { Input, Select } from './ui/Field';
import { alertClasses } from './ui/Alert';
import { EmptyState, Page, PageHeader, PanelHeader, StatStrip } from './ui/Page';
import { cleanLabel } from '../utils/cleanLabel';

interface ProfitLossViewProps {
  orders: Order[];
  products: Product[];
  categories: Category[];
  userRole: UserRole;
  storeName?: string;
  address?: string;
  timeZone?: string;
  dayCutoffHour?: number;
}

export const ProfitLossView: React.FC<ProfitLossViewProps> = ({
  orders,
  products,
  categories,
  userRole,
  storeName = 'Maltiva Crust',
  address = 'Phase 3 DHA Lahore',
  timeZone,
  dayCutoffHour,
}) => {
  const [dateFilter, setDateFilter] = useState<'today' | 'yesterday' | 'week' | 'month' | 'all' | 'custom'>('month');
  const [customStartDate, setCustomStartDate] = useState('');
  const [customEndDate, setCustomEndDate] = useState('');
  const [paymentFilter, setPaymentFilter] = useState<ReportPaymentFilter>('all');
  const [selectedCategoryId, setSelectedCategoryId] = useState<string>('all');

  if (userRole !== 'admin') {
    return (
      <Page><EmptyState title="Admin access required">Profit and loss shows food costs and margins, so only an admin can open it.</EmptyState></Page>
    );
  }

  const range = dateRange(dateFilter, customStartDate, customEndDate, new Date(), timeZone, dayCutoffHour);
  const itemTotals = new Map<string, {
    productName: string;
    categoryName: string;
    quantity: number;
    totalRevenue: number;
    totalCostPaisa: number;
  }>();
  const revenueByMethod = { cash: 0, card: 0, scan: 0, other: 0 };
  let orderCount = 0;

  const recordItem = (item: OrderItem, quantity: number, revenue: number, cost: number, method: string) => {
    const totals = itemTotals.get(item.productId) ?? {
      productName: item.productName,
      categoryName: item.categoryName || 'General',
      quantity: 0,
      totalRevenue: 0,
      totalCostPaisa: 0,
    };
    totals.quantity += quantity;
    totals.totalRevenue += revenue;
    totals.totalCostPaisa += cost;
    itemTotals.set(item.productId, totals);
    revenueByMethod[reportPaymentMethod(method)] += revenue;
  };

  for (const { order, saleInRange, refunds } of reportActivity(orders, range)) {
    if (order.profitIncomplete) continue;
    const items = order.items.filter(item => selectedCategoryId === 'all' || item.categoryId === selectedCategoryId);
    if (!items.length) continue;
    let countsTowardReport = false;
    if (saleInRange && matchesReportPayment(paymentFilter, order.paymentMethod)) {
      for (const item of items) {
        const legacyRefundedQty = order.refunds?.length ? 0 : (item.refundedQuantity ?? 0);
        recordItem(item, Math.max(0, item.quantity - legacyRefundedQty), item.netRevenuePaisa ?? item.totalPricePaisa,
          item.totalCostPaisa ?? 0, order.paymentMethod);
      }
      countsTowardReport = true;
    }
    if (refunds.length) {
      const itemsById = new Map(items.map(item => [item.id, item]));
      for (const refund of refunds) {
        if (!matchesReportPayment(paymentFilter, refund.payoutMethod)) continue;
        for (const returned of refund.items) {
          const item = itemsById.get(returned.orderItemId);
          if (!item) continue;
          const recoveredCost = returned.stockDisposition === 'restock' ? (returned.costPaisa ?? 0) : 0;
          recordItem(item, -returned.quantity, -returned.netRevenuePaisa, -recoveredCost, refund.payoutMethod);
          countsTowardReport = true;
        }
      }
    }
    if (countsTowardReport) orderCount++;
  }

  const itemsList = [...itemTotals].map(([productId, item]) => {
    const grossProfit = item.totalRevenue - item.totalCostPaisa;
    const profitMarginPercent = item.totalRevenue > 0 ? (grossProfit / item.totalRevenue) * 100 : 0;
    return {
      productId,
      ...item,
      avgSellingPrice: item.quantity > 0 ? Math.round(item.totalRevenue / item.quantity) : 0,
      avgCostPrice: item.quantity > 0 ? Math.round(item.totalCostPaisa / item.quantity) : 0,
      grossProfit,
      profitMarginPercent,
    };
  });

  // Total summary calculations
  const totalRevenue = itemsList.reduce((sum, item) => sum + item.totalRevenue, 0);
  const totalRawCost = itemsList.reduce((sum, item) => sum + item.totalCostPaisa, 0);
  const totalGrossProfit = totalRevenue - totalRawCost;
  const overallMarginPercent = totalRevenue > 0 ? (totalGrossProfit / totalRevenue) * 100 : 0;

  const handleExportCSV = () => {
    const headers = [
      'Product Name',
      'Category',
      'Net Units Sold',
      'Customer Selling Price (PKR)',
      'Raw Material Cost (PKR)',
      'Profit Per Unit (PKR)',
      'Total Revenue (PKR)',
      'Total Raw Cost (PKR)',
      'Net Profit (PKR)',
      'Margin %',
    ];

    // Only user-entered text needs formula protection; preserve signed money as numbers.
    const rows = itemsList.map(item => [
      safeText(item.productName),
      safeText(item.categoryName),
      item.quantity,
      rupeeText(Math.round(item.avgSellingPrice)),
      rupeeText(Math.round(item.avgCostPrice)),
      rupeeText(Math.round(item.avgSellingPrice - item.avgCostPrice)),
      rupeeText(Math.round(item.totalRevenue)),
      rupeeText(Math.round(item.totalCostPaisa)),
      rupeeText(Math.round(item.grossProfit)),
      `${item.profitMarginPercent.toFixed(1)}%`,
    ]);

    downloadCsv(`maltiva_profit_loss_${dateFilter}_${Date.now()}.csv`, toCsv([headers, ...rows]));
  };

  return (
    <Page className="select-none">
      <PageHeader title="Profit & Loss" description="Sales without tax, food cost and gross profit.">
        <Button variant="outline" onClick={() => window.print()}>
          <Printer className="size-4" aria-hidden="true" />
          <span>Print report</span>
        </Button>
        <Button variant="outline" onClick={handleExportCSV}>
          <Download className="size-4" aria-hidden="true" />
          <span>Download for Excel</span>
        </Button>
      </PageHeader>

      {orders.some(order => order.persistenceState === 'saved' && order.profitIncomplete) &&
        <p role="status" className={alertClasses('warning')}>Some historical sales have missing cost snapshots and are excluded from profit calculations.</p>}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl
          label="Date range"
          wrap
          value={dateFilter}
          onChange={setDateFilter}
          options={[
            { value: 'today', label: 'Today' },
            { value: 'yesterday', label: 'Yesterday' },
            { value: 'week', label: 'Last 7 days' },
            { value: 'month', label: 'This month' },
            { value: 'all', label: 'All time' },
            { value: 'custom', label: 'Custom' },
          ] as const}
        />
        <div className="flex flex-wrap items-center gap-2">
          <Select aria-label="Profit category filter" className="w-52"
            value={selectedCategoryId}
            onChange={e => setSelectedCategoryId(e.target.value)}
          >
            <option value="all">All categories</option>
            {categories.filter(c => c.id !== 'cat-all').map(c => (
              <option key={c.id} value={c.id}>{cleanLabel(c.name)}</option>
            ))}
          </Select>
          <Select aria-label="Profit payment filter" className="w-40" value={paymentFilter} onChange={e => setPaymentFilter(e.target.value as ReportPaymentFilter)}>
            <option value="all">All payments</option>
            <option value="cash">Cash</option>
            <option value="card">Card</option>
            <option value="scan">Scan</option>
            <option value="other">Other</option>
          </Select>
        </div>
      </div>

      {dateFilter === 'custom' && (
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label htmlFor="profit-start-date" className="pos-label">From date</label>
            <Input id="profit-start-date" type="date" aria-label="Profit start date" max={range.today} value={customStartDate} onChange={e => setCustomStartDate(e.target.value)} />
          </div>
          <div>
            <label htmlFor="profit-end-date" className="pos-label">To date</label>
            <Input id="profit-end-date" type="date" aria-label="Profit end date" max={range.today} value={customEndDate} onChange={e => setCustomEndDate(e.target.value)} />
          </div>
          {range.error && <p role="alert" className="flex min-h-pos-touch items-center text-sm text-pos-danger-text">{range.error}</p>}
        </div>
      )}

      <div id="profit-loss-print-area" className="space-y-5">
        <div className="hidden print:block border-b border-pos-control pb-4">
          <h1 className="text-2xl font-semibold text-pos-text">Profit &amp; Loss</h1>
          <p className="text-sm text-pos-secondary">{[storeName, address].filter(Boolean).join(', ')}</p>
        </div>

        <StatStrip stats={[
          { label: 'Gross profit', value: formatPKR(totalGrossProfit), note: 'Sales without tax, less food cost' },
          { label: 'Sales without tax', value: formatPKR(totalRevenue), note: `${orderCount} ${orderCount === 1 ? 'order' : 'orders'}` },
          { label: 'Food cost', value: formatPKR(totalRawCost) },
          { label: 'Margin', value: `${overallMarginPercent.toFixed(1)}%` },
        ]} />

        <section aria-labelledby="profit-items-title" className="pos-panel overflow-hidden">
          <PanelHeader title={`Dishes sold (${itemsList.length})`} titleId="profit-items-title">
            <div aria-label="Revenue by payment method" role="group" className="flex flex-wrap gap-x-5 gap-y-1 text-sm text-pos-muted">
              {reportPaymentMethods.map(method => <p key={method}><span className="capitalize">{method}</span> <span className="font-medium tabular-nums text-pos-text">{formatPKR(revenueByMethod[method])}</span></p>)}
            </div>
          </PanelHeader>

          {itemsList.length === 0 ? (
            <EmptyState title="No sales in this period">Choose another date range, category or payment method.</EmptyState>
          ) : (
            <div tabIndex={0} role="region" aria-label="Profit breakdown table" className="relative overflow-x-auto">
              <table className="pos-table not-print:max-lg:[&_:is(th,td)]:px-2.5!">
                <thead>
                  <tr>
                    <th>Dish or deal</th>
                    <th className="text-right!">Sold</th>
                    <th className="text-right!">Unit cost</th>
                    <th className="text-right!">Unit price</th>
                    <th className="text-right!">Unit profit</th>
                    <th className="text-right!">Sales</th>
                    <th className="text-right!">Cost</th>
                    <th className="text-right!">Profit</th>
                    <th className="text-right!">Margin</th>
                  </tr>
                </thead>
                <tbody>
                  {itemsList.map(item => {
                    const unitProfit = item.avgSellingPrice - item.avgCostPrice;
                    return (
                      <tr key={item.productId}>
                        <td>
                          <div className="font-medium text-pos-text">{item.productName}</div>
                          <div className="text-xs text-pos-muted">{cleanLabel(item.categoryName)}</div>
                        </td>
                        <td className="text-right text-pos-secondary">{item.quantity}</td>
                        <td className="whitespace-nowrap text-right text-pos-secondary">{formatPKR(item.avgCostPrice)}</td>
                        <td className="whitespace-nowrap text-right text-pos-secondary">{formatPKR(item.avgSellingPrice)}</td>
                        <td className="whitespace-nowrap text-right text-pos-secondary">{formatPKR(unitProfit)}</td>
                        <td className="whitespace-nowrap text-right text-pos-secondary">{formatPKR(item.totalRevenue)}</td>
                        <td className="whitespace-nowrap text-right text-pos-secondary">{formatPKR(item.totalCostPaisa)}</td>
                        <td className={`whitespace-nowrap text-right font-semibold ${item.grossProfit < 0 ? 'text-pos-danger-text' : 'text-pos-text'}`}>{formatPKR(item.grossProfit)}</td>
                        <td className={`text-right ${item.profitMarginPercent < 30 ? 'text-pos-warning-text' : 'text-pos-secondary'}`}>{item.profitMarginPercent.toFixed(1)}%</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </Page>
  );
};
