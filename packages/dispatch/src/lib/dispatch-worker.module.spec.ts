import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Queue } from 'bullmq';
import type { RealtimeEventBusPort, RealtimeWakeupTopic } from '@orca/shared';

import { dispatchFailure, dispatchQueueJobId } from './domain/dispatch-state';
import { DispatchRelay } from './dispatch-worker.module';
import type {
  DispatchJobData,
  DispatchRepository,
} from './repositories/dispatch.repository';
import type { DispatchService } from './services/dispatch.service';
import type { OrderCancellationService } from './services/order-cancellation.service';

const tenantId = '00000000-0000-4000-8000-000000000001';
const createdAt = new Date('2026-01-01T00:00:00Z');

function packedEvent(sequence: number) {
  const id = `00000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`;
  return {
    id,
    tenantId,
    aggregateId: id,
    type: 'package.packed',
    attempts: 0,
    createdAt,
    payload: { version: 1, packageId: id },
  };
}

function harness() {
  const repository = {
    pendingEvents: jest.fn().mockResolvedValue([]),
    deferEvent: jest.fn().mockResolvedValue(undefined),
    due: jest.fn().mockResolvedValue([]),
    preparationFailed: jest.fn().mockResolvedValue(undefined),
    markEnqueued: jest.fn().mockResolvedValue({ count: 1 }),
  };
  const service = { prepare: jest.fn().mockResolvedValue({ version: 1 }) };
  const queue = { add: jest.fn().mockResolvedValue({}) };
  const cancellations = { sweep: jest.fn().mockResolvedValue(undefined) };
  const relay = new DispatchRelay(
    repository as unknown as DispatchRepository,
    service as unknown as DispatchService,
    new ConfigService({ DISPATCH_ENABLED: 'true' }),
    queue as unknown as Queue<DispatchJobData>,
    cancellations as unknown as OrderCancellationService,
  );
  return { relay, repository, service, queue, cancellations };
}

