import express, { Request, Response } from 'express';
import path from 'path';
import fs from 'node:fs';
import type { Server } from 'node:http';
import { AccountLockouts } from './src/services/accountLockouts';
import { listStaffEvents, recordStaffEvent, SETUP_ACTOR, type StaffActor } from './src/services/staffEvents';
import { randomUUID, randomBytes, scryptSync, timingSafeEqual, createHmac } from 'node:crypto';
import { fromMoneyRow, toMoneyRow } from './src/services/moneyMigration';
import { quoteSale, loadProduct, productSnapshot, taxSettings, problem } from './src/services/pricing';
import { loadOrderHistory, loadOrderRefunds, orderSnapshot } from './src/services/orderSnapshots';
import { authorizeRefundActor, executeCorrection, executeRefund, getEligibleApprovers } from './src/services/refunds';
import { orderNetCostPaisa, orderNetProfitPaisa, orderNetRevenuePaisa, orderRefundedPaisa } from './src/shared/refundMath';
import { integer } from './src/shared/money';
import { allocateOrderNumbers } from './src/services/orderNumbering';
import { assertUnreviewedOwner, checkoutOrigin } from './src/services/checkoutOrigin';
import { assertSaleGeneration, databaseGeneration, wasDatabaseRestored } from './src/services/databaseGeneration';
import { DatabaseBackups } from './src/services/databaseBackups';
import { findReceipts } from './src/services/receiptLookup';
import { DEFAULT_STORE_TIME_ZONE } from './src/shared/businessDate';
import db, { initDb } from './src/services/db';
import {
  INITIAL_CATEGORIES,
  INITIAL_PRODUCTS,
  INITIAL_PRINTER_SETTINGS
} from './src/data/initialData';
import { Order, Category, User, InventoryLog, PrinterSettings } from './src/types/pos';
import { RECEIPT_LINE_MAX_LENGTH } from './src/utils/receiptLines';

// Utility to handle JSON in SQLite (for arrays/objects)
const stringifyJson = (val: any) => JSON.stringify(val);

// ---------- Authentication helpers ----------
const HASH_PREFIX = 's1$';
export function hashSecret(secret: string): string {
  const salt = randomBytes(16);
  return `${HASH_PREFIX}${salt.toString('hex')}$${scryptSync(secret, salt, 32).toString('hex')}`;
}
function isHashed(stored?: string | null): boolean { return !!stored && stored.startsWith(HASH_PREFIX); }
/** Hashes a legacy plaintext value. An empty value stays empty: a PIN must never be
 * copied into the password column, or it would open staff sessions. */
function hashIfPlain(stored: string | null): string | null { return !stored || isHashed(stored) ? stored : hashSecret(stored); }

/** Databases from older versions stored some PINs and passwords as plain text. Hash
 * them all at startup instead of waiting for each person's next sign-in. */
export function hashLegacyCredentials(): number {
  const rows = db.prepare('SELECT id, password, pin, securityAnswer FROM users').all() as any[];
  const plain = rows.filter(row => [row.password, row.pin, row.securityAnswer].some(value => value && !isHashed(value)));
  const update = db.prepare('UPDATE users SET password = ?, pin = ?, securityAnswer = ? WHERE id = ?');
  db.transaction(() => { for (const row of plain) update.run(hashIfPlain(row.password), hashIfPlain(row.pin), hashIfPlain(row.securityAnswer), row.id); })();
  if (plain.length) console.log(`Hashed plain-text credentials for ${plain.length} staff account(s).`);
  return plain.length;
}

/** Answers a failed request. Errors with a status, and plain validation errors from our
 * own checks, are written for staff. Database and system errors carry a code and can
 * include SQL or file paths: log those here and send a generic message. */
function sendError(res: Response, error: any, fallback = 'The request could not be completed. Try again.') {
  if (error?.status) { res.status(error.status).json({ error: error.message, code: error.recoveryCode }); return; }
  if (!(error instanceof Error) || (error as any).code) { console.error(error); res.status(500).json({ error: fallback }); return; }
  res.status(400).json({ error: error.message, code: (error as any).recoveryCode });
}
function verifySecret(stored: string | null | undefined, input: string): boolean {
  if (!stored || typeof input !== 'string' || !input) return false;
  if (isHashed(stored)) {
    const [, saltHex, hashHex] = stored.split('$');
    const expected = Buffer.from(hashHex, 'hex');
    const actual = scryptSync(input, Buffer.from(saltHex, 'hex'), expected.length);
    return timingSafeEqual(expected, actual);
  }
  // Legacy plaintext value (upgraded to a hash on the next successful login)
  const a = Buffer.from(stored); const b = Buffer.from(input);
  return a.length === b.length && timingSafeEqual(a, b);
}

function authSecret(): string {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'authSecret'").get() as { value: string } | undefined;
  if (row) return row.value;
  const secret = randomBytes(32).toString('hex');
  db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run('authSecret', secret);
  return secret;
}
const TOKEN_TTL_MS = 12 * 60 * 60 * 1000;
/** A password sign-in opens a staff session with the account's role. A 4-digit
 * PIN sign-in opens a till session that only ever carries cashier permissions. */
type SessionScope = 'staff' | 'till';
const SESSION_SCOPES: readonly string[] = ['staff', 'till'];
function signToken(userId: string, scope: SessionScope, ttlMs = TOKEN_TTL_MS): { token: string; expiresAt: number } {
  const sid = randomUUID();
  const exp = Date.now() + ttlMs;
  db.prepare('DELETE FROM auth_sessions WHERE expires_at <= ?').run(Date.now());
  db.prepare('INSERT INTO auth_sessions (id,user_id,scope,expires_at,created_at) VALUES (?,?,?,?,?)')
    .run(sid, userId, scope, exp, new Date().toISOString());
  const payload = Buffer.from(JSON.stringify({ sub: userId, scope, sid, exp })).toString('base64url');
  return { token: `${payload}.${createHmac('sha256', authSecret()).update(payload).digest('base64url')}`, expiresAt: exp };
}
/** The identity a session acts as. Till sessions are capped at cashier. */
function sessionUser(user: any, scope: SessionScope) {
  const authMethod = scope === 'till' ? 'pin' : 'password';
  return { ...user, role: scope === 'till' ? 'cashier' : user.role, accountRole: user.role, authMethod };
}
function userFromToken(header?: string): any | null {
  const token = header?.startsWith('Bearer ') ? header.slice(7) : '';
  const [payload, sig, extra] = token.split('.');
  if (!payload || !sig || extra !== undefined) return null;
  const expected = createHmac('sha256', authSecret()).update(payload).digest('base64url');
  const suppliedSignature = Buffer.from(sig);
  const expectedSignature = Buffer.from(expected);
  if (suppliedSignature.length !== expectedSignature.length || !timingSafeEqual(suppliedSignature, expectedSignature)) return null;
  try {
    const { sub, exp, scope, sid } = JSON.parse(Buffer.from(payload, 'base64url').toString());
    if (!sub || !sid || !Number.isSafeInteger(exp) || exp <= Date.now() || !SESSION_SCOPES.includes(scope)) return null;
    const session = db.prepare('SELECT id FROM auth_sessions WHERE id=? AND user_id=? AND scope=? AND expires_at=?')
      .get(sid, sub, scope, exp);
    if (!session) return null;
    const user = db.prepare('SELECT * FROM users WHERE id = ? AND active = 1').get(sub) as any;
    return user ? { ...sessionUser(user, scope), authSessionId: sid, authExpiresAt: exp } : null;
  } catch { return null; }
}

