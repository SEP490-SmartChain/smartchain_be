import type { Job, Queue } from 'bullmq';

import type { OrcaRlsContext, PrismaService } from '@orca/db';

import { InventoryClock } from '../adapters/inventory-clock';
import type { DemandForecastJobInput } from './demand-forecast.service';
import {
  DemandForecastRunsService,
  type ForecastRun,
} from './demand-forecast-runs.service';

const tenantId = '11111111-1111-4111-8111-111111111111';
const productId = '22222222-2222-4222-8222-222222222222';
const jobId = '33333333-3333-4333-8333-333333333333';
const context: OrcaRlsContext = {
  actorScope: 'TENANT',
  tenantId,
  sellerUserId: '44444444-4444-4444-8444-444444444444',
  action: 'inventory.read',
};

function runBuilder(overrides: Partial<ForecastRun> = {}): ForecastRun {
  return {
    jobId,
    productId,
    region: 'NORTH',
    status: 'QUEUED',
    attempts: 1,
    forecastStartDate: '2026-11-01',
    createdAt: new Date('2026-11-01T01:00:00Z'),
    result: null,
    ...overrides,
  };
}

function setup() {
  const queryRaw = jest.fn();
  const findFirst = jest.fn().mockResolvedValue({ id: productId });
  const tx = { $queryRaw: queryRaw, product: { findFirst } };
  const withOrcaContext = jest.fn(
    (_context: OrcaRlsContext, operation: (client: typeof tx) => unknown) =>
      operation(tx),
  );
  const add = jest.fn().mockResolvedValue({});
  const getJob = jest.fn().mockResolvedValue(undefined);
  const queue = { add, getJob } as unknown as Queue<DemandForecastJobInput>;
  const clock = new InventoryClock();
  // 2026-10-31 17:30 UTC is already 2026-11-01 in Vietnam.
  jest.spyOn(clock, 'now').mockReturnValue(new Date('2026-10-31T17:30:00Z'));
  const service = new DemandForecastRunsService(
    { withOrcaContext } as unknown as PrismaService,
    queue,
    clock,
  );
  return { service, queryRaw, findFirst, add, getJob };
}

