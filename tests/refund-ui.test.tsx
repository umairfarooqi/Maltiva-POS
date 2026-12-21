import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RefundModal } from '../src/components/RefundModal';
import { ThermalReceiptModal } from '../src/components/ThermalReceiptModal';
import { ProfitLossView } from '../src/components/ProfitLossView';
import { DashboardView } from '../src/components/DashboardView';
import { INITIAL_PRINTER_SETTINGS, INITIAL_USERS } from '../src/data/initialData';
import { ReceiptsApi } from '../src/services/receiptsApi';
import { receiptText } from '../src/utils/receiptText';
import { saleFixture } from './helpers/sale-fixtures';
import type { Order, OrderRefund } from '../src/types/pos';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const savedMultiQtyOrder = (): Order => {
  const base = saleFixture('ui-1');
  return {
    ...base,
    persistenceState: 'saved',
    status: 'completed',
    createdAt: new Date().toISOString(),
    subtotalPaisa: 198000,
    totalPaisa: 198000,
    netRevenuePaisa: 198000,
    totalCostPaisa: 110000,
    profitPaisa: 88000,
    refundedPaisa: 0,
    refundCount: 0,
    refunds: [],
    items: [
      {
        ...base.items[0],
        id: 'item-ui-1',
        quantity: 2,
        totalPricePaisa: 198000,
        totalCostPaisa: 110000,
        netRevenuePaisa: 198000,
        lineDiscountPaisa: 0,
        refundedQuantity: 0,
        refundedPaisa: 0,
      },
    ],
  };
};

