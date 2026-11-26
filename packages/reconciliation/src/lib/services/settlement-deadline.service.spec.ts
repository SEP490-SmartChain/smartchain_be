import 'reflect-metadata';
import type { Queue } from 'bullmq';
import type { PrismaService } from '@orca/db';

import {
  SettlementDeadlineProcessor,
  SettlementDeadlineSchedule,
} from './settlement-deadline.service';

describe('SettlementDeadlineSchedule', () => {
  it('schedules the Sunday reminder in Vietnam time with bounded retry', async () => {
    const upsertJobScheduler = jest.fn();
    const schedule = new SettlementDeadlineSchedule({
      upsertJobScheduler,
    } as unknown as Queue);

    await schedule.onModuleInit();

    expect(upsertJobScheduler).toHaveBeenCalledWith(
      'reconciliation-sunday-deadline',
      { pattern: '0 18 * * 0', tz: 'Asia/Ho_Chi_Minh' },
      expect.objectContaining({
        name: 'due',
        opts: expect.objectContaining({ attempts: 5 }),
      }),
    );
  });
});

describe('SettlementDeadlineProcessor', () => {
  it('uses the restricted settlement worker context', async () => {
    const withSystemJobContext = jest.fn().mockResolvedValue([{ notified: 2 }]);
    const worker = new SettlementDeadlineProcessor({
      withSystemJobContext,
    } as unknown as PrismaService);

    await expect(worker.process({ name: 'due' })).resolves.toEqual([
      { notified: 2 },
    ]);

    expect(withSystemJobContext).toHaveBeenCalledWith(
      'reconciliation_ingest',
      'reconciliation.update',
      expect.any(Function),
      { jobId: 'sunday-deadline' },
    );
  });
  it('rejects unknown work before opening a database context', async () => {
    const withSystemJobContext = jest.fn();
    const worker = new SettlementDeadlineProcessor({
      withSystemJobContext,
    } as unknown as PrismaService);

    await expect(worker.process({ name: 'forged' })).rejects.toThrow(
      'RECONCILIATION.INVALID_DEADLINE_JOB',
    );
    expect(withSystemJobContext).not.toHaveBeenCalled();
  });
});