describe('DemandForecastRunsService', () => {
  afterEach(() => jest.restoreAllMocks());

  describe('create', () => {
    it('inserts a run for the Vietnam business date and enqueues it under the run id', async () => {
      const { service, queryRaw, add } = setup();
      const created = runBuilder();
      queryRaw
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ count: 0 }])
        .mockResolvedValueOnce([created]);

      const run = await service.create(context, {
        tenantId,
        productId,
        region: 'NORTH',
      });

      expect(run).toBe(created);
      expect(add).toHaveBeenCalledWith(
        'predict-demand',
        {
          tenantId,
          productId,
          region: 'NORTH',
          forecastStartDate: '2026-11-01',
          persisted: true,
        },
        expect.objectContaining({ jobId, attempts: 1 }),
      );
      expect(queryRaw.mock.calls[1]?.[0]).toMatchObject({
        values: expect.arrayContaining(['2026-11-01']),
      });
    });

    it('returns an existing finished run without a second insert or enqueue', async () => {
      const { service, queryRaw, add, getJob } = setup();
      const finished = runBuilder({ status: 'PREDICTED' });
      queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([finished]);

      await expect(
        service.create(context, { tenantId, productId, region: 'NORTH' }),
      ).resolves.toBe(finished);

      expect(queryRaw).toHaveBeenCalledTimes(2);
      expect(getJob).not.toHaveBeenCalled();
      expect(add).not.toHaveBeenCalled();
    });

    it('rejects with INVENTORY.FORECAST_DAILY_LIMIT when 20 combinations already exist', async () => {
      const { service, queryRaw, add } = setup();
      queryRaw
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ count: 20 }]);

      await expect(
        service.create(context, { tenantId, productId, region: 'NORTH' }),
      ).rejects.toMatchObject({
        code: 'INVENTORY.FORECAST_DAILY_LIMIT',
        category: 'RATE_LIMIT',
      });

      expect(queryRaw).toHaveBeenCalledTimes(3);
      expect(add).not.toHaveBeenCalled();
    });

    it('rejects with INVENTORY.FORECAST_NOT_FOUND when the SKU is inactive or foreign', async () => {
      const { service, queryRaw, findFirst, add } = setup();
      queryRaw.mockResolvedValueOnce([]);
      findFirst.mockResolvedValue(null);

      await expect(
        service.create(context, { tenantId, productId, region: 'NORTH' }),
      ).rejects.toMatchObject({ code: 'INVENTORY.FORECAST_NOT_FOUND' });

      expect(add).not.toHaveBeenCalled();
    });
  });

  describe('retry', () => {
    it('re-queues a failed run under the new job id', async () => {
      const { service, queryRaw, add } = setup();
      const newJobId = '55555555-5555-4555-8555-555555555555';
      queryRaw
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([runBuilder({ status: 'FAILED' })])
        .mockResolvedValueOnce([runBuilder({ jobId: newJobId, attempts: 2 })]);

      const run = await service.retry(context, tenantId, jobId);

      expect(run).toMatchObject({ jobId: newJobId, attempts: 2 });
      expect(add).toHaveBeenCalledWith(
        'predict-demand',
        expect.objectContaining({ persisted: true }),
        expect.objectContaining({ jobId: newJobId }),
      );
    });

    it('rejects with INVENTORY.FORECAST_RETRY_LIMIT after three attempts', async () => {
      const { service, queryRaw, add } = setup();
      queryRaw
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([runBuilder({ status: 'FAILED', attempts: 3 })]);

      await expect(
        service.retry(context, tenantId, jobId),
      ).rejects.toMatchObject({
        code: 'INVENTORY.FORECAST_RETRY_LIMIT',
        category: 'RATE_LIMIT',
      });

      expect(queryRaw).toHaveBeenCalledTimes(2);
      expect(add).not.toHaveBeenCalled();
    });

    it('rejects with INVENTORY.FORECAST_NOT_RETRYABLE when the run is not failed', async () => {
      const { service, queryRaw, add } = setup();
      queryRaw
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([runBuilder({ status: 'PREDICTED' })])
        .mockResolvedValueOnce([]);

      await expect(
        service.retry(context, tenantId, jobId),
      ).rejects.toMatchObject({
        code: 'INVENTORY.FORECAST_NOT_RETRYABLE',
        category: 'CONFLICT',
        details: { status: 'PREDICTED' },
      });

      expect(add).not.toHaveBeenCalled();
    });

    it('rejects with INVENTORY.FORECAST_NOT_FOUND for an unknown run', async () => {
      const { service, queryRaw } = setup();
      queryRaw.mockResolvedValueOnce([]).mockResolvedValueOnce([]);

      await expect(
        service.retry(context, tenantId, jobId),
      ).rejects.toMatchObject({ code: 'INVENTORY.FORECAST_NOT_FOUND' });
    });
  });

  describe('get', () => {
    it('retries a Redis job that failed before its claim for a QUEUED run', async () => {
      const { service, queryRaw, add, getJob } = setup();
      const retry = jest.fn().mockResolvedValue(undefined);
      const job = {
        isFailed: jest.fn().mockResolvedValue(true),
        retry,
      } as unknown as Job<DemandForecastJobInput>;
      getJob.mockResolvedValue(job);
      queryRaw.mockResolvedValueOnce([runBuilder()]);

      await service.get(context, tenantId, jobId);

      expect(retry).toHaveBeenCalledWith('failed');
      expect(add).not.toHaveBeenCalled();
    });

    it('re-adds a QUEUED run whose Redis job was lost', async () => {
      const { service, queryRaw, add } = setup();
      queryRaw.mockResolvedValueOnce([runBuilder()]);

      await service.get(context, tenantId, jobId);

      expect(add).toHaveBeenCalledWith(
        'predict-demand',
        expect.objectContaining({ forecastStartDate: '2026-11-01' }),
        expect.objectContaining({ jobId }),
      );
    });

    it('does not touch the queue for a finished run', async () => {
      const { service, queryRaw, add, getJob } = setup();
      queryRaw.mockResolvedValueOnce([runBuilder({ status: 'FAILED' })]);

      await expect(
        service.get(context, tenantId, jobId),
      ).resolves.toMatchObject({ status: 'FAILED' });

      expect(getJob).not.toHaveBeenCalled();
      expect(add).not.toHaveBeenCalled();
    });

    it('rejects with INVENTORY.FORECAST_NOT_FOUND for a foreign or missing run', async () => {
      const { service, queryRaw } = setup();
      queryRaw.mockResolvedValueOnce([]);

      await expect(service.get(context, tenantId, jobId)).rejects.toMatchObject(
        { code: 'INVENTORY.FORECAST_NOT_FOUND' },
      );
    });
  });
});
