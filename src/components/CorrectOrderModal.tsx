import React, { useEffect, useMemo, useRef, useState } from 'react';
import { PencilLine } from 'lucide-react';
import type { Order, OrderRefund } from '../types/pos';
import { computeRefundPreview, orderNetTotalPaisa } from '../shared/refundMath';
import { ReceiptsApi, RefundUnconfirmedError } from '../services/receiptsApi';
import { formatPKR } from '../utils/formatCurrency';
import { Dialog, DialogHeader } from './ui/Dialog';
import { Button } from './ui/Button';
import { QuantityStepper } from './ui/QuantityStepper';
import { alertClasses } from './ui/Alert';

const payoutLabels: Record<string, string> = { cash: 'cash', card: 'card', scan: 'scan / wallet', online: 'online payment' };

interface CorrectOrderModalProps {
  order: Order;
  onClose: (needsFreshReceipt?: boolean) => void;
  onCorrected: (result: { refund: OrderRefund; order: Order }) => void;
  onReceiptRefreshed: (order: Order) => void;
}

/** Lets a cashier lower or remove wrongly punched items on an order from the current business day. */
export const CorrectOrderModal: React.FC<CorrectOrderModalProps> = ({ order, onClose, onCorrected, onReceiptRefreshed }) => {
  const lines = useMemo(() => order.items
    .map(item => ({ item, current: item.quantity - (item.refundedQuantity ?? 0) }))
    .filter(line => line.current > 0), [order.items]);
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [requestMode, setRequestMode] = useState<'submit' | 'refresh' | null>(null);
  const [error, setError] = useState('');
  const [recovery, setRecovery] = useState<'unconfirmed' | 'stale' | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());
  const request = useRef<AbortController | null>(null);
  const busy = requestMode !== null;
  useEffect(() => () => request.current?.abort(), []);

  const quantityOf = (line: typeof lines[number]) => quantities[line.item.id] ?? line.current;
  const removed = lines.map(line => ({ orderItemId: line.item.id, quantity: line.current - quantityOf(line) })).filter(line => line.quantity > 0);
  const unitsLeft = lines.reduce((sum, line) => sum + quantityOf(line), 0);
  const giveBack = removed.length
    ? computeRefundPreview(order, removed.map(line => ({ ...line, stockDisposition: 'restock' as const }))).totalPaisa : 0;
  const currentTotal = orderNetTotalPaisa(order);
  const payout = payoutLabels[order.paymentMethod] ?? order.paymentMethod;
  const canSubmit = removed.length > 0 && unitsLeft > 0 && recovery !== 'stale';

  const setQuantity = (id: string, quantity: number) => {
    setQuantities(previous => ({ ...previous, [id]: quantity }));
    setIdempotencyKey(crypto.randomUUID());
    setError('');
  };

  /** One request at a time; anything that settles after the dialog closes is ignored. */
  const run = async (mode: 'submit' | 'refresh', action: (signal: AbortSignal) => Promise<void>, onError: (error: Error & { code?: string }) => void) => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setRequestMode(mode);
    setError('');
    try { await action(controller.signal); }
    catch (caught) {
      const failure = caught as Error & { code?: string };
      if (!controller.signal.aborted && failure.name !== 'AbortError') onError(failure);
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setRequestMode(null);
    }
  };

  const save = (event: React.FormEvent) => {
    event.preventDefault();
    if (!canSubmit) return;
    void run('submit', async signal => {
      const result = await ReceiptsApi.correct(order.id, {
        items: removed, expectedRefundCount: order.refundCount ?? 0, databaseGeneration: order.databaseGeneration,
      }, idempotencyKey, signal);
      if (!signal.aborted) onCorrected({ refund: result.refund, order: result.order });
    }, failure => {
      if (failure instanceof RefundUnconfirmedError) setRecovery('unconfirmed');
      else if (failure.code === 'RECEIPT_CHANGED' || failure.code === 'DATABASE_CHANGED') setRecovery('stale');
      setError(failure.message || 'Could not correct this order.');
    });
  };

  const checkReceipt = () => run('refresh', async signal => {
    const latest = await ReceiptsApi.get(order.id, signal);
    if (signal.aborted) return;
    const refund = latest.refunds?.find(entry => entry.idempotencyKey === idempotencyKey);
    if (refund) onCorrected({ refund, order: latest });
    else if (recovery === 'stale' || (latest.refundCount ?? 0) !== (order.refundCount ?? 0)) onReceiptRefreshed(latest);
    else setError('No correction is recorded yet. Retry the same correction.');
  }, failure => setError(failure.message || 'Could not refresh the receipt.'));

  const close = () => onClose(recovery !== null);

  return (
    <Dialog size="xl" label="Correct order" busy={busy} onClose={close}>
      <div className="shrink-0 border-b border-pos-divider bg-pos-inset/80 p-4">
        <DialogHeader
          media={<PencilLine className="size-5 shrink-0 text-pos-accent" aria-hidden="true" />}
          title={`Correct Order ${order.orderNumber}`}
          description="Set each item to the quantity the customer really ordered. Add extra items as a new order."
          onClose={close}
          closeLabel="Close order correction"
          closeDisabled={busy}
        />
      </div>

      <form onSubmit={save} className="flex min-h-0 flex-1 flex-col">
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
          <ul className="divide-y divide-pos-divider rounded-md border border-pos-border">
            {lines.map(line => {
              const quantity = quantityOf(line);
              return (
                <li key={line.item.id} className="flex items-center justify-between gap-3 p-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold text-pos-text">{line.item.productName}</p>
                    <p className="mt-0.5 text-xs text-pos-muted">
                      {formatPKR(line.item.unitPricePaisa)} each
                      {line.item.selectedVariations?.length ? ` • ${line.item.selectedVariations.map(option => option.optionName).join(', ')}` : ''}
                    </p>
                    {quantity !== line.current && (
                      <p className="mt-0.5 text-xs font-semibold text-pos-warning-text">
                        {quantity ? `Changed from ${line.current} to ${quantity}` : `Removed (was ${line.current})`}
                      </p>
                    )}
                  </div>
                  <QuantityStepper
                    value={quantity}
                    disabled={busy || recovery !== null}
                    decrementDisabled={quantity <= 0 || unitsLeft <= 1}
                    incrementDisabled={quantity >= line.current}
                    decrementLabel={`Lower quantity of ${line.item.productName}`}
                    incrementLabel={`Raise quantity of ${line.item.productName}`}
                    onDecrement={() => setQuantity(line.item.id, quantity - 1)}
                    onIncrement={() => setQuantity(line.item.id, quantity + 1)}
                  />
                </li>
              );
            })}
          </ul>
          <p className="text-xs text-pos-muted">At least one item must stay. To cancel the whole order, use Refund / Return.</p>
        </div>

        <dl className="mx-4 mb-3 shrink-0 space-y-1 rounded-md border border-pos-border bg-pos-inset p-3 text-sm">
          <div className="flex justify-between text-xs text-pos-secondary">
            <dt>Current total</dt><dd className="tabular-nums">{formatPKR(currentTotal)}</dd>
          </div>
          <div className="flex justify-between text-xs text-pos-secondary">
            <dt>Corrected total</dt><dd className="tabular-nums">{formatPKR(currentTotal - giveBack)}</dd>
          </div>
          <div className="flex justify-between border-t border-pos-divider pt-1 text-base font-bold text-pos-text">
            <dt>Give back by {payout}</dt><dd className="tabular-nums text-pos-accent">{formatPKR(giveBack)}</dd>
          </div>
        </dl>

        {/* Outside the scrolling list so it stays visible beside the actions. */}
        {error && <div role="alert" className={alertClasses('danger', 'mx-4 mb-3 shrink-0')}>{error}</div>}

        <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-pos-divider bg-pos-surface p-3">
          {recovery && <Button variant="outline" disabled={busy} onClick={() => void checkReceipt()}>
            {requestMode === 'refresh' ? 'Checking receipt…' : 'Check receipt'}
          </Button>}
          <Button variant="outline" disabled={busy} onClick={close}>{recovery ? 'Close' : 'Cancel'}</Button>
          <Button type="submit" disabled={busy || !canSubmit}>
            {requestMode === 'submit' ? 'Saving correction…' : recovery === 'unconfirmed' ? 'Retry Correction' : 'Save Correction'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
};
