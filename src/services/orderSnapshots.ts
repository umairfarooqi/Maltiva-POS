import type Database from 'better-sqlite3';
import type { Order, OrderRefund, OrderRefundItem } from '../types/pos';
import { fromMoneyRow } from './moneyMigration';
import { databaseGeneration } from './databaseGeneration';
import { receiptTimestamp } from '../utils/receiptDateTime';
type Db = InstanceType<typeof Database>;

function mapRefundRows(rows: any[]): Map<string, OrderRefund[]> {
  const byOrder = new Map<string, OrderRefund[]>();
  const seenRefunds = new Map<string, OrderRefund>();
  for (const row of rows) {
    let refund = seenRefunds.get(row.id);
    if (!refund) {
      refund = {
        id: row.id,
        orderId: row.order_id,
        refundNumber: row.refund_number,
        idempotencyKey: row.idempotency_key,
        type: row.type,
        reasonCode: row.reason_code,
        reasonNote: row.reason_note ?? null,
        payoutMethod: row.payout_method,
        subtotalPaisa: row.subtotal_paisa,
        discountPaisa: row.discount_paisa,
        taxPaisa: row.tax_paisa,
        totalPaisa: row.total_paisa,
        netRevenuePaisa: row.net_revenue_paisa,
        restockedCostPaisa: row.restocked_cost_paisa,
        wastedCostPaisa: row.wasted_cost_paisa,
        requestedById: row.requested_by_id,
        requestedByName: row.requested_by_name,
        approvedById: row.approved_by_id,
        approvedByName: row.approved_by_name,
        approvedByRole: row.approved_by_role,
        createdAt: row.created_at,
        businessDate: row.business_date ?? null,
        items: [],
      };
      seenRefunds.set(row.id, refund);
      const group = byOrder.get(row.order_id) || [];
      group.push(refund);
      byOrder.set(row.order_id, group);
    }
    if (row.item_id) {
      const item: OrderRefundItem = {
        id: row.item_id,
        refundId: row.id,
        orderItemId: row.order_item_id,
        productId: row.product_id,
        productName: row.product_name,
        quantity: row.item_quantity,
        unitPricePaisa: row.unit_price_paisa,
        unitCostPaisa: row.unit_cost_paisa,
        subtotalPaisa: row.item_subtotal_paisa,
        discountPaisa: row.item_discount_paisa,
        taxPaisa: row.item_tax_paisa,
        totalPaisa: row.item_total_paisa,
        netRevenuePaisa: row.item_net_revenue_paisa,
        costPaisa: row.item_cost_paisa,
        stockDisposition: row.stock_disposition,
      };
      refund.items.push(item);
    }
  }
  return byOrder;
}

const REFUND_JOIN_SQL = `SELECT r.*,
  i.id AS item_id, i.order_item_id, i.product_id, i.product_name,
  i.quantity AS item_quantity, i.unit_price_paisa, i.unit_cost_paisa,
  i.subtotal_paisa AS item_subtotal_paisa, i.discount_paisa AS item_discount_paisa,
  i.tax_paisa AS item_tax_paisa, i.total_paisa AS item_total_paisa,
  i.net_revenue_paisa AS item_net_revenue_paisa, i.cost_paisa AS item_cost_paisa,
  i.stock_disposition
  FROM order_refunds r
  LEFT JOIN order_refund_items i ON i.refund_id = r.id`;

export function loadOrderRefunds(db: Db, orderId: string): OrderRefund[] {
  const rows = db.prepare(`${REFUND_JOIN_SQL} WHERE r.order_id = ? ORDER BY r.created_at ASC, r.rowid ASC, i.rowid ASC`).all(orderId) as any[];
  return mapRefundRows(rows).get(orderId) || [];
}

export function orderSnapshot(raw: any, itemRows: any[], tendered: number | null | undefined, generation: string, refunds: OrderRefund[] = []): Order {
  const row = fromMoneyRow('orders', raw);
  const { refunded_paisa: refundedPaisaCol, refund_count: refundCountCol, ...cleanRow } = row;
  return {
    ...cleanRow,
    createdAt: receiptTimestamp(row.createdAt),
    refundedPaisa: refundedPaisaCol ?? 0,
    refundCount: refundCountCol ?? 0,
    refunds,
    databaseGeneration: generation,
    idempotencyKey: row.idempotency_key,
    items: itemRows.map(rawItem => {
      const item = fromMoneyRow('order_items', rawItem);
      const { refunded_quantity: refundedQtyCol, refunded_paisa: itemRefundedPaisaCol, ...cleanItem } = item;
      return {
        ...cleanItem,
        refundedQuantity: refundedQtyCol ?? 0,
        refundedPaisa: itemRefundedPaisaCol ?? 0,
        selectedVariations: JSON.parse(item.selectedVariations || '[]'),
        bundledProducts: JSON.parse(item.bundledProducts || '[]'),
      };
    }),
    cashTenderedPaisa: tendered,
    taxInclusive: Boolean(row.taxInclusive),
    profitIncomplete: Boolean(row.profitIncomplete),
    synced: true,
    persistenceState: 'saved',
  };
}

/** Four SELECTs when no refunds exist (+1 joined SELECT when refunds exist), independent of history size. One read snapshot keeps all ledgers consistent. */
export function loadOrderHistory(db: Db): Order[] {
  return db.transaction(() => {
    const orders = db.prepare('SELECT * FROM orders ORDER BY createdAt DESC,rowid DESC').all() as any[];
    const items = new Map<string, any[]>();
    for (const item of db.prepare('SELECT * FROM order_items ORDER BY rowid').all() as any[]) {
      const group = items.get(item.orderId) || []; group.push(item); items.set(item.orderId, group);
    }
    const cash = new Map<string, number | null>();
    for (const payment of db.prepare("SELECT order_id,tendered_paisa FROM payments WHERE method='cash' AND tendered_paisa IS NOT NULL ORDER BY rowid").all() as any[]) {
      if (!cash.has(payment.order_id)) cash.set(payment.order_id, payment.tendered_paisa);
    }
    const refundsByOrder = orders.some(row => (row.refund_count ?? 0) > 0)
      ? mapRefundRows(db.prepare(`${REFUND_JOIN_SQL} ORDER BY r.created_at ASC, r.rowid ASC, i.rowid ASC`).all() as any[])
      : new Map<string, OrderRefund[]>();
    const generation = databaseGeneration(db);
    return orders.map(row => orderSnapshot(row, items.get(row.id) || [], cash.get(row.id), generation, refundsByOrder.get(row.id) || []));
  }).deferred();
}
