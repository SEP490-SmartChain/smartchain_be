import 'reflect-metadata';
import type { Queue } from 'bullmq';
import type { PrismaService } from '@orca/db';
import type { NormalizeOrderJob } from '../domain/order-intake.types';
import { OrderOutboxRelayService } from './order-outbox-relay.service';

describe('Order outbox relay durability', () => {
  const event = {
    id: 'event-id',
    tenantId: 'seller-id',
    aggregateId: 'order-id',
  };
  const outboxEvent = { findMany: jest.fn(), updateMany: jest.fn() };
  const $executeRaw = jest.fn().mockResolvedValue(0);
  const db = {
    withSystemJobContext: jest.fn(
      async (
        _job: string,
        _action: string,
        callback: (tx: {
          outboxEvent: typeof outboxEvent;
          $executeRaw: typeof $executeRaw;
        }) => Promise<unknown>,
      ) => callback({ outboxEvent, $executeRaw }),
    ),
  };
  const queue = { add: jest.fn() };
  const relay = new OrderOutboxRelayService(
    db as unknown as PrismaService,
    queue as unknown as Queue<NormalizeOrderJob>,
  );
  beforeEach(() => {
    jest.clearAllMocks();
    outboxEvent.findMany.mockResolvedValue([event]);
    outboxEvent.updateMany.mockResolvedValue({ count: 1 });
    queue.add.mockResolvedValue({});
  });
  it('keeps the database event pending when Redis is unavailable', async () => {
    queue.add.mockRejectedValueOnce(new Error('Redis unavailable'));
    await expect(relay.relay()).rejects.toThrow('Redis unavailable');
    expect(outboxEvent.updateMany).not.toHaveBeenCalled();
  });
  it('uses a stable job ID before publishing; retries after a DB acknowledgement failure safely resend', async () => {
    outboxEvent.updateMany.mockRejectedValueOnce(new Error('DB unavailable'));
    await expect(relay.relay()).rejects.toThrow('DB unavailable');
    await relay.relay();
    expect(queue.add).toHaveBeenCalledTimes(2);
    expect(queue.add).toHaveBeenNthCalledWith(
      1,
      'normalize',
      {
        eventId: event.id,
        tenantId: event.tenantId,
        orderId: event.aggregateId,
      },
      expect.objectContaining({ jobId: event.id, attempts: 5 }),
    );
    expect(queue.add.mock.calls[0]).toEqual(queue.add.mock.calls[1]);
    expect(queue.add.mock.invocationCallOrder[0] ?? Infinity).toBeLessThan(
      outboxEvent.updateMany.mock.invocationCallOrder[0] ?? -Infinity,
    );
  });
});
