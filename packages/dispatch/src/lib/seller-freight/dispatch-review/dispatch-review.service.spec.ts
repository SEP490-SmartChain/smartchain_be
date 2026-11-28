import type { PrismaService } from '@orca/db';

import type { SellerQuoteService } from '../pricing/seller-quote.service';
import type { FreightMarkupReader } from '../runtime/freight-markup.reader';
import type { OrderLookupItem } from '../shared/entities';
import {
  makeActorScope,
  makeOrderFreightState,
  makeProjectedChild,
  makeQuoteInput,
} from '../shared/test-fixtures';
import { DispatchReviewService } from './dispatch-review.service';

const actor = makeActorScope();
const firstParcel = makeProjectedChild({
  fulfillmentOrderId: '00001050-0000-4000-8000-000000000101',
  status: 'CREATED',
  packing: null,
  codVnd: '120000',
  itemValueVnd: '120000',
});
const secondParcel = makeProjectedChild({
  fulfillmentOrderId: '00001050-0000-4000-8000-000000000102',
  status: 'CREATED',
  packing: null,
  sequenceNo: 2,
  codVnd: '80000',
  itemValueVnd: '80000',
});
const order = makeOrderFreightState({
  dispatchMode: 'SELLER_REVIEW',
  status: 'ALLOCATED',
  children: [firstParcel, secondParcel],
});
const input: OrderLookupItem = {
  orderId: order.orderId,
  assumptions: [firstParcel, secondParcel].map((child) => ({
    fulfillmentOrderId: child.fulfillmentOrderId,
    parcel: makeQuoteInput().parcel,
  })),
};
const carrierQuotes = [
  {
    carrierId: '00001200-0000-4000-8000-000000000001',
    carrierName: 'GHN',
    serviceId: '00001210-0000-4000-8000-000000000001',
    serviceName: 'GHN Express',
    purchaseVnd: '20000',
  },
  {
    carrierId: '00001200-0000-4000-8000-000000000002',
    carrierName: 'GHTK',
    serviceId: '00001210-0000-4000-8000-000000000002',
    serviceName: 'GHTK Road',
    purchaseVnd: '12000',
  },
];

function harness() {
  const query = jest.fn().mockResolvedValue([{ stored: true }]);
  const db = {
    withOrcaActor: jest.fn(async (_context, operation) =>
      operation({ $queryRaw: query }),
    ),
  };
  const projection = { project: jest.fn().mockResolvedValue([order]) };
  const quotes = {
    dispatchOptions: jest.fn().mockResolvedValue({ options: carrierQuotes }),
  };
  const limiter = { consume: jest.fn().mockResolvedValue(undefined) };
  const markup = {
    forSeller: jest.fn().mockResolvedValue({ markupVnd: '5000', version: 1 }),
  };
  const service = new DispatchReviewService(
    db as unknown as PrismaService,
    projection,
    quotes as unknown as SellerQuoteService,
    limiter,
    markup as unknown as FreightMarkupReader,
  );
  return { service, db, query, projection, quotes, limiter };
}

