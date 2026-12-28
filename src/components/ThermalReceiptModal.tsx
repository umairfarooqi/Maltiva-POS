import React, { useState, useEffect, useRef } from 'react';
import { Printer, Copy, Check, Scissors, RotateCcw, PencilLine } from 'lucide-react';
import { Dialog, DialogHeader } from './ui/Dialog';
import { Order, PrinterSettings } from '../types/pos';
import { businessDate } from '../shared/businessDate';
import { correctedOrder, ORDER_CORRECTION_REASON, REFUND_PAYOUT_METHODS, refundReasonLabel } from '../shared/refundMath';
import { formatPKR } from '../utils/formatCurrency';
import { assignedPickupToken } from '../utils/orderReference';
import { formatReceiptDateTime, receiptTimestamp } from '../utils/receiptDateTime';
import { CORRECTED_RECEIPT_LABEL, KITCHEN_REPRINT_LABEL, OFFLINE_RECEIPT_LABEL, receiptText, type ReceiptCopy } from '../utils/receiptText';
import { prepareReceiptPrint, printReceipt } from '../utils/printReceipt';
import { Button } from './ui/Button';
import { Select } from './ui/Field';
import { SegmentedControl } from './ui/SegmentedControl';

type ReceiptTab = 'both' | 'customer' | 'kitchen' | 'refund';

interface ThermalReceiptModalProps {
  order: Order | null;
  settings: PrinterSettings;
  onClose: () => void;
  onRequestRefund?: (order: Order) => void;
  onRequestCorrection?: (order: Order) => void;
  initialTab?: ReceiptTab;
  initialRefundId?: string;
  copy?: ReceiptCopy;
}

/** Corrections are same-day only; the server applies the same rule when saving. */
function isCurrentBusinessDay(order: Order, settings: PrinterSettings): boolean {
  try {
    const dayOf = (instant: Date) => businessDate(instant, settings.timeZone, settings.dayCutoffHour);
    return (order.businessDate || dayOf(new Date(receiptTimestamp(order.createdAt)))) === dayOf(new Date());
  } catch { return false; }
}

