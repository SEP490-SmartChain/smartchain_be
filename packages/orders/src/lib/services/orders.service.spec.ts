import 'reflect-metadata';
import type { OrderIntakeInput } from '../domain/order-intake.types';
import { hashOrderPayload } from '../domain/order-payload-hash';
import { BillingFacade } from '../ports/billing-facade';
import { OrdersService } from './orders.service';

describe('OrdersService intake policy', () => {
  const principal = { tenantId: 'seller', apiKeyId: 'key' };
  const input: OrderIntakeInput = {
    externalOrderCode: 'ERP-1',
    sourceChannel: 'ERP',
    recipientName: 'Receiver',
    recipientPhone: '0900000000',
    recipientAddress: 'Address',
    toProvinceCode: '79',
    toWardCode: '001',
    codAmount: '0',
    declaredValue: '0',
    customerShippingFee: '0',
    shippingFeePayer: 'SENDER',
    items: [{ productId: 'sku', qty: 1, unitPrice: '0' }],
  };
  const orders = { accept: jest.fn(), findReplay: jest.fn() };
  const billing = { canAcceptOrder: jest.fn() };
  const service = new OrdersService(orders, billing);
  beforeEach(() => {
    jest.resetAllMocks();
    billing.canAcceptOrder.mockResolvedValue(true);
    orders.accept.mockResolvedValue({ orderId: 'order', status: 'RECEIVED' });
  });
  it.each([undefined, '', 'has spaces', 'x'.repeat(129)])(
    'rejects invalid idempotency header %s before persistence',
    async (key) => {
      await expect(service.ingest(principal, key, input)).rejects.toMatchObject(
        { code: 'ORDERS.INVALID_IDEMPOTENCY_KEY' },
      );
      expect(orders.accept).not.toHaveBeenCalled();
    },
  );
  it('blocks new acceptance when BillingFacade refuses the seller', async () => {
    billing.canAcceptOrder.mockResolvedValue(false);
    await expect(
      service.ingest(principal, 'erp-1', input),
    ).rejects.toMatchObject({ code: 'ORDERS.PAYMENT_REQUIRED' });
    expect(billing.canAcceptOrder).toHaveBeenCalledWith(principal.tenantId);
    expect(orders.accept).not.toHaveBeenCalled();
  });
  it('uses the explicit week-7 billing stub', async () => {
    await expect(
      new BillingFacade().canAcceptOrder(principal.tenantId),
    ).resolves.toBe(true);
  });
  it('rejects excessive merchandise plus customer freight before persistence', async () => {
    await expect(
      service.ingest(principal, 'cod-limit', {
        ...input,
        codAmount: '999999999999',
        customerShippingFee: '1',
        shippingFeePayer: 'RECIPIENT',
      }),
    ).rejects.toMatchObject({ code: 'ORDERS.AMOUNT_OUT_OF_RANGE' });
    expect(orders.accept).not.toHaveBeenCalled();
    expect(billing.canAcceptOrder).not.toHaveBeenCalled();
  });
  it('accepts prepaid merchandise with customer freight without adding it to merchandise', async () => {
    const prepaid = {
      ...input,
      codAmount: '0',
      customerShippingFee: '30000',
      shippingFeePayer: 'RECIPIENT' as const,
    };
    await service.ingest(principal, 'prepaid-freight', prepaid);
    expect(orders.accept).toHaveBeenCalledWith(
      principal,
      'prepaid-freight',
      prepaid,
    );
  });
  it('hashes the semantic payload independently of object property order', () => {
    const reversed = Object.fromEntries(
      Object.entries(input).reverse(),
    ) as unknown as OrderIntakeInput;
    expect(hashOrderPayload(reversed)).toBe(hashOrderPayload(input));
    expect(
      hashOrderPayload({ ...input, recipientAddress: 'Other address' }),
    ).not.toBe(hashOrderPayload(input));
  });
});
