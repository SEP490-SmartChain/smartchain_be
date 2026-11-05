import 'reflect-metadata';
import type { Queue } from 'bullmq';
import { PrismaService } from '@orca/db';
import { OperationsWorkerService } from './operations-worker.module';

const id = '00000000-0000-4000-8000-000000000001';
describe('Operations retry relay', () => {
  it('includes the durable event reference required by the normalization worker', async () => {
    const tx = {
      $queryRaw: jest
        .fn()
        .mockResolvedValue([
          { id, job: { kind: 'NORMALIZE', tenantId: id, orderId: id } },
        ]),
      $executeRaw: jest.fn().mockResolvedValue(1),
    };
    const db = {
      withSystemJobContext: jest.fn(async (_job, _action, work) => work(tx)),
    };
    const queue = { add: jest.fn().mockResolvedValue({}) };
    const service = new OperationsWorkerService(
      db as unknown as PrismaService,
      { scan: jest.fn() },
      ...([queue, queue, queue, queue].map(
        (item) => item as unknown as Queue,
      ) as [Queue, Queue, Queue, Queue]),
    );

    await service.relay();

    expect(queue.add).toHaveBeenCalledWith(
      expect.any(String),
      { tenantId: id, orderId: id, eventId: id },
      expect.objectContaining({ jobId: `ops-${id}`, removeOnFail: false }),
    );
  });
});
