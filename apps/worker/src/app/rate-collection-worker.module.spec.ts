import 'reflect-metadata';
import type { Job, Queue } from 'bullmq';

import type { CarrierRateQuoteService } from '@orca/catalog';
import type { PrismaService } from '@orca/db';
import type {
  RateChangeDetectionService,
  RateSamplePlannerService,
} from '@orca/platform';

import { RateCollectionProcessor } from './rate-collection-worker.module';

const collectionJobId = '00000000-0000-4000-8000-000000000101';
const carrierId = '00000000-0000-4000-8000-000000000102';
const carrierAccountId = '00000000-0000-4000-8000-000000000103';

/**
 * Mirrors the database policy: carrier_accounts rows are visible only to `carrier.read`; under
 * `carrier_purchase.read` the account (and therefore any nested account select) is hidden.
 */
function setup(account: Record<string, unknown> | null) {
  const actions: string[] = [];
  const db = {
    withSystemJobContext: jest.fn(
      async (
        _scope: string,
        action: string,
        run: (tx: unknown) => Promise<unknown>,
      ) => {
        actions.push(action);
        return run({
          rateCollectionJob: {
            findFirst: async () => ({
              id: collectionJobId,
              carrierId,
              carrierAccountId,
              carrierAccount: null,
              source: 'SANDBOX_API',
              environment: 'SANDBOX',
              status: 'PENDING',
            }),
            update: async () => undefined,
          },
          carrierAccount: {
            findFirst: async () => (action === 'carrier.read' ? account : null),
          },
        });
      },
    ),
  };
  const planner = {
    ensureGenerated: jest.fn(async () => {
      throw new Error('test-only stop after validation');
    }),
  };
  const processor = new RateCollectionProcessor(
    db as unknown as PrismaService,
    {} as CarrierRateQuoteService,
    planner as unknown as RateSamplePlannerService,
    {} as RateChangeDetectionService,
    {} as Queue,
  );
  const job = {
    name: 'collect',
    data: { collectionJobId },
    opts: { attempts: 3 },
    attemptsMade: 0,
  } as unknown as Job;
  return { processor, job, actions, planner };
}

