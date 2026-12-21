import type Database from 'better-sqlite3';

export function initRefundSchema(db: InstanceType<typeof Database>) {
  db.transaction(() => {
    const migratedOrderColumns = db.prepare('PRAGMA table_info(orders)').all() as Array<{ name: string }>;
    if (!migratedOrderColumns.some(column => column.name === 'refunded_paisa')) {
      db.prepare(`ALTER TABLE orders ADD COLUMN refunded_paisa INTEGER NOT NULL DEFAULT 0 CHECK (typeof(refunded_paisa) = 'integer')`).run();
    }
    if (!migratedOrderColumns.some(column => column.name === 'refund_count')) {
      db.prepare(`ALTER TABLE orders ADD COLUMN refund_count INTEGER NOT NULL DEFAULT 0 CHECK (typeof(refund_count) = 'integer')`).run();
    }
    const migratedOrderItemColumns = db.prepare('PRAGMA table_info(order_items)').all() as Array<{ name: string }>;
    if (!migratedOrderItemColumns.some(column => column.name === 'refunded_quantity')) {
      db.prepare(`ALTER TABLE order_items ADD COLUMN refunded_quantity INTEGER NOT NULL DEFAULT 0 CHECK (typeof(refunded_quantity) = 'integer')`).run();
    }
    if (!migratedOrderItemColumns.some(column => column.name === 'refunded_paisa')) {
      db.prepare(`ALTER TABLE order_items ADD COLUMN refunded_paisa INTEGER NOT NULL DEFAULT 0 CHECK (typeof(refunded_paisa) = 'integer')`).run();
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS order_refunds (
        id TEXT PRIMARY KEY,
        order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
        refund_number TEXT UNIQUE NOT NULL,
        idempotency_key TEXT UNIQUE NOT NULL,
        type TEXT NOT NULL CHECK(type IN ('full', 'partial')),
        reason_code TEXT NOT NULL,
        reason_note TEXT,
        payout_method TEXT NOT NULL CHECK(payout_method IN ('cash', 'card', 'scan', 'online')),
        subtotal_paisa INTEGER NOT NULL CHECK(typeof(subtotal_paisa) = 'integer'),
        discount_paisa INTEGER NOT NULL DEFAULT 0 CHECK(typeof(discount_paisa) = 'integer'),
        tax_paisa INTEGER NOT NULL DEFAULT 0 CHECK(typeof(tax_paisa) = 'integer'),
        total_paisa INTEGER NOT NULL CHECK(typeof(total_paisa) = 'integer'),
        net_revenue_paisa INTEGER NOT NULL CHECK(typeof(net_revenue_paisa) = 'integer'),
        restocked_cost_paisa INTEGER NOT NULL DEFAULT 0 CHECK(typeof(restocked_cost_paisa) = 'integer'),
        wasted_cost_paisa INTEGER NOT NULL DEFAULT 0 CHECK(typeof(wasted_cost_paisa) = 'integer'),
        requested_by_id TEXT NOT NULL,
        requested_by_name TEXT NOT NULL,
        approved_by_id TEXT NOT NULL,
        approved_by_name TEXT NOT NULL,
        approved_by_role TEXT NOT NULL,
        created_at TEXT NOT NULL,
        business_date TEXT
      );
      CREATE TABLE IF NOT EXISTS order_refund_items (
        id TEXT PRIMARY KEY,
        refund_id TEXT NOT NULL REFERENCES order_refunds(id) ON DELETE CASCADE,
        order_item_id TEXT NOT NULL REFERENCES order_items(id),
        product_id TEXT NOT NULL,
        product_name TEXT NOT NULL,
        quantity INTEGER NOT NULL CHECK(typeof(quantity) = 'integer' AND quantity > 0),
        unit_price_paisa INTEGER NOT NULL CHECK(typeof(unit_price_paisa) = 'integer'),
        unit_cost_paisa INTEGER NOT NULL CHECK(typeof(unit_cost_paisa) = 'integer'),
        subtotal_paisa INTEGER NOT NULL CHECK(typeof(subtotal_paisa) = 'integer'),
        discount_paisa INTEGER NOT NULL DEFAULT 0 CHECK(typeof(discount_paisa) = 'integer'),
        tax_paisa INTEGER NOT NULL DEFAULT 0 CHECK(typeof(tax_paisa) = 'integer'),
        total_paisa INTEGER NOT NULL CHECK(typeof(total_paisa) = 'integer'),
        net_revenue_paisa INTEGER NOT NULL CHECK(typeof(net_revenue_paisa) = 'integer'),
        cost_paisa INTEGER NOT NULL DEFAULT 0 CHECK(typeof(cost_paisa) = 'integer'),
        stock_disposition TEXT NOT NULL CHECK(stock_disposition IN ('restock', 'waste'))
      );
      CREATE INDEX IF NOT EXISTS idx_order_refunds_order ON order_refunds(order_id);
      CREATE INDEX IF NOT EXISTS idx_order_refund_items_refund ON order_refund_items(refund_id);
    `);
  }).immediate();
}
