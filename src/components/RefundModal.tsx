import React, { useEffect, useMemo, useRef, useState } from 'react';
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
import { ReceiptsApi, RefundUnconfirmedError, type ApproverOption } from '../services/receiptsApi';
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
  onClose: (needsFreshReceipt?: boolean) => void;
  onRefunded: (result: { refund: OrderRefund; order: Order }) => void;
  onReceiptRefreshed: (order: Order) => void;
}

export const RefundModal: React.FC<RefundModalProps> = ({
  order,
  currentUser,
  requiredPermission,
  onClose,
  onRefunded,
  onReceiptRefreshed,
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

  const [mode, setMode] = useState<'full' | 'partial' | null>(null);
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [dispositions, setDispositions] = useState<Record<string, StockDisposition>>({});
  const [reasonCode, setReasonCode] = useState<RefundReasonCode | ''>('');
  const [reasonNote, setReasonNote] = useState('');
  const [payoutMethod, setPayoutMethod] = useState<RefundPayoutMethod | null>(() =>
    REFUND_PAYOUT_METHODS.includes(order.paymentMethod as RefundPayoutMethod)
      ? (order.paymentMethod as RefundPayoutMethod)
      : null,
  );

  const [approvalRole, setApprovalRole] = useState<UserRole>();
  const [approvalRequiredByServer, setApprovalRequiredByServer] = useState(false);
  const needsOverride = approvalRequiredByServer || !hasRefundPermission(currentUser.role, approvalRole ?? requiredPermission);
  const [approvers, setApprovers] = useState<ApproverOption[]>([]);
  const [approversLoading, setApproversLoading] = useState(needsOverride);
  const [approversError, setApproversError] = useState('');
  const [approvalRetry, setApprovalRetry] = useState(0);
  const [approverId, setApproverId] = useState('');
  const [approverSecret, setApproverSecret] = useState('');

  const [requestMode, setRequestMode] = useState<'submit' | 'refresh' | null>(null);
  const busy = requestMode !== null;
  const request = useRef<AbortController | null>(null);
  const [error, setError] = useState('');
  const [recovery, setRecovery] = useState<'unconfirmed' | 'stale' | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());

  const resetIdempotencyKey = () => {
    setIdempotencyKey(crypto.randomUUID());
    setError('');
  };
  const closeForm = () => onClose(recovery !== null);

  useEffect(() => () => request.current?.abort(), []);

  useEffect(() => {
    if (!needsOverride) return;
    const abort = new AbortController();
    setApproversLoading(true);
    setApproversError('');
    setApprovers([]);
    setApproverSecret('');
    ReceiptsApi.getApprovers(abort.signal)
      .then(res => {
        if (abort.signal.aborted) return;
        setApprovalRole(res.requiredRole);
        setApprovalRequiredByServer(false);
        setApprovers(res.approvers);
        setApproverId(previous => res.approvers.some(approver => approver.id === previous) ? previous : res.approvers[0]?.id ?? '');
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
  }, [needsOverride, requiredPermission, approvalRetry]);

  const handleModeChange = (nextMode: 'full' | 'partial') => {
    if (mode === nextMode) return;
    setMode(nextMode);
    resetIdempotencyKey();
  };

  const setItemQty = (itemId: string, nextQty: number) => {
    resetIdempotencyKey();
    setQuantities(prev => ({ ...prev, [itemId]: nextQty }));
  };

  const setItemDisposition = (itemId: string, next: StockDisposition) => {
    resetIdempotencyKey();
    setDispositions(prev => ({ ...prev, [itemId]: next }));
  };

  const setAllDispositions = (next: StockDisposition) => {
    resetIdempotencyKey();
    setDispositions(previous => ({ ...previous, ...Object.fromEntries(selectedLines.map(line => [line.orderItemId, next])) }));
  };

  const selectedLines = useMemo(
    () =>
      refundableItems
        .map(({ item, remainingQty }) => ({
          orderItemId: item.id,
          quantity: mode === 'full' ? remainingQty : mode === 'partial' ? quantities[item.id] ?? 0 : 0,
          stockDisposition: dispositions[item.id] ?? 'waste',
        }))
        .filter(line => line.quantity > 0),
    [refundableItems, quantities, dispositions, mode],
  );

  const preview = useMemo(() => {
    if (selectedLines.length === 0) return null;
    try {
      return computeRefundPreview(order, selectedLines);
    } catch {
      return null;
    }
  }, [order, selectedLines]);

  const partialCoversFullBalance = mode === 'partial' && preview?.orderFullyRefunded;
  const approvalReady = !needsOverride || (approvers.some(approver => approver.id === approverId) && Boolean(approverSecret.trim()));
  const canSubmit = preview && reasonCode && payoutMethod && !partialCoversFullBalance && approvalReady && recovery !== 'stale';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (request.current || !canSubmit || !reasonCode || !payoutMethod) return;
    const controller = new AbortController();
    request.current = controller;
    setRequestMode('submit');
    setError('');
    try {
      const response = await ReceiptsApi.refund(
        order.id,
        {
          scope: mode ?? undefined,
          items: selectedLines,
          reasonCode,
          reasonNote: reasonNote.trim() || undefined,
          payoutMethod,
          expectedRefundCount: order.refundCount ?? 0,
          databaseGeneration: order.databaseGeneration,
          ...(needsOverride ? { managerOverride: { userId: approverId, pin: /^\s*\d{4}\s*$/.test(approverSecret) ? approverSecret.trim() : approverSecret } } : {}),
        },
        idempotencyKey,
        controller.signal,
      );
      if (!controller.signal.aborted) onRefunded({ refund: response.refund, order: response.order });
    } catch (err) {
      const rejection = err as Error & { code?: string };
      if (!controller.signal.aborted && rejection.name !== 'AbortError') {
        if (err instanceof RefundUnconfirmedError) setRecovery('unconfirmed');
        else if (rejection.code === 'RECEIPT_CHANGED' || rejection.code === 'DATABASE_CHANGED') setRecovery('stale');
        else if (rejection.code === 'RESTOCK_ITEM_REMOVED') setRecovery(null);
        else if (rejection.code === 'MANAGER_APPROVAL_REQUIRED') setApprovalRequiredByServer(true);
        else if (rejection.code === 'INSUFFICIENT_APPROVER_ROLE') setApprovalRetry(count => count + 1);
        else if (rejection.code === 'INVALID_APPROVAL_CREDENTIALS' || rejection.code === 'APPROVAL_LOCKED') setApproverSecret('');
        setError(rejection.message || 'Could not process refund.');
      }
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setRequestMode(null);
    }
  };

  const checkReceipt = async () => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setRequestMode('refresh');
    setError('');
    try {
      const latest = await ReceiptsApi.get(order.id, controller.signal);
      if (controller.signal.aborted) return;
      const refund = latest.refunds?.find(entry => entry.idempotencyKey === idempotencyKey);
      if (refund) onRefunded({ refund, order: latest });
      else if (recovery === 'stale' || (latest.refundCount ?? 0) !== (order.refundCount ?? 0)) onReceiptRefreshed(latest);
      else setError('No new refund is recorded yet. Retry the same refund.');
    } catch (err) {
      if (!controller.signal.aborted && (err as Error).name !== 'AbortError') {
        setError((err as Error).message || 'Could not refresh the receipt.');
      }
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setRequestMode(null);
    }
  };

  return (
    <Dialog size="xl" label="Process refund" busy={busy} onClose={closeForm}>
      <div className="shrink-0 p-4 border-b border-pos-divider bg-pos-inset/80">
        <DialogHeader
          media={<RotateCcw className="size-5 shrink-0 text-pos-danger-text" aria-hidden="true" />}
          title={`Refund / Return — ${order.orderNumber}`}
          description={`Original Paid: ${formatPKR(order.totalPaisa)} • Already Refunded: ${formatPKR(order.refundedPaisa ?? 0)}`}
          onClose={closeForm}
          closeLabel="Close refund dialog"
          closeDisabled={busy}
        />
      </div>

      <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
        {/* A fieldset does not scroll reliably as a flex child, so a plain div owns the overflow. */}
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
        <fieldset disabled={busy} className="min-w-0 space-y-4">
          <legend className="sr-only">Refund details</legend>
          <fieldset disabled={recovery !== null} className="min-w-0 space-y-4">
            <legend className="sr-only">Items, reason, and payout</legend>
            {/* Mode & Bulk Stock Action */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <SegmentedControl
                label="Refund scope"
                wrap
                value={mode}
                onChange={handleModeChange}
                options={[
                  { value: 'full', label: 'Full Remaining Refund' },
                  { value: 'partial', label: 'Partial (Select Items)' },
                ] as const}
              />

              {selectedLines.length > 0 && <div className="flex items-center gap-2 text-xs">
                <span className="text-pos-muted font-semibold">Selected items</span>
                <Button type="button" variant="outline" size="compact" onClick={() => setAllDispositions('waste')}>
                  Mark Waste
                </Button>
                <Button type="button" variant="outline" size="compact" onClick={() => setAllDispositions('restock')}>
                  Mark Restock
                </Button>
              </div>}
            </div>

            {/* Items Selection */}
            <div className="border border-pos-border rounded-md divide-y divide-pos-divider">
              {refundableItems.map(({ item, remainingQty }) => {
                const qty = mode === 'full' ? remainingQty : quantities[item.id] ?? 0;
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
                      {mode && <SegmentedControl
                        label={`Stock handling for ${item.productName}`}
                        value={disposition}
                        disabled={qty === 0}
                        onChange={next => setItemDisposition(item.id, next)}
                        options={[
                          { value: 'waste', label: 'Waste (Cooked)' },
                          { value: 'restock', label: 'Restock' },
                        ] as const}
                      />}

                      {mode === 'partial' && <QuantityStepper
                        size="compact"
                        value={qty}
                        disabled={busy}
                        decrementDisabled={qty <= 0}
                        incrementDisabled={qty >= remainingQty}
                        decrementLabel={`Decrease refund quantity for ${item.productName}`}
                        incrementLabel={`Increase refund quantity for ${item.productName}`}
                        onDecrement={() => setItemQty(item.id, Math.max(0, qty - 1))}
                        onIncrement={() => setItemQty(item.id, Math.min(remainingQty, qty + 1))}
                      />}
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
                  className="w-full"
                  value={reasonCode}
                  required
                  onChange={e => { resetIdempotencyKey(); setReasonCode(e.target.value as RefundReasonCode | ''); }}
                >
                  <option value="" disabled>Select a reason</option>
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
                  className="w-full"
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
              {payoutMethod && payoutMethod !== 'cash' && preview && preview.totalPaisa > 0 && (
                <p className="mt-1 text-xs text-pos-secondary">Record the payout here after it is issued through the payment provider.</p>
              )}
            </div>
          </fieldset>

          {/* Manager Approval Override */}
          {needsOverride && (
            <div className="p-3 rounded-md border border-pos-warning-border bg-pos-warning-bg/40 space-y-3">
              <div className="flex items-center gap-2 text-xs font-bold text-pos-warning-text">
                <ShieldCheck className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>Approval Required ({approvalRole ?? requiredPermission} or higher)</span>
              </div>
              {approversLoading ? (
                <p className="text-xs text-pos-secondary">Loading eligible approvers…</p>
              ) : approversError || approvers.length === 0 ? (
                <div className="flex items-center gap-2">
                  <p role="alert" className="text-xs text-pos-danger-text">{approversError || 'No active accounts are available to approve this refund.'}</p>
                  <Button type="button" size="compact" variant="outline" onClick={() => setApprovalRetry(count => count + 1)}>Retry approval lookup</Button>
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="refund-approver-select" className="block text-xs font-semibold text-pos-secondary mb-1">
                      Approving Staff
                    </label>
                    <Select
                      id="refund-approver-select"
                      className="w-full"
                      value={approverId}
                      onChange={e => { setApproverId(e.target.value); setApproverSecret(''); }}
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
                      className="w-full"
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
                {partialCoversFullBalance && <p role="status" className="text-xs text-pos-secondary">All remaining items are selected. Choose Full Remaining Refund to continue.</p>}
              </>
            ) : (
              <p className="text-xs text-pos-muted flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5" />
                {!refundableItems.length ? 'This receipt has no items left to refund.'
                  : mode ? 'Select at least one item quantity above to preview the refund amount.' : 'Choose a full or partial refund to get started.'}
              </p>
            )}
          </div>
        </fieldset>
        </div>

        {/* Outside the scrolling form so the recovery message is always visible beside its actions. */}
        {error && (
          <div role="alert" className={`mx-4 mb-3 shrink-0 ${alertClasses('danger')}`}>
            {error}
          </div>
        )}

        <div className="shrink-0 p-3 border-t border-pos-divider bg-pos-surface flex flex-wrap items-center justify-end gap-2">
          {recovery && <Button type="button" variant="outline" disabled={busy} onClick={() => void checkReceipt()}>
            {requestMode === 'refresh' ? 'Checking receipt…' : 'Check receipt'}
          </Button>}
          <Button type="button" variant="outline" disabled={busy} onClick={closeForm}>
            {recovery ? 'Close' : 'Cancel'}
          </Button>
          <Button
            type="submit"
            variant="primary"
            disabled={busy || !canSubmit}
          >
            {requestMode === 'submit' ? 'Processing Refund…' : `${recovery === 'unconfirmed' ? 'Retry Refund' : 'Confirm Refund'}${preview ? ` (${formatPKR(preview.totalPaisa)})` : ''}`}
          </Button>
        </div>
      </form>
    </Dialog>
  );
};