export const ThermalReceiptModal: React.FC<ThermalReceiptModalProps> = ({
  order: savedOrder,
  settings,
  onClose,
  onRequestRefund,
  onRequestCorrection,
  initialTab,
  initialRefundId,
  copy,
}) => {
  const [paperWidth, setPaperWidth] = useState<'80mm' | '58mm'>(settings.paperWidth || '58mm');
  const defaultTab = initialTab ?? (settings.kitchenPrinterEnabled && !copy ? 'both' : 'customer');
  const [activeTab, setActiveTab] = useState<ReceiptTab>(defaultTab);
  const [copied, setCopied] = useState(false);
  const [refundId, setRefundId] = useState(initialRefundId);

  const printArea = useRef<HTMLDivElement>(null);
  const [isPrinting, setIsPrinting] = useState(false);
  const [printError, setPrintError] = useState('');
  useEffect(() => {
    setPaperWidth(settings.paperWidth || '58mm');
  }, [settings.paperWidth]);
  useEffect(() => {
    setActiveTab(defaultTab);
    setRefundId(initialRefundId);
  }, [savedOrder?.id, defaultTab, initialRefundId]);

  useEffect(() => {
    let restore: (() => void) | undefined;
    const beforePrint = () => {
      restore?.();
      if (printArea.current) restore = prepareReceiptPrint(printArea.current, paperWidth);
    };
    const afterPrint = () => {
      if (!restore) return;
      restore();
      restore = undefined;
      onClose();
    };
    window.addEventListener('beforeprint', beforePrint);
    window.addEventListener('afterprint', afterPrint);
    return () => {
      window.removeEventListener('beforeprint', beforePrint);
      window.removeEventListener('afterprint', afterPrint);
      restore?.();
    };
  }, [paperWidth, onClose]);

  if (!savedOrder) return null;
  // Slips show the corrected order; refund records and actions use the saved one.
  const order = correctedOrder(savedOrder);
  const isCorrected = order !== savedOrder;
  const assignedToken = assignedPickupToken(order);
  const tokenLabel = assignedToken === null ? 'Awaiting save' : `#${assignedToken}`;
  const referenceLabel = assignedToken === null ? 'Reference' : 'Order';

  const isPending = order.persistenceState === 'pending';
  const isDraft = order.persistenceState === 'draft';
  const isRejected = order.persistenceState === 'rejected';
  const offlineCopy = copy === 'offline';
  const refunds = savedOrder.refunds ?? [];
  const refund = refunds.find(entry => entry.id === refundId) ?? refunds.at(-1);
  const refundReason = refund && refundReasonLabel(refund.reasonCode);
  const isCorrectionSlip = refund?.reasonCode === ORDER_CORRECTION_REASON;
  const canRefund = Boolean(
    onRequestRefund
    && !offlineCopy
    && order.persistenceState === 'saved'
    && order.status !== 'cancelled'
    && order.status !== 'refunded'
    && order.items.some(item => item.quantity - (item.refundedQuantity ?? 0) > 0),
  );
  const canCorrect = Boolean(
    onRequestCorrection
    && !offlineCopy
    && order.persistenceState === 'saved'
    && order.status !== 'cancelled'
    && order.status !== 'refunded'
    && (REFUND_PAYOUT_METHODS as string[]).includes(order.paymentMethod)
    && order.items.reduce((sum, item) => sum + item.quantity - (item.refundedQuantity ?? 0), 0) > 1
    && isCurrentBusinessDay(order, settings),
  );
  const persistenceLabel = isPending
    ? 'PENDING — awaiting server save'
    : isDraft
      ? 'DRAFT — unpaid preview'
      : isRejected
        ? 'REJECTED — unpaid'
        : order.status === 'refunded'
          ? 'REFUNDED IN FULL'
          : order.status === 'partially_refunded'
            ? `PARTIALLY REFUNDED (-${formatPKR(order.refundedPaisa ?? 0)})`
            : '';

  const orderDateTime = formatReceiptDateTime(order.createdAt, settings.timeZone);
  const printStatus = [offlineCopy ? OFFLINE_RECEIPT_LABEL : '', isCorrected ? CORRECTED_RECEIPT_LABEL : '', persistenceLabel].filter(Boolean).join(' • ');

  const handlePrint = async () => {
    if (!printArea.current || isPrinting) return;
    setIsPrinting(true);
    setPrintError('');
    try {
      await printReceipt(printArea.current, paperWidth);
      onClose();
    }
    catch (error) { setPrintError((error as Error).message || 'Could not open printing. Please retry.'); }
    finally { setIsPrinting(false); }
  };

  const handleCopy = () => {
    navigator.clipboard.writeText(receiptText(savedOrder, settings, paperWidth, activeTab, refund, copy));
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <Dialog size="2xl" label="Receipt preview" onClose={onClose} busy={isPrinting}>
      {/* Modal Top Bar */}
      <div className="shrink-0 p-3 border-b border-pos-divider bg-pos-inset/80">
        <DialogHeader
          media={<Printer className="size-5 shrink-0 text-pos-accent" aria-hidden="true" />}
          title="Takeaway Thermal Printer"
          description={<>{referenceLabel} <span className="break-all">{order.orderNumber}</span> • Token {tokenLabel}</>}
          onClose={onClose}
          closeLabel="Close receipt preview"
          closeDisabled={isPrinting}
        />
        {offlineCopy && <p className="mt-2 text-sm text-pos-warning-text">Offline copy. Reopen when the server is available to check for refunds.</p>}

        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          {/* Slip Filter Tabs */}
          <SegmentedControl
            label="Slips"
            wrap
            value={activeTab}
            disabled={isPrinting}
            onChange={setActiveTab}
            options={[
              { value: 'both', label: 'Both Slips (2)' },
              { value: 'customer', label: 'Customer Slip' },
              { value: 'kitchen', label: 'Kitchen Slip (KOT)' },
              ...(refund ? [{ value: 'refund' as const, label: isCorrectionSlip ? 'Correction Slip' : 'Refund Slip' }] : []),
            ]}
          />

          {/* Paper Width */}
          <SegmentedControl
            label="Paper width"
            value={paperWidth}
            disabled={isPrinting}
            onChange={setPaperWidth}
            options={[{ value: '80mm', label: '80mm' }, { value: '58mm', label: '58mm' }] as const}
            className="tabular-nums"
          />
        </div>
        {activeTab === 'refund' && refund && refunds.length > 1 && (
          <label className="mt-3 flex flex-wrap items-center gap-2 text-sm">
            Refund to print
            <Select value={refund.id} onChange={event => setRefundId(event.target.value)} disabled={isPrinting}>
              {refunds.map(entry => <option value={entry.id} key={entry.id}>{entry.refundNumber} · {formatReceiptDateTime(entry.createdAt, settings.timeZone)}</option>)}
            </Select>
          </label>
        )}
      </div>

      {/* Scrollable Receipt Body */}
      <div
        ref={printArea}
        tabIndex={0} role="region" aria-label="Receipt contents"
        id="thermal-receipt-print-area"
        data-paper-width={paperWidth}
        className="theme-paper receipt-content p-4 sm:p-6 min-h-0 overflow-y-auto flex-1 bg-pos-raised flex flex-col items-center gap-6"
      >
        {/* SLIP 1: CUSTOMER RECEIPT */}
        {(activeTab === 'both' || activeTab === 'customer') && (
          <div
            className={`bg-pos-surface p-6 font-mono text-pos-text text-xs border border-pos-border rounded-md print:border-none print:shadow-none ${paperWidth === '80mm' ? 'w-full max-w-[340px]' : 'w-full max-w-[260px]'
              }`}
          >
            {printStatus && <p className="border-b border-dashed border-pos-control pb-2 mb-2 text-center font-bold">{printStatus}</p>}
            <div className="text-center pb-3 border-b-2 border-dashed border-pos-control">
              <span className="text-xs uppercase font-bold tracking-widest text-pos-accent block mb-1">
                Customer Receipt
              </span>
              <h2 className="text-lg font-black tracking-tight text-pos-text">
                {settings.storeName || 'Maltiva Crust'}
              </h2>
              <p className="text-xs font-bold text-pos-secondary mt-0.5">
                Counter Takeaway
              </p>
              <p className="text-xs font-semibold text-pos-muted mt-0.5">
                {settings.tagline || 'Fresh food. Clear pickup.'}
              </p>
              {settings.address && (
                <p className="text-xs font-semibold text-pos-muted">
                  {settings.address}
                </p>
              )}
              {settings.whatsApp && (
                <p className="text-xs font-bold text-pos-secondary mt-1">
                  WhatsApp: {settings.whatsApp}
                </p>
              )}
            </div>

            {/* Token & Order Bar */}
            <div className="py-3 my-2 text-center bg-pos-inset rounded-lg border-2 border-pos-border">
              <span className="text-xs font-bold text-pos-muted uppercase tracking-wider block">
                Takeaway Pickup Token
              </span>
              <span className="text-3xl font-black text-pos-text tracking-tight my-0.5 block">
                {tokenLabel}
              </span>
              <p className="text-xs font-semibold text-pos-muted font-mono mt-0.5">
                {referenceLabel} <span className="break-all">{order.orderNumber}</span>
              </p>
              <time dateTime={order.createdAt} className="block text-xs font-semibold text-pos-muted">{orderDateTime}</time>
              <p className="text-xs font-semibold text-pos-muted mt-0.5">
                Cashier: {order.cashierName}
              </p>
            </div>

            {/* Items List */}
            <div className="py-2.5 border-b-2 border-dashed border-pos-control space-y-2">
              <div className="flex justify-between text-xs font-black text-pos-muted uppercase pb-1 border-b border-pos-border">
                <span>Item</span>
                <span>Amount</span>
              </div>

              {order.items.map(it => (
                <div key={it.id} className="text-xs sm:text-sm">
                  <div className="flex justify-between items-start gap-1">
                    <span className="font-extrabold min-w-0 flex-1">
                      {it.quantity}x {it.productName}
                    </span>
                    <span className="font-extrabold shrink-0">{formatPKR(it.totalPricePaisa)}</span>
                  </div>

                  {/* Deal inclusions */}
                  {it.bundledProducts && it.bundledProducts.length > 0 && (
                    <div className="pl-3 text-xs font-semibold text-pos-muted space-y-0.5 mt-0.5">
                      {it.bundledProducts.map((b, idx) => (
                        <div key={idx}>• {b.quantity}x {b.productName}</div>
                      ))}
                    </div>
                  )}

                  {it.selectedVariations && it.selectedVariations.length > 0 && (
                    <div className="pl-3 text-xs font-semibold text-pos-muted">
                      + {it.selectedVariations.map(v => v.optionName).join(', ')}
                    </div>
                  )}
                  {it.notes && (
                    <p className="mt-1 text-xs font-bold text-pos-secondary">Note: {it.notes}</p>
                  )}
                </div>
              ))}
            </div>

            {/* Totals */}
            <div className="py-2.5 border-b-2 border-dashed border-pos-control space-y-1.5 text-xs sm:text-sm font-semibold">
              <div className="flex justify-between text-pos-secondary">
                <span>Subtotal</span>
                <span className="font-bold">{formatPKR(order.subtotalPaisa)}</span>
              </div>
              {order.taxPaisa > 0 && (
                <div className="flex justify-between text-pos-secondary">
                  <span>Tax</span>
                  <span className="font-bold">{formatPKR(order.taxPaisa)}</span>
                </div>
              )}
              <div className="flex justify-between text-base sm:text-lg font-black text-pos-text pt-1.5 border-t-2 border-pos-border">
                <span>{isPending ? 'TOTAL' : isDraft ? 'TOTAL (UNPAID)' : 'TOTAL PAID'}</span>
                <span>{formatPKR(order.totalPaisa)}</span>
              </div>
              {isCorrected && <div className="flex justify-between text-xs font-bold text-pos-muted"><span>Before correction</span><span>{formatPKR(savedOrder.totalPaisa)}</span></div>}
              <div className="flex justify-between text-xs text-pos-muted pt-0.5">
                <span className="font-bold">Payment Mode</span>
                <span className="uppercase font-black">{order.paymentMethod}</span>
              </div>
              {order.persistenceState === 'saved' && order.paymentMethod === 'cash' && order.cashTenderedPaisa != null && <>
                <div className="flex justify-between text-xs font-bold"><span>Cash received</span><span>{formatPKR(order.cashTenderedPaisa)}</span></div>
                {order.changeDuePaisa != null && <div className="flex justify-between text-xs font-bold"><span>Change</span><span>{formatPKR(order.changeDuePaisa)}</span></div>}
              </>}
              {(order.refundedPaisa ?? 0) > 0 && <>
                <div className="flex justify-between text-xs font-bold text-pos-danger-text pt-1">
                  <span>Refunded</span>
                  <span>-{formatPKR(order.refundedPaisa!)}</span>
                </div>
                <div className="flex justify-between text-xs font-black text-pos-text">
                  <span>Net Paid</span>
                  <span>{formatPKR(Math.max(0, order.totalPaisa - order.refundedPaisa!))}</span>
                </div>
              </>}
            </div>

            {/* Customer Footer */}
            <div className="pt-3 text-center text-xs font-semibold text-pos-muted space-y-1">
              <p className="font-bold text-pos-secondary">Thank you for ordering at {settings.storeName || 'Maltiva Crust'}!</p>
              <p>{settings.tagline || 'Fresh food. Clear pickup.'}</p>
              {settings.whatsApp && <p className="font-bold">Order / WhatsApp: {settings.whatsApp}</p>}
            </div>
          </div>
        )}

        {/* TEAR DIVIDER */}
        {activeTab === 'both' && (
          <div className="flex items-center gap-2 text-xs font-mono text-pos-muted w-full max-w-[340px]">
            <div className="flex-1 border-b-2 border-dashed border-pos-control" />
            <div className="pos-panel flex items-center gap-1 text-[11px] px-2 py-0.5">
              <Scissors className="w-3 h-3 text-pos-muted" />
              <span>TEAR / SLIP 2</span>
            </div>
            <div className="flex-1 border-b-2 border-dashed border-pos-control" />
          </div>
        )}

        {/* SLIP 2: KITCHEN ORDER TICKET (KOT) */}
        {(activeTab === 'both' || activeTab === 'kitchen') && (
          <div
            className={`bg-pos-surface p-6 font-mono text-pos-text text-xs border border-pos-border rounded-md print:border-none print:shadow-none ${paperWidth === '80mm' ? 'w-full max-w-[340px]' : 'w-full max-w-[260px]'
              }`}
          >
            {printStatus && <p className="border-b border-dashed border-pos-control pb-2 mb-2 text-center font-bold">{printStatus}</p>}
            <div className="text-center pb-2 border-b-2 border-pos-control">
              <span className="text-xs font-black uppercase tracking-wider block bg-pos-strong text-pos-strong-text py-1 rounded">
                *** KITCHEN ORDER SLIP ***
              </span>
              {copy && <p className="mt-1 font-black">{KITCHEN_REPRINT_LABEL}</p>}
              <p className="text-xs font-bold text-pos-secondary mt-1 uppercase">
                TAKEAWAY COUNTER
              </p>
              <div className="my-2 py-2.5 bg-pos-raised rounded-md border-2 border-pos-control">
                <span className="text-4xl font-black text-pos-text tracking-tight block">
                  TOKEN {tokenLabel}
                </span>
                <p className="text-xs font-bold text-pos-secondary font-mono mt-0.5">
                  {referenceLabel} <span className="break-all">{order.orderNumber}</span>
                </p>
                <time dateTime={order.createdAt} className="block text-xs font-semibold text-pos-muted">{orderDateTime}</time>
                <p className="text-xs font-semibold text-pos-muted mt-0.5">
                  Cashier: {order.cashierName}
                </p>
              </div>
            </div>

            {/* Kitchen Food Preparation Checklist */}
            <div className="py-3 border-b-2 border-pos-control space-y-3">
              <div className="text-xs font-black text-pos-muted uppercase tracking-wider">
                PREPARATION CHECKLIST:
              </div>

              {order.items.map(it => (
                <div key={it.id} className="border-b border-dashed border-pos-border pb-2.5 last:border-none">
                  <div className="flex items-start gap-2.5">
                    <span className="w-6 h-6 rounded bg-pos-strong text-pos-strong-text flex items-center justify-center font-black text-sm shrink-0">
                      {it.quantity}
                    </span>
                    <div className="min-w-0 flex-1">
                      <span className="text-sm sm:text-base font-black text-pos-text leading-tight block">
                        {it.productName.toUpperCase()}
                      </span>

                      {/* Deal items inside */}
                      {it.bundledProducts && it.bundledProducts.length > 0 && (
                        <div className="mt-1 pl-1.5 bg-pos-warning-bg p-1.5 rounded border border-pos-warning-border text-xs text-pos-warning-text space-y-0.5 font-bold">
                          <span className="text-xs font-black text-pos-warning-text block uppercase">Includes:</span>
                          {it.bundledProducts.map((b, idx) => (
                            <div key={idx}>&bull; {b.quantity}x {b.productName}</div>
                          ))}
                        </div>
                      )}

                      {it.selectedVariations && it.selectedVariations.length > 0 && (
                        <div className="mt-0.5 text-xs text-pos-secondary font-bold">
                          + {it.selectedVariations.map(v => v.optionName).join(' + ')}
                        </div>
                      )}

                      {it.notes && (
                        <div className="mt-1 bg-pos-danger-bg text-pos-danger-text p-1.5 rounded font-black text-xs">
                          ** NOTE: {it.notes} **
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              ))}
            </div>

            <div className="pt-2 text-center text-[10px] font-bold text-pos-muted">
              PREPARE FRESH & HAND TO COUNTER
            </div>
          </div>
        )}

        {/* SLIP 3: REFUND CREDIT NOTE */}
        {activeTab === 'refund' && refund && (
          <div
            key={refund.id}
            className={`bg-pos-surface p-6 font-mono text-pos-text text-xs border border-pos-border rounded-md print:border-none print:shadow-none ${paperWidth === '80mm' ? 'w-full max-w-[340px]' : 'w-full max-w-[260px]'}`}
          >
            <div className="text-center pb-3 border-b-2 border-dashed border-pos-control">
              {offlineCopy && <p className="font-bold">{OFFLINE_RECEIPT_LABEL}</p>}
              <span className="text-xs uppercase font-bold tracking-widest text-pos-danger-text block mb-1">
                {isCorrectionSlip ? 'Order Correction' : 'Refund Credit Note'}
              </span>
              <h2 className="text-lg font-black tracking-tight text-pos-text">
                {settings.storeName || 'Maltiva Crust'}
              </h2>
              {settings.address && (
                <p className="text-xs font-semibold text-pos-muted">{settings.address}</p>
              )}
            </div>

            <div className="py-2.5 my-2 px-3 bg-pos-inset rounded-lg border border-pos-border space-y-0.5 text-xs">
              <p className="font-bold text-pos-text">{isCorrectionSlip ? 'Correction' : 'Refund'} #: {refund.refundNumber}</p>
              <p className="text-pos-secondary">Original Order: {order.orderNumber}</p>
              <time className="block text-pos-muted" dateTime={refund.createdAt}>{formatReceiptDateTime(refund.createdAt, settings.timeZone)}</time>
              <p className="text-pos-muted">{isCorrectionSlip ? 'Corrected by' : 'Requested by'}: {refund.requestedByName}</p>
              {!isCorrectionSlip && <p className="text-pos-muted">Approved by: {refund.approvedByName}</p>}
              <p className="text-pos-secondary font-semibold">Reason: {refundReason}</p>
              {refund.reasonNote && <p className="text-pos-muted">Note: {refund.reasonNote}</p>}
            </div>

            <div className="py-2.5 border-b-2 border-dashed border-pos-control space-y-2">
              <div className="flex justify-between text-xs font-black text-pos-muted uppercase pb-1 border-b border-pos-border">
                <span>{isCorrectionSlip ? 'Removed Item' : 'Returned Item'}</span>
                <span>Credit</span>
              </div>
              {refund.items.map(ri => (
                <div key={ri.id} className="text-xs">
                  <div className="flex justify-between items-start gap-1">
                    <span className="font-bold min-w-0 flex-1">{ri.quantity}x {ri.productName}</span>
                    <span className="font-bold text-pos-danger-text shrink-0">-{formatPKR(ri.totalPaisa)}</span>
                  </div>
                </div>
              ))}
            </div>

            <div className="py-2.5 space-y-1 text-xs font-semibold">
              <div className="flex justify-between text-base font-black text-pos-danger-text">
                <span>{isCorrectionSlip ? 'GIVEN BACK' : 'REFUND TOTAL'}</span>
                <span>-{formatPKR(refund.totalPaisa)}</span>
              </div>
              <div className="flex justify-between text-xs text-pos-muted">
                <span className="font-bold">Payout Method</span>
                <span className="uppercase font-black">{refund.payoutMethod}</span>
              </div>
            </div>
          </div>
        )}
      </div>

      {printError && <p role="alert" className="px-6 py-2 text-pos-danger-text text-sm">{printError}</p>}

      {/* Modal Footer Controls */}
      <div className="shrink-0 p-3 border-t border-pos-divider bg-pos-surface flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" disabled={isPrinting}
            onClick={handleCopy}
          >
            {copied ? <Check className="w-4 h-4 text-pos-success-text" /> : <Copy className="w-4 h-4" />}
            <span>{copied ? 'Copied to Clipboard' : 'Copy Text (ESC/POS)'}</span>
          </Button>
          {canCorrect && (
            <Button variant="outline" disabled={isPrinting} onClick={() => onRequestCorrection!(savedOrder)}>
              <PencilLine className="w-4 h-4" />
              <span>Correct Order</span>
            </Button>
          )}
          {canRefund && (
            <Button
              type="button"
              variant="soft-destructive"
              disabled={isPrinting}
              onClick={() => onRequestRefund!(savedOrder)}
            >
              <RotateCcw className="w-4 h-4" />
              <span>Refund / Return</span>
            </Button>
          )}
        </div>

        <div className="flex items-center gap-2">
          <Button variant="outline" disabled={isPrinting}
            onClick={onClose}
          >
            Done
          </Button>
          <Button variant="primary"
            onClick={handlePrint}
            disabled={isPrinting}
          >
            <Printer className="w-4 h-4" />
            <span>
              Print {activeTab === 'both'
                ? 'Both Slips (2)'
                : activeTab === 'customer'
                  ? 'Customer Slip'
                  : activeTab === 'refund'
                    ? isCorrectionSlip ? 'Correction Slip' : 'Refund Slip'
                    : 'Kitchen Slip'}
            </span>
          </Button>
        </div>
      </div>
    </Dialog>
  );
};
