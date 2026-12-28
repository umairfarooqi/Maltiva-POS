import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { Order, OrderRefund, RefundPayoutMethod, RefundReasonCode, UserRole } from '../types/pos';
import { computeRefundPreview, hasRefundPermission, ORDER_CORRECTION_REASON, REFUND_PAYOUT_METHODS, REFUND_REASONS, refundReasonLabel } from '../shared/refundMath';
import { businessDate, DEFAULT_STORE_TIME_ZONE } from '../shared/businessDate';
import { databaseGeneration } from './databaseGeneration';
import type { AccountLockouts } from './accountLockouts';

type Db = InstanceType<typeof Database>;

function problem(message: string, status = 400, code?: string): never {
  throw Object.assign(new Error(message), { status, recoveryCode: code });
}

export interface ApproverSummary {
  id: string;
  name: string;
  username: string;
  role: UserRole;
}

export function requiredVoidPermission(db: Db): UserRole {
  const row = db.prepare("SELECT value FROM settings WHERE key='voidOrderPermission'").get() as { value?: string } | undefined;
  return row?.value === 'admin' || row?.value === 'manager' || row?.value === 'cashier' ? row.value : 'manager';
}

export function getEligibleApprovers(db: Db): { requiredRole: UserRole; approvers: ApproverSummary[] } {
  const requiredRole = requiredVoidPermission(db);
  const users = db.prepare('SELECT id, name, username, role FROM users WHERE active = 1 ORDER BY name ASC').all() as ApproverSummary[];
  return {
    requiredRole,
    approvers: users.filter(u => hasRefundPermission(u.role, requiredRole)),
  };
}

export interface RefundRequestInput {
  scope?: 'full' | 'partial';
  items: Array<{ orderItemId: string; quantity: number; stockDisposition: 'restock' | 'waste' }>;
  reasonCode: RefundReasonCode;
  reasonNote?: string;
  payoutMethod: RefundPayoutMethod;
  expectedRefundCount: number;
  databaseGeneration?: string;
  managerOverride?: {
    userId?: string;
    username?: string;
    pin?: string;
    password?: string;
  };
}

export interface ApproverIdentity {
  id: string;
  name: string;
  role: UserRole;
}

export function authorizeRefundActor(
  db: Db,
  caller: { id: string; name: string; role: UserRole },
  override: RefundRequestInput['managerOverride'],
  lockouts: AccountLockouts,
  verifySecret: (stored: string | null | undefined, input: string) => boolean,
): ApproverIdentity {
  const requiredRole = requiredVoidPermission(db);
  if (hasRefundPermission(caller.role, requiredRole)) {
    return { id: caller.id, name: caller.name, role: caller.role };
  }

  if (!override || typeof override !== 'object') {
    problem(`Manager approval (${requiredRole} or higher) is required for refunds.`, 403, 'MANAGER_APPROVAL_REQUIRED');
  }

  const userId = typeof override.userId === 'string' ? override.userId.trim() : '';
  const username = typeof override.username === 'string' ? override.username.trim().toLowerCase() : '';
  const secret = typeof override.pin === 'string' && override.pin.length > 0
    ? override.pin
    : typeof override.password === 'string' ? override.password : '';

  if ((!userId && !username) || !secret) {
    problem('Select an approver and enter their PIN or password.', 400, 'MANAGER_APPROVAL_REQUIRED');
  }

  const target = (userId
    ? db.prepare('SELECT * FROM users WHERE id = ? AND active = 1').get(userId)
    : db.prepare('SELECT * FROM users WHERE lower(username) = ? AND active = 1').get(username)) as any;

  const lockKey = lockouts.key(target?.id, userId || username);
  if (lockouts.isLocked(lockKey)) {
    problem('Too many incorrect approval attempts. Wait 5 minutes or ask an administrator.', 429, 'APPROVAL_LOCKED');
  }

  if (!target || !hasRefundPermission(target.role, requiredRole)) {
    lockouts.fail(lockKey);
    problem(`Selected user cannot approve refunds (requires ${requiredRole}).`, 403, 'INSUFFICIENT_APPROVER_ROLE');
  }

  const valid = verifySecret(target.pin, secret) || verifySecret(target.password, secret);
  if (!valid) {
    lockouts.fail(lockKey);
    problem('Invalid manager PIN or password.', 403, 'INVALID_APPROVAL_CREDENTIALS');
  }

  lockouts.clear(lockKey);
  return { id: target.id, name: target.name, role: target.role };
}