/** Strips credentials before a user record leaves the server. */
function publicUser(u: any): User {
  const { password: _p, pin: _n, securityAnswer: _a, authSessionId: _sid, authExpiresAt: _exp, ...rest } = u;
  return { ...rest, active: Boolean(u.active) } as User;
}

/** Strips cost fields from a product for cashier responses (Spec Section 1). */
function stripProductCost(p: any) {
  if (!p) return p;
  const { costPricePaisa: _c, ...rest } = p;
  return {
    ...rest,
    variations: Array.isArray(p.variations) ? p.variations.map((g: any) => ({
      ...g,
      options: Array.isArray(g.options) ? g.options.map(({ costDeltaPaisa: _cd, ...opt }: any) => opt) : [],
    })) : [],
    bundledProducts: Array.isArray(p.bundledProducts) ? p.bundledProducts.map(({ rawCostPaisa: _rc, ...b }: any) => b) : [],
  };
}

/** Strips cost and profit fields from a refund record for cashier responses. */
function stripRefundCost(refund: any) {
  if (!refund) return refund;
  const { restockedCostPaisa: _rc, wastedCostPaisa: _wc, ...rest } = refund;
  return {
    ...rest,
    items: Array.isArray(refund.items) ? refund.items.map(({ unitCostPaisa: _ruc, costPaisa: _ric, ...ri }: any) => ri) : [],
  };
}

/** Strips cost and profit fields from an order for cashier responses (Spec Section 1). */
function stripOrderCostAndProfit(o: any) {
  if (!o) return o;
  const { totalCostPaisa: _tc, profitPaisa: _pr, profitMarginPercent: _pm, marginBp: _mb, lineCosts: _lc, ...rest } = o;
  return {
    ...rest,
    items: Array.isArray(o.items) ? o.items.map(({ unitCostPaisa: _uc, totalCostPaisa: _itc, ...item }: any) => ({
      ...item,
      selectedVariations: Array.isArray(item.selectedVariations)
        ? item.selectedVariations.map(({ costDeltaPaisa: _cost, ...option }: any) => option) : [],
      bundledProducts: Array.isArray(item.bundledProducts)
        ? item.bundledProducts.map(({ rawCostPaisa: _cost, ...bundle }: any) => bundle) : [],
    })) : [],
    refunds: Array.isArray(o.refunds) ? o.refunds.map(stripRefundCost) : [],
  };
}

// Initialized only with this server's explicitly selected database.
let lockouts: AccountLockouts;
const isLocked = (key: string) => lockouts.isLocked(key);
const recordFailure = (key: string) => lockouts.fail(key);
const clearFailures = (key: string) => lockouts.clear(key);

const USERNAME_RE = /^[a-z0-9._-]{3,32}$/;
/** New passwords protect manager and admin sessions. Existing shorter ones still sign in. */
const MIN_PASSWORD = 8;
function validateNewCredentials(body: any, requirePassword = true): string | null {
  if (requirePassword || body.password !== undefined) {
    if (typeof body.password !== 'string' || body.password.length < MIN_PASSWORD) return `Password must be at least ${MIN_PASSWORD} characters.`;
  }
  if (requirePassword || body.pin !== undefined) {
    if (typeof body.pin !== 'string' || !/^\d{4}$/.test(body.pin)) return 'PIN must be exactly 4 digits.';
  }
  return null;
}

