import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { Prisma, PrismaClient } from '@prisma/client';
import { type PrismaService, type OrcaRlsContext } from '@orca/db';
import type { Queue } from 'bullmq';
import { createInventoryIntegrationPrisma } from '../repositories/integration-prisma.fixture';
import { IntegrationPrincipals } from '../repositories/integration-principals.fixture';
import { DemandForecastRunsService } from './demand-forecast-runs.service';
import type { DemandForecastJobInput } from './demand-forecast.service';
import type { DemandForecastInput } from '@orca/shared';
import { weekdayTrendBaseline } from '../domain/demand-baseline';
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
      app = createInventoryIntegrationPrisma({
        datasources: { db: { url: connection('INVENTORY_TEST_APP_URL') } },
      });
      worker = createInventoryIntegrationPrisma({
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

    it('persists and deduplicates concurrent runs, enforces seller RLS and claims only once', async () => {
      const own = await seller();
      const foreign = await seller();
      const principals = new IntegrationPrincipals(owner);
      const sellerUserId = await principals.sellerUser(
        own.tenantId,
        'SELLER_OWNER',
      );
      const staffId = await principals.sellerUser(own.tenantId, 'SELLER_STAFF');
      const foreignUser = await principals.sellerUser(
        foreign.tenantId,
        'SELLER_OWNER',
      );
      const context: OrcaRlsContext = {
        actorScope: 'TENANT',
        tenantId: own.tenantId,
        sellerUserId,
        action: 'inventory.read',
      };
      const add = jest.fn().mockResolvedValue({});
      const getJob = jest.fn().mockResolvedValue(undefined);
      const queue = { add, getJob } as unknown as Queue<DemandForecastJobInput>;
      const clock = { now: () => new Date('2026-11-01T03:00:00Z') };
      const api = new DemandForecastRunsService(app, queue, clock);
      const processor = new DemandForecastRunsService(worker, queue, clock);
      const request = { ...own, region: 'NORTH' } as const;
      const input = { ...request, forecastStartDate: '2026-11-01' } as const;
      const [first, second] = await Promise.all([
        api.create(context, request),
        api.create(context, request),
      ]);
      expect(first.jobId).toBe(second.jobId);
      expect(first).toMatchObject({
        forecastStartDate: '2026-11-01',
        attempts: 1,
      });
      expect(await api.list(context, own.tenantId)).toHaveLength(1);
      expect(
        await api.list({ ...context, sellerUserId: staffId }, own.tenantId),
      ).toEqual([]);
      await expect(
        api.get(
          { ...context, tenantId: foreign.tenantId, sellerUserId: foreignUser },
          foreign.tenantId,
          first.jobId,
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.FORECAST_NOT_FOUND' });
      await expect(
        processor.claim(first.jobId, { ...input, tenantId: foreign.tenantId }),
      ).resolves.toBe(false);
      await expect(processor.claim(first.jobId, input)).resolves.toBe(true);
      await expect(processor.claim(first.jobId, input)).resolves.toBe(false);
      const result = {
        status: 'INSUFFICIENT_DATA',
        fallback: 'WEEKDAY_TREND_V1',
      } as const;
      await processor.finish(first.jobId, own.tenantId, result);
      add.mockClear();
      expect(await api.get(context, own.tenantId, first.jobId)).toMatchObject({
        status: result.status,
        result,
      });
      expect(await api.create(context, request)).toMatchObject({
        jobId: first.jobId,
        result,
      });
      expect(add).not.toHaveBeenCalled();
      await processor.finish(first.jobId, own.tenantId, null);
      expect(await api.get(context, own.tenantId, first.jobId)).toMatchObject({
        result,
      });
      await expect(
        api.retry(context, own.tenantId, first.jobId),
      ).rejects.toMatchObject({ code: 'INVENTORY.FORECAST_NOT_RETRYABLE' });
      await expect(
        owner.$executeRaw`UPDATE demand_forecast_runs SET status='RUNNING' WHERE id=${first.jobId}::uuid`,
      ).rejects.toThrow();
    });

    it('retries failed or abandoned runs under a new job id up to three attempts', async () => {
      const own = await seller();
      const sellerUserId = await new IntegrationPrincipals(owner).sellerUser(
        own.tenantId,
        'SELLER_OWNER',
      );
      const context: OrcaRlsContext = {
        actorScope: 'TENANT',
        tenantId: own.tenantId,
        sellerUserId,
        action: 'inventory.read',
      };
      const add = jest.fn().mockResolvedValue({});
      const getJob = jest.fn().mockResolvedValue(undefined);
      const queue = { add, getJob } as unknown as Queue<DemandForecastJobInput>;
      const clock = { now: () => new Date('2026-11-01T03:00:00Z') };
      const api = new DemandForecastRunsService(app, queue, clock);
      const processor = new DemandForecastRunsService(worker, queue, clock);
      const input = {
        ...own,
        region: 'SOUTH',
        forecastStartDate: '2026-11-01',
      } as const;
      const created = await api.create(context, { ...own, region: 'SOUTH' });
      await expect(
        api.retry(context, own.tenantId, created.jobId),
      ).rejects.toMatchObject({ code: 'INVENTORY.FORECAST_NOT_RETRYABLE' });
      await expect(processor.claim(created.jobId, input)).resolves.toBe(true);
      await processor.finish(created.jobId, own.tenantId, null);

      const second = await api.retry(context, own.tenantId, created.jobId);
      expect(second).toMatchObject({
        status: 'QUEUED',
        attempts: 2,
        result: null,
      });
      expect(second.jobId).not.toBe(created.jobId);
      await expect(processor.claim(created.jobId, input)).resolves.toBe(false);
      await processor.finish(created.jobId, own.tenantId, {
        status: 'PROVIDER_UNAVAILABLE',
        fallback: 'WEEKDAY_TREND_V1',
      });
      expect(await api.get(context, own.tenantId, second.jobId)).toMatchObject({
        status: 'QUEUED',
      });

      await expect(processor.claim(second.jobId, input)).resolves.toBe(true);
      // An abandoned worker: the read reports FAILED without writing, and retry re-queues it.
      await owner.$executeRaw`ALTER TABLE demand_forecast_runs DISABLE TRIGGER demand_forecast_runs_transition`;
      try {
        await owner.$executeRaw`UPDATE demand_forecast_runs SET updated_at=now()-interval '11 minutes' WHERE id=${second.jobId}::uuid`;
      } finally {
        await owner.$executeRaw`ALTER TABLE demand_forecast_runs ENABLE TRIGGER demand_forecast_runs_transition`;
      }
      expect(await api.get(context, own.tenantId, second.jobId)).toMatchObject({
        status: 'FAILED',
      });
      const third = await api.retry(context, own.tenantId, second.jobId);
      expect(third).toMatchObject({ status: 'QUEUED', attempts: 3 });
      await processor.claim(third.jobId, input);
      await processor.finish(third.jobId, own.tenantId, null);
      await expect(
        api.retry(context, own.tenantId, third.jobId),
      ).rejects.toMatchObject({ code: 'INVENTORY.FORECAST_RETRY_LIMIT' });
    });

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
      const result = await service.run('forecast-test', input);
      expect(result).toMatchObject({
        status: 'PREDICTED',
        ...prediction,
      });
      expect(result.history).toHaveLength(90);
      expect(result.baseline).toEqual(
        weekdayTrendBaseline(result.history ?? [], '2026-11-01', 30),
      );
      expect(result.baseline?.[29]?.date).toBe('2026-11-30');
      expect(predict).toHaveBeenCalledTimes(1);
      expect(predict).toHaveBeenCalledWith({
        horizonDays: 30,
        context: {
          productName: 'Synthetic forecast SKU',
          region: 'NORTH',
          baseline: result.baseline,
        },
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
