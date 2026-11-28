import { ConfigService } from '@nestjs/config';
import type { PrismaService } from '@orca/db';

import type { CarrierRateQuoteService } from '../../services/carrier-rate-quote.service';
import { PrismaSellerFreightCatalogAdapter } from './prisma-seller-freight-catalog.adapter';

const ACTOR = {
  tenantId: '00000100-0000-4000-8000-000000000001',
  sellerUserId: '00000200-0000-4000-8000-000000000001',
};
const WAREHOUSE_ID = '00000400-0000-4000-8000-000000000001';

describe('PrismaSellerFreightCatalogAdapter', () => {
  it('lists selected origins under freight_quote.read and blocks non-selected/suspended states', async () => {
    const withOrcaActor = jest.fn(
      async (_ctx, work: (tx: unknown) => Promise<unknown>) =>
        work({
          $queryRaw: jest.fn().mockResolvedValue([
            {
              scopeMode: 'SELECTED',
              warehouseId: WAREHOUSE_ID,
              code: 'HCM-01',
              name: 'Kho Thủ Đức',
            },
          ]),
        }),
    );

    const adapter = new PrismaSellerFreightCatalogAdapter(
      { withOrcaActor } as unknown as PrismaService,
      new ConfigService({ DISPATCH_CARRIER_ENVIRONMENT: 'SANDBOX' }),
      {
        quoteAuthorizedSellerMaterial: jest.fn(),
      } as unknown as CarrierRateQuoteService,
    );

    const origins = await adapter.listOrigins(ACTOR);
    expect(origins).toEqual([
      { id: WAREHOUSE_ID, code: 'HCM-01', name: 'Kho Thủ Đức' },
    ]);
    expect(withOrcaActor).toHaveBeenCalledWith(
      expect.objectContaining({
        actorScope: 'TENANT',
        tenantId: ACTOR.tenantId,
        sellerUserId: ACTOR.sellerUserId,
        action: 'freight_quote.read',
      }),
      expect.any(Function),
    );

    await expect(
      adapter.requireOrigin(ACTOR, '00000400-0000-4000-8000-000000000099'),
    ).rejects.toMatchObject({
      category: 'NOT_FOUND',
      code: 'FREIGHT_ESTIMATE.ORIGIN_NOT_FOUND',
    });
  });

  it('maps SQL material status codes (TENANT_SUSPENDED -> 403, ORIGIN_UNAVAILABLE -> 404, INVALID_ADDRESS -> 400)', async () => {
    const queryRaw = jest.fn();
    const adapter = new PrismaSellerFreightCatalogAdapter(
      {
        withOrcaActor: async (
          _ctx: unknown,
          work: (tx: unknown) => Promise<unknown>,
        ) => work({ $queryRaw: queryRaw }),
      } as unknown as PrismaService,
      new ConfigService({ DISPATCH_CARRIER_ENVIRONMENT: 'SANDBOX' }),
      {} as CarrierRateQuoteService,
    );

    queryRaw.mockResolvedValueOnce([{ status: 'TENANT_SUSPENDED' }]);
    await expect(
      adapter.loadQuoteMaterial(ACTOR, {
        warehouseId: WAREHOUSE_ID,
        toProvinceCode: '01',
        toWardCode: '01001',
      }),
    ).rejects.toMatchObject({ category: 'AUTHORIZATION' });

    queryRaw.mockResolvedValueOnce([{ status: 'ORIGIN_UNAVAILABLE' }]);
    await expect(
      adapter.loadQuoteMaterial(ACTOR, {
        warehouseId: WAREHOUSE_ID,
        toProvinceCode: '01',
        toWardCode: '01001',
      }),
    ).rejects.toMatchObject({
      category: 'NOT_FOUND',
      code: 'FREIGHT_ESTIMATE.ORIGIN_NOT_FOUND',
    });

    queryRaw.mockResolvedValueOnce([{ status: 'INVALID_ADDRESS' }]);
    await expect(
      adapter.loadQuoteMaterial(ACTOR, {
        warehouseId: WAREHOUSE_ID,
        toProvinceCode: '01',
        toWardCode: '99999',
      }),
    ).rejects.toMatchObject({
      category: 'VALIDATION',
      code: 'FREIGHT_ESTIMATE.INVALID_DESTINATION',
    });
  });
});
