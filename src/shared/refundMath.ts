import type { Order, RefundPayoutMethod, RefundReasonCode, StockDisposition, UserRole } from '../types/pos';
import { allocate, integer, roundRatio, safe } from './money';

export const REFUND_REASONS: Array<{ code: RefundReasonCode; label: string }> = [
  { code: 'wrong_item', label: 'Wrong item prepared / served' },
  { code: 'food_quality', label: 'Food quality / cold / damaged' },
  { code: 'customer_changed_mind', label: 'Customer changed mind' },
  { code: 'kitchen_delay', label: 'Kitchen delay' },
  { code: 'cashier_mistake', label: 'Cashier entry mistake' },
  { code: 'other', label: 'Other reason' },
];

export const REFUND_PAYOUT_METHODS: RefundPayoutMethod[] = ['cash', 'card', 'scan', 'online'];

const ROLE_RANK: Record<UserRole, number> = {
  cashier: 1,
  manager: 2,
  admin: 3,
};

export function hasRefundPermission(role: UserRole | undefined | null, requiredRole: UserRole = 'manager'): boolean {
  if (!role || !(role in ROLE_RANK)) return false;
  return ROLE_RANK[role] >= (ROLE_RANK[requiredRole] ?? ROLE_RANK.manager);
}

export interface RefundLineRequest {
  orderItemId: string;
  quantity: number;
  stockDisposition: StockDisposition;
}

export interface ComputedRefundLine {
  orderItemId: string;
  productId: string;
  productName: string;
  quantity: number;
  unitPricePaisa: number;
  unitCostPaisa: number;
  subtotalPaisa: number;
  discountPaisa: number;
  taxPaisa: number;
  totalPaisa: number;
  netRevenuePaisa: number;
  costPaisa: number;
  stockDisposition: StockDisposition;
}

export interface RefundPreview {
  type: 'full' | 'partial';
  items: ComputedRefundLine[];
  subtotalPaisa: number;
  discountPaisa: number;
  taxPaisa: number;
  totalPaisa: number;
  netRevenuePaisa: number;
  restockedCostPaisa: number;
  wastedCostPaisa: number;
  totalRemainingQuantityAfter: number;
  orderFullyRefunded: boolean;
}

export function itemPaidShares(order: Pick<Order, 'items' | 'discountPaisa' | 'taxPaisa' | 'totalPaisa' | 'taxInclusive'>) {
  const itemPrices = order.items.map(i => integer(i.totalPricePaisa, 'Line price'));
  const hasStoredDiscounts = order.items.every(i => typeof i.lineDiscountPaisa === 'number');
  const itemDiscounts = hasStoredDiscounts
    ? order.items.map(i => integer(i.lineDiscountPaisa!, 'Line discount'))
    : allocate(integer(order.discountPaisa ?? 0, 'Order discount'), itemPrices);
  const postDiscounts = order.items.map((item, idx) => Math.max(0, item.totalPricePaisa - itemDiscounts[idx]));
  const itemTaxes = allocate(integer(order.taxPaisa ?? 0, 'Order tax'), postDiscounts);

  let itemTotalPaid = order.items.map((_, idx) =>
    order.taxInclusive ? postDiscounts[idx] : safe(BigInt(postDiscounts[idx]) + BigInt(itemTaxes[idx]))
  );
  const sumPaid = itemTotalPaid.reduce((sum, val) => sum + val, 0);
  if (sumPaid !== order.totalPaisa) {
    itemTotalPaid = allocate(integer(order.totalPaisa, 'Order total'), postDiscounts);
  }

  const itemNetRevenues = order.items.map((item, idx) => {
    if (typeof item.netRevenuePaisa === 'number') return integer(item.netRevenuePaisa, 'Line net revenue');
    return order.taxInclusive ? Math.max(0, itemTotalPaid[idx] - itemTaxes[idx]) : postDiscounts[idx];
  });

  return order.items.map((item, idx) => ({
    orderItemId: item.id,
    totalPaidPaisa: itemTotalPaid[idx],
    netRevenuePaisa: itemNetRevenues[idx],
    discountPaisa: itemDiscounts[idx],
    taxPaisa: Math.max(0, itemTotalPaid[idx] - itemNetRevenues[idx]),
    totalCostPaisa: integer(item.totalCostPaisa ?? 0, 'Line cost'),
  }));
}

