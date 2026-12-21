import { rupeeText } from '../shared/money';
import React, { useState } from 'react';
import {
  TrendingUp,
  Download,
  Printer,
  DollarSign,
  Package,
  Calendar,
  Layers,
  ArrowUpRight,
} from 'lucide-react';
import { Order, Product, Category, UserRole } from '../types/pos';
import { dateRange } from '../utils/dateRange';
import { formatPKR } from '../utils/formatCurrency';
import { Button } from './ui/Button';
import { SegmentedControl } from './ui/SegmentedControl';
import { Input, Select } from './ui/Field';

interface ProfitLossViewProps {
  orders: Order[];
  products: Product[];
  categories: Category[];
  userRole: UserRole;
  storeName?: string;
  address?: string;
}

export const ProfitLossView: React.FC<ProfitLossViewProps> = ({
  orders,
  products,
  categories,
  userRole,
  storeName = 'Maltiva Crust',
  address = 'Phase 3 DHA Lahore',
}) => {
  const [dateFilter, setDateFilter] = useState<'today' | 'yesterday' | 'week' | 'month' | 'all' | 'custom'>('month');
  const [customStartDate, setCustomStartDate] = useState('');
  const [customEndDate, setCustomEndDate] = useState('');
  const [paymentFilter, setPaymentFilter] = useState('all');
  const [selectedCategoryId, setSelectedCategoryId] = useState<string>('all');

  if (userRole !== 'admin') {
    return (
      <div className="flex-1 flex items-center justify-center p-8 bg-pos-canvas">
        <div className="pos-panel max-w-md w-full p-6 text-center">
          <div className="w-12 h-12 rounded-md bg-pos-danger-bg text-pos-danger-text flex items-center justify-center mx-auto mb-4">
            <TrendingUp className="w-6 h-6" />
          </div>
          <h2 className="text-base font-bold text-pos-text mb-1">
            Admin Access Required
          </h2>
          <p className="text-xs text-pos-muted">
            The Profit & Loss statement contains confidential raw material costs and business net margins, restricted exclusively to Admin.
          </p>
        </div>
      </div>
    );
  }

  const range = dateRange(dateFilter, customStartDate, customEndDate);

  const filteredOrders = orders.filter(order => {
    if (order.status === 'cancelled' || order.persistenceState !== 'saved' || order.profitIncomplete) return false;
    const time = new Date(order.createdAt).getTime();

    return !range.error && time >= range.start && time < range.end && (paymentFilter === 'all' || (paymentFilter === 'other' ? !['cash', 'card', 'scan'].includes(order.paymentMethod) : order.paymentMethod === paymentFilter));
  });

  const scopedItems = (order: Order) => order.items.filter(item => selectedCategoryId === 'all' || item.categoryId === selectedCategoryId);
  const scopedOrders = filteredOrders.filter(order => scopedItems(order).length > 0);

  // Aggregate items sold from filtered orders
  interface ItemAgg {
    productId: string;
    productName: string;
    categoryName: string;
    quantity: number;
    totalRevenue: number;
    totalCostPaisa: number;
    avgSellingPrice: number;
    avgCostPrice: number;
    grossProfit: number;
    profitMarginPercent: number;
  }

  const itemMap: { [id: string]: ItemAgg } = {};

  filteredOrders.forEach(order => {
    const refundItemsByOrderItem = new Map<string, { qty: number; netRev: number; restockedCost: number }>();
    for (const refund of order.refunds ?? []) {
      for (const ri of refund.items) {
        const prev = refundItemsByOrderItem.get(ri.orderItemId) ?? { qty: 0, netRev: 0, restockedCost: 0 };
        refundItemsByOrderItem.set(ri.orderItemId, {
          qty: prev.qty + ri.quantity,
          netRev: prev.netRev + ri.netRevenuePaisa,
          restockedCost: prev.restockedCost + (ri.stockDisposition === 'restock' ? (ri.costPaisa ?? 0) : 0),
        });
      }
    }

    order.items.forEach(it => {
      const categoryId = it.categoryId;

      if (selectedCategoryId !== 'all' && categoryId !== selectedCategoryId) {
        return;
      }

      const rawUnitCost = it.unitCostPaisa ?? 0;
      const refStats = refundItemsByOrderItem.get(it.id);
      const netQty = Math.max(0, it.quantity - (refStats?.qty ?? it.refundedQuantity ?? 0));
      const netRev = Math.max(0, (it.netRevenuePaisa ?? it.totalPricePaisa) - (refStats?.netRev ?? 0));
      const netCost = Math.max(0, (it.totalCostPaisa ?? 0) - (refStats?.restockedCost ?? 0));

      if (!itemMap[it.productId]) {
        itemMap[it.productId] = {
          productId: it.productId,
          productName: it.productName,
          categoryName: it.categoryName || 'General',
          quantity: 0,
          totalRevenue: 0,
          totalCostPaisa: 0,
          avgSellingPrice: it.unitPricePaisa,
          avgCostPrice: rawUnitCost,
          grossProfit: 0,
          profitMarginPercent: 0,
        };
      }

      itemMap[it.productId].quantity += netQty;
      itemMap[it.productId].totalRevenue += netRev;
      itemMap[it.productId].totalCostPaisa += netCost;
    });
  });

  const itemsList: ItemAgg[] = Object.values(itemMap).map(item => {
    const grossProfit = item.totalRevenue - item.totalCostPaisa;
    const profitMarginPercent = item.totalRevenue > 0 ? (grossProfit / item.totalRevenue) * 100 : 0;
    return {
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
      'Units Sold',
      'Customer Selling Price (PKR)',
      'Raw Material Cost (PKR)',
      'Profit Per Unit (PKR)',
      'Total Revenue (PKR)',
      'Total Raw Cost (PKR)',
      'Net Profit (PKR)',
      'Margin %',
    ];

    // Only user-entered text needs formula protection; preserve signed money as numbers.
    const safeText = (text: string) => /^[\s]*[=+@-]/.test(text) ? "'" + text : text;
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

    const escape = (value: string | number) => {
      const text = String(value);
      return '"' + text.replace(/"/g, '""') + '"';
    };
    const csvContent = [headers, ...rows].map(row => row.map(escape).join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob(['\uFEFF', csvContent], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `maltiva_profit_loss_${dateFilter}_${Date.now()}.csv`;
    document.body.appendChild(link);
    try { link.click(); } finally { link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000); }

  };

  return (
    <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-5 select-none bg-pos-canvas">
      {orders.some(order => order.persistenceState === 'saved' && order.profitIncomplete) &&
        <p role="status" className="text-sm text-pos-warning-text">Some historical sales have missing cost snapshots and are excluded from profit calculations.</p>}
      {/* Top Banner */}
      <div className="pos-panel flex flex-col md:flex-row md:items-center justify-between gap-4 p-4 sm:p-5">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <span className="text-xs font-bold uppercase px-2 py-0.5 rounded bg-pos-selected text-pos-accent">
              Admin Confidential
            </span>
            <span className="text-xs text-pos-muted">
              {[storeName, address].filter(Boolean).join(' • ')}
            </span>
          </div>
          <h1 className="text-xl sm:text-2xl font-bold text-pos-text tracking-tight">
            Profit & Loss Audit
          </h1>
          <p className="text-xs text-pos-muted mt-0.5">
            Sales, raw material cost, and gross margin for the selected period.
          </p>
        </div>

        <div className="flex items-center gap-2 self-start md:self-auto">
          <Button variant="outline" size="compact"
            onClick={() => window.print()}
          >
            <Printer className="w-3.5 h-3.5 text-pos-muted" />
            <span>Print Report</span>
          </Button>

          <Button variant="primary" size="compact"
            onClick={handleExportCSV}
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export CSV</span>
          </Button>
        </div>
      </div>

      {/* Date Filter & Category Selection */}
      <div className="pos-panel p-3 flex flex-wrap items-center justify-between gap-3">
        {/* Date Filters */}
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="text-xs font-bold text-pos-muted mr-1 flex items-center gap-1">
            <Calendar className="w-3.5 h-3.5" />
            <span>Period:</span>
          </span>

          <SegmentedControl
            label="Period"
            wrap
            value={dateFilter}
            onChange={setDateFilter}
            options={[
              { value: 'today', label: 'Today' },
              { value: 'yesterday', label: 'Yesterday' },
              { value: 'week', label: 'Last 7 Days' },
              { value: 'custom', label: 'Custom Dates' },
              { value: 'month', label: 'This Month' },
              { value: 'all', label: 'All Orders' },
            ] as const}
          />
        </div>

        {/* Category Filter */}
        <div className="flex items-center gap-2">
          <span className="text-xs font-bold text-pos-muted">Category:</span>
          <Select size="compact" aria-label="Profit category filter"
            value={selectedCategoryId}
            onChange={e => setSelectedCategoryId(e.target.value)}
          >
            <option value="all">All Categories & Deals</option>
            {categories.map(c => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </Select>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3 text-sm text-pos-secondary">
        <label>Payment <Select size="compact" aria-label="Profit payment filter" value={paymentFilter} onChange={e => setPaymentFilter(e.target.value)} ><option value="all">All Modes</option><option value="cash">Cash</option><option value="card">Card</option><option value="scan">Scan</option><option value="other">Other / Legacy</option></Select></label>
        {dateFilter === 'custom' && <><label>Start date <Input size="compact" type="date" aria-label="Profit start date" value={customStartDate} onChange={e => setCustomStartDate(e.target.value)} /></label><label>End date <Input size="compact" type="date" aria-label="Profit end date" value={customEndDate} onChange={e => setCustomEndDate(e.target.value)} /></label></>}
        {range.error && <p role="alert" className="text-pos-danger-text">{range.error}</p>}
      </div>
      <div id="profit-loss-print-area" className="space-y-6">
        <div aria-label="Revenue by payment method" className="flex flex-wrap gap-5 text-sm text-pos-secondary">
          <span>Revenue excluding tax:</span>
          {(['cash', 'card', 'scan', 'other'] as const).map(method => {
            const matches = (m: string) => (method === 'other' ? !['cash', 'card', 'scan'].includes(m) : m === method);
            const gross = scopedOrders
              .filter(order => matches(order.paymentMethod))
              .reduce((sum, order) => sum + scopedItems(order).reduce((amount, item) => amount + (item.netRevenuePaisa ?? item.totalPricePaisa), 0), 0);
            const refunded = scopedOrders.reduce((sum, order) => {
              const scopedIds = new Set(scopedItems(order).map(i => i.id));
              return sum + (order.refunds ?? [])
                .filter(r => matches(r.payoutMethod))
                .reduce((rs, r) => rs + r.items.filter(ri => scopedIds.has(ri.orderItemId)).reduce((is, ri) => is + ri.netRevenuePaisa, 0), 0);
            }, 0);
            return <p key={method}><span className="capitalize">{method}</span>: <strong>{formatPKR(gross - refunded)}</strong></p>;
          })}
        </div>
        <div className="hidden print:block border-b border-pos-control pb-4">
          <h1 className="text-2xl font-bold text-pos-text">Profit &amp; Loss Audit</h1>
          <p className="text-sm text-pos-secondary">
            {[storeName, address].filter(Boolean).join(' • ')}
          </p>
        </div>

        {/* Primary KPI Metrics Grid */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {/* Total Selling Revenue */}
        <div className="pos-panel p-4 space-y-1.5">
          <span className="text-xs font-bold text-pos-secondary uppercase tracking-normal block">
            Customer Selling Revenue
          </span>
          <p className="text-2xl font-bold text-pos-text tabular-nums tracking-tight">
            {formatPKR(totalRevenue)}
          </p>
          <p className="text-xs text-pos-muted">
            Revenue excluding tax across {scopedOrders.length} orders
          </p>
        </div>

        {/* Total Raw Material Cost */}
        <div className="pos-panel p-4 space-y-1.5">
          <span className="text-xs font-bold text-pos-secondary uppercase tracking-normal block">
            Raw Material Food Cost
          </span>
          <p className="text-2xl font-bold text-pos-danger-text tabular-nums tracking-tight">
            {formatPKR(totalRawCost)}
          </p>
          <p className="text-xs text-pos-muted">
            Raw ingredient expense to prepare items
          </p>
        </div>

        {/* Net Gross Profit */}
        <div className="pos-panel p-4 space-y-1.5">
          <span className="text-xs font-bold text-pos-accent uppercase tracking-normal block">
            Net Gross Profit (PKR)
          </span>
          <p className="text-2xl font-bold text-pos-accent tabular-nums tracking-tight">
            {formatPKR(totalGrossProfit)}
          </p>
          <p className="text-xs text-pos-muted">
            Revenue minus raw material costs
          </p>
        </div>

        {/* Profit Margin % */}
        <div className="pos-panel p-4 space-y-1.5">
          <span className="text-xs font-bold text-pos-secondary uppercase tracking-normal block">
            Overall Profit Margin
          </span>
          <p className="text-2xl font-bold text-pos-text tabular-nums tracking-tight">
            {overallMarginPercent.toFixed(1)}%
          </p>
          <p className="text-xs text-pos-muted">
            Effective gross margin on takeaway menu
          </p>
        </div>
        </div>

        {/* Itemized Profit & Loss Table */}
        <div className="pos-panel overflow-hidden">
        <div className="p-4 border-b border-pos-border flex items-center justify-between">
          <div>
            <h2 className="text-sm font-bold text-pos-text">
              Itemized Profit Margin Breakdown
            </h2>
            <p className="text-xs text-pos-muted mt-0.5">
              Exact raw material cost, selling price, and net profit per item sold
            </p>
          </div>
          <span className="text-xs font-bold text-pos-muted tabular-nums">
            {itemsList.length} menu items sold
          </span>
        </div>

        {itemsList.length === 0 ? (
          <div className="py-12 text-center text-pos-muted text-xs">
            No sales recorded in the selected period.
          </div>
        ) : (
          <div tabIndex={0} role="region" aria-label="Profit breakdown table" className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-pos-inset border-b border-pos-divider text-pos-muted font-semibold uppercase text-xs">
                <tr>
                  <th className="p-4">Dish / Deal Name</th>
                  <th className="p-4">Category</th>
                  <th className="p-4 text-center">Qty Sold</th>
                  <th className="p-4 text-right">Raw Cost (PKR)</th>
                  <th className="p-4 text-right">Selling Price (PKR)</th>
                  <th className="p-4 text-right">Profit / Unit</th>
                  <th className="p-4 text-right">Total Revenue</th>
                  <th className="p-4 text-right">Total Raw Cost</th>
                  <th className="p-4 text-right">Net Profit</th>
                  <th className="p-4 text-center">Margin %</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-pos-divider">
                {itemsList.map(item => {
                  const unitProfit = item.avgSellingPrice - item.avgCostPrice;
                  return (
                    <tr key={item.productId} className="hover:bg-pos-inset/70 transition">
                      <td className="p-4 font-bold text-pos-text">
                        {item.productName}
                      </td>
                      <td className="p-4 text-pos-muted">
                        {item.categoryName}
                      </td>
                      <td className="p-4 text-center font-bold tabular-nums">
                        {item.quantity}
                      </td>
                      <td className="p-4 text-right tabular-nums text-pos-danger-text font-semibold">
                        {formatPKR(item.avgCostPrice)}
                      </td>
                      <td className="p-4 text-right tabular-nums text-pos-text font-semibold">
                        {formatPKR(item.avgSellingPrice)}
                      </td>
                      <td className="p-4 text-right tabular-nums font-bold text-pos-accent">
                        +{formatPKR(unitProfit)}
                      </td>
                      <td className="p-4 text-right tabular-nums font-bold text-pos-text">
                        {formatPKR(item.totalRevenue)}
                      </td>
                      <td className="p-4 text-right tabular-nums text-pos-danger-text">
                        {formatPKR(item.totalCostPaisa)}
                      </td>
                      <td className="p-4 text-right tabular-nums font-bold text-pos-accent">
                        {formatPKR(item.grossProfit)}
                      </td>
                      <td className="p-4 text-center">
                        <span
                          className={`px-2 py-0.5 rounded text-xs font-bold ${
                            item.profitMarginPercent >= 50
                              ? 'bg-pos-success-bg text-pos-success-text'
                              : item.profitMarginPercent >= 30
                              ? 'bg-pos-info-bg text-pos-info-text'
                              : 'bg-pos-warning-bg text-pos-warning-text'
                          }`}
                        >
                          {item.profitMarginPercent.toFixed(1)}%
                        </span>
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
    </div>
  );
};
