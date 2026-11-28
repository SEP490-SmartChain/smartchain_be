import { ConfigService } from '@nestjs/config';
import { PrismaService } from '@orca/db';

import type { CarrierRateQuoteService } from '../../services/carrier-rate-quote.service';
import { PrismaSellerFreightCatalogAdapter } from './prisma-seller-freight-catalog.adapter';

const HAS_TEST_DB = Boolean(process.env['DATABASE_URL']);
const describeDb = HAS_TEST_DB ? describe : describe.skip;

describeDb(
  'PrismaSellerFreightCatalogAdapter (disposable Postgres integration)',
  () => {
    let prisma: PrismaService;
    let adapter: PrismaSellerFreightCatalogAdapter;

    beforeAll(async () => {
      prisma = new PrismaService();
      await prisma.$connect();
      adapter = new PrismaSellerFreightCatalogAdapter(
        prisma,
        new ConfigService({ DISPATCH_CARRIER_ENVIRONMENT: 'SANDBOX' }),
        {} as CarrierRateQuoteService,
      );
    });

    afterAll(async () => {
      await prisma.$disconnect();
    });

    it('rejects unknown warehouse and non-existent seller via orca_seller_freight_quote_material without leaking data', async () => {
      await expect(
        adapter.loadQuoteMaterial(
          {
            tenantId: '00000100-0000-4000-8000-000000009999',
            sellerUserId: '00000200-0000-4000-8000-000000009999',
          },
          {
            warehouseId: '00000400-0000-4000-8000-000000000001',
            toProvinceCode: '01',
            toWardCode: '01001',
          },
        ),
      ).rejects.toMatchObject({
        category: 'NOT_FOUND',
        code: 'FREIGHT_ESTIMATE.ORIGIN_NOT_FOUND',
      });
    });
  },
);