describe('RateCollectionProcessor.process', () => {
  it('accepts a connected sandbox account read through carrier.read and starts collecting', async () => {
    const { processor, job, actions, planner } = setup({
      warehouseId: '00000000-0000-4000-8000-000000000104',
      environment: 'SANDBOX',
      status: 'CONNECTED',
    });

    await expect(processor.process(job)).rejects.toThrow(
      'test-only stop after validation',
    );

    expect(actions.slice(0, 2)).toEqual([
      'carrier_purchase.read',
      'carrier.read',
    ]);
    expect(planner.ensureGenerated).toHaveBeenCalledTimes(1);
  });

  it('rejects with RATE_COLLECTION.JOB_INVALID when the account is not a connected sandbox account', async () => {
    const { processor, job, planner } = setup({
      warehouseId: '00000000-0000-4000-8000-000000000104',
      environment: 'PRODUCTION',
      status: 'CONNECTED',
    });

    await expect(processor.process(job)).rejects.toThrow(
      'RATE_COLLECTION.JOB_INVALID',
    );

    expect(planner.ensureGenerated).not.toHaveBeenCalled();
  });

  it('rejects with RATE_COLLECTION.JOB_INVALID when the account is missing', async () => {
    const { processor, job } = setup(null);

    await expect(processor.process(job)).rejects.toThrow(
      'RATE_COLLECTION.JOB_INVALID',
    );
  });

  it.each([
    { attemptsMade: 2, expectedCode: 'RATE_COLLECTION.NO_SAMPLE_POINTS' },
    { attemptsMade: 0, expectedCode: undefined },
  ])(
    'records $expectedCode on the job when no scenario exists (attemptsMade=$attemptsMade of 3)',
    async ({ attemptsMade, expectedCode }) => {
      const updateMany = jest.fn().mockResolvedValue({ count: 1 });
      const db = {
        withSystemJobContext: jest.fn(
          async (
            _scope: string,
            action: string,
            run: (tx: unknown) => Promise<unknown>,
          ) =>
            run({
              rateCollectionJob: {
                findFirst: async () => ({
                  id: collectionJobId,
                  carrierId,
                  carrierAccountId,
                  source: 'SANDBOX_API',
                  environment: 'SANDBOX',
                  status: 'PENDING',
                }),
                update: async () => undefined,
                updateMany,
              },
              carrierAccount: {
                findFirst: async () =>
                  action === 'carrier.read'
                    ? {
                        warehouseId: '00000000-0000-4000-8000-000000000104',
                        environment: 'SANDBOX',
                        status: 'CONNECTED',
                      }
                    : null,
              },
              rateCollectionScenario: { findMany: async () => [] },
            }),
        ),
      };
      const processor = new RateCollectionProcessor(
        db as unknown as PrismaService,
        {} as CarrierRateQuoteService,
        {
          ensureGenerated: jest.fn().mockResolvedValue(undefined),
        } as unknown as RateSamplePlannerService,
        {} as RateChangeDetectionService,
        {} as Queue,
      );

      await expect(
        processor.process({
          name: 'collect',
          data: { collectionJobId },
          opts: { attempts: 3 },
          attemptsMade,
        } as unknown as Job),
      ).rejects.toThrow('RATE_COLLECTION.NO_SAMPLE_POINTS');

      if (expectedCode === undefined) {
        expect(updateMany).not.toHaveBeenCalled();
      } else {
        expect(updateMany).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              status: 'FAILED',
              errorCode: expectedCode,
            }),
          }),
        );
      }
    },
  );

  it('quotes scenarios in a sliding concurrency window of 5 without head-of-line blocking', async () => {
    const scenarios = Array.from({ length: 8 }, (_, index) => ({
      id: `00000000-0000-4000-8000-00000000020${index + 1}`,
      serviceId: `svc-${index + 1}`,
      originDivisionCode: '01',
      destinationDivisionCode: `0${index + 2}`,
      weightG: 500,
      lengthCm: 10,
      widthCm: 10,
      heightCm: 10,
      declaredValueVnd: 100000,
      codValueVnd: 0,
      isSample: true,
    }));
    const createMany = jest.fn().mockResolvedValue({ count: scenarios.length });
    const update = jest.fn().mockResolvedValue(undefined);
    let inFlight = 0;
    let maxInFlight = 0;
    let firstCompleted = false;
    let sixthStartedBeforeFirstCompleted = false;
    const quotes = {
      quote: jest.fn(
        async (_ctx: unknown, _acc: string, req: { serviceId: string }) => {
          if (req.serviceId === 'svc-6' && !firstCompleted) {
            sixthStartedBeforeFirstCompleted = true;
          }
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          await new Promise((resolve) =>
            setTimeout(resolve, req.serviceId === 'svc-1' ? 50 : 5),
          );
          if (req.serviceId === 'svc-1') firstCompleted = true;
          inFlight -= 1;
          return {
            quotedPriceVnd: Number(req.serviceId.replace('svc-', '')) * 1000,
            deliveryDays: 2,
            feeBreakdown: {},
            isDeliverable: true,
          };
        },
      ),
    };
    const db = {
      withSystemJobContext: jest.fn(
        async (
          _scope: string,
          action: string,
          run: (tx: unknown) => Promise<unknown>,
        ) =>
          run({
            rateCollectionJob: {
              findFirst: async () => ({
                id: collectionJobId,
                carrierId,
                carrierAccountId,
                source: 'SANDBOX_API',
                environment: 'SANDBOX',
                status: 'PENDING',
              }),
              update,
            },
            carrierAccount: {
              findFirst: async () =>
                action === 'carrier.read'
                  ? {
                      warehouseId: '00000000-0000-4000-8000-000000000104',
                      environment: 'SANDBOX',
                      status: 'CONNECTED',
                    }
                  : null,
            },
            rateCollectionScenario: {
              findMany: async () => scenarios,
            },
            rateQuoteObservation: { createMany },
          }),
      ),
    };
    const detect = jest.fn().mockResolvedValue(undefined);
    const processor = new RateCollectionProcessor(
      db as unknown as PrismaService,
      quotes as unknown as CarrierRateQuoteService,
      {
        ensureGenerated: jest.fn().mockResolvedValue(undefined),
      } as unknown as RateSamplePlannerService,
      { detect } as unknown as RateChangeDetectionService,
      {} as Queue,
    );

    const result = await processor.process({
      name: 'collect',
      data: { collectionJobId },
      opts: { attempts: 3 },
      attemptsMade: 0,
    } as unknown as Job);

    expect(result).toEqual({ status: 'SUCCEEDED', recordCount: 8 });
    expect(maxInFlight).toBe(5);
    expect(sixthStartedBeforeFirstCompleted).toBe(true);
    const stored = createMany.mock.calls[0]?.[0]?.data as {
      scenarioId: string;
      quotedPriceVnd: number | null;
    }[];
    expect(stored.map((row) => row.scenarioId)).toEqual(
      scenarios.map((s) => s.id),
    );
    expect(stored.map((row) => row.quotedPriceVnd)).toEqual([
      1000, 2000, 3000, 4000, 5000, 6000, 7000, 8000,
    ]);
    expect(detect).toHaveBeenCalledWith(collectionJobId);
  });

  it('opens the circuit immediately after 3 consecutive failures without starting remaining scenarios', async () => {
    const scenarios = Array.from({ length: 10 }, (_, index) => ({
      id: `00000000-0000-4000-8000-0000000003${String(index + 1).padStart(2, '0')}`,
      serviceId: `svc-${index + 1}`,
      originDivisionCode: '01',
      destinationDivisionCode: `0${index + 2}`,
      weightG: 500,
      lengthCm: 10,
      widthCm: 10,
      heightCm: 10,
      declaredValueVnd: 100000,
      codValueVnd: 0,
      isSample: true,
    }));
    const createMany = jest.fn().mockResolvedValue({ count: scenarios.length });
    const update = jest.fn().mockResolvedValue(undefined);
    const quotes = {
      quote: jest.fn(
        async (_ctx: unknown, _acc: string, req: { serviceId: string }) => {
          if (req.serviceId === 'svc-1' || req.serviceId === 'svc-2') {
            await new Promise((resolve) => setTimeout(resolve, 25));
            return {
              quotedPriceVnd: 20000,
              deliveryDays: 2,
              feeBreakdown: {},
              isDeliverable: true,
            };
          }
          throw new Error('RATE_QUOTE.TIMEOUT');
        },
      ),
    };
    const db = {
      withSystemJobContext: jest.fn(
        async (
          _scope: string,
          action: string,
          run: (tx: unknown) => Promise<unknown>,
        ) =>
          run({
            rateCollectionJob: {
              findFirst: async () => ({
                id: collectionJobId,
                carrierId,
                carrierAccountId,
                source: 'SANDBOX_API',
                environment: 'SANDBOX',
                status: 'PENDING',
              }),
              update,
            },
            carrierAccount: {
              findFirst: async () =>
                action === 'carrier.read'
                  ? {
                      warehouseId: '00000000-0000-4000-8000-000000000104',
                      environment: 'SANDBOX',
                      status: 'CONNECTED',
                    }
                  : null,
            },
            rateCollectionScenario: {
              findMany: async () => scenarios,
            },
            rateQuoteObservation: { createMany },
          }),
      ),
    };
    const processor = new RateCollectionProcessor(
      db as unknown as PrismaService,
      quotes as unknown as CarrierRateQuoteService,
      {
        ensureGenerated: jest.fn().mockResolvedValue(undefined),
      } as unknown as RateSamplePlannerService,
      {
        detect: jest.fn().mockResolvedValue(undefined),
      } as unknown as RateChangeDetectionService,
      {} as Queue,
    );

    const result = await processor.process({
      name: 'collect',
      data: { collectionJobId },
      opts: { attempts: 3 },
      attemptsMade: 0,
    } as unknown as Job);

    expect(result).toEqual({ status: 'PARTIAL', recordCount: 10 });
    // Concurrency 5 starts svc-1..5; failures #1 and #2 release 2 slots for svc-6..7;
    // failure #3 trips the circuit before svc-8..10 are ever quoted.
    expect(quotes.quote).toHaveBeenCalledTimes(7);
    const stored = createMany.mock.calls[0]?.[0]?.data as {
      errorCode: string | null;
    }[];
    expect(stored.map((row) => row.errorCode)).toEqual([
      null,
      null,
      'RATE_COLLECTION.TIMEOUT',
      'RATE_COLLECTION.TIMEOUT',
      'RATE_COLLECTION.TIMEOUT',
      'RATE_COLLECTION.TIMEOUT',
      'RATE_COLLECTION.TIMEOUT',
      'RATE_COLLECTION.CIRCUIT_OPEN',
      'RATE_COLLECTION.CIRCUIT_OPEN',
      'RATE_COLLECTION.CIRCUIT_OPEN',
    ]);
  });
});

