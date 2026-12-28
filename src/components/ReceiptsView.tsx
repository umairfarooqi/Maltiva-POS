import React, { useEffect, useRef, useState } from 'react';
import { ReceiptsApi, ReceiptFilters, ReceiptSummary } from '../services/receiptsApi';
import { Order } from '../types/pos';
import { orderCorrectedPaisa } from '../shared/refundMath';
import { formatPKR } from '../utils/formatCurrency';
import { DEFAULT_STORE_TIME_ZONE, formatReceiptDateTime } from '../utils/receiptDateTime';
import { Badge } from './ui/Badge';
import { buttonClasses } from './ui/Button';
import { fieldClasses } from './ui/Field';
import { alertClasses } from './ui/Alert';
import { EmptyState, Page, PageHeader } from './ui/Page';

const control = fieldClasses();
const action = buttonClasses({ variant: 'outline' });
export function ReceiptsView({ onOpenReceipt, onBack, updatedOrder }: { onOpenReceipt: (order: Order) => void; onBack: () => void; updatedOrder?: Order | null }) {
  const [filters, setFilters] = useState<ReceiptFilters>({});
  const [applied, setApplied] = useState<ReceiptFilters>({});
  const [today, setToday] = useState('');
  const [rows, setRows] = useState<ReceiptSummary[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [zone, setZone] = useState(DEFAULT_STORE_TIME_ZONE);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [searched, setSearched] = useState(false);
  const retry = useRef<() => void>(() => {});
  const request = useRef(0), controller = useRef<AbortController | null>(null);
  const begin = () => { controller.current?.abort(); const abort = new AbortController(); controller.current = abort; return { id: ++request.current, abort }; };
  const load = async (chosen: ReceiptFilters, page: string | null = null) => {
    const { id, abort } = begin(); setBusy(true); setError('');
    retry.current = () => void load(chosen, page);
    try {
      const result = await ReceiptsApi.search(chosen, page, abort.signal);
      if (id !== request.current || abort.signal.aborted) return;
      setRows(previous => page ? [...previous, ...result.receipts.filter(row => !previous.some(old => old.id === row.id))] : result.receipts);
      if (!page) setApplied({ ...chosen, from: result.from, to: result.to });
      setToday(result.today); setZone(result.timeZone); setCursor(result.nextCursor); setSearched(true);
    } catch (error) {
      if (id === request.current && !abort.signal.aborted) setError((error as Error).message || 'Receipt lookup needs the POS server. Keep your cart and retry.');
    } finally { if (id === request.current) setBusy(false); }
  };
  useEffect(() => { void load(filters); return () => { request.current++; controller.current?.abort(); }; }, []);
  useEffect(() => {
    if (!updatedOrder) return;
    setRows(previous => previous.map(row =>
      row.id === updatedOrder.id
        ? { ...row, status: updatedOrder.status, refundedPaisa: updatedOrder.refundedPaisa, refundCount: updatedOrder.refundCount, correctedPaisa: orderCorrectedPaisa(updatedOrder) }
        : row,
    ));
  }, [updatedOrder]);
  const change = (key: keyof ReceiptFilters, value: string) => {
    setFilters(previous => ({ ...previous, [key]: value }));
  };
  const clear = () => {
    const defaults = {};
    setFilters(defaults);
    void load(defaults);
  };
  const open = async (id: string) => {
    retry.current = () => void open(id);
    const current = begin(); setBusy(true); setError('');
    try {
      const order = await ReceiptsApi.get(id, current.abort.signal);
      if (current.id === request.current && !current.abort.signal.aborted) onOpenReceipt(order);
    } catch (error) { if (current.id === request.current && !current.abort.signal.aborted) setError((error as Error).message || 'Could not open receipt. Retry when the POS server is available.'); }
    finally { if (current.id === request.current) setBusy(false); }
  };
  return <Page>
    <PageHeader title="Receipts" titleId="receipts-title" description="Reprint, correct or refund a saved order.">
      <button type="button" className={buttonClasses({ variant: 'ghost' })} onClick={onBack}>Back to order</button>
    </PageHeader>
    <section className="space-y-5" aria-labelledby="receipts-title">
      <form onSubmit={event => { event.preventDefault(); void load(filters); }} className="flex flex-wrap items-end gap-3">
        <div><label className="pos-label" htmlFor="receipt-reference">Order number</label><input id="receipt-reference" type="text" placeholder="e.g. 0001" maxLength={200} className={`${control} w-40`} value={filters.reference || ''} onChange={event => change('reference', event.target.value)} /></div>
        <div><label className="pos-label" htmlFor="receipt-token">Token</label><input id="receipt-token" type="text" inputMode="numeric" maxLength={16} className={`${control} w-24`} value={filters.token || ''} onChange={event => change('token', event.target.value)} /></div>
        <div><label className="pos-label" htmlFor="receipt-from">From date</label><input id="receipt-from" type="date" max={today || undefined} className={control} value={filters.from || ''} onChange={event => change('from', event.target.value)} /></div>
        <div><label className="pos-label" htmlFor="receipt-to">To date</label><input id="receipt-to" type="date" max={today || undefined} className={control} value={filters.to || ''} onChange={event => change('to', event.target.value)} /></div>
        <button type="submit" disabled={busy} className={buttonClasses({ variant: 'secondary' })}>Search receipts</button>
        {Object.values(filters).some(value => value.trim()) && <button type="button" className={buttonClasses({ variant: 'ghost' })} onClick={clear}>Clear filters</button>}
      </form>
      <p className="text-xs text-pos-muted">Shows today when no date is set. An order number searches every date; dates cover up to 31 days, and a token needs a single date.</p>
      {error && <div role="alert" className={alertClasses('danger', 'flex flex-wrap items-center justify-between gap-3')}>{error} <button type="button" disabled={busy} className={action} onClick={() => retry.current()}>Retry lookup</button></div>}
      {busy && !rows.length && <p role="status" className="text-sm text-pos-muted">Loading saved receipts…</p>}
      {!busy && searched && !rows.length && !error && <div role="status" className="pos-panel"><EmptyState title="No saved receipts found">Check the date, order number or token.</EmptyState></div>}
      {rows.length > 0 && <ul aria-busy={busy} className="pos-panel divide-y divide-pos-divider overflow-hidden">
        {rows.map(row => {
          const correctedPaisa = row.correctedPaisa ?? 0;
          const refundedPaisa = (row.refundedPaisa ?? 0) - correctedPaisa;
          return <li key={row.id} onClick={() => { if (!busy) void open(row.id); }}
            className="flex cursor-pointer flex-wrap items-center gap-x-6 gap-y-2 px-4 py-2.5 transition-colors duration-[var(--pos-transition-fast)] hover:bg-pos-inset active:bg-pos-raised">
            <div className="min-w-0 flex-1 basis-40">
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-sm font-semibold text-pos-text">{row.tokenNumber > 0 ? `Token #${row.tokenNumber}` : 'Legacy receipt'}</p>
                {row.status === 'refunded' && <Badge tone="danger">Refunded</Badge>}
                {correctedPaisa > 0 && <Badge tone="info">Corrected</Badge>}
                {row.status === 'partially_refunded' && (!correctedPaisa || refundedPaisa > 0) && <Badge tone="warning">Part refunded</Badge>}
              </div>
              <p className="break-all text-xs text-pos-muted">{row.orderNumber}</p>
            </div>
            <p className="w-44 text-sm text-pos-secondary"><time dateTime={row.createdAt}>{formatReceiptDateTime(row.createdAt, zone)}</time><span className="block text-xs text-pos-muted">{row.cashierName}</span></p>
            <div className="ml-auto w-40 text-right text-sm tabular-nums">
              <p><span className="mr-2 text-xs capitalize text-pos-muted">{row.paymentMethod}</span><span className="font-semibold text-pos-text">{formatPKR(row.totalPaisa)}</span></p>
              {correctedPaisa > 0 && <p className="text-xs text-pos-muted">-{formatPKR(correctedPaisa)} corrected</p>}
              {refundedPaisa > 0 && <p className="text-xs text-pos-danger-text">-{formatPKR(refundedPaisa)} refunded</p>}
            </div>
            <button type="button" disabled={busy} className={action} aria-label={`Open receipt ${row.orderNumber}`} onClick={event => { event.stopPropagation(); void open(row.id); }}>Open</button>
          </li>;
        })}
      </ul>}
      {cursor && <button type="button" className={action} disabled={busy} onClick={() => void load(applied, cursor)}>Older results</button>}
    </section>
  </Page>;
}
