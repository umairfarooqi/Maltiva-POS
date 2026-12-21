import React, { useEffect, useMemo, useState } from 'react';
import { RotateCcw, ShieldCheck, AlertTriangle } from 'lucide-react';
import type {
  Order,
  OrderRefund,
  RefundPayoutMethod,
  RefundReasonCode,
  StockDisposition,
  User,
  UserRole,
} from '../types/pos';
import {
  computeRefundPreview,
  hasRefundPermission,
  REFUND_PAYOUT_METHODS,
  REFUND_REASONS,
} from '../shared/refundMath';
import { ApproverOption, ReceiptsApi } from '../services/receiptsApi';
import { formatPKR } from '../utils/formatCurrency';
import { Dialog, DialogHeader } from './ui/Dialog';
import { Button } from './ui/Button';
import { Badge } from './ui/Badge';
import { Input, Select } from './ui/Field';
import { SegmentedControl } from './ui/SegmentedControl';
import { QuantityStepper } from './ui/QuantityStepper';
import { alertClasses } from './ui/Alert';

interface RefundModalProps {
  order: Order;
  currentUser: User;
  requiredPermission: UserRole;
  onClose: () => void;
  onRefunded: (result: { refund: OrderRefund; order: Order }) => void;
}

export const RefundModal: React.FC<RefundModalProps> = ({
  order,
  currentUser,
  requiredPermission,
  onClose,
  onRefunded,
}) => {
  const refundableItems = useMemo(
    () =>
      order.items
        .map(item => ({
          item,
          remainingQty: Math.max(0, item.quantity - (item.refundedQuantity ?? 0)),
        }))
        .filter(entry => entry.remainingQty > 0),
    [order.items],
  );

  const [mode, setMode] = useState<'full' | 'partial'>('full');
  const [quantities, setQuantities] = useState<Record<string, number>>(() =>
    Object.fromEntries(refundableItems.map(({ item, remainingQty }) => [item.id, remainingQty])),
  );
  const [dispositions, setDispositions] = useState<Record<string, StockDisposition>>(() =>
    Object.fromEntries(refundableItems.map(({ item }) => [item.id, 'waste' as StockDisposition])),
  );
  const [reasonCode, setReasonCode] = useState<RefundReasonCode>('wrong_item');
  const [reasonNote, setReasonNote] = useState('');
  const [payoutMethod, setPayoutMethod] = useState<RefundPayoutMethod>(() =>
    REFUND_PAYOUT_METHODS.includes(order.paymentMethod as RefundPayoutMethod)
      ? (order.paymentMethod as RefundPayoutMethod)
      : 'cash',
  );

  const needsOverride = !hasRefundPermission(currentUser.role, requiredPermission);
  const [approvers, setApprovers] = useState<ApproverOption[]>([]);
  const [approversLoading, setApproversLoading] = useState(needsOverride);
  const [approversError, setApproversError] = useState('');
  const [approverId, setApproverId] = useState('');
  const [approverSecret, setApproverSecret] = useState('');

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());

  const resetIdempotencyKey = () => {
    setIdempotencyKey(crypto.randomUUID());
  };

  useEffect(() => {
    if (!needsOverride) return;
    const abort = new AbortController();
    setApproversLoading(true);
    setApproversError('');
    ReceiptsApi.getApprovers(abort.signal)
      .then(res => {
        if (abort.signal.aborted) return;
        setApprovers(res.approvers);
        if (res.approvers.length > 0) setApproverId(prev => prev || res.approvers[0].id);
      })
      .catch(err => {
        if (!abort.signal.aborted && (err as Error).name !== 'AbortError') {
          setApproversError((err as Error).message || 'Could not load eligible approvers.');
        }
      })
      .finally(() => {
        if (!abort.signal.aborted) setApproversLoading(false);
      });
    return () => abort.abort();
  }, [needsOverride]);

  const handleModeChange = (nextMode: 'full' | 'partial') => {
    setMode(nextMode);
    resetIdempotencyKey();
    if (nextMode === 'full') {
      setQuantities(Object.fromEntries(refundableItems.map(({ item, remainingQty }) => [item.id, remainingQty])));
    }
  };

  const setItemQty = (itemId: string, nextQty: number) => {
    resetIdempotencyKey();
    setMode('partial');
    setQuantities(prev => ({ ...prev, [itemId]: nextQty }));
  };

  const setItemDisposition = (itemId: string, next: StockDisposition) => {
    resetIdempotencyKey();
    setDispositions(prev => ({ ...prev, [itemId]: next }));
  };

  const setAllDispositions = (next: StockDisposition) => {
    resetIdempotencyKey();
    setDispositions(Object.fromEntries(refundableItems.map(({ item }) => [item.id, next])));
  };

  const selectedLines = useMemo(
    () =>
      refundableItems
        .map(({ item }) => ({
          orderItemId: item.id,
          quantity: quantities[item.id] ?? 0,
          stockDisposition: dispositions[item.id] ?? 'waste',
        }))
        .filter(line => line.quantity > 0),
    [refundableItems, quantities, dispositions],
  );

  const preview = useMemo(() => {
    if (selectedLines.length === 0) return null;
    try {
      return computeRefundPreview(order, selectedLines);
    } catch {
      return null;
    }
  }, [order, selectedLines]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || !preview) return;
    if (needsOverride && (!approverId || !approverSecret.trim())) {
      setError('Select an approver and enter their PIN or password.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const response = await ReceiptsApi.refund(
        order.id,
        {
          items: selectedLines,
          reasonCode,
          reasonNote: reasonNote.trim() || undefined,
          payoutMethod,
          expectedRefundCount: order.refundCount ?? 0,
          databaseGeneration: order.databaseGeneration,
          ...(needsOverride ? { managerOverride: { userId: approverId, pin: approverSecret.trim() } } : {}),
        },
        idempotencyKey,
      );
      onRefunded({ refund: response.refund, order: response.order });
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setError((err as Error).message || 'Could not process refund.');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog size="xl" label="Process refund" busy={busy} onClose={onClose}>
      <div className="shrink-0 p-4 border-b border-pos-divider bg-pos-inset/80">
        <DialogHeader
          media={<RotateCcw className="size-5 shrink-0 text-pos-danger-text" aria-hidden="true" />}
          title={`Refund / Return — ${order.orderNumber}`}
          description={`Original Paid: ${formatPKR(order.totalPaisa)} • Already Refunded: ${formatPKR(order.refundedPaisa ?? 0)}`}
          onClose={onClose}
          closeLabel="Close refund dialog"
          closeDisabled={busy}
        />
      </div>

      <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
        <fieldset disabled={busy} className="min-h-0 min-w-0 flex-1 overflow-y-auto p-4 space-y-4">
          <legend className="sr-only">Refund details</legend>
          {/* Mode & Bulk Stock Action */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <SegmentedControl
              label="Refund scope"
              value={mode}
              onChange={handleModeChange}
              options={[
                { value: 'full', label: 'Full Remaining Refund' },
                { value: 'partial', label: 'Partial (Select Items)' },
              ] as const}
            />

            <div className="flex items-center gap-2 text-xs">
              <span className="text-pos-muted font-semibold">All items:</span>
              <Button type="button" variant="outline" size="compact" onClick={() => setAllDispositions('waste')}>
                Mark Waste
              </Button>
              <Button type="button" variant="outline" size="compact" onClick={() => setAllDispositions('restock')}>
                Mark Restock
              </Button>
            </div>
          </div>

          {/* Items Selection */}
          <div className="border border-pos-border rounded-md divide-y divide-pos-divider">
            {refundableItems.map(({ item, remainingQty }) => {
              const qty = quantities[item.id] ?? 0;
              const disposition = dispositions[item.id] ?? 'waste';
              return (
                <div key={item.id} className="p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-sm text-pos-text">{item.productName}</span>
                      <Badge tone="neutral">{remainingQty} left of {item.quantity}</Badge>
                    </div>
                    <p className="text-xs text-pos-muted mt-0.5">
                      {formatPKR(item.unitPricePaisa)} each
                      {item.selectedVariations?.length ? ` • ${item.selectedVariations.map(v => v.optionName).join(', ')}` : ''}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-3 shrink-0">
                    <SegmentedControl
                      label={`Stock handling for ${item.productName}`}
                      value={disposition}
                      onChange={next => setItemDisposition(item.id, next)}
                      options={[
                        { value: 'waste', label: 'Waste (Cooked)' },
                        { value: 'restock', label: 'Restock' },
                      ] as const}
                    />

                    <QuantityStepper
                      size="compact"
                      value={qty}
                      disabled={busy}
                      decrementDisabled={qty <= 0}
                      incrementDisabled={qty >= remainingQty}
                      decrementLabel={`Decrease refund quantity for ${item.productName}`}
                      incrementLabel={`Increase refund quantity for ${item.productName}`}
                      onDecrement={() => setItemQty(item.id, Math.max(0, qty - 1))}
                      onIncrement={() => setItemQty(item.id, Math.min(remainingQty, qty + 1))}
                    />
                  </div>
                </div>
              );
            })}
          </div>

          {/* Reason & Payout */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="refund-reason-code" className="block text-xs font-bold text-pos-secondary mb-1">
                Refund Reason
              </label>
              <Select
                id="refund-reason-code"
                value={reasonCode}
                onChange={e => { resetIdempotencyKey(); setReasonCode(e.target.value as RefundReasonCode); }}
              >
                {REFUND_REASONS.map(r => (
                  <option key={r.code} value={r.code}>{r.label}</option>
                ))}
              </Select>
            </div>

            <div>
              <label htmlFor="refund-reason-note" className="block text-xs font-bold text-pos-secondary mb-1">
                Additional Note (Optional)
              </label>
              <Input
                id="refund-reason-note"
                type="text"
                maxLength={500}
                placeholder="e.g. Sent wrong spice level"
                value={reasonNote}
                onChange={e => { resetIdempotencyKey(); setReasonNote(e.target.value); }}
              />
            </div>
          </div>

          <div>
            <span className="block text-xs font-bold text-pos-secondary mb-1">Refund Payout Method</span>
            <SegmentedControl
              label="Refund payout method"
              wrap
              value={payoutMethod}
              onChange={next => { resetIdempotencyKey(); setPayoutMethod(next); }}
              options={[
                { value: 'cash', label: 'Cash Drawer' },
                { value: 'card', label: 'Card' },
                { value: 'scan', label: 'Scan / Wallet' },
                { value: 'online', label: 'Online' },
              ] as const}
            />
          </div>

          {/* Manager Approval Override */}
          {needsOverride && (
            <div className="p-3 rounded-md border border-pos-warning-border bg-pos-warning-bg/40 space-y-3">
              <div className="flex items-center gap-2 text-xs font-bold text-pos-warning-text">
                <ShieldCheck className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>Manager Approval Required ({requiredPermission} or higher)</span>
              </div>
              {approversLoading ? (
                <p className="text-xs text-pos-secondary">Loading eligible approvers…</p>
              ) : approversError ? (
                <p role="alert" className="text-xs text-pos-danger-text">{approversError}</p>
              ) : approvers.length === 0 ? (
                <p role="alert" className="text-xs text-pos-danger-text">
                  No active {requiredPermission} accounts available to approve this refund.
                </p>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="refund-approver-select" className="block text-xs font-semibold text-pos-secondary mb-1">
                      Approving Staff
                    </label>
                    <Select
                      id="refund-approver-select"
                      value={approverId}
                      onChange={e => setApproverId(e.target.value)}
                    >
                      {approvers.map(a => (
                        <option key={a.id} value={a.id}>
                          {a.name} ({a.role})
                        </option>
                      ))}
                    </Select>
                  </div>
                  <div>
                    <label htmlFor="refund-approver-pin" className="block text-xs font-semibold text-pos-secondary mb-1">
                      Approver PIN or Password
                    </label>
                    <Input
                      id="refund-approver-pin"
                      type="password"
                      autoComplete="off"
                      placeholder="Enter 4-digit PIN or password"
                      value={approverSecret}
                      onChange={e => setApproverSecret(e.target.value)}
                    />
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Live Calculation Summary */}
          <div className="p-3 rounded-md bg-pos-inset border border-pos-border space-y-1 text-sm">
            {preview ? (
              <>
                <div className="flex justify-between text-pos-secondary text-xs">
                  <span>Items Subtotal</span>
                  <span className="tabular-nums">{formatPKR(preview.subtotalPaisa)}</span>
                </div>
                {preview.discountPaisa > 0 && (
                  <div className="flex justify-between text-pos-secondary text-xs">
                    <span>Discount Share</span>
                    <span className="tabular-nums">-{formatPKR(preview.discountPaisa)}</span>
                  </div>
                )}
                {preview.taxPaisa > 0 && (
                  <div className="flex justify-between text-pos-secondary text-xs">
                    <span>Tax Share{order.taxInclusive ? ' (Included)' : ''}</span>
                    <span className="tabular-nums">{formatPKR(preview.taxPaisa)}</span>
                  </div>
                )}
                <div className="flex justify-between font-bold text-base text-pos-text pt-1 border-t border-pos-divider">
                  <span>Total Refund Amount</span>
                  <span className="tabular-nums text-pos-danger-text">{formatPKR(preview.totalPaisa)}</span>
                </div>
              </>
            ) : (
              <p className="text-xs text-pos-muted flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5" />
                Select at least one item quantity above to preview the refund amount.
              </p>
            )}
          </div>

          {error && (
            <div role="alert" className={alertClasses('danger')}>
              {error}
            </div>
          )}
        </fieldset>

        <div className="shrink-0 p-3 border-t border-pos-divider bg-pos-surface flex items-center justify-end gap-2">
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            disabled={busy || !preview || (needsOverride && (!approverId || !approverSecret.trim()))}
          >
            {busy ? 'Processing Refund…' : preview ? `Confirm Refund (${formatPKR(preview.totalPaisa)})` : 'Confirm Refund'}
          </Button>
        </div>
      </form>
    </Dialog>
  );
};