function cumulativeShare(totalAmount: number, targetQty: number, totalQty: number): number {
  if (targetQty <= 0) return 0;
  if (targetQty >= totalQty) return totalAmount;
  return safe(roundRatio(BigInt(totalAmount) * BigInt(targetQty), BigInt(totalQty)));
}

export function computeRefundPreview(order: Order, requestedLines: RefundLineRequest[]): RefundPreview {
  if (!Array.isArray(requestedLines) || requestedLines.length === 0) {
    throw Object.assign(new Error('Select at least one item to refund.'), { status: 400 });
  }
  const shares = itemPaidShares(order);
  const seenItemIds = new Set<string>();
  const computedLines: ComputedRefundLine[] = [];
  const requestedQtyByItem = new Map<string, number>();
  const previouslyRefundedRevenue = new Map<string, number>();
  for (const refund of order.refunds ?? []) {
    for (const item of refund.items) {
      previouslyRefundedRevenue.set(item.orderItemId, (previouslyRefundedRevenue.get(item.orderItemId) ?? 0) + item.netRevenuePaisa);
    }
  }

  for (const req of requestedLines) {
    if (!req || typeof req.orderItemId !== 'string' || !req.orderItemId.trim()) {
      throw Object.assign(new Error('Invalid refund item reference.'), { status: 400 });
    }
    if (seenItemIds.has(req.orderItemId)) {
      throw Object.assign(new Error('Duplicate item in refund request.'), { status: 400 });
    }
    seenItemIds.add(req.orderItemId);

    if (!Number.isSafeInteger(req.quantity) || req.quantity <= 0) {
      throw Object.assign(new Error('Refund quantity must be a positive whole number.'), { status: 400 });
    }
    if (req.stockDisposition !== 'restock' && req.stockDisposition !== 'waste') {
      throw Object.assign(new Error('Choose Restock or Waste for each returned item.'), { status: 400 });
    }

    const itemIdx = order.items.findIndex(i => i.id === req.orderItemId);
    if (itemIdx < 0) {
      throw Object.assign(new Error('Refund item does not belong to this order.'), { status: 400 });
    }
    const item = order.items[itemIdx];
    const share = shares[itemIdx];
    const alreadyQty = item.refundedQuantity ?? 0;
    const remainingQty = item.quantity - alreadyQty;
    if (remainingQty <= 0) {
      throw Object.assign(new Error(`${item.productName} has already been fully refunded.`), { status: 409 });
    }
    if (req.quantity > remainingQty) {
      throw Object.assign(
        new Error(`Cannot refund ${req.quantity}x ${item.productName}; only ${remainingQty} remaining.`),
        { status: 409 },
      );
    }
    requestedQtyByItem.set(item.id, req.quantity);

    const nextQty = alreadyQty + req.quantity;
    const isFinalUnits = nextQty === item.quantity;
    const alreadyPaid = item.refundedPaisa ?? cumulativeShare(share.totalPaidPaisa, alreadyQty, item.quantity);
    const totalPaisa = isFinalUnits
      ? Math.max(0, share.totalPaidPaisa - alreadyPaid)
      : Math.max(0, cumulativeShare(share.totalPaidPaisa, nextQty, item.quantity) - alreadyPaid);

    // Allocate net revenue within the amount actually paid back. Quantity rounding can produce a zero-paisa step.
    const prevNetRev = previouslyRefundedRevenue.get(item.id) ?? cumulativeShare(share.netRevenuePaisa, alreadyPaid, share.totalPaidPaisa);
    const nextNetRev = cumulativeShare(share.netRevenuePaisa, alreadyPaid + totalPaisa, share.totalPaidPaisa);
    const netRevenuePaisa = Math.min(totalPaisa, Math.max(0, nextNetRev - prevNetRev));
    const taxPaisa = Math.max(0, totalPaisa - netRevenuePaisa);

    const prevDiscount = cumulativeShare(share.discountPaisa, alreadyQty, item.quantity);
    const nextDiscount = cumulativeShare(share.discountPaisa, nextQty, item.quantity);
    const discountPaisa = Math.max(0, nextDiscount - prevDiscount);

    const subtotalPaisa = safe(
      BigInt(netRevenuePaisa) + BigInt(order.taxInclusive ? taxPaisa : 0) + BigInt(discountPaisa),
    );

    const prevCost = cumulativeShare(share.totalCostPaisa, alreadyQty, item.quantity);
    const nextCost = cumulativeShare(share.totalCostPaisa, nextQty, item.quantity);
    const costPaisa = Math.max(0, nextCost - prevCost);

    computedLines.push({
      orderItemId: item.id,
      productId: item.productId,
      productName: item.productName,
      quantity: req.quantity,
      unitPricePaisa: item.unitPricePaisa,
      unitCostPaisa: item.unitCostPaisa ?? 0,
      subtotalPaisa,
      discountPaisa,
      taxPaisa,
      totalPaisa,
      netRevenuePaisa,
      costPaisa,
      stockDisposition: req.stockDisposition,
    });
  }

  const totalRemainingQuantityAfter = order.items.reduce((sum, item) => {
    const already = item.refundedQuantity ?? 0;
    const nowRefunding = requestedQtyByItem.get(item.id) ?? 0;
    return sum + Math.max(0, item.quantity - already - nowRefunding);
  }, 0);

  const subtotalPaisa = computedLines.reduce((sum, l) => sum + l.subtotalPaisa, 0);
  const discountPaisa = computedLines.reduce((sum, l) => sum + l.discountPaisa, 0);
  const taxPaisa = computedLines.reduce((sum, l) => sum + l.taxPaisa, 0);
  const totalPaisa = computedLines.reduce((sum, l) => sum + l.totalPaisa, 0);
  const netRevenuePaisa = computedLines.reduce((sum, l) => sum + l.netRevenuePaisa, 0);
  const restockedCostPaisa = computedLines
    .filter(l => l.stockDisposition === 'restock')
    .reduce((sum, l) => sum + l.costPaisa, 0);
  const wastedCostPaisa = computedLines
    .filter(l => l.stockDisposition === 'waste')
    .reduce((sum, l) => sum + l.costPaisa, 0);

  const isFreshFullRefund = (order.refundCount ?? 0) === 0 && totalRemainingQuantityAfter === 0;

  return {
    type: isFreshFullRefund ? 'full' : 'partial',
    items: computedLines,
    subtotalPaisa,
    discountPaisa,
    taxPaisa,
    totalPaisa,
    netRevenuePaisa,
    restockedCostPaisa,
    wastedCostPaisa,
    totalRemainingQuantityAfter,
    orderFullyRefunded: totalRemainingQuantityAfter === 0,
  };
}

