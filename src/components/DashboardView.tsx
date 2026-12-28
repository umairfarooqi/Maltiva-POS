import React, { useState } from 'react';
import {
  DollarSign,
  TrendingUp,
  Receipt,
  Calendar,
  Download,
  Filter,
  CreditCard,
  Banknote,
  Printer,
  ShoppingBag,
  ArrowUpRight,
} from 'lucide-react';
import { Order, Product, User } from '../types/pos';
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
import { SegmentedControl } from './ui/SegmentedControl';

interface DashboardViewProps {
  orders: Order[];
  products: Product[];
  currentUser: User;
  onNavigateToTab: (tab: any) => void;
  onSelectOrderPreview?: (order: Order) => void;
  storeName?: string;
  address?: string;
  timeZone?: string;
  dayCutoffHour?: number;
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  orders,
  products: _products,
  currentUser,
  onNavigateToTab,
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

  const netByMethod = (method: ReportPaymentFilter) => paymentFilter === 'all' || paymentFilter === method
    ? paymentTotals(activity, method).net : 0;
  const cashTotal = netByMethod('cash');
  const cardTotal = netByMethod('card');
  const scanTotal = netByMethod('scan');
  const otherTotal = netByMethod('other');
  const yesterdayNet = dateFilter === 'today'
    ? paymentTotals(reportActivity(orders, dateRange('yesterday', '', '', now, timeZone, dayCutoffHour)), paymentFilter).net
    : 0;

