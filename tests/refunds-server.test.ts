// @vitest-environment node
import Database from 'better-sqlite3';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isolatedServer } from './helpers/isolated-server';
import { reviewSale, saleFixture } from './helpers/sale-fixtures';
import { computeRefundPreview } from '../src/shared/refundMath';
import { computeTotals } from '../src/shared/money';
import type { Order } from '../src/types/pos';

describe('refund math and server API', () => {
  it('computes exact partial refunds across multiple steps with zero rounding drift', () => {
    for (const taxInclusive of [false, true]) {
      const lines = [
        { unitPricePaisa: 33333, unitCostPaisa: 15000, quantity: 3 },
        { unitPricePaisa: 17500, unitCostPaisa: 8000, quantity: 2 },
      ];
      const totals = computeTotals(lines, { taxBp: 1600, taxInclusive, discountPaisa: 5000 });
      const baseOrder: Order = {
        ...saleFixture('math'),
        taxBp: 1600,
        taxInclusive,
        subtotalPaisa: totals.subtotalPaisa,
        discountPaisa: totals.discountPaisa,
        taxPaisa: totals.taxPaisa,
        totalPaisa: totals.totalPaisa,
        totalCostPaisa: totals.totalCostPaisa,
        items: lines.map((l, idx) => ({
          ...saleFixture('math').items[0],
          id: `math-item-${idx}`,
          unitPricePaisa: l.unitPricePaisa,
          unitCostPaisa: l.unitCostPaisa,
          quantity: l.quantity,
          totalPricePaisa: totals.linePrices[idx],
          totalCostPaisa: totals.lineCosts[idx],
          netRevenuePaisa: totals.lineNetRevenues[idx],
          lineDiscountPaisa: totals.lineDiscounts[idx],
          refundedQuantity: 0,
          refundedPaisa: 0,
        })),
        refundedPaisa: 0,
        refundCount: 0,
      };

      const step1 = computeRefundPreview(baseOrder, [{ orderItemId: 'math-item-0', quantity: 1, stockDisposition: 'waste' }]);
      expect(step1.type).toBe('partial');
      expect(step1.orderFullyRefunded).toBe(false);

      const afterStep1: Order = {
        ...baseOrder,
        refundCount: 1,
        refundedPaisa: step1.totalPaisa,
        items: baseOrder.items.map(i =>
          i.id === 'math-item-0' ? { ...i, refundedQuantity: 1, refundedPaisa: step1.items[0].totalPaisa } : i
        ),
      };
      const step2 = computeRefundPreview(afterStep1, [
        { orderItemId: 'math-item-0', quantity: 2, stockDisposition: 'restock' },
        { orderItemId: 'math-item-1', quantity: 2, stockDisposition: 'restock' },
      ]);
      expect(step2.orderFullyRefunded).toBe(true);
      expect(step1.totalPaisa + step2.totalPaisa).toBe(totals.totalPaisa);
      expect(step1.netRevenuePaisa + step2.netRevenuePaisa).toBe(totals.netRevenuePaisa);
      expect(step1.taxPaisa + step2.taxPaisa).toBe(totals.taxPaisa);
      expect(step1.wastedCostPaisa + step2.restockedCostPaisa).toBe(totals.totalCostPaisa);
    }
  });

  it('preserves the original net revenue and tax when one partial refund rounds to zero paisa', () => {
    const sale = saleFixture('tiny-refund');
    const item = { ...sale.items[0], quantity: 3, totalPricePaisa: 2, netRevenuePaisa: 1, lineDiscountPaisa: 0 };
    const order: Order = { ...sale, totalPaisa: 2, subtotalPaisa: 2, taxInclusive: true, taxPaisa: 1, items: [item] };
    const steps = [0, 1, 2].map(alreadyRefunded => computeRefundPreview({
      ...order, items: [{ ...item, refundedQuantity: alreadyRefunded, refundedPaisa: alreadyRefunded > 0 ? 1 : 0 }],
    }, [{ orderItemId: item.id, quantity: 1, stockDisposition: 'waste' }]));
    expect(steps.map(step => step.totalPaisa)).toEqual([1, 0, 1]);
    expect(steps.reduce((sum, step) => sum + step.netRevenuePaisa, 0)).toBe(1);
    expect(steps.reduce((sum, step) => sum + step.taxPaisa, 0)).toBe(1);
  });

  describe('server refund endpoints', () => {
    let server: Awaited<ReturnType<typeof isolatedServer>>;
    let db: InstanceType<typeof Database>;
    let cashierToken: string;
    let managerToken: string;

    const login = async (username: string) => {
      const res = await fetch(`${server.url}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password: 'fixture-only-secret' }),
      });
      return (await res.json()).token as string;
    };

    const placeOrder = async (suffix: string, qty = 2, token = server.token) => {
      const base = saleFixture(suffix);
      const item = { ...base.items[0], quantity: qty, totalPricePaisa: base.items[0].unitPricePaisa * qty, totalCostPaisa: base.items[0].unitCostPaisa * qty };
      const draft = { ...base, items: [item], cashTenderedPaisa: item.totalPricePaisa + 10000 };
      const reviewed = await reviewSale(server.url, draft, token);
      const res = await fetch(`${server.url}/api/orders`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(reviewed),
      });
      expect(res.status).toBe(201);
      return (await res.json()).order as Order;
    };

    beforeAll(async () => {
      server = await isolatedServer();
      db = new Database(server.dbPath);
      db.prepare("INSERT INTO users(id,name,username,password,pin,role,active) VALUES ('refund-mgr','Refund Manager','refund-mgr','fixture-only-secret','4321','manager',1)").run();
      cashierToken = await login('cashier');
      managerToken = await login('refund-mgr');
    }, 30000);

    afterAll(async () => {
      db?.close();
      await server?.cleanup();
    });

    it('processes partial waste and restock refunds, updates inventory, payments, and receipts', async () => {
      const order = await placeOrder('partial-1', 3);
      const productId = order.items[0].productId;
      const stockAfterSale = (db.prepare('SELECT stockQuantity FROM products WHERE id=?').get(productId) as any).stockQuantity;

      const r1 = await fetch(`${server.url}/api/orders/${order.id}/refund`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${managerToken}`, 'Content-Type': 'application/json', 'Idempotency-Key': 'rf-key-1' },
        body: JSON.stringify({
          items: [{ orderItemId: order.items[0].id, quantity: 1, stockDisposition: 'waste' }],
          reasonCode: 'food_quality',
          reasonNote: 'Cold burger',
          payoutMethod: 'cash',
          expectedRefundCount: 0,
        }),
      });
      expect(r1.status).toBe(201);
      const body1 = await r1.json();
      expect(body1.order.status).toBe('partially_refunded');
      expect(body1.order.refundCount).toBe(1);
      expect(body1.order.refundedPaisa).toBe(99000);
      expect(body1.refund.wastedCostPaisa).toBe(55000);
      expect(body1.refund.restockedCostPaisa).toBe(0);

      // Waste must NOT increment stockQuantity
      expect((db.prepare('SELECT stockQuantity FROM products WHERE id=?').get(productId) as any).stockQuantity).toBe(stockAfterSale);

      // Idempotent replay returns 200 without modifying DB
      const replay = await fetch(`${server.url}/api/orders/${order.id}/refund`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${managerToken}`, 'Content-Type': 'application/json', 'Idempotency-Key': 'rf-key-1' },
        body: JSON.stringify({
          items: [{ orderItemId: order.items[0].id, quantity: 1, stockDisposition: 'waste' }],
          reasonCode: 'food_quality',
          payoutMethod: 'cash',
          expectedRefundCount: 0,
        }),
      });
      expect(replay.status).toBe(200);
      expect((await replay.json()).refund.id).toBe(body1.refund.id);

      const stale = await fetch(`${server.url}/api/orders/${order.id}/refund`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${managerToken}`, 'Content-Type': 'application/json', 'Idempotency-Key': 'rf-key-stale' },
        body: JSON.stringify({
          items: [{ orderItemId: order.items[0].id, quantity: 1, stockDisposition: 'restock' }],
          reasonCode: 'wrong_item',
          payoutMethod: 'cash',
          expectedRefundCount: 0,
        }),
      });
      expect(stale.status).toBe(409);
      expect(await stale.json()).toMatchObject({ code: 'RECEIPT_CHANGED' });

      // Over-refund attempt rejected with 409
      const over = await fetch(`${server.url}/api/orders/${order.id}/refund`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${managerToken}`, 'Content-Type': 'application/json', 'Idempotency-Key': 'rf-key-over' },
        body: JSON.stringify({
          items: [{ orderItemId: order.items[0].id, quantity: 3, stockDisposition: 'restock' }],
          reasonCode: 'wrong_item',
          payoutMethod: 'cash',
          expectedRefundCount: 1,
        }),
      });
      expect(over.status).toBe(409);

      // Second refund for remaining 2 units with restock completes the refund
      const r2 = await fetch(`${server.url}/api/orders/${order.id}/refund`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${managerToken}`, 'Content-Type': 'application/json', 'Idempotency-Key': 'rf-key-2' },
        body: JSON.stringify({
          items: [{ orderItemId: order.items[0].id, quantity: 2, stockDisposition: 'restock' }],
          reasonCode: 'wrong_item',
          payoutMethod: 'card',
          expectedRefundCount: 1,
        }),
      });
      expect(r2.status).toBe(201);
      const body2 = await r2.json();
      expect(body2.order.status).toBe('refunded');
      expect(body2.order.refundCount).toBe(2);
      expect(body2.order.refundedPaisa).toBe(order.totalPaisa);
      expect((db.prepare('SELECT stockQuantity FROM products WHERE id=?').get(productId) as any).stockQuantity).toBe(stockAfterSale + 2);

      // Negative payments & logs recorded
      const payments = db.prepare('SELECT amount_paisa, method FROM payments WHERE order_id=? ORDER BY rowid').all(order.id) as any[];
      expect(payments.map(p => p.amount_paisa)).toEqual([order.totalPaisa, -99000, -198000]);
      expect(payments.map(p => p.method)).toEqual(['cash', 'cash', 'card']);

      // Receipt summary includes status & refundedPaisa
      const receipts = await (await server.request(`/api/receipts?reference=${encodeURIComponent(order.orderNumber)}`)).json();
      expect(receipts.receipts[0]).toMatchObject({ id: order.id, status: 'refunded', refundedPaisa: order.totalPaisa, refundCount: 2 });

      // Profit report deducts refunded revenue and only restocked cost (wasted cost remains)
      const profitRes = await server.request('/api/reports/profit');
      expect(profitRes.status).toBe(200);
      const profitBody = await profitRes.json();
      expect(profitBody.totalRevenuePaisa).toBe(0);
      expect(profitBody.totalCostPaisa).toBe(55000);
      expect(profitBody.totalProfitPaisa).toBe(-55000);
      expect(profitBody.totalRefundedPaisa).toBe(order.totalPaisa);
    }, 15000);

    it('lets a cashier correct a same-day order without approval, within strict limits', async () => {
      const order = await placeOrder('correct-1', 3, cashierToken);
      const line = order.items[0];
      const stock = () => (db.prepare('SELECT stockQuantity FROM products WHERE id=?').get(line.productId) as any).stockQuantity as number;
      const before = stock();
      const send = async (path: 'correct' | 'refund', key: string, body: object) => {
        const res = await fetch(`${server.url}/api/orders/${order.id}/${path}`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${cashierToken}`, 'Content-Type': 'application/json', 'Idempotency-Key': key },
          body: JSON.stringify({ expectedRefundCount: 0, databaseGeneration: order.databaseGeneration, ...body }),
        });
        return { status: res.status, body: await res.json() };
      };
      const items = (quantity: number) => ({ items: [{ orderItemId: line.id, quantity }] });

      expect((await send('correct', 'cx-all', items(3))).body.error).toContain('at least one item');
      expect((await send('correct', 'cx-many', items(4))).status).toBe(409);
      expect((await send('correct', 'cx-negative', items(-1))).status).toBe(400);
      expect((await send('correct', 'cx-none', { items: [] })).status).toBe(400);
      // The normal refund route still needs a manager, whatever reason is claimed.
      expect((await send('refund', 'cx-bypass', { items: [{ orderItemId: line.id, quantity: 1, stockDisposition: 'restock' }], reasonCode: 'order_correction', payoutMethod: 'cash' })).status).toBe(403);
      expect(stock()).toBe(before);

      // Payout, reason and stock handling sent by the till are ignored.
      const saved = await send('correct', 'cx-1', { items: [{ orderItemId: line.id, quantity: 1, stockDisposition: 'waste' }], payoutMethod: 'card', reasonCode: 'other' });
      expect(saved.status).toBe(201);
      expect(saved.body.refund).toMatchObject({ reasonCode: 'order_correction', payoutMethod: order.paymentMethod, requestedByName: order.cashierName, approvedByRole: 'cashier' });
      expect(JSON.stringify(saved.body)).not.toMatch(/cost/i);
      expect(stock()).toBe(before + 1);
      expect((await send('correct', 'cx-1', items(1))).status).toBe(200);
      expect(stock()).toBe(before + 1);
      expect((await send('correct', 'cx-2', items(1))).body.code).toBe('RECEIPT_CHANGED');

      const list = await (await fetch(`${server.url}/api/receipts?reference=${encodeURIComponent(order.orderNumber)}`, { headers: { Authorization: `Bearer ${cashierToken}` } })).json();
      expect(list.receipts[0].correctedPaisa).toBe(saved.body.refund.totalPaisa);

      db.prepare("UPDATE orders SET businessDate='2026-01-01' WHERE id=?").run(order.id);
      const late = await send('correct', 'cx-late', { ...items(1), expectedRefundCount: 1 });
      expect(late.status).toBe(409);
      expect(late.body.error).toContain('Only orders from today');
    });

    it('enforces voidOrderPermission, manager PIN override, lockout, and cashier cost privacy', async () => {
      const order = await placeOrder('perm-1', 1);

      // Approver list exposes no secrets
      const approversRes = await fetch(`${server.url}/api/auth/approvers`, { headers: { Authorization: `Bearer ${cashierToken}` } });
      expect(approversRes.status).toBe(200);
      const approversBody = await approversRes.json();
      expect(approversBody.requiredRole).toBe('manager');
      expect(JSON.stringify(approversBody)).not.toContain('4321');
      expect(JSON.stringify(approversBody)).not.toContain('fixture-only-secret');

      // Cashier without override is rejected
      const denied = await fetch(`${server.url}/api/orders/${order.id}/refund`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${cashierToken}`, 'Content-Type': 'application/json', 'Idempotency-Key': 'rf-perm-deny' },
        body: JSON.stringify({
          items: [{ orderItemId: order.items[0].id, quantity: 1, stockDisposition: 'restock' }],
          reasonCode: 'cashier_mistake',
          payoutMethod: 'cash',
          expectedRefundCount: 0,
        }),
      });
      expect(denied.status).toBe(403);

      // Cashier with valid manager PIN override succeeds, and response strips cost fields
      const approved = await fetch(`${server.url}/api/orders/${order.id}/refund`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${cashierToken}`, 'Content-Type': 'application/json', 'Idempotency-Key': 'rf-perm-ok' },
        body: JSON.stringify({
          items: [{ orderItemId: order.items[0].id, quantity: 1, stockDisposition: 'restock' }],
          reasonCode: 'cashier_mistake',
          payoutMethod: 'cash',
          expectedRefundCount: 0,
          managerOverride: { username: 'refund-mgr', pin: '4321' },
        }),
      });
      expect(approved.status).toBe(201);
      const body = await approved.json();
      expect(body.refund.approvedByName).toBe('Refund Manager');
      expect(body.refund.requestedByName).toBe('Counter Cashier');
      expect(body.refund).not.toHaveProperty('restockedCostPaisa');
      expect(body.refund).not.toHaveProperty('wastedCostPaisa');
      expect(body.refund.items[0]).not.toHaveProperty('unitCostPaisa');
      expect(body.refund.items[0]).not.toHaveProperty('costPaisa');

      // Wrong manager PIN locks after 5 attempts
      const order2 = await placeOrder('perm-2', 1);
      for (let i = 0; i < 5; i++) {
        const bad = await fetch(`${server.url}/api/orders/${order2.id}/refund`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${cashierToken}`, 'Content-Type': 'application/json', 'Idempotency-Key': `rf-bad-${i}` },
          body: JSON.stringify({
            items: [{ orderItemId: order2.items[0].id, quantity: 1, stockDisposition: 'restock' }],
            reasonCode: 'cashier_mistake',
            payoutMethod: 'cash',
            expectedRefundCount: 0,
            managerOverride: { username: 'refund-mgr', pin: '0000' },
          }),
        });
        expect(bad.status).toBe(403);
        expect(await bad.json()).toMatchObject({ code: 'INVALID_APPROVAL_CREDENTIALS' });
      }
      const locked = await fetch(`${server.url}/api/orders/${order2.id}/refund`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${cashierToken}`, 'Content-Type': 'application/json', 'Idempotency-Key': 'rf-locked' },
        body: JSON.stringify({
          items: [{ orderItemId: order2.items[0].id, quantity: 1, stockDisposition: 'restock' }],
          reasonCode: 'cashier_mistake',
          payoutMethod: 'cash',
          expectedRefundCount: 0,
          managerOverride: { username: 'refund-mgr', pin: '4321' },
        }),
      });
      expect(locked.status).toBe(429);

      // Admin updates voidOrderPermission to cashier, allowing direct cashier refunds
      const currentSettings = await (await server.request('/api/settings/printer')).json();
      const saveSettings = await server.request('/api/settings/printer', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...currentSettings, voidOrderPermission: 'cashier' }),
      });
      expect(saveSettings.status).toBe(200);
      const cashierDirect = await fetch(`${server.url}/api/orders/${order2.id}/refund`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${cashierToken}`, 'Content-Type': 'application/json', 'Idempotency-Key': 'rf-cashier-direct' },
        body: JSON.stringify({
          items: [{ orderItemId: order2.items[0].id, quantity: 1, stockDisposition: 'restock' }],
          reasonCode: 'customer_changed_mind',
          payoutMethod: 'cash',
          expectedRefundCount: 0,
        }),
      });
      expect(cashierDirect.status).toBe(201);
    }, 15000);

    it('checks the explicit scope and reason and lets only one concurrent refund update the balance', async () => {
      const order = await placeOrder('refund-scope', 2);
      const item = { orderItemId: order.items[0].id, quantity: 1, stockDisposition: 'waste' };
      const send = (key: string, body: object) => server.request(`/api/orders/${order.id}/refund`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
        body: JSON.stringify({ payoutMethod: 'cash', expectedRefundCount: 0, reasonCode: 'wrong_item', items: [item], ...body }),
      });

      expect((await send('scope-missing-reason', { scope: 'partial', reasonCode: '' })).status).toBe(400);
      expect((await send('scope-incomplete-full', { scope: 'full' })).status).toBe(400);
      expect((await send('scope-complete-partial', { scope: 'partial', items: [{ ...item, quantity: 2 }] })).status).toBe(400);
      expect(db.prepare('SELECT refund_count FROM orders WHERE id=?').get(order.id)).toEqual({ refund_count: 0 });

      const requests = await Promise.all(['refund-till-one', 'refund-till-two'].map(key => send(key, { scope: 'partial' })));
      expect(requests.map(response => response.status).sort()).toEqual([201, 409]);
      const conflict = requests.find(response => response.status === 409)!;
      expect(await conflict.json()).toMatchObject({ code: 'RECEIPT_CHANGED' });
      const remainder = await send('scope-remaining-full', { scope: 'full', expectedRefundCount: 1 });
      expect(remainder.status).toBe(201);
      expect((await remainder.json()).order).toMatchObject({ refundCount: 2, status: 'refunded', refundedPaisa: order.totalPaisa });
      expect(db.prepare('SELECT COUNT(*) AS count, SUM(amount_paisa) AS total FROM payments WHERE order_id=?').get(order.id))
        .toEqual({ count: 3, total: 0 });
    }, 15000);

    it('keeps the order and payment unchanged when a removed product cannot be restocked', async () => {
      const order = await placeOrder('removed-product', 1);
      const line = order.items[0];
      const deletion = await server.request(`/api/products/${line.productId}`, { method: 'DELETE' });
      expect(deletion.ok).toBe(true);

      const refund = (stockDisposition: 'restock' | 'waste') => server.request(`/api/orders/${order.id}/refund`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'removed-product-refund' },
        body: JSON.stringify({
          items: [{ orderItemId: line.id, quantity: 1, stockDisposition }],
          reasonCode: 'wrong_item',
          payoutMethod: 'cash',
          expectedRefundCount: 0,
        }),
      });
      const rejected = await refund('restock');
      expect(rejected.status).toBe(409);
      expect(await rejected.json()).toMatchObject({ code: 'RESTOCK_ITEM_REMOVED' });
      expect(db.prepare('SELECT refund_count FROM orders WHERE id=?').get(order.id)).toEqual({ refund_count: 0 });
      expect(db.prepare('SELECT amount_paisa FROM payments WHERE order_id=?').all(order.id)).toEqual([{ amount_paisa: order.totalPaisa }]);

      const recorded = await refund('waste');
      expect(recorded.status).toBe(201);
      expect((await recorded.json()).refund).toMatchObject({ restockedCostPaisa: 0, wastedCostPaisa: order.totalCostPaisa });
    }, 15000);
  });
});
