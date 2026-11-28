import type { PrismaService } from '@orca/db';

import { makeActorScope } from '../shared/test-fixtures';
import { PrismaOrderFreightProjectionAdapter } from './prisma-order-freight-projection.adapter';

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
});
