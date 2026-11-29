import type { PrismaService } from '@orca/db';

import {
  makeActorScope,
  makeProjectedChild,
  makeOrderFreightState,
} from '../shared/test-fixtures';
import {
  PrismaOrderFreightProjectionAdapter,
  estimateParcelFromSkuItems,
} from './prisma-order-freight-projection.adapter';

describe('PrismaOrderFreightProjectionAdapter', () => {
  it('queries orca_seller_order_freight_projection under orders.read and derives deterministic sourceRevision', async () => {
    const queryRaw = jest.fn().mockResolvedValue([
      {
        orderId: '00001030-0000-4000-8000-000000000001',
        kind: 'SALES',
        status: 'PACKED',
        version: 3,
        deliveryTier: 'BALANCED',
        toProvinceCode: '01',
        toWardCode: '01001',
        toDistrictCode: null,
        collectionMode: 'CALCULATED',
        codAmountVnd: '210000',
        customerShippingFeeVnd: '10000',
        shippingFeePayer: 'SENDER',
        declaredValueVnd: '200000',
        totalItemQty: 1,
        scopeFingerprint: 'ACTIVE:SELECTED:c1:1::w1',
        eligibleWarehouseIds: ['00000400-0000-4000-8000-000000000001'],
        children: [],
      },
    ]);
    const withOrcaActor = jest.fn(
      async (_ctx: unknown, work: (tx: unknown) => Promise<unknown>) =>
        work({ $queryRaw: queryRaw }),
    );
    const adapter = new PrismaOrderFreightProjectionAdapter({
      withOrcaActor,
    } as unknown as PrismaService);

    const rows = await adapter.project(makeActorScope(), [
      '00001030-0000-4000-8000-000000000001',
    ]);
    expect(withOrcaActor).toHaveBeenCalledWith(
      expect.objectContaining({
        actorScope: 'TENANT',
        action: 'orders.read',
      }),
      expect.any(Function),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.sourceRevision).toMatch(/^[0-9a-f]{16}$/);
  });

  it('D11 opts in to the batched approval reader in the ledger snapshot and changes the revision per approval', async () => {
    const child = makeProjectedChild();
    const base = makeOrderFreightState({ children: [child] });
    const approval = { state: 'APPROVED', amountVnd: '23000' };
    const queryRaw = jest
      .fn()
      .mockResolvedValueOnce([base])
      .mockResolvedValueOnce([
        { ...base, reviewsByParcel: { [child.fulfillmentOrderId]: approval } },
      ]);
    const adapter = new PrismaOrderFreightProjectionAdapter({
      withOrcaActor: jest.fn(async (_ctx, work) =>
        work({ $queryRaw: queryRaw }),
      ),
    } as unknown as PrismaService);
    const [legacy] = await adapter.project(makeActorScope(), [base.orderId]);
    const [current] = await adapter.project(
      makeActorScope(),
      [base.orderId],
      true,
    );
    const sql = (index: number) => queryRaw.mock.calls[index][0].text as string;
    expect(sql(0)).not.toContain('orca_seller_parcel_freight_reviews');
    expect(sql(1)).toContain('orca_seller_parcel_freight_reviews');
    expect(sql(1)).toContain('orca_seller_order_freight_projection');
    expect(legacy?.children[0]?.sellerReviewFreight).toBeUndefined();
    expect(current?.children[0]?.sellerReviewFreight).toEqual(approval);
    expect(current?.sourceRevision).not.toBe(legacy?.sourceRevision);
  });

  it('derives parcel dimensions from SKU items for single, stacked, and high-quantity parcels', () => {
    expect(
      estimateParcelFromSkuItems([
        {
          qty: 1,
          weightG: 450,
          lengthCm: '19.2',
          widthCm: '14.1',
          heightCm: '8.5',
        },
      ]),
    ).toEqual({
      weightG: 450,
      lengthCm: 20,
      widthCm: 15,
      heightCm: 9,
      itemCount: 1,
    });
    expect(
      estimateParcelFromSkuItems([
        { qty: 2, weightG: 300, lengthCm: 30, widthCm: 20, heightCm: 3 },
      ]),
    ).toEqual({
      weightG: 600,
      lengthCm: 30,
      widthCm: 20,
      heightCm: 6,
      itemCount: 2,
    });
    const bulk = estimateParcelFromSkuItems([
      { qty: 200, weightG: 10, lengthCm: 10, widthCm: 10, heightCm: 1 },
    ]);
    expect(bulk).toEqual({
      weightG: 2000,
      lengthCm: 28,
      widthCm: 28,
      heightCm: 26,
      itemCount: 200,
    });
    expect(
      estimateParcelFromSkuItems([
        { qty: 1, weightG: 0, lengthCm: 10, widthCm: 10, heightCm: 10 },
      ]),
    ).toBeNull();
  });

  it('attaches SKU-estimated parcel dimensions to SELLER_REVIEW orders', async () => {
    const childId = '00001050-0000-4000-8000-000000000101';
    const queryRaw = jest
      .fn()
      .mockResolvedValueOnce([
        {
          orderId: '00001030-0000-4000-8000-000000000001',
          kind: 'SALES',
          status: 'ALLOCATED',
          version: 1,
          deliveryTier: 'ECONOMY',
          toProvinceCode: '01',
          toWardCode: '01001',
          toDistrictCode: null,
          collectionMode: 'CALCULATED',
          isAutoCod: false,
          dispatchMode: 'SELLER_REVIEW',
          codAmountVnd: '200000',
          customerShippingFeeVnd: '0',
          shippingFeePayer: 'SENDER',
          declaredValueVnd: '200000',
          totalItemQty: 2,
          scopeFingerprint: 'ACTIVE:SELECTED:c1:1::w1',
          eligibleWarehouseIds: ['00000400-0000-4000-8000-000000000001'],
          children: [
            {
              fulfillmentOrderId: childId,
              sequenceNo: 1,
              warehouseId: '00000400-0000-4000-8000-000000000001',
              warehouseCode: 'WH-HN',
              warehouseName: 'HN',
              warehouseActive: true,
              status: 'STOCK_RESERVED',
              version: 1,
              codVnd: '200000',
              itemQty: 2,
              itemValueVnd: '200000',
              packing: null,
              outboundShipment: {
                hasConfirmed: false,
                hasPending: false,
                fingerprint: 'none',
              },
              recordedFreight: null,
            },
          ],
        },
      ])
      .mockResolvedValueOnce([
        {
          fulfillmentOrderId: childId,
          qty: 2,
          weightG: 250,
          lengthCm: '20',
          widthCm: '15',
          heightCm: '5',
        },
      ]);
    const adapter = new PrismaOrderFreightProjectionAdapter({
      withOrcaActor: jest.fn(async (_ctx, work) =>
        work({ $queryRaw: queryRaw }),
      ),
    } as unknown as PrismaService);

    const [row] = await adapter.project(makeActorScope(), [
      '00001030-0000-4000-8000-000000000001',
    ]);
    expect(row?.children[0]?.estimatedParcel).toEqual({
      weightG: 500,
      lengthCm: 20,
      widthCm: 15,
      heightCm: 10,
      itemCount: 2,
    });
  });
});
