import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { Prisma, PrismaClient } from '@prisma/client';
import { PrismaService } from '@orca/db';
import type { DemandForecastInput } from '@orca/shared';
import { DemandForecastService } from './demand-forecast.service';

const databaseEnv = [
  'INVENTORY_TEST_OWNER_URL',
  'INVENTORY_TEST_APP_URL',
  'INVENTORY_TEST_WORKER_URL',
];
const enabled = databaseEnv.every((name) => process.env[name]);

function connection(name: string): string {
  const value = process.env[name] ?? '';
  const url = new URL(value);
  if (
    process.env['ORCA_DISPOSABLE_DB'] !== '1' ||
    !['127.0.0.1', 'localhost'].includes(url.hostname) ||
    !url.pathname.endsWith('_test')
  ) {
    throw new Error('Disposable loopback database required');
  }
  return value;
}

(enabled ? describe : describe.skip)(
  'demand forecast with restricted PostgreSQL',
  () => {
    let owner: PrismaClient;
    let app: PrismaService;
    let worker: PrismaService;
    let warehouseId: string;

    beforeAll(async () => {
      owner = new PrismaClient({
        datasources: { db: { url: connection('INVENTORY_TEST_OWNER_URL') } },
      });
      app = new PrismaService({
        datasources: { db: { url: connection('INVENTORY_TEST_APP_URL') } },
      });
      worker = new PrismaService({
        datasources: { db: { url: connection('INVENTORY_TEST_WORKER_URL') } },
      });
      const warehouse = await owner.warehouse.create({
        data: {
          code: randomUUID(),
          name: 'Forecast test warehouse',
          address: 'Fixture',
          provinceCode: '01',
          wardCode: '001',
          latitude: 21,
          longitude: 105,
          dailyCapacity: 1000,
          ownershipScope: 'PLATFORM',
          status: 'ACTIVE',
          region: 'NORTH',
          operatingStartMinute: 0,
          operatingEndMinute: 1440,
        },
      });
      warehouseId = warehouse.id;
    });

    afterAll(async () => {
      await Promise.all([
        owner?.$disconnect(),
        app?.$disconnect(),
        worker?.$disconnect(),
      ]);
    });

    async function seller(): Promise<{ tenantId: string; productId: string }> {
      const tenant = await owner.tenant.create({
        data: {
          id: randomUUID(),
          name: 'Synthetic forecast seller',
          slug: randomUUID(),
        },
      });
      const product = await owner.product.create({
        data: {
          id: randomUUID(),
          tenantId: tenant.id,
          sku: randomUUID(),
          name: 'Synthetic forecast SKU',
          weightG: 100,
          lengthCm: 10,
          widthCm: 10,
          heightCm: 10,
          declaredValue: '1000',
        },
      });
      return { tenantId: tenant.id, productId: product.id };
    }

    async function sale(
      scope: { tenantId: string; productId: string },
      units: number,
      handedOverAt: string,
      province = '01',
      kind: 'SALES' | 'WITHDRAWAL' = 'SALES',
    ): Promise<void> {
      const order = await owner.order.create({
        data: {
          id: randomUUID(),
          tenantId: scope.tenantId,
          externalOrderCode: randomUUID(),
          sourceChannel: 'TEST',
          recipientName: 'Synthetic',
          recipientPhone: '0000000000',
          recipientAddress: 'Fixture',
          toProvinceCode: province,
          toWardCode: '001',
          declaredValue: 0,
          codAmount: 0,
          totalAmount: 0,
          shippingFeePayer: 'SENDER',
          customerShippingFee: 0,
          kind,
          requestedWarehouseId: kind === 'WITHDRAWAL' ? warehouseId : null,
        },
      });
      const fulfillment = await owner.fulfillmentOrder.create({
        data: {
          id: randomUUID(),
          tenantId: scope.tenantId,
          parentOrderId: order.id,
          warehouseId,
          sequenceNo: 1,
          codAmount: 0,
          chargeableWeightG: 100,
          handedOverAt: new Date(handedOverAt),
        },
      });
      await owner.fulfillmentOrderItem.create({
        data: {
          id: randomUUID(),
          tenantId: scope.tenantId,
          fulfillmentOrderId: fulfillment.id,
          productId: scope.productId,
          qty: units,
          createdAt: new Date('2026-01-01T00:00:00Z'),
        },
      });
    }

    it('uses only eligible seller sales and cuts off at Vietnam midnight', async () => {
      const own = await seller();
      const foreign = await seller();
      await sale(own, 7, '2026-08-02T17:00:00.000Z');
      await sale(own, 3, '2026-10-31T16:59:59.999Z');
      await sale(own, 13, '2026-10-31T17:00:00.000Z');
      await sale(own, 19, '2026-10-31T16:00:00.000Z', '79');
      await sale(own, 23, '2026-10-31T16:00:00.000Z', '01', 'WITHDRAWAL');
      await sale(foreign, 29, '2026-10-31T16:00:00.000Z');

      const prediction = {
        modelVersion: 'synthetic-model',
        forecast: Array.from({ length: 30 }, (_, index) => ({
          date: `2026-11-${String(index + 1).padStart(2, '0')}`,
          units: 4,
        })),
      };
      const predict = jest.fn(
        async (_input: DemandForecastInput) => prediction,
      );
      const service = new DemandForecastService(
        worker,
        new ConfigService({ DEMAND_FORECAST_ENABLED: true }),
        { predict },
      );
      const input = {
        ...own,
        region: 'NORTH',
        forecastStartDate: '2026-11-01',
      } as const;
      await expect(service.run('forecast-test', input)).resolves.toEqual({
        status: 'PREDICTED',
        ...prediction,
      });
      expect(predict).toHaveBeenCalledTimes(1);
      expect(predict).toHaveBeenCalledWith({
        horizonDays: 30,
        history: [
          { date: '2026-08-03', units: 7 },
          ...Array.from({ length: 88 }, (_, index) => ({
            date: new Date(Date.UTC(2026, 7, 4 + index))
              .toISOString()
              .slice(0, 10),
            units: 0,
          })),
          { date: '2026-10-31', units: 3 },
        ],
      });
      await expect(
        service.run('forecast-other-seller', {
          ...input,
          productId: foreign.productId,
        }),
      ).rejects.toMatchObject({ meta: { code: '42501' } });
      const query = (tx: Prisma.TransactionClient) =>
        tx.$queryRaw(Prisma.sql`
      SELECT * FROM public.orca_demand_forecast_history(
        ${own.tenantId}::uuid, ${own.productId}::uuid, '2026-08-01'::date, '2026-11-01'::date
      )`);
      const scope = { tenantId: own.tenantId, jobId: 'wrong-scope' };
      await expect(
        app.withSystemJobContext(
          'demand_forecast',
          'inventory.read',
          query,
          scope,
        ),
      ).rejects.toMatchObject({ meta: { code: '42501' } });
      await expect(
        worker.withSystemJobContext(
          'replenishment_scan',
          'inventory.read',
          query,
          scope,
        ),
      ).rejects.toMatchObject({ meta: { code: '42501' } });
      expect(predict).toHaveBeenCalledTimes(1);
      expect(
        await owner.forecast.count({ where: { tenantId: own.tenantId } }),
      ).toBe(0);
      await owner.tenant.update({
        where: { id: own.tenantId },
        data: { status: 'SUSPENDED' },
      });
      await expect(
        service.run('forecast-suspended-seller', input),
      ).rejects.toMatchObject({ meta: { code: '42501' } });
      expect(predict).toHaveBeenCalledTimes(1);
    });
  },
);
