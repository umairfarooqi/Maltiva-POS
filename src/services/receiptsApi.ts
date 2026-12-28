import { Order, OrderRefund, RefundPayoutMethod, RefundReasonCode, StockDisposition, UserRole } from '../types/pos';
import { PosStorage } from './storage';
import { sessionFetch } from './session';

export interface ReceiptSummary {
  id: string; orderNumber: string; tokenNumber: number; businessDate: string; createdAt: string;
  totalPaisa: number; paymentMethod: string; cashierName: string;
  status?: string; refundedPaisa?: number; refundCount?: number;
}
export interface ReceiptFilters { from?: string; to?: string; reference?: string; token?: string }
export interface ReceiptPage {
  receipts: ReceiptSummary[]; nextCursor: string | null; from: string; to: string; today: string; timeZone: string; databaseGeneration: string;
}
export interface ApproverOption {
  id: string; name: string; username: string; role: UserRole;
}
export interface ApproversResponse {
  requiredRole: UserRole;
  approvers: ApproverOption[];
}
export interface RefundSubmitPayload {
  scope?: 'full' | 'partial';
  items: Array<{ orderItemId: string; quantity: number; stockDisposition: StockDisposition }>;
  reasonCode: RefundReasonCode;
  reasonNote?: string;
  payoutMethod: RefundPayoutMethod;
  expectedRefundCount: number;
  databaseGeneration?: string;
  managerOverride?: { userId?: string; username?: string; pin?: string; password?: string };
}
export interface RefundSubmitResponse {
  success: boolean;
  refund: OrderRefund;
  order: Order;
}

export class ReceiptOfflineError extends Error {}
export class RefundUnconfirmedError extends Error {
  constructor() {
    super('The POS could not confirm this refund. Check the receipt or retry the same refund.');
  }
}

async function read(url: string, signal: AbortSignal) {
  const token = PosStorage.getToken();
  let response: Response, body: any;
  try {
    response = await sessionFetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.any([signal, AbortSignal.timeout(10000)]) });
    body = await response.json();
  } catch (error) {
    if ((error as Error).name === 'SessionChangedError') throw new DOMException('Receipt request cancelled.', 'AbortError');
    if (error instanceof TypeError || (error as Error).name === 'TimeoutError') throw new ReceiptOfflineError('Receipt lookup needs the local POS server. Keep your cart and retry.');
    throw error;
  }
  if (signal.aborted || PosStorage.getToken() !== token) throw new DOMException('Receipt request cancelled.', 'AbortError');
  if (!response.ok) throw new Error(body.error || 'Could not read saved receipts. Retry when the POS server is available.');
  return body;
}

export const ReceiptsApi = {
  async search(filters: ReceiptFilters, cursor: string | null, signal: AbortSignal): Promise<ReceiptPage> {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(filters)) if (value) params.set(key, value);
    if (cursor) params.set('cursor', cursor);
    const page = await read(`/api/receipts?${params}`, signal);
    if (!page || !Array.isArray(page.receipts)) throw new Error('Could not confirm receipt search results. Retry lookup.');
    return page;
  },
  async get(id: string, signal: AbortSignal): Promise<Order> {
    const order = await read(`/api/receipts/${encodeURIComponent(id)}`, signal);
    if (!order || order.id !== id || order.persistenceState !== 'saved' || !Array.isArray(order.items)) throw new Error('Could not confirm this saved receipt. Search again.');
    return order;
  },
  async getApprovers(signal?: AbortSignal): Promise<ApproversResponse> {
    const activeSignal = signal ?? new AbortController().signal;
    return read('/api/auth/approvers', activeSignal);
  },
  async refund(orderId: string, payload: RefundSubmitPayload, idempotencyKey: string, signal?: AbortSignal): Promise<RefundSubmitResponse> {
    const token = PosStorage.getToken();
    const activeSignal = signal ?? new AbortController().signal;
    let response: Response;
    let body: any;
    try {
      response = await sessionFetch(`/api/orders/${encodeURIComponent(orderId)}/refund`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'Idempotency-Key': idempotencyKey,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.any([activeSignal, AbortSignal.timeout(10000)]),
      });
      body = await response.json();
    } catch (error) {
      if ((error as Error).name === 'SessionChangedError') throw new DOMException('Refund request cancelled.', 'AbortError');
      if (error instanceof TypeError || error instanceof SyntaxError || (error as Error).name === 'TimeoutError') {
        throw new RefundUnconfirmedError();
      }
      throw error;
    }
    if (activeSignal.aborted || PosStorage.getToken() !== token) throw new DOMException('Refund request cancelled.', 'AbortError');
    if (!response.ok) {
      if (response.status >= 500) throw new RefundUnconfirmedError();
      const err = new Error(body?.error || 'Could not process refund.');
      (err as any).status = response.status;
      (err as any).code = body?.code;
      throw err;
    }
    if (body?.success !== true || body.order?.id !== orderId || body.order.persistenceState !== 'saved' ||
        !Array.isArray(body.order.items) || body.refund?.orderId !== orderId || body.refund.idempotencyKey !== idempotencyKey ||
        typeof body.refund.id !== 'string' || !body.refund.id || !Array.isArray(body.order.refunds) ||
        !body.order.refunds.some((entry: OrderRefund) => entry?.id === body.refund.id)) {
      throw new RefundUnconfirmedError();
    }
    return body;
  },
};
