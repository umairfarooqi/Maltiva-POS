import type { Order, OrderRefund } from '../types/pos';
import { dateRange, isInReportRange } from './dateRange';

export const reportPaymentMethods = ['cash', 'card', 'scan', 'other'] as const;
type ReportPaymentMethod = typeof reportPaymentMethods[number];
export type ReportPaymentFilter = ReportPaymentMethod | 'all';

export function reportPaymentMethod(method: string): ReportPaymentMethod {
  return method === 'cash' || method === 'card' || method === 'scan' ? method : 'other';
}

export function matchesReportPayment(filter: ReportPaymentFilter, method: string): boolean {
  return filter === 'all' || reportPaymentMethod(method) === filter;
}

export function reportActivity(orders: Order[], range: ReturnType<typeof dateRange>) {
  const activity: Array<{ order: Order; saleInRange: boolean; refunds: OrderRefund[] }> = [];
  if (range.error) return activity;
  for (const order of orders) {
    if (order.persistenceState !== 'saved' || order.status === 'cancelled') continue;
    const saleInRange = isInReportRange(order, range);
    const refunds = (order.refunds ?? []).filter(refund => isInReportRange(refund, range));
    if (saleInRange || refunds.length) activity.push({ order, saleInRange, refunds });
  }
  return activity;
}
