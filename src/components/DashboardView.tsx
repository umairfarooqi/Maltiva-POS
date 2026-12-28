import React, { useState } from 'react';
import { ChevronLeft, ChevronRight, ChevronsRight, Download, Printer } from 'lucide-react';
import { Order, Product } from '../types/pos';
import { ORDER_CORRECTION_REASON, orderCorrectedPaisa, orderRefundedPaisa } from '../shared/refundMath';
import { dateRange } from '../utils/dateRange';
import { matchesReportPayment, reportActivity, type ReportPaymentFilter } from '../utils/reportActivity';
import { downloadCsv } from '../utils/csv';
import { salesCsv } from '../utils/salesCsv';
import { formatPKR } from '../utils/formatCurrency';
import { formatReceiptDateTime } from '../utils/receiptDateTime';
import { Badge } from './ui/Badge';
import { Button } from './ui/Button';
import { Input } from './ui/Field';
import { EmptyState, Page, PageHeader, PanelHeader, StatStrip } from './ui/Page';
import { SegmentedControl } from './ui/SegmentedControl';

interface DashboardViewProps {
  orders: Order[];
  products: Product[];
  onSelectOrderPreview?: (order: Order) => void;
  storeName?: string;
  address?: string;
  timeZone?: string;
  dayCutoffHour?: number;
}

const orderCount = (count: number) => `${count} ${count === 1 ? 'order' : 'orders'}`;