describe('refund UI, credit note printing, and reports', () => {
  it('shows Refund / Return on saved refundable receipts and hides it on drafts or fully refunded orders', () => {
    const onRequestRefund = vi.fn();
    const order = savedMultiQtyOrder();
    const { rerender } = render(
      <ThermalReceiptModal order={order} settings={INITIAL_PRINTER_SETTINGS} onClose={vi.fn()} onRequestRefund={onRequestRefund} />,
    );
    const refundBtn = screen.getByRole('button', { name: /Refund \/ Return/i });
    fireEvent.click(refundBtn);
    expect(onRequestRefund).toHaveBeenCalledWith(order);

    rerender(
      <ThermalReceiptModal
        order={{ ...order, persistenceState: 'draft' }}
        settings={INITIAL_PRINTER_SETTINGS}
        onClose={vi.fn()}
        onRequestRefund={onRequestRefund}
      />,
    );
    expect(screen.queryByRole('button', { name: /Refund \/ Return/i })).not.toBeInTheDocument();

    rerender(
      <ThermalReceiptModal
        order={{ ...order, status: 'refunded', refundedPaisa: order.totalPaisa }}
        settings={INITIAL_PRINTER_SETTINGS}
        onClose={vi.fn()}
        onRequestRefund={onRequestRefund}
      />,
    );
    expect(screen.queryByRole('button', { name: /Refund \/ Return/i })).not.toBeInTheDocument();
  });

  it('previews and copies one selected refund slip when an order has several', () => {
    const base = savedMultiQtyOrder();
    const refund: OrderRefund = {
      id: 'rf-1',
      orderId: base.id,
      refundNumber: 'RF-TEST-ui-1-1',
      idempotencyKey: 'key-rf-1',
      type: 'partial',
      reasonCode: 'food_quality',
      reasonNote: 'Served cold',
      payoutMethod: 'cash',
      subtotalPaisa: 99000,
      discountPaisa: 0,
      taxPaisa: 0,
      totalPaisa: 99000,
      netRevenuePaisa: 99000,
      requestedById: 'user-cashier',
      requestedByName: 'Counter Cashier',
      approvedById: 'user-manager',
      approvedByName: 'Floor Manager',
      approvedByRole: 'manager',
      createdAt: new Date().toISOString(),
      items: [
        {
          id: 'rfi-1',
          refundId: 'rf-1',
          orderItemId: 'item-ui-1',
          productId: base.items[0].productId,
          productName: base.items[0].productName,
          quantity: 1,
          unitPricePaisa: 99000,
          subtotalPaisa: 99000,
          discountPaisa: 0,
          taxPaisa: 0,
          totalPaisa: 99000,
          netRevenuePaisa: 99000,
          stockDisposition: 'waste',
        },
      ],
    };
    const newest = { ...refund, id: 'rf-2', refundNumber: 'RF-TEST-ui-1-2', reasonNote: 'Wrong item' };
    const refundedOrder: Order = { ...base, status: 'refunded', refundedPaisa: 198000, refundCount: 2, refunds: [refund, newest] };

    render(
      <ThermalReceiptModal
        order={refundedOrder}
        settings={INITIAL_PRINTER_SETTINGS}
        initialTab="refund"
        onClose={vi.fn()}
      />,
    );
    expect(screen.getAllByText('Refund Credit Note')).toHaveLength(1);
    expect(screen.getByText(/Reason:.*food quality/i)).toBeInTheDocument();
    expect(screen.getByText('Note: Wrong item')).toBeInTheDocument();
    expect(screen.queryByText(/Served cold/)).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Refund to print'), { target: { value: refund.id } });
    expect(screen.getByText(/Served cold/)).toBeInTheDocument();
    expect(screen.queryByText('Note: Wrong item')).not.toBeInTheDocument();

    const text = receiptText(refundedOrder, INITIAL_PRINTER_SETTINGS, '58mm', 'refund', refund);
    expect(text).toContain('REFUND CREDIT NOTE');
    expect(text).toContain('RF-TEST-ui-1-1');
    expect(text).toContain('Served cold');
    expect(text).not.toContain(newest.refundNumber);
  });

  it('submits partial refund directly for manager without PIN prompt', async () => {
    const order = savedMultiQtyOrder();
    const updatedOrder: Order = { ...order, status: 'partially_refunded', refundedPaisa: 99000, refundCount: 1 };
    const refundSpy = vi.spyOn(ReceiptsApi, 'refund').mockResolvedValueOnce({
      success: true,
      refund: { id: 'rf-mgr' } as OrderRefund,
      order: updatedOrder,
    });
    const onRefunded = vi.fn();

    render(
      <RefundModal
        order={order}
        currentUser={{ ...INITIAL_USERS[0], role: 'manager' }}
        requiredPermission="manager"
        onClose={vi.fn()}
        onRefunded={onRefunded}
      />,
    );

    expect(screen.queryByLabelText('Approver PIN or Password')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: `Decrease refund quantity for ${order.items[0].productName}` }));
    fireEvent.click(screen.getByRole('button', { name: 'Restock' }));
    fireEvent.change(screen.getByLabelText('Refund Reason'), { target: { value: 'customer_changed_mind' } });
    fireEvent.click(screen.getByRole('button', { name: /Confirm Refund/i }));

    await waitFor(() => expect(onRefunded).toHaveBeenCalledOnce());
    expect(refundSpy).toHaveBeenCalledWith(
      order.id,
      expect.objectContaining({
        reasonCode: 'customer_changed_mind',
        expectedRefundCount: 0,
        items: [{ orderItemId: 'item-ui-1', quantity: 1, stockDisposition: 'restock' }],
      }),
      expect.any(String),
    );
  });

  it('requires manager PIN override for cashier and sends managerOverride payload', async () => {
    const order = savedMultiQtyOrder();
    vi.spyOn(ReceiptsApi, 'getApprovers').mockResolvedValueOnce({
      requiredRole: 'manager',
      approvers: [{ id: 'mgr-1', name: 'Floor Manager', username: 'manager', role: 'manager' }],
    });
    const refundSpy = vi.spyOn(ReceiptsApi, 'refund').mockResolvedValueOnce({
      success: true,
      refund: { id: 'rf-cashier' } as OrderRefund,
      order: { ...order, status: 'refunded', refundedPaisa: order.totalPaisa, refundCount: 1 },
    });
    const onRefunded = vi.fn();

    render(
      <RefundModal
        order={order}
        currentUser={{ ...INITIAL_USERS[1], role: 'cashier' }}
        requiredPermission="manager"
        onClose={vi.fn()}
        onRefunded={onRefunded}
      />,
    );

    const pinInput = await screen.findByLabelText('Approver PIN or Password');
    const confirmBtn = screen.getByRole('button', { name: /Confirm Refund/i });
    expect(confirmBtn).toBeDisabled();

    fireEvent.change(pinInput, { target: { value: '4321' } });
    expect(confirmBtn).toBeEnabled();
    fireEvent.click(confirmBtn);

    await waitFor(() => expect(onRefunded).toHaveBeenCalledOnce());
    expect(refundSpy).toHaveBeenCalledWith(
      order.id,
      expect.objectContaining({
        managerOverride: { userId: 'mgr-1', pin: '4321' },
      }),
      expect.any(String),
    );
  });

  it('adjusts DashboardView and ProfitLossView totals for restock and waste refunds without NaN', () => {
    const base = savedMultiQtyOrder();
    const fullyRefundedWaste: Order = {
      ...base,
      status: 'refunded',
      refundedPaisa: 198000,
      refundCount: 1,
      refunds: [
        {
          id: 'rf-rep-1',
          orderId: base.id,
          refundNumber: 'RF-1',
          idempotencyKey: 'k-1',
          type: 'full',
          reasonCode: 'food_quality',
          payoutMethod: 'cash',
          subtotalPaisa: 198000,
          discountPaisa: 0,
          taxPaisa: 0,
          totalPaisa: 198000,
          netRevenuePaisa: 198000,
          restockedCostPaisa: 55000,
          wastedCostPaisa: 55000,
          requestedById: 'u1',
          requestedByName: 'Cashier',
          approvedById: 'u2',
          approvedByName: 'Manager',
          approvedByRole: 'manager',
          createdAt: new Date().toISOString(),
          items: [
            {
              id: 'rfi-a',
              refundId: 'rf-rep-1',
              orderItemId: 'item-ui-1',
              productId: base.items[0].productId,
              productName: base.items[0].productName,
              quantity: 1,
              unitPricePaisa: 99000,
              subtotalPaisa: 99000,
              discountPaisa: 0,
              taxPaisa: 0,
              totalPaisa: 99000,
              netRevenuePaisa: 99000,
              costPaisa: 55000,
              stockDisposition: 'restock',
            },
            {
              id: 'rfi-b',
              refundId: 'rf-rep-1',
              orderItemId: 'item-ui-1',
              productId: base.items[0].productId,
              productName: base.items[0].productName,
              quantity: 1,
              unitPricePaisa: 99000,
              subtotalPaisa: 99000,
              discountPaisa: 0,
              taxPaisa: 0,
              totalPaisa: 99000,
              netRevenuePaisa: 99000,
              costPaisa: 55000,
              stockDisposition: 'waste',
            },
          ],
        },
      ],
    };

    const dashboard = render(
      <DashboardView
        orders={[fullyRefundedWaste]}
        products={[]}
        currentUser={INITIAL_USERS[0]}
        onNavigateToTab={vi.fn()}
      />,
    );
    expect(screen.getByText('Refunded')).toBeInTheDocument();
    expect(screen.getByText(/Refunds: -Rs\. 1,980/)).toBeInTheDocument();

    const yesterday = new Date();
    yesterday.setDate(yesterday.getDate() - 1);
    dashboard.rerender(<DashboardView
      orders={[{ ...fullyRefundedWaste, createdAt: yesterday.toISOString(), paymentMethod: 'card' }]}
      products={[]}
      currentUser={INITIAL_USERS[0]}
      onNavigateToTab={vi.fn()}
    />);
    expect(screen.queryByText('Refunded')).not.toBeInTheDocument();
    expect(screen.getByText('Cash Drawer').parentElement?.parentElement).toHaveTextContent('Rs. -1,980');
    cleanup();

    render(
      <ProfitLossView
        orders={[fullyRefundedWaste]}
        products={[]}
        categories={[]}
        userRole="admin"
      />,
    );
    expect(screen.queryByText(/NaN/)).not.toBeInTheDocument();
    expect(screen.getAllByText('Rs. -550').length).toBeGreaterThan(0);
  });
});