export function executeRefund(
  db: Db,
  orderId: string,
  input: RefundRequestInput,
  idempotencyKey: string,
  caller: { id: string; name: string; role: UserRole },
  approver: ApproverIdentity,
  loadOrderFn: (id: string) => Order | undefined,
  correction = false,
): { refund: OrderRefund; order: Order; idempotentReplay: boolean } {
  if (!orderId || typeof orderId !== 'string' || orderId.length > 200) {
    problem('Invalid order reference.');
  }
  if (!idempotencyKey || typeof idempotencyKey !== 'string' || !idempotencyKey.trim() || idempotencyKey.length > 200) {
    problem('An idempotency key is required for refunds.');
  }
  const validReasonCodes = new Set(REFUND_REASONS.map(r => r.code));
  if (!input || (!correction && !validReasonCodes.has(input.reasonCode))) {
    problem('Select a valid refund reason.');
  }
  if (input.scope !== undefined && input.scope !== 'full' && input.scope !== 'partial') {
    problem('Choose a full or partial refund.');
  }
  const reasonNote = typeof input.reasonNote === 'string' ? input.reasonNote.trim().slice(0, 500) : '';
  if (!correction && !REFUND_PAYOUT_METHODS.includes(input.payoutMethod)) {
    problem('Select a valid refund payout method.');
  }
  if (!Number.isSafeInteger(input.expectedRefundCount) || input.expectedRefundCount < 0) {
    problem('Open the saved receipt before recording a refund.');
  }

  const run = db.transaction(() => {
    const existingRefund = db.prepare('SELECT id, order_id FROM order_refunds WHERE idempotency_key = ?').get(idempotencyKey) as { id: string; order_id: string } | undefined;
    if (existingRefund) {
      if (existingRefund.order_id !== orderId) {
        problem('Idempotency key was already used for a different order refund.', 409);
      }
      const order = loadOrderFn(orderId)!;
      const refund = order.refunds?.find(r => r.id === existingRefund.id);
      if (!refund) problem('Refund record could not be loaded.', 500);
      return { refund, order, idempotentReplay: true };
    }

    const generation = databaseGeneration(db);
    if (input.databaseGeneration && input.databaseGeneration !== generation) {
      problem('The database was restored or changed. Reload receipts before refunding.', 409, 'DATABASE_CHANGED');
    }

    const order = loadOrderFn(orderId);
    if (!order) {
      problem('Saved order not found.', 404);
    }
    if (input.expectedRefundCount !== (order.refundCount ?? 0)) {
      problem('This receipt has a newer refund. Reopen it and check the refund history before trying again.', 409, 'RECEIPT_CHANGED');
    }
    if (order.status === 'cancelled') {
      problem('Cancelled orders cannot be refunded.', 409);
    }
    if (order.status === 'refunded') {
      problem('This order has already been fully refunded.', 409);
    }

    const createdAt = new Date().toISOString();
    const settingsRows = db.prepare("SELECT key, value FROM settings WHERE key IN ('timezone', 'day_cutoff_hour')").all() as Array<{ key: string; value: string }>;
    const settingsMap = Object.fromEntries(settingsRows.map(r => [r.key, r.value]));
    const zone = settingsMap.timezone || DEFAULT_STORE_TIME_ZONE;
    const cutoff = Number(settingsMap.day_cutoff_hour || 0);
    const bDate = businessDate(new Date(createdAt), zone, cutoff);

    let payoutMethod = input.payoutMethod;
    let lines = input.items;
    if (correction) {
      if ((order.businessDate || businessDate(new Date(order.createdAt), zone, cutoff)) !== bDate) {
        problem('Only orders from today can be corrected. Use Refund / Return for older orders.', 409, 'CORRECTION_NOT_ALLOWED');
      }
      // Money goes back the way it came in, so the drawer and card totals stay right.
      payoutMethod = order.paymentMethod as RefundPayoutMethod;
      if (!REFUND_PAYOUT_METHODS.includes(payoutMethod)) {
        problem('This payment type cannot be corrected. Use Refund / Return instead.', 409, 'CORRECTION_NOT_ALLOWED');
      }
      // A wrongly punched item was never made, so it returns to stock unless the dish was deleted.
      const productFor = db.prepare('SELECT 1 FROM products WHERE id = (SELECT productId FROM order_items WHERE id = ? AND orderId = ?)');
      lines = lines.map(line => ({ ...line, stockDisposition: productFor.get(line.orderItemId, order.id) ? 'restock' : 'waste' }));
    }
    const preview = computeRefundPreview(order, lines);
    if (correction && preview.orderFullyRefunded) {
      problem('A correction must leave at least one item. Use Refund / Return to cancel the whole order.', 409, 'CORRECTION_NOT_ALLOWED');
    }
    if (input.scope === 'full' && !preview.orderFullyRefunded) {
      problem('A full refund must include all remaining items.');
    }
    if (input.scope === 'partial' && preview.orderFullyRefunded) {
      problem('Choose Full Remaining Refund to refund all remaining items.');
    }
    const nextRefundedPaisa = (order.refundedPaisa ?? 0) + preview.totalPaisa;
    if (nextRefundedPaisa > order.totalPaisa) {
      problem('Refund total exceeds the remaining refundable balance on this order.', 409);
    }

    const nextSeq = (order.refundCount ?? 0) + 1;
    const refundNumber = `RF-${order.orderNumber.replace(/^#/, '')}-${nextSeq}`;
    const refundId = randomUUID();

    db.prepare(`
      INSERT INTO order_refunds (
        id, order_id, refund_number, idempotency_key, type, reason_code, reason_note,
        payout_method, subtotal_paisa, discount_paisa, tax_paisa, total_paisa,
        net_revenue_paisa, restocked_cost_paisa, wasted_cost_paisa,
        requested_by_id, requested_by_name, approved_by_id, approved_by_name, approved_by_role,
        created_at, business_date
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(
      refundId, order.id, refundNumber, idempotencyKey, preview.type, input.reasonCode, reasonNote || null,
      payoutMethod, preview.subtotalPaisa, preview.discountPaisa, preview.taxPaisa, preview.totalPaisa,
      preview.netRevenuePaisa, preview.restockedCostPaisa, preview.wastedCostPaisa,
      caller.id, caller.name, approver.id, approver.name, approver.role,
      createdAt, bDate,
    );

    const insertRefundItem = db.prepare(`
      INSERT INTO order_refund_items (
        id, refund_id, order_item_id, product_id, product_name, quantity,
        unit_price_paisa, unit_cost_paisa, subtotal_paisa, discount_paisa, tax_paisa,
        total_paisa, net_revenue_paisa, cost_paisa, stock_disposition
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `);
    const updateOrderItem = db.prepare(`
      UPDATE order_items
      SET refunded_quantity = refunded_quantity + ?, refunded_paisa = refunded_paisa + ?
      WHERE id = ? AND orderId = ?
    `);

    const reasonLabel = refundReasonLabel(input.reasonCode);
    const logReason = `${refundNumber} (${order.orderNumber}): ${reasonLabel}${reasonNote ? ` - ${reasonNote}` : ''}`;

    for (const line of preview.items) {
      insertRefundItem.run(
        randomUUID(), refundId, line.orderItemId, line.productId, line.productName, line.quantity,
        line.unitPricePaisa, line.unitCostPaisa, line.subtotalPaisa, line.discountPaisa, line.taxPaisa,
        line.totalPaisa, line.netRevenuePaisa, line.costPaisa, line.stockDisposition,
      );
      updateOrderItem.run(line.quantity, line.totalPaisa, line.orderItemId, order.id);

      const prod = db.prepare('SELECT stockQuantity FROM products WHERE id = ?').get(line.productId) as { stockQuantity: number } | undefined;
      if (line.stockDisposition === 'restock') {
        if (!prod) {
          problem(`${line.productName} has been removed from the menu. Select Waste to refund it without restocking.`, 409, 'RESTOCK_ITEM_REMOVED');
        }
        db.prepare('UPDATE products SET stockQuantity = stockQuantity + ? WHERE id = ?').run(line.quantity, line.productId);
        db.prepare("INSERT INTO stock_movements (id, product_id, delta, type, ref, user_id, created_at) VALUES (?,?,?,'return',?,?,?)")
          .run(randomUUID(), line.productId, line.quantity, refundId, approver.id, createdAt);
        db.prepare(`INSERT INTO inventory_logs (id, productId, productName, previousStock, changeAmount, newStock, type, reason, userId, userName, timestamp)
            VALUES (?,?,?,?,?,?,'restock',?,?,?,?)`)
          .run(randomUUID(), line.productId, line.productName, prod.stockQuantity, line.quantity, prod.stockQuantity + line.quantity,
            logReason, approver.id, approver.name, createdAt);
      } else {
        const currentStock = prod?.stockQuantity ?? 0;
        db.prepare(`INSERT INTO inventory_logs (id, productId, productName, previousStock, changeAmount, newStock, type, reason, userId, userName, timestamp)
          VALUES (?,?,?,?,?,?,'waste',?,?,?,?)`)
          .run(randomUUID(), line.productId, line.productName, currentStock, 0, currentStock,
            `Waste · ${logReason}`, approver.id, approver.name, createdAt);
      }
    }

    db.prepare(`
      INSERT INTO payments (id, order_id, method, amount_paisa, tendered_paisa, reference, created_at)
      VALUES (?,?,?,?,?,?,?)
    `).run(randomUUID(), order.id, payoutMethod, -preview.totalPaisa, null, refundNumber, createdAt);

    const nextStatus = preview.orderFullyRefunded ? 'refunded' : 'partially_refunded';
    db.prepare(`
      UPDATE orders
      SET refunded_paisa = ?, refund_count = refund_count + 1, status = ?
      WHERE id = ?
    `).run(nextRefundedPaisa, nextStatus, order.id);

    const updatedOrder = loadOrderFn(order.id)!;
    const savedRefund = updatedOrder.refunds?.find(r => r.id === refundId);
    if (!savedRefund) problem('Refund record could not be loaded after commit.', 500);

    return { refund: savedRefund, order: updatedOrder, idempotentReplay: false };
  });

  return run.immediate();
}

/** Lowers or removes wrongly punched items on a same-day order. Any till user may do it; the record names them. */
export function executeCorrection(
  db: Db,
  orderId: string,
  body: any,
  idempotencyKey: string,
  caller: { id: string; name: string; role: UserRole },
  loadOrderFn: (id: string) => Order | undefined,
) {
  // Only items and quantities come from the request. Reason, payout and stock handling are fixed by the server.
  const items = (Array.isArray(body?.items) ? body.items : []).map((line: any) => {
    if (typeof line?.orderItemId !== 'string') problem('Invalid order item.');
    return { orderItemId: line.orderItemId, quantity: line.quantity, stockDisposition: 'restock' as const };
  });
  return executeRefund(db, orderId, {
    items, reasonCode: ORDER_CORRECTION_REASON, payoutMethod: 'cash',
    expectedRefundCount: body?.expectedRefundCount, databaseGeneration: body?.databaseGeneration,
  }, idempotencyKey, caller, { id: caller.id, name: caller.name, role: caller.role }, loadOrderFn, true);
}