  return (
    <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-5 select-none bg-pos-canvas">
      {/* Top Banner */}
      <div className="pos-panel flex flex-col md:flex-row md:items-center justify-between gap-4 p-4 sm:p-5">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <Badge tone="accent">
              {currentUser.role === 'cashier' ? 'Counter Sales' : 'Admin Executive Sales'}
            </Badge>
            <span className="text-xs text-pos-muted">
              {[storeName, address].filter(Boolean).join(' • ')}
            </span>
          </div>
          <h1 className="text-xl sm:text-2xl font-bold text-pos-text tracking-tight">
            Daily Sales & Counter Reports
          </h1>
          <p className="text-xs text-pos-muted mt-0.5">
            Takeaway order performance, real-time revenue, and filter breakdowns
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start md:self-auto">
          <Button variant="outline" size="compact" disabled={!hasActivity} onClick={handleDownload}>
            <Download className="w-4 h-4" />
            <span>Download Sales (Excel)</span>
          </Button>
          <Button variant="primary" size="compact" onClick={() => onNavigateToTab('order_line')}>
            <Receipt className="w-4 h-4" />
            <span>Go to Order Line</span>
          </Button>
        </div>
      </div>

      {/* Date & Payment Filter Bar */}
      <div className="pos-panel p-3 flex flex-wrap items-center justify-between gap-3">
        {/* Date Filter Tabs */}
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="text-xs font-bold text-pos-muted mr-1 flex items-center gap-1">
            <Calendar className="w-3.5 h-3.5" />
            <span>Date Basis:</span>
          </span>

          <SegmentedControl
            label="Date basis"
            wrap
            value={dateFilter}
            onChange={id => { setDateFilter(id); setPagination({ filter: '', page: 0 }); }}
            options={[
              { value: 'today', label: "Today's Sales" },
              { value: 'yesterday', label: 'Yesterday' },
              { value: 'week', label: 'Last 7 Days' },
              { value: 'month', label: 'This Month' },
              { value: 'custom', label: 'Custom Dates' },
            ] as const}
          />
        </div>

        {/* Payment Filter Tabs */}
        <div className="flex items-center gap-1.5">
          <span className="text-xs font-bold text-pos-muted mr-1 flex items-center gap-1">
            <Filter className="w-3.5 h-3.5" />
            <span>Payment:</span>
          </span>

          <SegmentedControl
            label="Payment mode"
            wrap
            value={paymentFilter}
            onChange={id => { setPaymentFilter(id); setPagination({ filter: '', page: 0 }); }}
            options={[
              { value: 'all', label: 'All Modes' },
              { value: 'cash', label: 'Cash Only' },
              { value: 'card', label: 'Card Only' },
              { value: 'scan', label: 'Scan Only' },
              { value: 'other', label: 'Other / Legacy' },
            ] as const}
          />
        </div>
      </div>

      {/* Custom Date Pickers (if Custom Dates is selected) */}
      {dateFilter === 'custom' && (
        <div className="pos-panel p-3 flex flex-wrap items-center gap-3 animate-in fade-in duration-150">
          <div className="flex items-center gap-2">
            <label htmlFor="sales-from-date" className="text-xs font-bold text-pos-secondary">From Date:</label>
            <Input size="compact"
              id="sales-from-date" type="date" max={today}
              value={customStartDate}
              onChange={e => { if (e.target.value > today) return; setCustomStartDate(e.target.value); setPagination({ filter: '', page: 0 }); }}
            />
          </div>

          <div className="flex items-center gap-2">
            <label htmlFor="sales-to-date" className="text-xs font-bold text-pos-secondary">To Date:</label>
            <Input size="compact"
              id="sales-to-date" type="date" max={today}
              value={customEndDate}
              onChange={e => { if (e.target.value > today) return; setCustomEndDate(e.target.value); setPagination({ filter: '', page: 0 }); }}
            />
          </div>
        </div>
      )}

      {/* KPI Cards Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {/* Card 1: Total Sales */}
        <div className="pos-panel p-4 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-pos-secondary uppercase tracking-normal">
              Net Takeaway Sales
            </span>
            <div className="w-8 h-8 rounded-md bg-pos-selected text-pos-accent flex items-center justify-center">
              <DollarSign className="w-4 h-4" />
            </div>
          </div>
          <p className="text-2xl font-bold text-pos-text tabular-nums tracking-tight">
            {formatPKR(totalSales)}
          </p>
          <p className="text-xs text-pos-muted">
            {dateFilter === 'today'
              ? `Today: ${formatPKR(totalSales)} vs Yest: ${formatPKR(yesterdayNet)}`
              : `${totalOrdersCount} completed orders`}
            {totalRefunds > 0 && ` • Refunds: -${formatPKR(totalRefunds)}`}
            {totalCorrections > 0 && ` • Corrections: -${formatPKR(totalCorrections)}`}
          </p>
        </div>

        {/* Card 2: Total Orders */}
        <div className="pos-panel p-4 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-pos-secondary uppercase tracking-normal">
              Orders Served
            </span>
            <div className="w-8 h-8 rounded-md bg-pos-selected text-pos-accent flex items-center justify-center">
              <ShoppingBag className="w-4 h-4" />
            </div>
          </div>
          <p className="text-2xl font-bold text-pos-text tabular-nums tracking-tight">
            {totalOrdersCount}
          </p>
          <p className="text-xs text-pos-muted">
            Average ticket size: <span className="font-bold text-pos-secondary">{formatPKR(averageOrderValue)}</span>
          </p>
        </div>

        {/* Card 3: Cash Received */}
        <div className="pos-panel p-4 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-pos-secondary uppercase tracking-normal">
              Cash Drawer
            </span>
            <div className="w-8 h-8 rounded-md bg-pos-selected text-pos-accent flex items-center justify-center">
              <Banknote className="w-4 h-4" />
            </div>
          </div>
          <p className="text-2xl font-bold text-pos-text tabular-nums tracking-tight">
            {formatPKR(cashTotal)}
          </p>
          <p className="text-xs text-pos-muted">
            {cashOrders.length} cash orders processed
          </p>
        </div>

        {/* Card 4: Card / POS Terminal */}
        <div className="pos-panel p-4 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-pos-secondary uppercase tracking-normal">
              Card Terminal
            </span>
            <div className="w-8 h-8 rounded-md bg-pos-selected text-pos-accent flex items-center justify-center">
              <CreditCard className="w-4 h-4" />
            </div>
          </div>
          <p className="text-2xl font-bold text-pos-text tabular-nums tracking-tight">
            {formatPKR(cardTotal)}
          </p>
          <p className="text-xs text-pos-muted">
            {cardOrders.length} digital card orders
          </p>
        </div>
      </div>

      {range.error && <p role="alert" className="text-sm text-pos-danger-text">{range.error}</p>}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-pos-border pb-3 text-sm text-pos-secondary">
        <span>Scan payments ({scanOrders.length} orders)</span><strong className="text-pos-text">{formatPKR(scanTotal)}</strong>
      </div>
      {(otherTotal !== 0 || filteredOrders.some(order => matchesReportPayment('other', order.paymentMethod))) && <p className="text-sm text-pos-secondary">Other payments: <strong>{formatPKR(otherTotal)}</strong></p>}
      {/* Filtered Orders Breakdown Table */}
      <div className="pos-panel overflow-hidden">
        <div className="p-4 border-b border-pos-border flex items-center justify-between">
          <div>
            <h2 className="text-sm font-bold text-pos-text">
              Filtered Orders Register ({filteredOrders.length})
            </h2>
            <p className="text-xs text-pos-muted mt-0.5">
              Original checkout amounts and current refund status
            </p>
          </div>

          <Badge tone="accent" className="py-1 text-sm font-semibold">
            Total: {formatPKR(registerTotal)}
          </Badge>
        </div>

        {filteredOrders.length > 0 && (
          <nav aria-label="Report pages" className="p-4 border-b border-pos-border flex flex-wrap items-center justify-between gap-3 text-xs text-pos-secondary">
            <span role="status">Rows {page * pageSize + 1}–{Math.min((page + 1) * pageSize, filteredOrders.length)} of {filteredOrders.length} · Page {page + 1} of {pageCount}. Totals include all matching orders.</span>
            <div className="flex gap-2">
              <Button variant="outline" size="icon-compact" type="button" disabled={page === 0} onClick={() => changePage(page - 1)} >Previous page</Button>
              <Button variant="outline" size="icon-compact" type="button" disabled={page + 1>= pageCount} onClick={() => changePage(page + 1)} >Next page</Button>
              <Button variant="outline" size="icon-compact" type="button" disabled={page + 1>= pageCount} onClick={() => changePage(pageCount - 1)} >Last page</Button>
            </div>
          </nav>
        )}
        {filteredOrders.length === 0 ? (
          <div className="py-12 text-center text-pos-muted text-xs">
            No takeaway orders found for the selected date and payment filter.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-pos-inset border-b border-pos-divider text-pos-muted font-semibold uppercase text-xs">
                <tr>
                  <th className="p-4">Token #</th>
                  <th className="p-4">Order #</th>
                  <th className="p-4">Date and time</th>
                  <th className="p-4">Cashier</th>
                  <th className="p-4">Items Summary</th>
                  <th className="p-4">Payment</th>
                  <th className="p-4 text-right">Paid at checkout (PKR)</th>
                  <th className="p-4 text-center">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-pos-divider">
                {pageOrders.map(order => {
                  const correctedPaisa = orderCorrectedPaisa(order);
                  const refundedPaisa = orderRefundedPaisa(order) - correctedPaisa;
                  return (
                  <tr key={order.id} className="hover:bg-pos-inset/70 transition">
                    <td className="p-4 font-bold text-pos-text tabular-nums">
                      <span className="px-2.5 py-1 rounded-lg bg-pos-success-bg text-pos-success-text border border-pos-success-border">
                        #{order.tokenNumber || order.orderNumber.replace('#F', '')}
                      </span>
                    </td>
                    <td className="p-4 tabular-nums font-bold text-pos-secondary">
                      <div>{order.orderNumber}</div>
                      {correctedPaisa > 0 && <Badge tone="info" className="mt-1">Corrected</Badge>}
                      {(order.status === 'refunded' || (order.status === 'partially_refunded' && (refundedPaisa > 0 || !correctedPaisa))) && (
                        <Badge tone={order.status === 'refunded' ? 'danger' : 'warning'} className="mt-1">
                          {order.status === 'refunded' ? 'Refunded' : 'Part. Refunded'}
                        </Badge>
                      )}
                    </td>
                    <td className="p-4 text-pos-muted tabular-nums">
                      <time dateTime={order.createdAt}>{formatReceiptDateTime(order.createdAt, timeZone)}</time>
                    </td>
                    <td className="p-4 text-pos-secondary font-medium">
                      {order.cashierName}
                    </td>
                    <td className="p-4 text-pos-secondary max-w-xs truncate">
                      {order.items.map(it => `${it.quantity}x ${it.productName}`).join(', ')}
                    </td>
                    <td className="p-4">
                      <Badge tone={order.paymentMethod === 'cash' ? 'info' : 'neutral'} className="capitalize">
                        {order.paymentMethod}
                      </Badge>
                    </td>
                    <td className="p-4 text-right font-bold tabular-nums text-pos-text text-sm">
                      <div>{formatPKR(order.totalPaisa)}</div>
                      {correctedPaisa > 0 && (
                        <div className="text-xs font-normal text-pos-secondary">
                          -{formatPKR(correctedPaisa)} corrected
                        </div>
                      )}
                      {refundedPaisa > 0 && (
                        <div className="text-xs font-normal text-pos-danger-text">
                          -{formatPKR(refundedPaisa)} refunded
                        </div>
                      )}
                    </td>
                    <td className="p-4 text-center">
                      {onSelectOrderPreview && (
                        <Button variant="outline" size="compact"
                          onClick={() => onSelectOrderPreview(order)}
                        >
                          <Printer className="w-3 h-3" />
                          <span>Reprint Slips</span>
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
      </div>
    </div>
  );
};
