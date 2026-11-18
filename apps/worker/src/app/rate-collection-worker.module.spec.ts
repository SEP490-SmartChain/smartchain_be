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
});
