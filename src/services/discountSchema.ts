import type Database from 'better-sqlite3';

/** Adds the original (pre-discount) price to products. Safe to run on every start. */
export function initDiscountSchema(db: InstanceType<typeof Database>) {
  const columns = db.prepare('PRAGMA table_info(products)').all() as Array<{ name: string }>;
  if (!columns.some(column => column.name === 'original_price_paisa')) {
    db.prepare(`ALTER TABLE products ADD COLUMN original_price_paisa INTEGER CHECK (original_price_paisa IS NULL OR typeof(original_price_paisa) = 'integer')`).run();
  }
}