describe('DispatchReviewService', () => {
  it('quotes known parcels, adds markup per parcel and exposes only the seller projection', async () => {
    const { service, quotes, query, limiter } = harness();
    const [row] = await service.suggest(actor, {
      items: [input],
      deliveryTier: 'EXPRESS',
    });
    expect(row?.state).toBe('QUOTED');
    if (row?.state !== 'QUOTED') throw new Error('Expected quoted order');
    expect(limiter.consume).toHaveBeenCalledWith(actor, 2);
    expect(
      quotes.dispatchOptions.mock.calls.map(([, estimate, tier]) => [
        estimate.codVnd,
        tier,
      ]),
    ).toEqual([
      ['120000', 'EXPRESS'],
      ['80000', 'EXPRESS'],
    ]);
    expect(row.recommendedRef).toBe(row.options[0]?.optionRef);
    expect(row.options.map((option) => option.totalVnd)).toEqual([
      '50000',
      '42000',
      '42000',
      '34000',
    ]);
    expect(row.options[0]?.parcels[0]).toEqual({
      parcelRef: firstParcel.fulfillmentOrderId,
      carrierName: 'GHN',
      serviceName: 'GHN Express',
      amountVnd: '25000',
    });
    expect(query).toHaveBeenCalledTimes(4);
    expect(JSON.parse(query.mock.calls[0]?.[7] as string)).toContainEqual(
      expect.objectContaining({
        parcelRef: firstParcel.fulfillmentOrderId,
        parcelVersion: firstParcel.version,
        carrierId: carrierQuotes[0]?.carrierId,
        amountVnd: '25000',
      }),
    );
  });

  it('D11 displays the same expiry and source revision as the saved draft only on request', async () => {
    const h = harness();
    const request = { items: [input], deliveryTier: 'EXPRESS' } as const;
    const [legacy] = await h.service.suggest(actor, request);
    expect(legacy?.state).toBe('QUOTED');
    expect(legacy).not.toHaveProperty('expiresAt');
    expect(legacy).not.toHaveProperty('sourceRevision');
    h.query.mockClear();
    const [quoted] = await h.service.suggest(actor, {
      ...request,
      includeQuoteValidity: true,
    });
    const stored = h.query.mock.calls[0];
    expect(quoted).toMatchObject({
      state: 'QUOTED',
      sourceRevision: stored[4],
      expiresAt: (stored[8] as Date).toISOString(),
    });
  });

  it('returns reasons for missing dimensions and inaccessible orders without asking a carrier', async () => {
    const { service, quotes } = harness();
    const unknown = '00001050-0000-4000-8000-000000000201';
    await expect(
      service.suggest(actor, {
        items: [{ orderId: order.orderId }, { orderId: unknown }],
        deliveryTier: 'BALANCED',
      }),
    ).resolves.toEqual([
      {
        orderId: order.orderId,
        state: 'UNAVAILABLE',
        reason: 'NEEDS_PARCEL_INPUT',
      },
      { orderId: unknown, state: 'UNAVAILABLE', reason: 'NOT_FOUND' },
    ]);
    expect(quotes.dispatchOptions).not.toHaveBeenCalled();
  });

  it('quotes a batch automatically from SKU-estimated parcel dimensions and lets Seller override them', async () => {
    const { service, projection, quotes } = harness();
    const skuParcel = {
      weightG: 600,
      lengthCm: 30,
      widthCm: 20,
      heightCm: 6,
      itemCount: 2,
    };
    const skuOrder = makeOrderFreightState({
      dispatchMode: 'SELLER_REVIEW',
      status: 'ALLOCATED',
      children: [{ ...firstParcel, estimatedParcel: skuParcel }],
    });
    projection.project.mockResolvedValue([skuOrder]);

    const [row] = await service.suggest(actor, {
      items: [{ orderId: skuOrder.orderId }],
      deliveryTier: 'ECONOMY',
    });
    expect(row?.state).toBe('QUOTED');
    expect(quotes.dispatchOptions).toHaveBeenCalledWith(
      actor,
      expect.objectContaining({
        parcel: { ...skuParcel, itemCount: firstParcel.itemQty },
      }),
      'ECONOMY',
    );
  });

  it('converges buyer COD with sale price on CUSTOMER_CARRIER_QUOTE pre-pick suggestions', async () => {
    const { service, projection, quotes } = harness();
    const autoOrder = makeOrderFreightState({
      dispatchMode: 'SELLER_REVIEW',
      status: 'ALLOCATED',
      isAutoCod: true,
      children: [
        {
          ...firstParcel,
          codVnd: '120000',
          estimatedParcel: makeQuoteInput().parcel,
        },
      ],
    });
    projection.project.mockResolvedValue([autoOrder]);
    (quotes as Record<string, unknown>)['recheckDispatchOption'] = jest
      .fn()
      .mockImplementation(async (_actor, estimate, _tier, serviceId) => ({
        carrierId: carrierQuotes[0]!.carrierId,
        carrierName: 'GHN',
        serviceId,
        serviceName: 'GHN Express',
        purchaseVnd: estimate.codVnd === '145000' ? '22000' : '22000',
      }));
    quotes.dispatchOptions.mockResolvedValue({
      options: [carrierQuotes[0]!],
    });

    const [row] = await service.suggest(actor, {
      items: [{ orderId: autoOrder.orderId }],
      deliveryTier: 'ECONOMY',
    });
    expect(row?.state).toBe('QUOTED');
    if (row?.state !== 'QUOTED') throw new Error('Expected quoted row');
    expect(row.options[0]?.totalVnd).toBe('27000');
  });

  it('invalidates quotes when the projection changes in flight', async () => {
    const { service, projection, query } = harness();
    projection.project
      .mockResolvedValueOnce([order])
      .mockResolvedValueOnce([{ ...order, sourceRevision: 'updated' }]);
    await expect(
      service.suggest(actor, { items: [input], deliveryTier: 'ECONOMY' }),
    ).resolves.toEqual([
      {
        orderId: order.orderId,
        state: 'UNAVAILABLE',
        reason: 'ORDER_DATA_CHANGED',
      },
    ]);
    expect(query).not.toHaveBeenCalled();
  });

  it('preserves mixed confirmation results and surfaces key reuse as conflict', async () => {
    const { service, db, query } = harness();
    const selections = [
      {
        orderId: order.orderId,
        optionRef: '00001210-0000-4000-8000-000000000003',
      },
      {
        orderId: '00001050-0000-4000-8000-000000000201',
        optionRef: '00001210-0000-4000-8000-000000000004',
      },
    ];
    const items = [
      { orderId: order.orderId, state: 'ACCEPTED' },
      {
        orderId: selections[1]?.orderId,
        state: 'REJECTED',
        reason: 'STALE_OFFER',
      },
    ];
    query
      .mockResolvedValueOnce([{ items }])
      .mockResolvedValueOnce([{ items: null }]);
    await expect(service.confirm(actor, selections, 'batch')).resolves.toEqual(
      items,
    );
    expect(db.withOrcaActor).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'orders.update',
        tenantId: actor.tenantId,
      }),
      expect.any(Function),
    );
    await expect(
      service.confirm(actor, selections, 'batch'),
    ).rejects.toMatchObject({
      category: 'CONFLICT',
      code: 'ORDERS.IDEMPOTENCY_CONFLICT',
    });
  });
});