// Seed Database with Initial Data if empty (no user accounts are ever seeded: admin is provisioned via CLI)
function seedDatabase() {
  const catCount = db.prepare('SELECT count(*) as count FROM categories').get() as { count: number };
  if (catCount.count === 0) {
    console.log('Seeding initial data into SQLite...');

    const insertCat = db.prepare(`INSERT INTO categories (id, name, icon, "order") VALUES (?, ?, ?, ?)`);
    INITIAL_CATEGORIES.forEach(c => {
      insertCat.run(c.id, c.name, c.icon, c.order);
    });

    const insertProd = db.prepare(`
      INSERT INTO products (id, name, categoryId, categoryName, price_paisa, cost_price_paisa, stockQuantity, minStockThreshold, image, description, isAvailable, isDeal, bundledProducts, variations)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    INITIAL_PRODUCTS
      .filter(p => p.name !== 'Untitled Dish' && Number(p.pricePaisa) >= 0)
      .forEach(p => {
        insertProd.run(
          p.id, p.name, p.categoryId, p.categoryName, p.pricePaisa, p.costPricePaisa,
          p.stockQuantity, p.minStockThreshold, p.image, p.description,
          1, p.isDeal ? 1 : 0, stringifyJson(p.bundledProducts || []), stringifyJson(p.variations || [])
        );
      });

    // Seed initial settings
    const setStmt = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');
    setStmt.run('storeName', INITIAL_PRINTER_SETTINGS.storeName);
    setStmt.run('tagline', INITIAL_PRINTER_SETTINGS.tagline);
    setStmt.run('address', INITIAL_PRINTER_SETTINGS.address);
    setStmt.run('whatsApp', INITIAL_PRINTER_SETTINGS.whatsApp);
    setStmt.run('taxBp', INITIAL_PRINTER_SETTINGS.taxBp.toString());
    setStmt.run('taxInclusive', 'false');
    setStmt.run('paperWidth', INITIAL_PRINTER_SETTINGS.paperWidth);
    setStmt.run('autoPrintDualSlips', INITIAL_PRINTER_SETTINGS.autoPrintDualSlips ? 'true' : 'false');
    setStmt.run('customerDisplayGreeting', INITIAL_PRINTER_SETTINGS.customerDisplayGreeting);
  }
}

function readPrinterSettings(database: typeof db): PrinterSettings {
  const settingsRows = database.prepare('SELECT * FROM settings').all() as { key: string; value: string }[];
  const settingsMap: any = {};
  settingsRows.forEach(row => { settingsMap[row.key] = row.value; });
  const voidPerm = ['admin', 'manager', 'cashier'].includes(settingsMap.voidOrderPermission)
    ? settingsMap.voidOrderPermission : 'manager';
  return {
    timeZone: settingsMap.timezone || DEFAULT_STORE_TIME_ZONE,
    dayCutoffHour: Number(settingsMap.day_cutoff_hour || 0),
    storeName: settingsMap.storeName || 'Maltiva Crust',
    tagline: settingsMap.tagline || '',
    address: settingsMap.address || '',
    whatsApp: settingsMap.whatsApp || '',
    // Left unset until edited, so the defaults keep following the store details.
    receiptHeading: settingsMap.receiptHeading,
    receiptThankYou: settingsMap.receiptThankYou,
    receiptContact: settingsMap.receiptContact,
    ...taxSettings(database),
    moneySchemaVersion: 2,
    paperWidth: settingsMap.paperWidth || '58mm',
    autoPrintDualSlips: settingsMap.autoPrintDualSlips === 'true',
    customerDisplayGreeting: settingsMap.customerDisplayGreeting || 'Welcome!',
    globalLowStockThreshold: Number(settingsMap.globalLowStockThreshold ?? 5),
    kitchenPrinterEnabled: settingsMap.kitchenPrinterEnabled === 'true',
    voidOrderPermission: voidPerm,
  };
}

function loadOrder(id: string): Order | undefined {
  const row = db.prepare('SELECT * FROM orders WHERE id=?').get(id) as any;
  if (!row) return;
  const items = db.prepare('SELECT * FROM order_items WHERE orderId=? ORDER BY rowid').all(id);
  const cash = db.prepare("SELECT tendered_paisa FROM payments WHERE order_id=? AND method='cash' AND tendered_paisa IS NOT NULL ORDER BY rowid").get(id) as any;
  const refunds = (row.refund_count ?? 0) > 0 ? loadOrderRefunds(db, id) : [];
  return orderSnapshot(row, items, cash?.tendered_paisa, databaseGeneration(db), refunds);
}
function mappedValues(table: string, input: any) {
  const columns = new Set((db.prepare(`PRAGMA table_info(${table})`).all() as any[]).map(c => c.name));
  return Object.fromEntries(Object.entries(toMoneyRow(table, input)).filter(([k, v]) => columns.has(k) && v !== undefined).map(([k, v]) => [k, typeof v === 'boolean' ? Number(v) : v]));
}
function insertMapped(table: string, input: any) {
  const row = mappedValues(table, input); const columns = Object.keys(row);
  db.prepare(`INSERT INTO ${table} (${columns.map(c => `"${c}"`).join(',')}) VALUES (${columns.map(() => '?').join(',')})`).run(...Object.values(row));
}
function validateProduct(data: any) {
  if (data.moneySchemaVersion !== 2) problem('Reload the menu before saving: paisa schema required');
  integer(data.pricePaisa); integer(data.costPricePaisa);
  if (data.originalPricePaisa !== undefined && data.originalPricePaisa !== null) {
    integer(data.originalPricePaisa, 'Original price');
    if (data.originalPricePaisa < data.pricePaisa) problem('Original price cannot be less than selling price');
  }
  if (!Array.isArray(data.variations) || !Array.isArray(data.bundledProducts)) problem('Invalid menu options');
  for (const group of data.variations) for (const option of group.options) {
    integer(option.priceDeltaPaisa, 'Option price', true); integer(option.costDeltaPaisa, 'Option cost', true);
  }
  for (const bundle of data.bundledProducts) {
    if (bundle.unitPricePaisa !== undefined) integer(bundle.unitPricePaisa);
    if (bundle.rawCostPaisa !== undefined) integer(bundle.rawCostPaisa);
  }
}

async function startServer() {
  const app = express();
  lockouts = new AccountLockouts(db);
  const PORT = process.env.PORT || 3000;
  const HOST = process.env.HOST || '127.0.0.1';
  const backups = new DatabaseBackups(db);

  // DNS-rebinding guard: a web page in any browser on this machine could point its
  // own hostname at 127.0.0.1. Only answer requests addressed to a known host name.
  // Add LAN names or addresses with MALTIVA_POS_ALLOWED_HOSTS=pos.local,192.168.1.20
  const allowedHosts = new Set(['127.0.0.1', 'localhost', '[::1]',
    ...(['0.0.0.0', '::'].includes(HOST) ? [] : [HOST.toLowerCase()]),
    ...(process.env.MALTIVA_POS_ALLOWED_HOSTS || '').split(',').map(name => name.trim().toLowerCase()).filter(Boolean)]);
  app.use((req, res, next) => {
    const host = String(req.headers.host || '').toLowerCase();
    const hostname = host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : host.split(':')[0];
    if (!allowedHosts.has(hostname)) { res.status(421).json({ error: 'This POS does not answer to that host name.' }); return; }
    next();
  });

  app.use(express.json({ inflate: false, limit: '2mb' }));

  // Role authorization middlewares
  const requireAdmin = (req: Request, res: Response, next: any) => {
    const caller = userFromToken(req.get('Authorization'));
    if (!caller) { res.status(401).json({ code: 'SESSION_INVALID', error: 'Please sign in again.' }); return; }
    if (caller.role !== 'admin') { res.status(403).json({ error: 'Administrator access required.' }); return; }
    (req as any).caller = caller;
    next();
  };

  const requireStrictRole = (roles: string[]) => (req: Request, res: Response, next: any) => {
    const caller = userFromToken(req.get('Authorization'));
    if (!caller) { res.status(401).json({ code: 'SESSION_INVALID', error: 'Please sign in again.' }); return; }
    if (!roles.includes(caller.role)) { res.status(403).json({ error: 'Insufficient permissions for this action.' }); return; }
    (req as any).caller = caller;
    next();
  };

  // Deny API access by default, including new routes added below. Only these
  // explicit method/path pairs are public; no financial data is needed to log in.
  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    res.set('X-POS-Database-Generation', databaseGeneration(db));
    res.set('X-POS-Database-Restored', String(wasDatabaseRestored(db)));
    const publicRoute = (req.method === 'GET' && ['/health', '/auth/staff'].includes(req.path)) ||
      (req.method === 'POST' && req.path === '/auth/login');
    if (publicRoute) { next(); return; }
    requireStrictRole(['admin', 'manager', 'cashier'])(req, res, next);
  });

  app.get('/api/auth/staff', (_req, res) => {
    res.json(db.prepare('SELECT id, name, username, avatar FROM users WHERE active = 1 ORDER BY name').all());
  });

  // Health check
  app.get('/api/health', (req: Request, res: Response) => {
    res.json({ status: 'ok' });
  });

  // Full Initial Data Sync
  app.get('/api/data', (req: Request, res: Response) => {
    const caller = userFromToken(req.get('Authorization'));
    const isCashier = caller?.role === 'cashier';
    if (req.query.scope !== undefined && req.query.scope !== 'catalog') { res.status(400).json({ error: 'Invalid data scope.' }); return; }
    const catalogOnly = req.query.scope === 'catalog';

    const categories = db.prepare('SELECT * FROM categories').all() as Category[];
    const fetchedProducts = (db.prepare('SELECT * FROM products ORDER BY id').all() as any[]).map(row => productSnapshot(row)!);
    const validProducts = fetchedProducts.filter(p => p.name !== 'Untitled Dish' && Number(p.pricePaisa) >= 0);
    const orders = catalogOnly ? [] : loadOrderHistory(db);
    const tables = catalogOnly ? [] : db.prepare('SELECT * FROM tables').all();
    const users = !catalogOnly && caller.role === 'admin' ? (db.prepare('SELECT * FROM users WHERE active=1').all() as any[]).map(publicUser) : [];

    const printerSettings = readPrinterSettings(db);

    const inventoryLogs = isCashier || catalogOnly ? [] : (db.prepare('SELECT * FROM inventory_logs ORDER BY timestamp DESC').all() as InventoryLog[]);

    res.json({
      categories,
      products: isCashier ? validProducts.map(stripProductCost) : validProducts,
      orders: isCashier ? orders.map(stripOrderCostAndProfit) : orders,
      tables,
      users: caller.role === 'admin' ? users : [],
      printerSettings,
      inventoryLogs,
      historyIncluded: !catalogOnly,
      isOnline: true,
    });
  });

  // PRODUCTS CRUD
  app.get('/api/products', (req: Request, res: Response) => {
    const caller = userFromToken(req.get('Authorization'));
    const isCashier = caller?.role === 'cashier';
    const fetchedProducts = (db.prepare('SELECT id FROM products').all() as { id: string }[]).map(row => loadProduct(db, row.id)!);
    const validProducts = fetchedProducts.filter(p => p.name !== 'Untitled Dish' && Number(p.pricePaisa) >= 0);
    res.json(isCashier ? validProducts.map(stripProductCost) : validProducts);
  });

  app.post('/api/products', requireStrictRole(['admin', 'manager']), (req, res) => {
    const data = req.body; validateProduct(data);
    const stockQuantity = integer(data.stockQuantity === undefined ? 0 : data.stockQuantity, 'Opening stock quantity');
    const id = data.id || `prod-${Date.now()}`;
    insertMapped('products', { ...data, id, stockQuantity, variations: stringifyJson(data.variations), bundledProducts: stringifyJson(data.bundledProducts) });
    res.status(201).json(loadProduct(db, id));
  });
  const updateCatalogProduct = db.transaction((id: string, data: any) => {
    validateProduct(data);
    if (!loadProduct(db, id)) problem('Product not found', 404);
    // Stock snapshots from menu forms are never inventory commands. Preserve
    // concurrent sales/adjustments, including requests from older clients.
    const fields = ['name', 'categoryId', 'categoryName', 'pricePaisa', 'originalPricePaisa', 'costPricePaisa',
      'minStockThreshold', 'image', 'description', 'isAvailable', 'isDeal'] as const;
    const catalog = Object.fromEntries(fields.filter(field => data[field] !== undefined).map(field => [field, data[field]]));
    const row = mappedValues('products', {
      ...catalog, variations: stringifyJson(data.variations),
      bundledProducts: stringifyJson(data.bundledProducts), updatedAt: new Date().toISOString()
    });
    db.prepare(`UPDATE products SET ${Object.keys(row).map(k => `"${k}"=?`).join(',')} WHERE id=?`).run(...Object.values(row), id);
    return loadProduct(db, id);
  });
  app.put('/api/products/:id', requireStrictRole(['admin', 'manager']), (req, res) => {
    res.json(updateCatalogProduct.immediate(req.params.id, req.body));
  });

  app.delete('/api/products/:id', requireStrictRole(['admin', 'manager']), (req: Request, res: Response) => {
    db.prepare('DELETE FROM products WHERE id = ?').run(req.params.id);
    res.json({ success: true });
  });

  const adjustInventory = db.transaction((data: any, caller: any) => {
    const { operationId, productId, changeAmount, reason, type } = data;
    const userId = caller.id;
    const userName = caller.name;
    if (typeof operationId !== 'string' || !operationId || !['restock', 'adjustment', 'waste'].includes(type)) problem('Invalid stock operation');
    const existing = db.prepare('SELECT * FROM inventory_logs WHERE id=?').get(operationId) as InventoryLog | undefined;
    if (existing) {
      if (existing.productId !== productId || existing.changeAmount !== changeAmount || existing.type !== type) problem('Stock operation identity conflicts', 409);
      return { product: loadProduct(db, productId), log: existing };
    }
    integer(changeAmount, 'Stock change', true);
    if (!changeAmount || (type === 'waste' && changeAmount > 0) || (type === 'restock' && changeAmount < 0)) problem('Review the stock change');
    const product = loadProduct(db, productId);
    if (!product) problem('Product not found', 404);
    const newStock = product.stockQuantity + changeAmount;
    if (newStock < 0) problem(`Only ${product.stockQuantity} in stock. Enter a smaller quantity.`);
    integer(newStock, 'New stock quantity');
    const timestamp = new Date().toISOString();
    const log = { id: operationId, productId, productName: product.name, previousStock: product.stockQuantity, changeAmount, newStock, type, reason: reason || '', userId, userName, timestamp };
    db.prepare('UPDATE products SET stockQuantity=?, updatedAt=? WHERE id=?').run(newStock, timestamp, productId);
    db.prepare('INSERT INTO inventory_logs (id,productId,productName,previousStock,changeAmount,newStock,type,reason,userId,userName,timestamp) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
      .run(operationId, productId, product.name, product.stockQuantity, changeAmount, newStock, type, reason || '', userId, userName, timestamp);
    db.prepare('INSERT INTO stock_movements (id,product_id,delta,type,ref,user_id,created_at) VALUES (?,?,?,?,?,?,?)').run(operationId, productId, changeAmount, type, operationId, userId, timestamp);
    return { product: loadProduct(db, productId), log };
  });
  app.post('/api/inventory/adjust', requireStrictRole(['admin', 'manager']), (req, res) => {
    try { res.json(adjustInventory.immediate(req.body, (req as any).caller)); }
    catch (error: any) { sendError(res, error); }
  });

  // CATEGORIES CRUD
  app.post('/api/categories', requireStrictRole(['admin', 'manager']), (req: Request, res: Response) => {
    const { name, icon, id: requestedId } = req.body;
    const id = requestedId || `cat-${Date.now()}`;
    db.prepare('INSERT INTO categories (id, name, icon, "order") VALUES (?, ?, ?, ?)').run(id, name, icon, 0);
    res.status(201).json({ id, name, icon, itemCount: 0, order: 0 });
  });

  app.put('/api/categories/:id', requireStrictRole(['admin', 'manager']), (req: Request, res: Response) => {
    const { id } = req.params;
    const { name, icon } = req.body;
    db.prepare('UPDATE categories SET name = ?, icon = ? WHERE id = ?').run(name, icon, id);

    // Update product category names
    db.prepare('UPDATE products SET categoryName = ? WHERE categoryId = ?').run(name, id);
    const updatedCategory = { ...(req.body || {}), id, name, icon };
    res.json(updatedCategory);
  });

  app.delete('/api/categories/:id', requireStrictRole(['admin', 'manager']), (req: Request, res: Response) => {
    const fallbackId = 'cat-uncategorized';
    const fallbackName = 'Uncategorized';
    if (req.params.id === fallbackId) {
      res.status(400).json({ error: 'The Uncategorized category cannot be deleted' });
      return;
    }
    const transaction = db.transaction(() => {
      // Deleting a category also deletes the dishes/deals in it. Past orders keep their own item snapshots.
      db.prepare('DELETE FROM products WHERE categoryId = ?').run(req.params.id);
      db.prepare('DELETE FROM categories WHERE id = ?').run(req.params.id);
    });
    transaction();
    res.json({ success: true });
  });

  // Receipt browsing reads committed server snapshots without mutating checkout.
  app.get('/api/receipts', (req, res, next) => {
    try { res.json(findReceipts(db, req.query)); } catch (error) { next(error); }
  });
  app.get('/api/receipts/:id', (req, res) => {
    const id = String(req.params.id);
    if (!id || id.length > 200) { res.status(400).json({ error: 'Invalid receipt reference.' }); return; }
    const order = loadOrder(id);
    if (!order || order.status === 'cancelled') { res.status(404).json({ error: 'Saved receipt not found. Search again.' }); return; }
    res.json((req as any).caller.role === 'cashier' ? stripOrderCostAndProfit(order) : order);
  });
  // Reconcile keys from this browser's durable outbox. Unsent keys are known only to the browser.
  app.get('/api/orders/pending-status', (req: Request, res: Response) => {
    const caller = userFromToken(req.get('Authorization'));
    const isCashier = caller?.role === 'cashier';
    const input = req.query.key;
    const keys = input === undefined ? [] : Array.isArray(input) ? input : [input];
    if (keys.length > 100 || keys.some(key => typeof key !== 'string' || key.length > 200)) {
      res.status(400).json({ error: 'Provide at most 100 valid outbox keys' });
      return;
    }
    const savedOrders: Order[] = [];
    const pendingKeys: string[] = [];
    for (const key of keys) {
      const row = db.prepare('SELECT id FROM orders WHERE idempotency_key = ?').get(key) as { id: string } | undefined;
      if (row) {
        const loaded = loadOrder(row.id)!;
        savedOrders.push(isCashier ? stripOrderCostAndProfit(loaded) : loaded);
      } else {
        pendingKeys.push(key as string);
      }
    }
    res.json({ savedOrders, pendingKeys, pendingCount: pendingKeys.length });
  });

  const reviewCheckout = db.transaction((input: any, caller: any) => {
    if (typeof input?.idempotencyKey === 'string') {
      const existing = db.prepare('SELECT id FROM orders WHERE idempotency_key=?').get(input.idempotencyKey) as { id: string } | undefined;
      if (existing) {
        const saved = loadOrder(existing.id)!;
        return { ...saved, pricingFingerprint: saved.pricingFingerprint || `saved:${saved.idempotencyKey}` };
      }
    }
    assertSaleGeneration(db, input);
    assertUnreviewedOwner(db, input, input?.idempotencyKey, caller);
    const quote = quoteSale(db, input);
    const origin = checkoutOrigin(db, input, quote.items, input.idempotencyKey, caller, true);
    return { ...quote, databaseGeneration: databaseGeneration(db), cashierId: origin.id, cashierName: origin.name, cashierRole: origin.role };
  });
  app.post('/api/orders/quote', (req, res) => {
    const caller = userFromToken(req.get('Authorization'));
    const isCashier = caller?.role === 'cashier';
    try {
      const quote = reviewCheckout.immediate(req.body, caller);
      res.json(isCashier ? stripOrderCostAndProfit(quote) : quote);
    }
    catch (error: any) { sendError(res, error); }
  });
  const createOrder = db.transaction((input: any, key: string, caller: any) => {
    const existing = db.prepare('SELECT id FROM orders WHERE idempotency_key=?').get(key) as { id: string } | undefined;
    if (existing) return loadOrder(existing.id)!;
    assertSaleGeneration(db, input);
    assertUnreviewedOwner(db, input, key, caller);
    const quote = quoteSale(db, input);
    const origin = checkoutOrigin(db, input, quote.items, key, caller, false);
    if (input.moneySchemaVersion !== 2 || input.pricingFingerprint !== quote.pricingFingerprint) {
      problem('Prices need review. Review the current total and retry this sale.', 409);
    }
    if (typeof input.id !== 'string' || !input.id.trim() || input.id.length > 200) problem('Sale identity is required');
    if (!['cash', 'card', 'scan', 'online'].includes(input.paymentMethod)) problem('Choose one supported payment method');
    const tenderedPaisa = input.paymentMethod === 'cash' ? integer(input.cashTenderedPaisa, 'Cash tender') : null;
    if (tenderedPaisa !== null && tenderedPaisa < quote.totalPaisa) problem('Cash tender must cover the server total');
    if (input.paymentMethod !== 'cash' && input.cashTenderedPaisa != null) problem('Only cash may carry tender');
    const createdAt = new Date().toISOString();
    const numbers = allocateOrderNumbers(db, new Date(createdAt));
    // Original operator comes from the server-owned review record; the current
    // authenticated submitter is recorded separately when another user recovers it.
    const cashierId = origin.id;
    const cashierName = origin.name;
    const cashierRole = origin.role;
    const order = {
      ...input, ...quote, ...numbers, status: 'completed', cashierId, cashierName, cashierRole,
      recordedById: caller.id, recordedByName: caller.name, recordedByRole: caller.role,
      createdAt, idempotency_key: key, legacyDerived: false, profitIncomplete: false,
      changeDuePaisa: tenderedPaisa === null ? 0 : tenderedPaisa - quote.totalPaisa
    };
    insertMapped('orders', order);
    for (const item of quote.items) {
      const prod = db.prepare('SELECT stockQuantity FROM products WHERE id=?').get(item.productId) as any;
      insertMapped('order_items', {
        ...item, orderId: input.id, legacyDerived: false,
        selectedVariations: stringifyJson(item.selectedVariations), bundledProducts: stringifyJson(item.bundledProducts)
      });
      db.prepare('UPDATE products SET stockQuantity=stockQuantity-? WHERE id=?').run(item.quantity, item.productId);
      db.prepare("INSERT INTO stock_movements (id,product_id,delta,type,ref,user_id,created_at) VALUES (?,?,?,'sale',?,?,?)")
        .run(randomUUID(), item.productId, -item.quantity, input.id, cashierId, createdAt);
      db.prepare(`INSERT INTO inventory_logs (id,productId,productName,previousStock,changeAmount,newStock,type,reason,userId,userName,timestamp)
        VALUES (?,?,?,?,?,?,'sale',?,?,?,?)`).run(randomUUID(), item.productId, item.productName, prod.stockQuantity, -item.quantity,
        prod.stockQuantity - item.quantity, `Order ${order.orderNumber}`, cashierId, cashierName, createdAt);
    }
    insertMapped('payments', {
      id: randomUUID(), order_id: input.id, method: input.paymentMethod,
      amountPaisa: quote.totalPaisa, tenderedPaisa, created_at: createdAt
    });
    return loadOrder(input.id)!;
  });
  app.post('/api/orders', requireStrictRole(['admin', 'manager', 'cashier']), (req, res) => {
    const key = req.get('Idempotency-Key') || req.body?.idempotencyKey;
    if (typeof key !== 'string' || !key.trim() || key.length > 200) { res.status(400).json({ error: 'An idempotency key is required' }); return; }
    const caller = (req as any).caller;
    try {
      const savedOrder = createOrder.immediate(req.body, key, caller);
      res.status(201).json({ success: true, order: caller?.role === 'cashier' ? stripOrderCostAndProfit(savedOrder) : savedOrder });
    }
    catch (error: any) {
      const status = error.status || (['SQLITE_CONSTRAINT_UNIQUE', 'SQLITE_CONSTRAINT_PRIMARYKEY'].includes(error.code) ? 409 : error.code ? 500 : 400);
      res.status(status).json({ error: error.status ? error.message : 'Sale could not be saved. Review this cart before retrying.', code: error.recoveryCode });
    }
  });

  app.get('/api/auth/approvers', requireStrictRole(['admin', 'manager', 'cashier']), (_req: Request, res: Response) => {
    res.set('Cache-Control', 'no-store').json(getEligibleApprovers(db));
  });

  const recordRefund = (run: (req: Request, key: string, caller: any) => ReturnType<typeof executeRefund>) => (req: Request, res: Response) => {
    const key = req.get('Idempotency-Key');
    if (typeof key !== 'string' || !key.trim() || key.length > 200) {
      res.status(400).json({ error: 'An idempotency key is required' });
      return;
    }
    const caller = (req as any).caller;
    try {
      const result = run(req, key.trim(), caller);
      const isCashier = caller?.role === 'cashier';
      res.status(result.idempotentReplay ? 200 : 201).json({
        success: true,
        refund: isCashier ? stripRefundCost(result.refund) : result.refund,
        order: isCashier ? stripOrderCostAndProfit(result.order) : result.order,
      });
    } catch (error: any) {
      sendError(res, error);
    }
  };
  app.post('/api/orders/:id/refund', requireStrictRole(['admin', 'manager', 'cashier']), recordRefund((req, key, caller) => {
    const approver = authorizeRefundActor(db, caller, req.body?.managerOverride, lockouts, verifySecret);
    return executeRefund(db, String(req.params.id), req.body, key, caller, approver, loadOrder);
  }));
  app.post('/api/orders/:id/correct', requireStrictRole(['admin', 'manager', 'cashier']), recordRefund((req, key, caller) =>
    executeCorrection(db, String(req.params.id), req.body, key, caller, loadOrder)));

  // PROFIT REPORT (manager and admin only; cashiers get 403 per Spec Section 7 & 16.7)
  app.get('/api/reports/profit', requireStrictRole(['admin', 'manager']), (_req: Request, res: Response) => {
    const orders = (db.prepare("SELECT id FROM orders WHERE profit_incomplete = 0 AND status != 'cancelled' ORDER BY createdAt DESC").all() as { id: string }[]).map(row => loadOrder(row.id)!);
    const totalRevenuePaisa = orders.reduce((sum, o) => sum + orderNetRevenuePaisa(o), 0);
    const totalCostPaisa = orders.reduce((sum, o) => sum + orderNetCostPaisa(o), 0);
    const totalProfitPaisa = orders.reduce((sum, o) => sum + orderNetProfitPaisa(o), 0);
    const totalRefundedPaisa = orders.reduce((sum, o) => sum + orderRefundedPaisa(o), 0);
    res.json({ orderCount: orders.length, totalRevenuePaisa, totalCostPaisa, totalProfitPaisa, totalRefundedPaisa, orders });
  });

  // AUTHENTICATION (Spec Section 7: login and logout — no self-signup or self-reset)
  const insertUser = (b: any, role: string) => {
    const id = `user-${randomUUID()}`;
    const username = String(b.username).trim().toLowerCase();
    const pinHash = hashSecret(b.pin);
    db.prepare(`INSERT INTO users (id, name, username, email, password, pin, role, avatar, active, branch, securityQuestion, securityAnswer)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`).run(
      id, String(b.name).trim(), username, String(b.email || `${username}@maltivacrust.com`).trim(), hashSecret(b.password), pinHash,
      role, b.avatar || '', b.branch || '', 'Registered 4-digit PIN', pinHash);
    return db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  };

  app.post('/api/auth/login', (req: Request, res: Response) => {
    const username = String(req.body?.username || '').trim().toLowerCase();
    const secret = String(req.body?.pin ?? req.body?.password ?? '');
    const user = db.prepare(`SELECT * FROM users WHERE (lower(username) = ? OR lower(email) = ?) AND active = 1
      ORDER BY lower(username) = ? DESC LIMIT 1`).get(username, username, username) as any;
    const lockKey = lockouts.signInKey(user?.id, username, secret);
    if (isLocked(lockKey)) {
      res.status(429).json({
        error: lockKey.endsWith(':pin')
          ? 'PIN sign-in is locked for 5 minutes after failed attempts. Sign in with your password or ask an administrator.'
          : 'Password sign-in is locked for 5 minutes after failed attempts. Ask an administrator to reset it.'
      });
      return;
    }

    // The password is checked first so the stronger credential decides the session scope.
    const scope: SessionScope | null = !user ? null
      : verifySecret(user.password, secret) ? 'staff'
        : verifySecret(user.pin, secret) ? 'till' : null;
    if (user && scope) {
      clearFailures(lockKey);
      // Accounts added outside the server can still hold plain text; hash on first use.
      if (!isHashed(user.password) || !isHashed(user.pin) || !isHashed(user.securityAnswer)) {
        db.prepare('UPDATE users SET password = ?, pin = ?, securityAnswer = ? WHERE id = ?').run(
          hashIfPlain(user.password), hashIfPlain(user.pin), hashIfPlain(user.securityAnswer), user.id);
      }
      const session = signToken(user.id, scope);
      res.json({ success: true, user: publicUser(sessionUser(user, scope)), ...session });
    } else {
      recordFailure(lockKey);
      res.status(401).json({ error: 'Invalid credentials' });
    }
  });

  app.get('/api/auth/session', (req: Request, res: Response) => {
    const caller = (req as any).caller;
    res.set('Cache-Control', 'no-store').json({ user: publicUser(caller), expiresAt: caller.authExpiresAt });
  });

  app.post('/api/auth/logout', (req: Request, res: Response) => {
    db.prepare('DELETE FROM auth_sessions WHERE id=?').run((req as any).caller.authSessionId);
    res.json({ success: true });
  });

  // USER MANAGEMENT (administrators only). Every change is recorded in staff_events
  // inside the same transaction, so no account change can happen without a record.
  const actorOf = (caller: any): StaffActor => ({ id: caller.id, username: caller.username });
  const subjectOf = (user: any) => ({ id: user.id, username: user.username });

  /** Changing your own PIN or password needs your current password, so an unlocked
   * admin screen cannot be used to take the account over. */
  const confirmOwnCredentialChange = (caller: any, target: any, b: any, res: Response) => {
    if (target.id !== caller.id || (!b.pin && !b.password)) return true;
    const key = `reauth:${caller.id}`;
    if (isLocked(key)) { res.status(429).json({ error: 'Too many incorrect passwords. Wait five minutes.' }); return false; }
    if (!verifySecret(caller.password, b.currentPassword)) {
      recordFailure(key);
      res.status(400).json({ code: 'CURRENT_PASSWORD_REQUIRED', error: 'Enter your current password to change your own PIN or password.' });
      return false;
    }
    clearFailures(key);
    return true;
  };

  app.get('/api/users', requireAdmin, (_req: Request, res: Response) => {
    res.json((db.prepare('SELECT * FROM users ORDER BY createdAt').all() as any[]).map(publicUser));
  });

  app.get('/api/users/events', requireAdmin, (req: Request, res: Response) => {
    const limit = Number(req.query.limit ?? 100);
    res.json({ events: listStaffEvents(db, Number.isSafeInteger(limit) ? limit : 100) });
  });

  app.post('/api/users', requireAdmin, (req: Request, res: Response) => {
    const b = req.body || {};
    if (!String(b.name || '').trim()) { res.status(400).json({ error: 'Full name is required.' }); return; }
    const username = String(b.username || '').trim().toLowerCase();
    if (!USERNAME_RE.test(username)) { res.status(400).json({ error: 'Username must be 3-32 characters: letters, numbers, . _ -' }); return; }
    if (!['admin', 'manager', 'cashier'].includes(b.role)) { res.status(400).json({ error: 'Choose a valid role.' }); return; }
    const invalid = validateNewCredentials(b);
    if (invalid) { res.status(400).json({ error: invalid }); return; }
    const email = String(b.email || `${username}@maltivacrust.com`).trim().toLowerCase();
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { res.status(400).json({ error: 'Enter a valid email address.' }); return; }
    // Sign-in accepts a username or an email, so an email can never belong to two accounts.
    if (db.prepare('SELECT 1 FROM users WHERE lower(email) = ?').get(email)) {
      res.status(409).json({ error: `Email "${email}" is already used by another account.` }); return;
    }
    b.email = email;
    if (db.prepare('SELECT 1 FROM users WHERE lower(username) = ?').get(username)) {
      res.status(409).json({ error: `Username "${username}" is already taken.` }); return;
    }
    const created = db.transaction(() => {
      const user = insertUser(b, b.role);
      recordStaffEvent(db, actorOf((req as any).caller), subjectOf(user), 'created', b.role);
      return user;
    })();
    res.status(201).json(publicUser(created));
  });

  app.put('/api/users/:id', requireAdmin, (req: Request, res: Response) => {
    const target = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id) as any;
    if (!target) { res.status(404).json({ error: 'User not found.' }); return; }
    const b = req.body || {};
    const caller = (req as any).caller;
    if (b.active !== undefined && typeof b.active !== 'boolean') { res.status(400).json({ error: 'Account status must be true or false.' }); return; }
    const nextActive = b.active === undefined ? Boolean(target.active) : b.active;
    const nextRole = b.role === undefined ? target.role : b.role;
    if (!['admin', 'manager', 'cashier'].includes(nextRole)) { res.status(400).json({ error: 'Choose a valid role.' }); return; }
    const losesAdmin = target.role === 'admin' && (!nextActive || nextRole !== 'admin');
    if (losesAdmin) {
      const { count } = db.prepare("SELECT count(*) as count FROM users WHERE role = 'admin' AND active = 1 AND id != ?").get(target.id) as { count: number };
      if (count === 0) { res.status(400).json({ error: 'At least one active administrator is required.' }); return; }
      if (target.id === caller.id) { res.status(400).json({ error: 'You cannot suspend or demote your own account.' }); return; }
    }
    const invalid = validateNewCredentials(b, false);
    if (invalid) { res.status(400).json({ error: invalid }); return; }
    const nextName = b.name ? String(b.name).trim() : target.name;
    if (b.name && nextName.length > 100) { res.status(400).json({ error: 'Full name must be 100 characters or fewer.' }); return; }
    if (!confirmOwnCredentialChange(caller, target, b, res)) return;
    const nextPin = b.pin ? hashSecret(b.pin) : target.pin;
    const nextSecurityAnswer = b.pin ? nextPin : target.securityAnswer;
    db.transaction(() => {
      db.prepare('UPDATE users SET name = ?, role = ?, active = ?, password = ?, pin = ?, securityAnswer = ? WHERE id = ?').run(
        nextName, nextRole, nextActive ? 1 : 0,
        b.password ? hashSecret(b.password) : target.password, nextPin, nextSecurityAnswer, target.id);
      if (b.pin || b.password || nextRole !== target.role || nextActive !== Boolean(target.active)) {
        db.prepare('DELETE FROM auth_sessions WHERE user_id=?').run(target.id);
      }
      const actor = actorOf(caller), subject = subjectOf(target);
      if (nextName !== target.name) recordStaffEvent(db, actor, subject, 'renamed', `${target.name} to ${nextName}`);
      if (nextRole !== target.role) recordStaffEvent(db, actor, subject, 'role_changed', `${target.role} to ${nextRole}`);
      if (nextActive !== Boolean(target.active)) recordStaffEvent(db, actor, subject, nextActive ? 'reactivated' : 'suspended');
      if (b.password) recordStaffEvent(db, actor, subject, 'password_changed');
      if (b.pin) recordStaffEvent(db, actor, subject, 'pin_changed');
    })();
    if (b.pin || b.password || (b.active !== undefined && nextActive)) {
      lockouts.clearAccount(target.id);
    }
    res.json(publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(target.id)));
  });

  // Reset another user's PIN and unlock account (Spec Section 2.1 & Section 7)
  app.post('/api/users/:id/reset-pin', requireAdmin, (req: Request, res: Response) => {
    const target = db.prepare('SELECT * FROM users WHERE id = ?').get(req.params.id) as any;
    if (!target) { res.status(404).json({ error: 'User not found.' }); return; }
    const b = req.body || {};
    if (typeof b.pin !== 'string' || !/^\d{4}$/.test(b.pin)) {
      res.status(400).json({ error: 'PIN must be exactly 4 digits.' });
      return;
    }
    if (b.password !== undefined && (typeof b.password !== 'string' || b.password.length < MIN_PASSWORD)) {
      res.status(400).json({ error: `Password must be at least ${MIN_PASSWORD} characters.` });
      return;
    }
    const caller = (req as any).caller;
    if (!confirmOwnCredentialChange(caller, target, b, res)) return;
    const nextPin = hashSecret(b.pin);
    const nextPassword = b.password ? hashSecret(b.password) : target.password;
    db.transaction(() => {
      db.prepare('UPDATE users SET pin = ?, password = ?, securityAnswer = ? WHERE id = ?').run(
        nextPin, nextPassword, nextPin, target.id);
      db.prepare('DELETE FROM auth_sessions WHERE user_id=?').run(target.id);
      recordStaffEvent(db, actorOf(caller), subjectOf(target), 'pin_changed', 'reset and unlocked');
      if (b.password) recordStaffEvent(db, actorOf(caller), subjectOf(target), 'password_changed');
    })();
    lockouts.clearAccount(target.id);
    res.json(publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(target.id)));
  });

  // SETTINGS
  app.get('/api/settings/printer', (_req: Request, res: Response) => {
    res.json(readPrinterSettings(db));
  });

  app.put('/api/settings/printer', requireStrictRole(['admin']), (req: Request, res: Response) => {
    const data = req.body;
    if (data.taxInclusive !== undefined && typeof data.taxInclusive !== 'boolean') problem('Tax mode must be a boolean');
    if (data.voidOrderPermission !== undefined && !['admin', 'manager', 'cashier'].includes(data.voidOrderPermission)) {
      problem('Order void permission must be admin, manager, or cashier');
    }
    for (const key of ['receiptHeading', 'receiptThankYou', 'receiptContact']) {
      if (data[key] !== undefined && (typeof data[key] !== 'string' || data[key].length > RECEIPT_LINE_MAX_LENGTH)) {
        problem(`Receipt lines must be text of at most ${RECEIPT_LINE_MAX_LENGTH} characters`);
      }
    }
    const stmt = db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)');

    const settingsToSave = {
      storeName: data.storeName,
      tagline: data.tagline,
      address: data.address,
      whatsApp: data.whatsApp,
      receiptHeading: data.receiptHeading,
      receiptThankYou: data.receiptThankYou,
      receiptContact: data.receiptContact,
      globalLowStockThreshold: data.globalLowStockThreshold === undefined ? undefined : String(integer(data.globalLowStockThreshold, 'Low-stock threshold')),
      kitchenPrinterEnabled: data.kitchenPrinterEnabled === undefined ? undefined : String(Boolean(data.kitchenPrinterEnabled)),
      voidOrderPermission: data.voidOrderPermission,
      taxBp: data.taxBp === undefined ? undefined : String(integer(data.taxBp, 'Tax basis points')),
      taxInclusive: data.taxInclusive === undefined ? undefined : data.taxInclusive ? 'true' : 'false',
      paperWidth: data.paperWidth,
      autoPrintDualSlips: data.autoPrintDualSlips ? 'true' : 'false',
      customerDisplayGreeting: data.customerDisplayGreeting,
    };

    for (const [key, value] of Object.entries(settingsToSave)) {
      if (value !== undefined) stmt.run(key, value);
    }

    res.json({ success: true });
  });

  app.get('/api/maintenance/backups', requireAdmin, (_req, res) => {
    res.json({ backups: backups.list(), directory: backups.directory });
  });
  app.post('/api/maintenance/backups', requireAdmin, async (req, res, next) => {
    try { res.status(201).json({ ...await backups.create((req as any).caller.id), directory: backups.directory }); }
    catch (error) { next(error); }
  });
  app.get('/api/maintenance/backups/:filename', requireAdmin, (req, res, next) => {
    try { res.download(backups.download(String(req.params.filename)), String(req.params.filename)); }
    catch (error) { next(error); }
  });
  app.post('/api/maintenance/restore/preview', requireAdmin, express.raw({ type: 'application/octet-stream', limit: '64mb' }), (req, res, next) => {
    try { res.json(backups.preview(req.body, (req as any).caller.authSessionId)); }
    catch (error) { next(error); }
  });
  app.delete('/api/maintenance/restore/preview/:token', requireAdmin, (req, res, next) => {
    try { backups.discard(String(req.params.token), (req as any).caller.authSessionId); res.json({ success: true }); }
    catch (error) { next(error); }
  });
  app.post('/api/maintenance/restore', requireAdmin, (req, res, next) => {
    const caller = (req as any).caller, key = `restore:${caller.id}`;
    if (isLocked(key)) { res.status(429).json({ error: 'Too many incorrect passwords. Wait five minutes.' }); return; }
    if (!verifySecret(caller.password, req.body?.password)) {
      recordFailure(key); res.status(400).json({ error: 'Enter your current administrator password.' }); return;
    }
    if (req.body?.confirmation !== 'RESTORE') { res.status(400).json({ error: 'Type RESTORE to confirm replacing server data.' }); return; }
    try {
      const result = backups.restore(req.body?.token, caller.authSessionId, caller.id);
      clearFailures(key);
      res.set('X-POS-Database-Generation', result.databaseGeneration);
      res.set('X-POS-Database-Restored', 'true');
      res.json(result);
    } catch (error) { next(error); }
  });

  // Unknown or removed API routes never fall through to the interface handler.
  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'Not found' });
  });

  app.use((error: any, _req: Request, res: Response, _next: any) => {
    sendError(res, error);
  });
  // Vite Middleware
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    // __dirname is the bundled dist-server directory; tsx uses the source entry.
    const serverDirectory = typeof __dirname === 'string' ? __dirname : path.dirname(path.resolve(process.argv[1]));
    const rendererDirectory = process.env.MALTIVA_POS_RENDERER_DIR || path.resolve(serverDirectory, path.basename(serverDirectory) === 'dist-server' ? '../dist' : 'dist');
    if (!fs.existsSync(path.join(rendererDirectory, 'index.html'))) throw new Error('POS interface is missing. Reinstall the application.');
    app.use((_req, res, next) => {
      res.set('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self'; connect-src 'self'; frame-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'");
      next();
    });
    app.use(express.static(rendererDirectory));
    app.get('*', (req: Request, res: Response) => {
      res.sendFile(path.join(rendererDirectory, 'index.html'));
    });
  }

  return await new Promise<Server>((resolve, reject) => {
    const server = app.listen(Number(PORT), HOST);
    server.once('error', reject);
    server.once('listening', () => {
      server.removeListener('error', reject);
      console.log(`Maltiva Professional POS running on http://${HOST}:${PORT}`);
      resolve(server);
    });
  });
}