describe('scheduled-sweep', () => {
  function schedule(existing: { id: string; status: string } | null = null) {
    const add = jest.fn();
    const findFirst = jest.fn().mockResolvedValue(existing);
    const createMany = jest.fn().mockResolvedValue({ count: 1 });
    const lock = jest.fn();
    const applyContext = jest.fn();
    const tx = {
      carrierAccount: {
        findMany: jest
          .fn()
          .mockResolvedValue([
            { id: carrierAccountId, carrierId, warehouseId: 'w' },
          ]),
      },
      rateCollectionScenario: {
        findMany: jest.fn().mockResolvedValue([{ id: 's' }]),
      },
      rateCollectionJob: { findFirst, createMany },
      $executeRaw: lock,
      $queryRaw: applyContext,
    };
    const withSystemJobContext = jest.fn(
      async (
        _job: string,
        _action: string,
        run: (transaction: typeof tx) => Promise<unknown>,
      ) => run(tx),
    );
    const processor = new RateCollectionProcessor(
      { withSystemJobContext } as unknown as PrismaService,
      {} as CarrierRateQuoteService,
      { ensureGenerated: jest.fn() } as unknown as RateSamplePlannerService,
      {} as RateChangeDetectionService,
      { add } as unknown as Queue,
    );
    const run = () =>
      processor.process({
        name: 'scheduled-sweep',
        data: {},
        opts: {},
        attemptsMade: 0,
      } as Job);
    return {
      run,
      add,
      lock,
      findFirst,
      createMany,
      applyContext,
      withSystemJobContext,
    };
  }

  it('reserves the daily ID under separate read and create actions before enqueueing', async () => {
    const s = schedule();
    await expect(s.run()).resolves.toEqual({ queued: 1 });
    expect(s.withSystemJobContext.mock.calls.map((call) => call[1])).toEqual([
      'carrier.read',
      'carrier_purchase.read',
      'carrier_purchase.read',
    ]);
    const key = s.findFirst.mock.calls[0]?.[0]?.where.idempotencyKey;
    expect(key).toEqual(expect.stringMatching(/^schedule:/));
    expect(s.lock).toHaveBeenCalledWith(expect.any(Array), key);
    expect(s.applyContext.mock.calls[0]).toContain('carrier_purchase.create');
    const order = [
      s.lock,
      s.findFirst,
      s.applyContext,
      s.createMany,
      s.add,
    ].map((mock) => {
      const [position] = mock.mock.invocationCallOrder;
      if (position === undefined) throw new Error('Expected scheduler call');
      return position;
    });
    expect(order).toEqual([...order].sort((a, b) => a - b));
    const data = s.createMany.mock.calls[0]?.[0]?.data;
    expect(data).toMatchObject({
      id: expect.any(String),
      carrierAccountId,
      idempotencyKey: key,
      triggeredBy: 'SCHEDULE',
      status: 'PENDING',
    });
    expect(s.add).toHaveBeenCalledWith(
      'collect',
      { collectionJobId: data.id },
      expect.objectContaining({ jobId: 'rate-' + data.id }),
    );
  });

  it.each(['PENDING', 'RUNNING', 'SUCCEEDED', 'PARTIAL', 'FAILED'])(
    'reuses a %s reservation',
    async (status) => {
      const s = schedule({ id: collectionJobId, status });
      const queued = ['PENDING', 'RUNNING'].includes(status) ? 1 : 0;
      await expect(s.run()).resolves.toEqual({ queued });
      expect(s.createMany).not.toHaveBeenCalled();
      expect(s.add).toHaveBeenCalledTimes(queued);
      if (queued)
        expect(s.add).toHaveBeenCalledWith(
          'collect',
          { collectionJobId },
          expect.objectContaining({ jobId: 'rate-' + collectionJobId }),
        );
    },
  );

  it('rejects an empty insert and propagates a database failure without enqueueing', async () => {
    const s = schedule();
    s.createMany
      .mockResolvedValueOnce({ count: 0 })
      .mockRejectedValueOnce(new Error('write failed'));
    await expect(s.run()).rejects.toThrow(
      'RATE_COLLECTION.SCHEDULE_INSERT_FAILED',
    );
    await expect(s.run()).rejects.toThrow('write failed');
    expect(s.add).not.toHaveBeenCalled();
  });
});
