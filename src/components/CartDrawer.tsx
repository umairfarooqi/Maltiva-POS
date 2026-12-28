import React from 'react';
import { Trash2, Printer, X, Banknote, CreditCard, ScanLine } from 'lucide-react';
import { ConfirmDialog, Dialog } from './ui/Dialog';
import { CashKeypad } from './CashKeypad';
import { CartItem, PaymentMethod } from '../types/pos';
import { formatPKR } from '../utils/formatCurrency';
import { computeTotals, parseRupees, rupeeText } from '../shared/money';
import { QuantityStepper } from './ui/QuantityStepper';
import { Button } from './ui/Button';
import { Input } from './ui/Field';
import { SegmentedControl } from './ui/SegmentedControl';
import { alertClasses } from './ui/Alert';

/** Amounts a customer is likely to hand over: the next round notes above the total. */
function quickCashAmounts(totalPaisa: number): number[] {
  const above = (step: number) => Math.ceil(totalPaisa / 100 / step) * step;
  const amounts = [...new Set([above(100), above(500), above(1000), above(1000) + 1000, above(5000)])]
    .filter(amount => amount * 100 > totalPaisa).sort((a, b) => a - b);
  return amounts.length > 4 ? amounts.filter(amount => amount !== above(1000) + 1000).slice(0, 4) : amounts;
}

interface CartDrawerProps {
  error?: string;
  cart: CartItem[];
  orderNumber: string;
  tokenNumber: number;
  onUpdateQuantity: (cartItemId: string, delta: number) => void;
  onRemoveItem: (cartItemId: string) => void;
  /** Line that was just removed and can still be put back. */
  removedItem?: CartItem | null;
  onUndoRemove?: () => void;
  onEditItem?: (item: CartItem) => void;
  onClearCart: () => void;
  taxBp: number;
  taxInclusive?: boolean;
  paymentMethod: PaymentMethod;
  onSelectPaymentMethod: (method: PaymentMethod) => void;
  onPlaceOrder: (cashTenderedPaisa: number, paymentMethod: PaymentMethod) => void;
  onOpenPrintModal: () => void;
  canReprintLastOrder?: boolean;
  openingLastReceipt?: boolean;
  isProcessing: boolean;
  isMobileOpen?: boolean;
  onCloseMobile?: () => void;
}

