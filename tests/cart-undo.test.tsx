import 'fake-indexeddb/auto';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../src/App';
import { PosStorage } from '../src/services/storage';
import { INITIAL_CATEGORIES, INITIAL_PRINTER_SETTINGS, INITIAL_PRODUCTS, INITIAL_USERS } from '../src/data/initialData';
import { normalizeProduct } from '../src/utils/normalizeProduct';
import type { CartItem, Product } from '../src/types/pos';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const [dish, side] = INITIAL_PRODUCTS;
let products: Product[];

const line = (cartItemId: string, product: Product, quantity: number, extra: Partial<CartItem> = {}): CartItem => ({
  cartItemId, product: normalizeProduct(product), quantity, selectedVariations: [],
  unitPricePaisa: product.pricePaisa, unitCostPaisa: 0,
  totalPricePaisa: product.pricePaisa * quantity, totalCostPaisa: 0, ...extra,
});
const customized = () => line('custom', dish, 2, {
  notes: 'No onion',
  selectedVariations: [{ groupId: 'size', groupName: 'Size', optionId: 'large', optionName: 'Large', priceDeltaPaisa: 0, costDeltaPaisa: 0 }],
});

beforeEach(() => {
  localStorage.clear();
  products = structuredClone(INITIAL_PRODUCTS).map(product => ({ ...product, stockQuantity: 5, isAvailable: true }));
  PosStorage.setSession(INITIAL_USERS[0]); PosStorage.setProducts(products); PosStorage.setToken('undo-test-session');
  vi.stubGlobal('fetch', async (url: string) => {
    if (url === '/api/auth/session') return json({ user: INITIAL_USERS[0], expiresAt: Date.now() + 3600000 });
    if (url === '/api/orders/quote') return new Promise<Response>(() => {});
    if (url.startsWith('/api/orders/pending-status')) return json({ savedOrders: [], pendingKeys: [] });
    if (url.startsWith('/api/data')) return json({ categories: INITIAL_CATEGORIES, products, orders: [], tables: [], users: INITIAL_USERS, printerSettings: INITIAL_PRINTER_SETTINGS, inventoryLogs: [] });
    return json([]);
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function open(cart: CartItem[]) {
  PosStorage.setDraft({ cart, paymentMethod: 'cash' });
  const user = userEvent.setup(); render(<App />);
  await screen.findAllByRole('button', { name: `Remove ${cart[0].product.name}` });
  return user;
}
const draft = () => PosStorage.getDraft()?.cart ?? [];
const undo = (product: Product) => screen.getByRole('button', { name: `Undo removing ${product.name}` });

describe('undo after removing a cart line', () => {
  it('restores the quantity, options, notes and position', async () => {
    const user = await open([customized(), line('second', side, 1)]);
    await user.click(screen.getByRole('button', { name: `Remove ${dish.name}` }));
    expect(draft().map(item => item.cartItemId)).toEqual(['second']);
    expect(screen.getByRole('status', { name: 'Item removed' })).toHaveTextContent(`Removed 2 x ${dish.name}`);
    await user.click(undo(dish));
    expect(draft().map(item => item.cartItemId)).toEqual(['custom', 'second']);
    expect(draft()[0]).toMatchObject({ quantity: 2, notes: 'No onion', selectedVariations: [{ optionName: 'Large' }] });
    expect(screen.queryByRole('status', { name: 'Item removed' })).not.toBeInTheDocument();
  });

  it('also covers lowering the last one to zero', async () => {
    const user = await open([line('only', dish, 1)]);
    await user.click(screen.getByRole('button', { name: `Decrease quantity of ${dish.name}` }));
    expect(draft()).toHaveLength(0);
    await user.click(undo(dish));
    expect(draft()).toMatchObject([{ cartItemId: 'only', quantity: 1 }]);
  });

  it('refuses to go past the stock that is left', async () => {
    const user = await open([line('plain', dish, 4), customized()]);
    await user.click(screen.getAllByRole('button', { name: `Remove ${dish.name}` })[0]);
    const quantity = screen.getByRole('button', { name: `Increase quantity of ${dish.name}` });
    await user.click(quantity);
    await user.click(undo(dish));
    expect(draft()).toMatchObject([{ cartItemId: 'custom', quantity: 3 }]);
    expect(screen.getByText(new RegExp(`Insufficient stock for ${dish.name}`))).toBeInTheDocument();
  });

  it('joins a plain line that was added again', async () => {
    const user = await open([line('plain', side, 2)]);
    await user.click(screen.getByRole('button', { name: `Remove ${side.name}` }));
    await user.click(screen.getByRole('button', { name: `Add one ${side.name}` }));
    await user.click(undo(side));
    expect(draft()).toHaveLength(1);
    expect(draft()[0]).toMatchObject({ quantity: 3, totalPricePaisa: side.pricePaisa * 3 });
  });

  it('is withdrawn when checkout starts or the order is cleared', async () => {
    const user = await open([line('first', dish, 1), line('second', side, 1)]);
    await user.click(screen.getByRole('button', { name: `Remove ${dish.name}` }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Complete Order (Cash)' })).toBeEnabled());
    await user.click(screen.getByRole('button', { name: 'Complete Order (Cash)' }));
    expect(screen.getByText(/Checkout is locked/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Undo removing/ })).not.toBeInTheDocument();
    cleanup();

    localStorage.removeItem('tasty_pos_draft');
    const next = await open([line('first', dish, 1), line('second', side, 1)]);
    await next.click(screen.getByRole('button', { name: `Remove ${dish.name}` }));
    await next.click(screen.getByRole('button', { name: 'Clear order' }));
    await next.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Clear all items' }));
    expect(screen.queryByRole('button', { name: /^Undo removing/ })).not.toBeInTheDocument();
  });
});