export const DashboardView: React.FC<DashboardViewProps> = ({
  orders,
  products: _products,
  onSelectOrderPreview,
  storeName = 'Maltiva Crust',
  address = 'Phase 3 DHA Lahore',
  timeZone,
  dayCutoffHour,
}) => {
  const [dateFilter, setDateFilter] = useState<'today' | 'yesterday' | 'week' | 'month' | 'custom'>('today');
  const [paymentFilter, setPaymentFilter] = useState<ReportPaymentFilter>('all');
  const [customStartDate, setCustomStartDate] = useState<string>('');
  const [customEndDate, setCustomEndDate] = useState<string>('');

  const [pagination, setPagination] = useState({ filter: '', page: 0 });
  const pageSize = 50;
  const filterKey = JSON.stringify([dateFilter, paymentFilter, customStartDate, customEndDate]);

  const now = new Date();
  const range = dateRange(dateFilter, customStartDate, customEndDate, now, timeZone, dayCutoffHour);
  const activity = reportActivity(orders, range);
  const today = range.today;
  const filteredOrders = activity.filter(({ order, saleInRange }) => saleInRange && matchesReportPayment(paymentFilter, order.paymentMethod))
    .map(({ order }) => order);

  // Pagination bounds DOM work only. Every metric below uses the complete filtered history.
  const pageCount = Math.max(1, Math.ceil(filteredOrders.length / pageSize));
  const page = pagination.filter === filterKey ? Math.min(pagination.page, pageCount - 1) : 0;
  const pageOrders = filteredOrders.slice(page * pageSize, (page + 1) * pageSize);
  const changePage = (next: number) => setPagination({ filter: filterKey, page: next });

  const paymentTotals = (entries: typeof activity, method: ReportPaymentFilter) => {
    let sales = 0;
    let refunds = 0;
    let corrections = 0;
    for (const { order, saleInRange, refunds: payouts } of entries) {
      if (saleInRange && matchesReportPayment(method, order.paymentMethod)) {
        sales += order.totalPaisa;
        if (!order.refunds?.length) refunds += orderRefundedPaisa(order);
      }
      for (const refund of payouts) {
        if (!matchesReportPayment(method, refund.payoutMethod)) continue;
        if (refund.reasonCode === ORDER_CORRECTION_REASON) corrections += refund.totalPaisa;
        else refunds += refund.totalPaisa;
      }
    }
    return { net: sales - refunds - corrections, refunds, corrections };
  };

  const { net: totalSales, refunds: totalRefunds, corrections: totalCorrections } = paymentTotals(activity, paymentFilter);
  const hasActivity = activity.some(({ order, saleInRange, refunds }) => (saleInRange && matchesReportPayment(paymentFilter, order.paymentMethod))
    || refunds.some(refund => matchesReportPayment(paymentFilter, refund.payoutMethod)));
  const handleDownload = () => {
    const days = range.from === range.to ? range.from : `${range.from}_to_${range.to}`;
    const method = paymentFilter === 'all' ? '' : `_${paymentFilter}`;
    downloadCsv(`maltiva_daily_sales_${days}${method}.csv`, salesCsv(activity, paymentFilter, timeZone, dayCutoffHour));
  };
  const registerTotal = filteredOrders.reduce((sum, order) => sum + order.totalPaisa, 0);
  const totalOrdersCount = filteredOrders.length;
  const averageOrderValue = totalOrdersCount > 0 ? Math.round(registerTotal / totalOrdersCount) : 0;

  const cashOrders = filteredOrders.filter(o => o.paymentMethod === 'cash');
  const scanOrders = filteredOrders.filter(o => o.paymentMethod === 'scan');
  const cardOrders = filteredOrders.filter(o => o.paymentMethod === 'card');
  const otherOrders = filteredOrders.filter(o => matchesReportPayment('other', o.paymentMethod));

  const netByMethod = (method: ReportPaymentFilter) => paymentFilter === 'all' || paymentFilter === method
    ? paymentTotals(activity, method).net : 0;
  const cashTotal = netByMethod('cash');
  const cardTotal = netByMethod('card');
  const scanTotal = netByMethod('scan');
  const otherTotal = netByMethod('other');
  const yesterdayNet = dateFilter === 'today'
    ? paymentTotals(reportActivity(orders, dateRange('yesterday', '', '', now, timeZone, dayCutoffHour)), paymentFilter).net
    : 0;

  const stats = [
    {
      label: 'Net sales',
      value: formatPKR(totalSales),
      note: ([
        dateFilter === 'today' && `Yesterday ${formatPKR(yesterdayNet)}`,
        totalRefunds > 0 && `Refunds -${formatPKR(totalRefunds)}`,
        totalCorrections > 0 && `Corrections -${formatPKR(totalCorrections)}`,
      ].filter(Boolean) as string[]).map(line => <span key={line} className="mr-3 inline-block whitespace-nowrap">{line}</span>),
    },
    { label: 'Orders', value: String(totalOrdersCount), note: `Average ${formatPKR(averageOrderValue)}` },
    { label: 'Cash', value: formatPKR(cashTotal), note: orderCount(cashOrders.length) },
    { label: 'Card', value: formatPKR(cardTotal), note: orderCount(cardOrders.length) },
    { label: 'Scan', value: formatPKR(scanTotal), note: orderCount(scanOrders.length) },
    ...(otherTotal !== 0 || otherOrders.length > 0
      ? [{ label: 'Other', value: formatPKR(otherTotal), note: orderCount(otherOrders.length) }] : []),
  ];

  return (
    <Page className="select-none">
      <PageHeader title="Daily Sales" description={[storeName, address].filter(Boolean).join(', ')}>
        <Button variant="outline" disabled={!hasActivity} onClick={handleDownload}>
          <Download className="size-4" aria-hidden="true" />
          <span>Download for Excel</span>
        </Button>
      </PageHeader>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl
          label="Date range"
          wrap
          value={dateFilter}
          onChange={id => { setDateFilter(id); setPagination({ filter: '', page: 0 }); }}
          options={[
            { value: 'today', label: 'Today' },
            { value: 'yesterday', label: 'Yesterday' },
            { value: 'week', label: 'Last 7 days' },
            { value: 'month', label: 'This month' },
            { value: 'custom', label: 'Custom' },
          ] as const}
        />
        <SegmentedControl
          label="Payment method"
          wrap
          value={paymentFilter}
          onChange={id => { setPaymentFilter(id); setPagination({ filter: '', page: 0 }); }}
          options={[
            { value: 'all', label: 'All payments' },
            { value: 'cash', label: 'Cash' },
            { value: 'card', label: 'Card' },
            { value: 'scan', label: 'Scan' },
            { value: 'other', label: 'Other' },
          ] as const}
        />
      </div>

      {dateFilter === 'custom' && (
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label htmlFor="sales-from-date" className="pos-label">From date</label>
            <Input
              id="sales-from-date" type="date" max={today}
              value={customStartDate}
              onChange={e => { if (e.target.value > today) return; setCustomStartDate(e.target.value); setPagination({ filter: '', page: 0 }); }}
            />
          </div>
          <div>
            <label htmlFor="sales-to-date" className="pos-label">To date</label>
            <Input
              id="sales-to-date" type="date" max={today}
              value={customEndDate}
              onChange={e => { if (e.target.value > today) return; setCustomEndDate(e.target.value); setPagination({ filter: '', page: 0 }); }}
            />
          </div>
          {range.error && <p role="alert" className={`flex min-h-pos-touch items-center text-sm ${customStartDate && customEndDate ? 'text-pos-danger-text' : 'text-pos-muted'}`}>{range.error}</p>}
        </div>
      )}

      <StatStrip stats={stats} />

      <section aria-labelledby="sales-orders-title" className="pos-panel overflow-hidden">
        <PanelHeader title={`Orders (${filteredOrders.length})`} titleId="sales-orders-title" description="Amounts paid at checkout, before refunds and corrections.">
          <p className="text-sm text-pos-muted">Total <span className="font-semibold tabular-nums text-pos-text">{formatPKR(registerTotal)}</span></p>
        </PanelHeader>

        {filteredOrders.length === 0 ? (
          <EmptyState title="No orders found">Try another date or payment method.</EmptyState>
        ) : (
          <div className="relative overflow-x-auto">
            <table className="pos-table">
              <thead>
                <tr>
                  <th>Order</th>
                  <th>Date and time</th>
                  <th>Cashier</th>
                  <th>Items</th>
                  <th>Payment</th>
                  <th className="text-right!">Paid</th>
                  <th><span className="sr-only">Reprint</span></th>
                </tr>
              </thead>
              <tbody>
                {pageOrders.map(order => {
                  const correctedPaisa = orderCorrectedPaisa(order);
                  const refundedPaisa = orderRefundedPaisa(order) - correctedPaisa;
                  return (
                  <tr key={order.id}>
                    <td className="whitespace-nowrap">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-pos-text">#{order.tokenNumber || order.orderNumber.replace('#F', '')}</span>
                        {correctedPaisa > 0 && <Badge tone="info">Corrected</Badge>}
                        {(order.status === 'refunded' || (order.status === 'partially_refunded' && (refundedPaisa > 0 || !correctedPaisa))) && (
                          <Badge tone={order.status === 'refunded' ? 'danger' : 'warning'}>
                            {order.status === 'refunded' ? 'Refunded' : 'Part refunded'}
                          </Badge>
                        )}
                      </div>
                      <div className="text-xs text-pos-muted">{order.orderNumber}</div>
                    </td>
                    <td className="whitespace-nowrap text-pos-secondary">
                      <time dateTime={order.createdAt}>{formatReceiptDateTime(order.createdAt, timeZone)}</time>
                    </td>
                    <td className="whitespace-nowrap text-pos-secondary">{order.cashierName}</td>
                    <td className="w-full min-w-44 max-w-0 truncate text-pos-secondary">
                      {order.items.map(it => `${it.quantity}x ${it.productName}`).join(', ')}
                    </td>
                    <td className="capitalize text-pos-secondary">{order.paymentMethod}</td>
                    <td className="whitespace-nowrap text-right">
                      <div className="font-semibold text-pos-text">{formatPKR(order.totalPaisa)}</div>
                      {correctedPaisa > 0 && <div className="text-xs text-pos-muted">-{formatPKR(correctedPaisa)} corrected</div>}
                      {refundedPaisa > 0 && <div className="text-xs text-pos-danger-text">-{formatPKR(refundedPaisa)} refunded</div>}
                    </td>
                    <td className="py-1.5! text-right">
                      {onSelectOrderPreview && (
                        <Button variant="ghost" size="compact" onClick={() => onSelectOrderPreview(order)} aria-label={`Reprint ${order.orderNumber}`}>
                          <Printer className="size-4" aria-hidden="true" />
                          <span>Reprint</span>
                        </Button>
                      )}
                    </td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {filteredOrders.length > 0 && (
          <nav aria-label="Report pages" className="flex flex-wrap items-center justify-between gap-3 border-t border-pos-divider px-4 py-2 text-xs text-pos-muted">
            <span role="status">Rows {page * pageSize + 1}–{Math.min((page + 1) * pageSize, filteredOrders.length)} of {filteredOrders.length} · Page {page + 1} of {pageCount}. Totals include all matching orders.</span>
            {pageCount > 1 && <div className="flex gap-1">
              <Button variant="ghost" size="icon" aria-label="Previous page" disabled={page === 0} onClick={() => changePage(page - 1)}><ChevronLeft className="size-4" aria-hidden="true" /></Button>
              <Button variant="ghost" size="icon" aria-label="Next page" disabled={page + 1 >= pageCount} onClick={() => changePage(page + 1)}><ChevronRight className="size-4" aria-hidden="true" /></Button>
              <Button variant="ghost" size="icon" aria-label="Last page" disabled={page + 1 >= pageCount} onClick={() => changePage(pageCount - 1)}><ChevronsRight className="size-4" aria-hidden="true" /></Button>
            </div>}
          </nav>
        )}
      </section>
    </Page>
  );
};