export function orderRefundedPaisa(order: Pick<Order, 'refundedPaisa' | 'refunds'>): number {
  if (typeof order.refundedPaisa === 'number') return order.refundedPaisa;
  return (order.refunds ?? []).reduce((sum, r) => sum + r.totalPaisa, 0);
}

export function orderNetTotalPaisa(order: Pick<Order, 'totalPaisa' | 'refundedPaisa' | 'refunds'>): number {
  return Math.max(0, order.totalPaisa - orderRefundedPaisa(order));
}

export function orderNetRevenuePaisa(order: Pick<Order, 'netRevenuePaisa' | 'refunds'>): number {
  const refundedNet = (order.refunds ?? []).reduce((sum, r) => sum + r.netRevenuePaisa, 0);
  return Math.max(0, (order.netRevenuePaisa ?? 0) - refundedNet);
}

export function orderNetCostPaisa(order: Pick<Order, 'totalCostPaisa' | 'refunds'>): number {
  const restockedCost = (order.refunds ?? []).reduce((sum, r) => sum + (r.restockedCostPaisa ?? 0), 0);
  return Math.max(0, (order.totalCostPaisa ?? 0) - restockedCost);
}

export function orderNetProfitPaisa(order: Pick<Order, 'netRevenuePaisa' | 'totalCostPaisa' | 'refunds'>): number {
  return orderNetRevenuePaisa(order) - orderNetCostPaisa(order);
}
