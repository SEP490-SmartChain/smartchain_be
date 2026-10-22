import 'reflect-metadata';
import type { OrderIntakeInput } from '../domain/order-intake.types';
import { hashOrderPayload } from '../domain/order-payload-hash';
import { BillingFacade } from '../ports/billing-facade';
import type { Prisma } from '@prisma/client';
import { orderIntakeError } from '../domain/order-intake.errors';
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
  const service = new OrdersService(orders);
  beforeEach(() => {
    jest.resetAllMocks();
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
  it('propagates the atomic repository debt rejection to the payment-required boundary', async () => {
    orders.accept.mockRejectedValue(
      orderIntakeError(
        'ORDERS.PAYMENT_REQUIRED',
        'BUSINESS_RULE',
        'Settle outstanding debt.',
      ),
    );
    await expect(
      service.ingest(principal, 'erp-1', input),
    ).rejects.toMatchObject({ code: 'ORDERS.PAYMENT_REQUIRED' });
    expect(orders.accept).toHaveBeenCalledWith(principal, 'erp-1', input);
  });
  it.each([true, false, undefined])(
    'uses the transaction billing verdict %s and fails closed on a missing row',
    async (allowed) => {
      const query = jest
        .fn()
        .mockResolvedValue(allowed === undefined ? [] : [{ allowed }]);
      const lock = jest.fn().mockResolvedValue(1);
      const tx = {
        $queryRaw: query,
        $executeRaw: lock,
      } as unknown as Prisma.TransactionClient;
      await expect(
        new BillingFacade().canAcceptOrder(principal.tenantId, tx),
      ).resolves.toBe(allowed === true);
      expect(lock.mock.calls[0]?.slice(1)).toContain(
        `seller-finance:${principal.tenantId}`,
      );
      expect(lock.mock.invocationCallOrder[0]).toBeLessThan(
        query.mock.invocationCallOrder[0] ?? 0,
      );
      expect(query.mock.calls[0]?.slice(1)).toContain(principal.tenantId);
    },
  );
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