export async function startPosServer() {
  await initDb();
  hashLegacyCredentials();
  seedDatabase();
  return startServer();
}

export function needsInitialOwner() {
  return (db.prepare('SELECT count(*) n FROM users').get() as { n: number }).n === 0;
}

// Available only to the desktop utility process, never exposed as an HTTP route.
export function provisionInitialOwner(input: any) {
  const name = typeof input?.name === 'string' ? input.name.trim() : '';
  const username = typeof input?.username === 'string' ? input.username.trim().toLowerCase() : '';
  const password = typeof input?.password === 'string' ? input.password : '';
  const pin = typeof input?.pin === 'string' ? input.pin : '';
  if (!name || name.length > 100 || !/^[a-z0-9._-]{3,32}$/.test(username) || password.length < 10 || password.length > 128 || !/^\d{4}$/.test(pin)) {
    throw new Error('Enter your name, a valid username, a password of 10–128 characters, and a four-digit PIN.');
  }
  const passwordHash = hashSecret(password), pinHash = hashSecret(pin);
  db.transaction(() => {
    if (!needsInitialOwner()) throw new Error('Owner setup is already complete. Sign in with an existing account.');
    const id = `user-${randomUUID()}`;
    db.prepare("INSERT INTO users (id,name,username,password,pin,role,active,avatar) VALUES (?,?,?,?,?,'admin',1,'')")
      .run(id, name, username, passwordHash, pinHash);
    recordStaffEvent(db, SETUP_ACTOR, { id, username }, 'created', 'admin');
  })();
}

export async function stopPosServer(server: Server) {
  await new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
    server.closeIdleConnections();
  });
  db.close();
}

if (process.env.MALTIVA_POS_MANAGED !== '1') {
  startPosServer().catch(error => { console.error(error); db.close(); process.exitCode = 1; });
}