describe('DispatchRelay', () => {
  afterEach(() => jest.restoreAllMocks());

  it('stops retrying an AUTO parcel without a stable quote after the configured attempts', async () => {
    const { relay, repository, service, queue } = harness();
    const event = { ...packedEvent(2), attempts: 3 };
    repository.pendingEvents.mockResolvedValue([event]);
    service.prepare.mockRejectedValue(
      dispatchFailure('AUTO_COD_QUOTE_UNSTABLE'),
    );

    await relay.tick();

    expect(repository.preparationFailed).toHaveBeenCalledWith(
      { tenantId, packageId: event.aggregateId, eventId: event.id },
      'DISPATCH.AUTO_COD_QUOTE_UNSTABLE',
      event.id,
    );
    expect(repository.deferEvent).not.toHaveBeenCalled();
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('enqueues the next parcel when it cannot persist the preceding event backoff', async () => {
    const { relay, repository, service, queue } = harness();
    const blocked = packedEvent(2);
    const ready = packedEvent(3);
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    repository.pendingEvents.mockResolvedValue([blocked, ready]);
    service.prepare.mockRejectedValueOnce(dispatchFailure('NO_API_QUOTE'));
    repository.deferEvent.mockRejectedValueOnce(new Error('private DB detail'));

    await relay.tick();

    expect(repository.deferEvent).toHaveBeenCalledWith(
      blocked.id,
      'DISPATCH.NO_API_QUOTE',
    );
    expect(repository.markEnqueued.mock.calls.map(([, id]) => id)).toEqual([
      ready.id,
    ]);
    expect(queue.add).toHaveBeenCalledTimes(1);
    expect(queue.add).toHaveBeenCalledWith(
      'label',
      { tenantId, packageId: ready.aggregateId, eventId: ready.id },
      expect.objectContaining({
        jobId: dispatchQueueJobId(tenantId, ready.aggregateId, 1),
      }),
    );
    expect(warn).toHaveBeenCalledWith({
      event: 'dispatch_event_defer_failed',
      eventId: blocked.id,
      code: 'DISPATCH.RELAY_UNAVAILABLE',
    });
    expect(JSON.stringify(warn.mock.calls)).not.toContain('private DB detail');
  });

  it('reaches the next page when the first 25 events remain eligible and rechecks the first page', async () => {
    const { relay, repository, service, queue } = harness();
    const stuck = Array.from({ length: 25 }, (_, index) =>
      packedEvent(index + 2),
    );
    const ready = packedEvent(27);
    const last = stuck.at(-1);
    if (!last) throw new Error('Expected a full page');
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    repository.pendingEvents.mockImplementation(
      async (_limit: number, scan?: { afterId?: string }) =>
        scan?.afterId === last.id ? [ready] : stuck,
    );
    service.prepare.mockImplementation(async (job: DispatchJobData) => {
      if (job.packageId !== ready.aggregateId)
        throw dispatchFailure('NO_API_QUOTE');
      return { version: 1 };
    });
    repository.deferEvent.mockRejectedValue(new Error('cannot defer'));

    await relay.tick();
    expect(repository.deferEvent).toHaveBeenCalledTimes(25);
    expect(queue.add).not.toHaveBeenCalled();
    await relay.tick();

    expect(repository.pendingEvents).toHaveBeenCalledTimes(2);
    expect(repository.pendingEvents).toHaveBeenNthCalledWith(
      2,
      25,
      expect.objectContaining({
        afterId: last.id,
        createdThrough: expect.any(Date),
      }),
    );
    expect(repository.markEnqueued.mock.calls.map(([, id]) => id)).toEqual([
      ready.id,
    ]);
    expect(queue.add).toHaveBeenCalledTimes(1);

    await relay.tick();
    expect(repository.deferEvent).toHaveBeenCalledTimes(50);
  });

  it('processes pack events and due shipments when the cancellation sweep rejects', async () => {
    const { relay, repository, queue, cancellations } = harness();
    const event = packedEvent(2);
    const retry = packedEvent(3);
    repository.pendingEvents.mockResolvedValue([event]);
    repository.due.mockResolvedValue([
      { tenantId, packingRecordId: retry.aggregateId, version: 2 },
    ]);
    cancellations.sweep.mockRejectedValueOnce(
      new Error('cancellation sweep unavailable'),
    );

    await relay.tick();

    expect(queue.add.mock.calls.map(([, job]) => job.packageId)).toEqual([
      event.aggregateId,
      retry.aggregateId,
    ]);
  });

  it('retries the outbox scan after a database error and still scans due shipments', async () => {
    const { relay, repository, queue } = harness();
    const event = packedEvent(2);
    const retry = packedEvent(3);
    repository.pendingEvents
      .mockRejectedValueOnce(new Error('PostgreSQL unavailable'))
      .mockResolvedValue([event]);
    repository.due.mockResolvedValueOnce([
      { tenantId, packingRecordId: retry.aggregateId, version: 2 },
    ]);

    await relay.tick();
    expect(repository.markEnqueued).not.toHaveBeenCalled();
    expect(queue.add.mock.calls.map(([, job]) => job.packageId)).toEqual([
      retry.aggregateId,
    ]);
    await relay.tick();

    expect(repository.markEnqueued).toHaveBeenCalledTimes(1);
    expect(queue.add.mock.calls.map(([, job]) => job.packageId)).toEqual([
      retry.aggregateId,
      event.aggregateId,
    ]);
  });

  it('keeps the event pending on a Redis error and uses the same job ID after reconnecting', async () => {
    const { relay, repository, queue } = harness();
    const event = packedEvent(2);
    repository.pendingEvents.mockResolvedValue([event]);
    queue.add.mockRejectedValueOnce(new Error('Redis unavailable'));

    await relay.tick();
    expect(repository.markEnqueued).not.toHaveBeenCalled();
    expect(repository.deferEvent).toHaveBeenCalledWith(
      event.id,
      'DISPATCH.RELAY_FAILURE',
    );
    await relay.tick();

    expect(queue.add.mock.calls.map(([, , options]) => options.jobId)).toEqual([
      dispatchQueueJobId(tenantId, event.aggregateId, 1),
      dispatchQueueJobId(tenantId, event.aggregateId, 1),
    ]);
    expect(repository.markEnqueued).toHaveBeenCalledTimes(1);
  });

  it('continues with the next due shipment when an earlier enqueue fails', async () => {
    const { relay, repository, queue } = harness();
    const blocked = packedEvent(2);
    const ready = packedEvent(3);
    repository.due.mockResolvedValue([
      {
        id: blocked.id,
        tenantId,
        packingRecordId: blocked.aggregateId,
        version: 2,
      },
      {
        id: ready.id,
        tenantId,
        packingRecordId: ready.aggregateId,
        version: 1,
      },
    ]);
    queue.add.mockRejectedValueOnce(new Error('first enqueue failed'));

    await relay.tick();

    expect(queue.add.mock.calls.map(([, job]) => job.packageId)).toEqual([
      blocked.aggregateId,
      ready.aggregateId,
    ]);
  });

  it('runs only the hot outbox scan on dispatch_relay wakeup and awaits in-flight ticks on shutdown', async () => {
    let listener: (() => void) | undefined;
    const unsubscribe = jest.fn();
    let releasePending!: () => void;
    const pendingGate = new Promise<void>((resolve) => {
      releasePending = resolve;
    });
    const repository = {
      pendingEvents: jest.fn(async () => {
        await pendingGate;
        return [];
      }),
      deferEvent: jest.fn().mockResolvedValue(undefined),
      due: jest.fn().mockResolvedValue([]),
      preparationFailed: jest.fn().mockResolvedValue(undefined),
      markEnqueued: jest.fn().mockResolvedValue({ count: 1 }),
    };
    const cancellations = { sweep: jest.fn().mockResolvedValue(undefined) };
    const realtime = {
      subscribeWakeup: jest.fn((topic: RealtimeWakeupTopic, fn: () => void) => {
        if (topic === 'dispatch_relay') listener = fn;
        return unsubscribe;
      }),
    } as unknown as RealtimeEventBusPort;
    const relay = new DispatchRelay(
      repository as unknown as DispatchRepository,
      { prepare: jest.fn() } as unknown as DispatchService,
      new ConfigService({ DISPATCH_ENABLED: 'true' }),
      { add: jest.fn() } as unknown as Queue<DispatchJobData>,
      cancellations as unknown as OrderCancellationService,
      realtime,
    );

    relay.onModuleInit();
    listener?.();
    await new Promise((resolve) => setImmediate(resolve));
    expect(repository.pendingEvents).toHaveBeenCalledTimes(1);
    expect(cancellations.sweep).not.toHaveBeenCalled();
    expect(repository.due).not.toHaveBeenCalled();

    let shutdownDone = false;
    const shutdownPromise = relay.onModuleDestroy().then(() => {
      shutdownDone = true;
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(shutdownDone).toBe(false);
    releasePending();
    await shutdownPromise;
    expect(shutdownDone).toBe(true);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });
});
