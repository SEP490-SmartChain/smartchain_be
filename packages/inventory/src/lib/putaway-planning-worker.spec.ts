import type { Job, Queue } from 'bullmq';
import { UnrecoverableError } from 'bullmq';

import {
  PutawayPlanningProcessor,
  PutawayPlanningSchedule,
} from './putaway-worker.module';
import type { PutawayPlanningService } from './services/putaway-planning.service';

describe('PutawayPlanningProcessor', () => {
  const sweep = jest.fn<ReturnType<PutawayPlanningService['sweep']>, []>();
  const processor = new PutawayPlanningProcessor({
    sweep,
  } as unknown as PutawayPlanningService);
  beforeEach(() => sweep.mockReset());
  it('runs persisted-state recovery discovery and returns actual planning counts', async () => {
    sweep.mockResolvedValue({ planned: 2, capacityRequired: 0 });
    expect(
      await processor.process({ name: 'plan', data: {}, id: 'fixture' } as Job),
    ).toEqual({ planned: 2, capacityRequired: 0 });
  });
  it.each([
    { name: 'confirm', data: {} },
    { name: 'plan', data: { tenantId: 'forged' } },
    { name: 'plan', data: { warehouseId: 'forged' } },
    { name: 'plan', data: [] },
    { name: 'plan', data: null },
  ])(
    'rejects unsupported or client-scoped jobs %j without discovering data',
    async (job) => {
      await expect(processor.process(job as Job)).rejects.toBeInstanceOf(
        UnrecoverableError,
      );
      expect(sweep).not.toHaveBeenCalled();
    },
  );
  it('propagates transient failures so BullMQ retries the same recovery job', async () => {
    const error = new Error('synthetic database unavailable');
    sweep.mockRejectedValue(error);
    await expect(
      processor.process({ name: 'plan', data: {} } as Job),
    ).rejects.toBe(error);
  });
});

describe('PutawayPlanningSchedule', () => {
  it('registers a durable recurring empty-payload job with bounded exponential retries', async () => {
    const upsertJobScheduler = jest.fn().mockResolvedValue(undefined);
    const scheduler = new PutawayPlanningSchedule({
      upsertJobScheduler,
    } as unknown as Queue);
    await scheduler.onModuleInit();
    expect(upsertJobScheduler).toHaveBeenCalledWith(
      'inbound-putaway-minute',
      { every: 15000 },
      {
        name: 'plan',
        data: {},
        opts: {
          attempts: 5,
          backoff: { type: 'exponential', delay: 1000 },
          removeOnComplete: 100,
          removeOnFail: 100,
        },
      },
    );
  });
});
