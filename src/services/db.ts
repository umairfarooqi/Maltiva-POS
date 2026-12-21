import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';
import { migrateMoney } from './moneyMigration';
import { initOrderNumbering } from './orderNumbering';
import { initCheckoutOrigins } from './checkoutOrigin';
import { initDatabaseGeneration } from './databaseGeneration';
import { initReceiptLookup } from './receiptLookup';
import { ensureStaffEvents } from './staffEvents';
import { initRefundSchema } from './refundSchema';

const DB_DIR = process.env.MALTIVA_POS_DB_DIR || process.cwd();
const DB_PATH = path.join(DB_DIR, 'maltiva_pos.db');
fs.mkdirSync(DB_DIR, { recursive: true });
const db = new Database(DB_PATH);

export async function initDb() {
  console.log('Initializing Professional SQLite Database...');

  // Enable WAL mode for better performance and crash resistance
  db.pragma('journal_mode = WAL');

  // 1. Users Table
  db.prepare(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      username TEXT UNIQUE NOT NULL,
      email TEXT,
      password TEXT,
      pin TEXT,
      role TEXT CHECK(role IN ('admin', 'cashier', 'manager')) NOT NULL,
      avatar TEXT,
      active INTEGER DEFAULT 1,
      branch TEXT,
      securityQuestion TEXT,
      securityAnswer TEXT,
      createdAt DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `).run();

  // Persisted sessions make logout and account changes effective across restarts.
  // Tokens issued before this table existed must be replaced by a fresh login.
  db.exec(`CREATE TABLE IF NOT EXISTS auth_sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    scope TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_auth_sessions_user ON auth_sessions(user_id);`);
  ensureStaffEvents(db);

  // 2. Categories Table
  db.prepare(`
    CREATE TABLE IF NOT EXISTS categories (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      icon TEXT,
      itemCount INTEGER DEFAULT 0,
      "order" INTEGER DEFAULT 0
    )
  `).run();

  // 3. Products Table
  db.prepare(`
    CREATE TABLE IF NOT EXISTS products (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      categoryId TEXT,
      categoryName TEXT,
      price REAL NOT NULL,
      costPrice REAL DEFAULT 0,
      stockQuantity INTEGER DEFAULT 0,
      minStockThreshold INTEGER DEFAULT 5,
      image TEXT,
      description TEXT,
      isAvailable INTEGER DEFAULT 1,
      isDeal INTEGER DEFAULT 0,
      bundledProducts TEXT,
      variations TEXT,
      createdAt DATETIME DEFAULT CURRENT_TIMESTAMP,
      updatedAt DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY(categoryId) REFERENCES categories(id)
    )
  `).run();

  const productColumns = db.prepare('PRAGMA table_info(products)').all() as Array<{ name: string }>;
  if (!productColumns.some(column => column.name === 'variations')) {
    db.prepare('ALTER TABLE products ADD COLUMN variations TEXT').run();
  }


  // 4. Orders Table
  db.prepare(`
    CREATE TABLE IF NOT EXISTS orders (
      id TEXT PRIMARY KEY,
      orderNumber TEXT UNIQUE NOT NULL,
      tokenNumber INTEGER,
      customerName TEXT,
      status TEXT NOT NULL,
      orderType TEXT,
      subtotal REAL,
      tax REAL,
      discount REAL DEFAULT 0,
      total REAL,
      totalCost REAL,
      profit REAL,
      profitMarginPercent REAL,
      paymentMethod TEXT,
      cashierId TEXT,
      cashierName TEXT,
      cashierRole TEXT,
      createdAt DATETIME DEFAULT CURRENT_TIMESTAMP,
      synced INTEGER DEFAULT 1,
      offlineQueueId TEXT,
      FOREIGN KEY(cashierId) REFERENCES users(id)
    )
  `).run();

  // 5. Order Items Table
  const orderColumns = db.prepare('PRAGMA table_info(orders)').all() as Array<{ name: string }>;
  if (!orderColumns.some(column => column.name === 'idempotency_key')) {
    db.prepare('ALTER TABLE orders ADD COLUMN idempotency_key TEXT').run();
  }
  if (!orderColumns.some(column => column.name === 'changeDue' || column.name === 'change_due_paisa')) {
    db.prepare('ALTER TABLE orders ADD COLUMN changeDue REAL DEFAULT 0').run();
  }
  // Old order IDs remain usable when recovering the legacy browser queue.
  db.prepare('UPDATE orders SET idempotency_key = id WHERE idempotency_key IS NULL').run();
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_idempotency ON orders(idempotency_key)');
  db.exec(`
    CREATE TABLE IF NOT EXISTS payments (
      id TEXT PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id),
      method TEXT NOT NULL, amount REAL NOT NULL, tendered REAL, reference TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS stock_movements (
      id TEXT PRIMARY KEY, product_id TEXT NOT NULL, delta INTEGER NOT NULL,
      type TEXT NOT NULL, ref TEXT NOT NULL, user_id TEXT, created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_payments_order ON payments(order_id);
    CREATE INDEX IF NOT EXISTS idx_stock_movements_ref ON stock_movements(ref);
  `);

  db.prepare(`
    CREATE TABLE IF NOT EXISTS order_items (
      id TEXT PRIMARY KEY,
      orderId TEXT NOT NULL,
      productId TEXT,
      productName TEXT,
      categoryName TEXT,
      unitPrice REAL,
      unitCost REAL,
      quantity INTEGER,
      totalPrice REAL,
      totalCost REAL,
      selectedVariations TEXT,
      notes TEXT,
      bundledProducts TEXT,
      FOREIGN KEY(orderId) REFERENCES orders(id) ON DELETE CASCADE
    )
  `).run();

  // 6. Inventory Logs Table
  db.prepare(`
    CREATE TABLE IF NOT EXISTS inventory_logs (
      id TEXT PRIMARY KEY,
      productId TEXT,
      productName TEXT,
      previousStock INTEGER,
      changeAmount INTEGER,
      newStock INTEGER,
      type TEXT,
      reason TEXT,
      userId TEXT,
      userName TEXT,
      timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `).run();

  // 7. Settings Table
  db.prepare(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT
    )
  `).run();

  // 8. Tables Table (Dine-in management)
  db.prepare(`
    CREATE TABLE IF NOT EXISTS tables (
      id TEXT PRIMARY KEY,
      number TEXT NOT NULL,
      status TEXT DEFAULT 'available',
      currentOrderId TEXT,
      currentOrderNumber TEXT,
      guestCount INTEGER DEFAULT 0,
      FOREIGN KEY(currentOrderId) REFERENCES orders(id)
    )
  `).run();

  await migrateMoney(db);
  const migratedProductColumns = db.prepare('PRAGMA table_info(products)').all() as Array<{ name: string }>;
  if (!migratedProductColumns.some(column => column.name === 'original_price_paisa')) {
    db.prepare(`ALTER TABLE products ADD COLUMN original_price_paisa INTEGER CHECK (original_price_paisa IS NULL OR typeof(original_price_paisa) = 'integer')`).run();
  }
  initOrderNumbering(db);
  initCheckoutOrigins(db);
  initDatabaseGeneration(db);
  initReceiptLookup(db);
  initRefundSchema(db);
  console.log('Database Vault Ready.');
}

export default db;
