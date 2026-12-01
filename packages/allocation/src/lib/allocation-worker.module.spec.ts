import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';
import type { Queue } from 'bullmq';
import type { PrismaService } from '@orca/db';
import type { RealtimeEventBusPort, RealtimeWakeupTopic } from '@orca/shared';

import { AllocationRelay } from './allocation-worker.module';
import type { PickWaveRequestService } from './services/pick-wave-request.service';

describe('AllocationRelay hot/cold wakeup separation', () => {
  it('runs only the matching hot path on pick_wave and allocation_relay wakeups and awaits shutdown', async () => {
    const listeners = new Map<RealtimeWakeupTopic, () => void>();
    const unsubscribeWave = jest.fn();
    const unsubscribeAlloc = jest.fn();
    const realtime = {
      subscribeWakeup: jest.fn((topic: RealtimeWakeupTopic, fn: () => void) => {
        listeners.set(topic, fn);
        return topic === 'pick_wave' ? unsubscribeWave : unsubscribeAlloc;
      }),
    } as unknown as RealtimeEventBusPort;

    const sqlCalls: string[] = [];
    let releaseAlloc!: () => void;
    let blockNextAlloc = false;
    const allocGate = new Promise<void>((resolve) => {
      releaseAlloc = resolve;
    });
    const db = {
      withSystemJobContext: jest.fn(
        async (
          _job: string,
          _action: string,
          run: (tx: {
            $executeRaw: (strings: TemplateStringsArray) => Promise<number>;
            $queryRaw: (strings: TemplateStringsArray) => Promise<unknown[]>;
          }) => Promise<unknown>,
        ) =>
          run({
            $executeRaw: async (strings: TemplateStringsArray) => {
              sqlCalls.push(strings.join(''));
              return 0;
            },
            $queryRaw: async (strings: TemplateStringsArray) => {
              sqlCalls.push(strings.join(''));
              if (blockNextAlloc) {
                blockNextAlloc = false;
                await allocGate;
              }
              return [];
            },
          }),
      ),
    };
    const requests = {
      pending: jest.fn().mockResolvedValue([]),
      fail: jest.fn(),
    };
    const relay = new AllocationRelay(
      db as unknown as PrismaService,
      { add: jest.fn() } as unknown as Queue<{
        tenantId: string;
        orderId: string;
      }>,
      {
        getJob: jest.fn(),
        add: jest.fn(),
      } as unknown as Queue<{ requestId: string }>,
      requests as unknown as PickWaveRequestService,
      new ConfigService({}),
      realtime,
    );

    const prevNodeEnv = process.env['NODE_ENV'];
    const prevJestWorkerId = process.env['JEST_WORKER_ID'];
    try {
      delete process.env['NODE_ENV'];
      delete process.env['JEST_WORKER_ID'];
      relay.onApplicationBootstrap();
      // Let initial maintenance run settle.
      await new Promise((resolve) => setImmediate(resolve));
      sqlCalls.length = 0;
      requests.pending.mockClear();

      // pick_wave wakeup: only scans pending pick waves, never billing/reminders/allocations.
      listeners.get('pick_wave')?.();
      await new Promise((resolve) => setImmediate(resolve));
      expect(requests.pending).toHaveBeenCalledTimes(1);
      expect(sqlCalls).toEqual([]);

      // allocation_relay wakeup: only scans allocation events, never billing/reminders/waves.
      blockNextAlloc = true;
      listeners.get('allocation_relay')?.();
      await new Promise((resolve) => setImmediate(resolve));
      expect(requests.pending).toHaveBeenCalledTimes(1);
      expect(sqlCalls).toEqual([
        'SELECT * FROM public.orca_allocation_events()',
      ]);

      // Graceful shutdown waits for the in-flight allocation scan.
      let shutdownDone = false;
      const shutdownPromise = relay.onApplicationShutdown().then(() => {
        shutdownDone = true;
      });
      await new Promise((resolve) => setImmediate(resolve));
      expect(shutdownDone).toBe(false);
      releaseAlloc();
      await shutdownPromise;
      expect(shutdownDone).toBe(true);
    } finally {
      if (prevNodeEnv !== undefined) process.env['NODE_ENV'] = prevNodeEnv;
      if (prevJestWorkerId !== undefined)
        process.env['JEST_WORKER_ID'] = prevJestWorkerId;
    }
    expect(unsubscribeWave).toHaveBeenCalledTimes(1);
    expect(unsubscribeAlloc).toHaveBeenCalledTimes(1);
  });
});