export const CartDrawer: React.FC<CartDrawerProps> = ({
  cart,
  error,
  orderNumber,
  tokenNumber: _tokenNumber,
  onUpdateQuantity,
  onRemoveItem,
  removedItem = null,
  onUndoRemove,
  onEditItem,
  onClearCart,
  taxBp,
  taxInclusive = false,
  paymentMethod,
  onSelectPaymentMethod,
  onPlaceOrder,
  onOpenPrintModal,
  canReprintLastOrder = false,
  openingLastReceipt = false,
  isProcessing,
  isMobileOpen = false,
  onCloseMobile,
}) => {
  const [keypadOpen, setKeypadOpen] = React.useState(false);
  const [confirmClear, setConfirmClear] = React.useState(false);
  const { subtotalPaisa, taxPaisa, totalPaisa: totalPayable } = computeTotals(cart, { taxBp, taxInclusive });
  const totalCount = cart.reduce((s, it) => s + it.quantity, 0);
  const [cashTenderedPaisa, setCashTendered] = React.useState(totalPayable);
  const [tenderText, setTenderText] = React.useState(rupeeText(totalPayable));
  const [invalidTender, setInvalidTender] = React.useState(false);

  React.useEffect(() => {
    setCashTendered(totalPayable);
    setTenderText(rupeeText(totalPayable)); setInvalidTender(false);
  }, [totalPayable]);

  // Keep the line that was just added or changed in view on long orders.
  const linesRef = React.useRef<HTMLDivElement>(null);
  const previousQuantities = React.useRef(new Map<string, number>());
  React.useEffect(() => {
    const changed = [...cart].reverse().find(item => previousQuantities.current.get(item.cartItemId) !== item.quantity);
    if (changed) Array.from(linesRef.current?.children || []).find(line => (line as HTMLElement).dataset.lineId === changed.cartItemId)?.scrollIntoView?.({ block: 'nearest' });
    previousQuantities.current = new Map(cart.map(item => [item.cartItemId, item.quantity]));
  }, [cart]);

  const changeDuePaisa = Math.max(0, cashTenderedPaisa - totalPayable);
  const cashPaymentValid = paymentMethod !== 'cash' || (!invalidTender && cashTenderedPaisa >= totalPayable);
  const paymentMethods = [
    { value: 'cash', label: 'Cash', Icon: Banknote },
    { value: 'card', label: 'Card', Icon: CreditCard },
    { value: 'scan', label: 'Scan', Icon: ScanLine },
  ] as const;

  const drawerContent = (
    <div className="w-full min-h-0 h-full bg-pos-surface flex flex-col justify-between select-none border-l border-pos-border font-sans">
      <div className="flex shrink-0 items-center justify-between border-b border-pos-divider bg-pos-chrome py-2.5 pl-4 pr-2">
        <h2 className="text-base font-semibold text-pos-text">
          {orderNumber ? `Order ${orderNumber}` : 'New order'}
          {totalCount > 0 && <span className="ml-2 text-sm font-normal text-pos-muted">{totalCount} {totalCount === 1 ? 'item' : 'items'}</span>}
        </h2>

        <div className="flex items-center gap-1">
          <Button variant="ghost-destructive" size="icon"
            onClick={() => setConfirmClear(true)}
            disabled={cart.length === 0 || isProcessing}
            title="Clear Order"
            aria-label="Clear order"
          >
            <Trash2 className="size-5" aria-hidden="true" />
          </Button>
          {isMobileOpen && onCloseMobile && (
            <Button variant="ghost" size="icon"
              type="button"
              disabled={isProcessing}
              onClick={onCloseMobile}
              title="Close order drawer"
              aria-label="Close order drawer"
            >
              <X className="w-5 h-5" />
            </Button>
          )}
        </div>
      </div>

      {/* SCROLLABLE RECEIPT ITEMS */}
      <div className="min-h-0 flex-1 overflow-y-auto pl-4 pr-2 py-1">
        {error && isMobileOpen && <p role="alert" className="text-sm text-pos-danger-text mb-3">{error}</p>}

        {cart.length === 0 ? (
          <div className="flex h-full min-h-40 flex-col items-center justify-center px-6 text-center">
            <p className="text-sm font-medium text-pos-secondary">Cart is empty</p>
            <p className="mt-1 text-sm text-pos-muted">Tap a dish to add it here.</p>
          </div>
        ) : (
          <div ref={linesRef} className="divide-y divide-pos-divider">
            {cart.map(item => (
              <div
                key={item.cartItemId}
                data-line-id={item.cartItemId}
                className="py-2"
              >
                <div className="flex items-center gap-2">
                  <div className="min-w-0 flex-1">
                    {onEditItem ? (
                      <button type="button" disabled={isProcessing} onClick={() => onEditItem(item)}
                        aria-label={`Edit ${item.product.name}`}
                        className="min-h-pos-touch w-full cursor-pointer text-left text-sm font-medium text-pos-text break-words leading-snug disabled:opacity-40">
                        {item.product.name}
                        <span className="mt-0.5 block text-xs font-normal tabular-nums text-pos-muted">{formatPKR(item.totalPricePaisa)}</span>
                      </button>
                    ) : (
                      <div className="text-sm font-medium text-pos-text break-words">
                        {item.product.name}
                        <span className="mt-0.5 block text-xs font-normal tabular-nums text-pos-muted">{formatPKR(item.totalPricePaisa)}</span>
                      </div>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-3">
                    <QuantityStepper
                      value={item.quantity}
                      disabled={isProcessing}
                      decrementLabel={`Decrease quantity of ${item.product.name}`}
                      incrementLabel={`Increase quantity of ${item.product.name}`}
                      onDecrement={() => onUpdateQuantity(item.cartItemId, -1)}
                      onIncrement={() => onUpdateQuantity(item.cartItemId, 1)}
                    />
                    <Button variant="ghost-destructive" size="icon" type="button" disabled={isProcessing} aria-label={`Remove ${item.product.name}`}
                      onClick={() => onRemoveItem(item.cartItemId)}
                    >
                      <Trash2 className="size-5" aria-hidden="true" />
                    </Button>
                  </div>
                </div>
                {item.selectedVariations.length > 0 && <p className="text-xs text-pos-muted break-words">{item.selectedVariations.map(v => v.optionName).join(', ')}</p>}
                {item.notes && <p className="text-xs text-pos-muted break-words">Note: {item.notes}</p>}
              </div>
            ))}
          </div>
        )}

        {isProcessing && (
          <p role="status" className={alertClasses('warning', 'mt-3')}>
            Checkout is locked while the sale is being confirmed. Wait for the result before changing this order.
          </p>
        )}
      </div>

      {removedItem && onUndoRemove && (
        <div role="status" aria-label="Item removed" className="flex shrink-0 items-center gap-3 border-t border-pos-border bg-pos-raised py-1 pl-4 pr-2 text-sm text-pos-text">
          <span className="line-clamp-2 min-w-0 flex-1 break-words">Removed {removedItem.quantity} x {removedItem.product.name}</span>
          <Button variant="outline" disabled={isProcessing} onClick={onUndoRemove} aria-label={`Undo removing ${removedItem.product.name}`}>Undo</Button>
        </div>
      )}

      {/* Checkout */}
      <div className="shrink-0 space-y-2.5 border-t border-pos-border bg-pos-chrome p-3">
        <dl className="space-y-1 px-1">
          <div className="flex items-center justify-between text-xs text-pos-muted">
            <dt>Subtotal</dt>
            <dd className="tabular-nums">{formatPKR(subtotalPaisa)}</dd>
          </div>
          {taxBp > 0 && (
            <div className="flex items-center justify-between text-xs text-pos-muted">
              <dt>Tax {taxInclusive ? 'included' : ''} ({taxBp / 100}%)</dt>
              <dd className="tabular-nums">{formatPKR(taxPaisa)}</dd>
            </div>
          )}
          <div className="flex items-baseline justify-between text-pos-text">
            <dt className="text-sm font-medium">Total</dt>
            <dd className="text-2xl font-semibold tabular-nums">{formatPKR(totalPayable)}</dd>
          </div>
        </dl>

        {cart.length > 0 && paymentMethod === 'cash' && (
          <div className="space-y-2">
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="pos-label mb-1!" htmlFor="cash-tendered">Cash Tendered</label>
                <Input
                  disabled={isProcessing}
                  id="cash-tendered"
                  type="text"
                  inputMode="none"
                  aria-haspopup="dialog"
                  onClick={() => setKeypadOpen(true)}
                  value={tenderText}
                  onChange={event => {
                    setTenderText(event.target.value);
                    try { setCashTendered(parseRupees(event.target.value)); setInvalidTender(false); }
                    catch { setInvalidTender(true); }
                  }}
                  className="w-full font-semibold tabular-nums"
                />
              </div>
              <div>
                <span className="pos-label mb-1!">Change Due</span>
                <p className={`flex h-pos-touch items-center rounded-pos-control px-3 text-base font-semibold tabular-nums transition-colors duration-[var(--pos-transition-fast)] ${changeDuePaisa > 0 ? 'bg-pos-success-bg text-pos-success-text' : 'bg-pos-inset text-pos-secondary'}`}>
                  {formatPKR(changeDuePaisa)}
                </p>
              </div>
            </div>
            <div className="flex gap-2" role="group" aria-label="Quick cash amounts">
              {[null, ...quickCashAmounts(totalPayable)].map(amount => {
                const paisa = amount === null ? totalPayable : amount * 100;
                const chosen = !invalidTender && cashTenderedPaisa === paisa;
                return (
                <Button key={amount ?? 'exact'} variant="secondary" disabled={isProcessing} aria-pressed={chosen}
                  onClick={() => { setCashTendered(paisa); setTenderText(rupeeText(paisa)); setInvalidTender(false); }}
                  className={`flex-1 px-0! font-medium! tabular-nums ${chosen ? 'bg-pos-selected!' : ''}`}>
                  {amount === null ? 'Exact' : amount.toLocaleString('en-US')}
                </Button>
                );
              })}
            </div>
            {!cashPaymentValid && (
              <p className="text-xs text-pos-danger-text">Tender must cover the total amount.</p>
            )}
          </div>
        )}

        <div>
          <h3 className="sr-only">Payment Method</h3>
          <SegmentedControl
            label="Payment method"
            size="default"
            fill
            disabled={isProcessing}
            value={paymentMethod}
            onChange={onSelectPaymentMethod}
            options={paymentMethods.map(({ value, label, Icon }) => ({ value, label, icon: Icon }))}
          />
        </div>

        <div className="flex items-center gap-2">
          <Button variant="outline" size="checkout"
            disabled={isProcessing || (cart.length === 0 && (!canReprintLastOrder || openingLastReceipt))}
            onClick={onOpenPrintModal}
            className="px-3! text-sm!"
          >
            <Printer className="size-4" aria-hidden="true" />
            <span>{cart.length > 0 || !canReprintLastOrder ? 'Print' : openingLastReceipt ? 'Opening receipt…' : 'Last receipt'}</span>
          </Button>

          <Button variant="primary" size="checkout"
            type="button"
            onClick={() => onPlaceOrder(cashTenderedPaisa, paymentMethod)}
            disabled={cart.length === 0 || isProcessing || !cashPaymentValid}
            className="flex-1"
            aria-label={isProcessing ? undefined : `Complete Order (${paymentMethod === 'scan' ? 'Scan' : paymentMethod === 'card' ? 'Card' : 'Cash'})`}
          >
            <span>{isProcessing ? 'Processing…' : 'Complete Order'}</span>
          </Button>
        </div>
      </div>
    </div>
  );

  return (
    <>
      {!isMobileOpen && <aside className="hidden lg:block w-[336px] h-full min-h-0 shrink-0">
        {drawerContent}
      </aside>}
      {isMobileOpen && (
        <Dialog label="Current order" onClose={() => onCloseMobile?.()} busy={isProcessing}
          side="right" backdropClassName="!p-0 !justify-end" className="w-full max-w-sm h-full bg-pos-surface">
          {drawerContent}
        </Dialog>
      )}
      {keypadOpen && <CashKeypad totalPaisa={totalPayable} initialValue={tenderText} busy={isProcessing}
        onClose={() => setKeypadOpen(false)} onConfirm={value => {
          setCashTendered(parseRupees(value)); setTenderText(rupeeText(parseRupees(value))); setInvalidTender(false); setKeypadOpen(false);
        }} />}
      {confirmClear && <ConfirmDialog title="Clear current order?" confirmLabel="Clear all items" cancelLabel="Keep order" busy={isProcessing}
        onClose={() => setConfirmClear(false)} onConfirm={() => { onClearCart(); setConfirmClear(false); }}>
        This removes every item and its instructions from this order.
      </ConfirmDialog>}
    </>
  );
};
