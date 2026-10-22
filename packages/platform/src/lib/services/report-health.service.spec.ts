import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { ReportQueryService } from './report-query.service';
import { ReportHealthService } from './report-health.service';
import { ReportClock } from '../domain/report-range';
import type { OrcaDatabaseContext } from '@orca/db';
import Redis from 'ioredis';

jest.mock('ioredis', () => ({ __esModule: true, default: jest.fn() }));

describe('Unavailable health evidence', () => {
  const context: OrcaDatabaseContext = {
    actorScope: 'PLATFORM',
    platformUserId: '00000000-0000-4000-8000-000000000001',
    action: 'report_health.read',
  };
  it('returns missing queue telemetry as null instead of healthy zero or fabricated uptime SLA', async () => {
    const authorization = {
      authorize: jest.fn().mockResolvedValue(undefined),
      integration: jest.fn().mockResolvedValue([]),
    };
    const module = await Test.createTestingModule({
      providers: [
        ReportHealthService,
        { provide: ReportQueryService, useValue: authorization },
        {
          provide: ConfigService,
          useValue: new ConfigService({ REDIS_URL: '' }),
        },
        {
          provide: ReportClock,
          useValue: { now: () => new Date('2026-10-22T00:00:00Z') },
        },
      ],
    }).compile();
    const result = await module.get(ReportHealthService).read(context);
    expect(
      result.sections.find((row) => row.id === 'queueTelemetry'),
    ).toMatchObject({ status: 'UNAVAILABLE', metrics: [{ value: null }] });
    expect(
      result.sections.find((row) => row.id === 'availability')?.metrics[0]
        ?.value,
    ).toBeNull();
    expect(authorization.authorize).toHaveBeenCalledWith(context);
    await module.close();
  });
  it('denies attempts to reuse a seller report context for system telemetry', async () => {
    const authorization = { authorize: jest.fn() };
    const module = await Test.createTestingModule({
      providers: [
        ReportHealthService,
        { provide: ReportQueryService, useValue: authorization },
        {
          provide: ConfigService,
          useValue: new ConfigService({ REDIS_URL: '' }),
        },
        { provide: ReportClock, useValue: { now: () => new Date() } },
      ],
    }).compile();
    await expect(
      module
        .get(ReportHealthService)
        .read({ ...context, action: 'report_seller.read' }),
    ).rejects.toMatchObject({ category: 'AUTHORIZATION' });
    expect(authorization.authorize).not.toHaveBeenCalled();
    await module.close();
  });
  it('starts every discovered queue probe before a slower first queue finishes and preserves sorted output', async () => {
    let releaseFirst!: (value: number) => void;
    let signalSecond!: () => void;
    const first = new Promise<number>((resolve) => {
      releaseFirst = resolve;
    });
    const second = new Promise<void>((resolve) => {
      signalSecond = resolve;
    });
    const redis = {
      status: 'ready',
      on: jest.fn(),
      ping: jest.fn().mockResolvedValue('PONG'),
      scan: jest.fn(
        async (_cursor: string, _match: string, pattern: string) => [
          '0',
          pattern === 'bull:*:meta'
            ? ['bull:zeta:meta', 'bull:alpha:meta']
            : [],
        ],
      ),
      ttl: jest.fn(),
      llen: jest.fn((key: string) => {
        if (key === 'bull:alpha:wait') return first;
        if (key === 'bull:zeta:wait') signalSecond();
        return Promise.resolve(key.endsWith(':wait') ? 7 : 2);
      }),
      zcard: jest.fn(async (key: string) => (key.endsWith(':failed') ? 4 : 3)),
      disconnect: jest.fn(),
    };
    jest.mocked(Redis).mockImplementation(() => redis as unknown as Redis);
    const module = await Test.createTestingModule({
      providers: [
        ReportHealthService,
        {
          provide: ReportQueryService,
          useValue: {
            authorize: jest.fn().mockResolvedValue(undefined),
            integration: jest.fn().mockResolvedValue([]),
          },
        },
        {
          provide: ConfigService,
          useValue: new ConfigService({
            REDIS_URL: 'redis://synthetic.invalid',
          }),
        },
        {
          provide: ReportClock,
          useValue: { now: () => new Date('2026-10-22T00:00:00Z') },
        },
      ],
    }).compile();
    const pending = module.get(ReportHealthService).read(context);
    try {
      await second;
      expect(redis.llen).toHaveBeenCalledWith('bull:alpha:wait');
      releaseFirst(5);
      const result = await pending;
      const queues = result.sections.filter((row) =>
        row.id.startsWith('queue:'),
      );
      expect(queues.map((row) => row.id)).toEqual([
        'queue:alpha',
        'queue:zeta',
      ]);
      expect(
        queues.map((row) => row.metrics.map((metric) => metric.value)),
      ).toEqual([
        ['5', '2', '3', '4'],
        ['7', '2', '3', '4'],
      ]);
      expect(queues[0]?.metrics.at(-1)?.basis).toBe(
        'retained_failed_jobs_not_claimed_as_dedicated_dlq',
      );
    } finally {
      releaseFirst(5);
      await pending;
      await module.close();
    }
  });
  it('does not publish fabricated or incomplete queue counts when any probe fails', async () => {
    const redis = {
      status: 'ready',
      on: jest.fn(),
      ping: jest.fn().mockResolvedValue('PONG'),
      scan: jest.fn(
        async (_cursor: string, _match: string, pattern: string) => [
          '0',
          pattern === 'bull:*:meta'
            ? ['bull:alpha:meta', 'bull:zeta:meta']
            : [],
        ],
      ),
      ttl: jest.fn(),
      llen: jest.fn().mockResolvedValue(0),
      zcard: jest.fn(async (key: string) => {
        if (key === 'bull:zeta:failed') throw Error('synthetic redis failure');
        return 0;
      }),
      disconnect: jest.fn(),
    };
    jest.mocked(Redis).mockImplementation(() => redis as unknown as Redis);
    const module = await Test.createTestingModule({
      providers: [
        ReportHealthService,
        {
          provide: ReportQueryService,
          useValue: {
            authorize: jest.fn().mockResolvedValue(undefined),
            integration: jest.fn().mockResolvedValue([]),
          },
        },
        {
          provide: ConfigService,
          useValue: new ConfigService({
            REDIS_URL: 'redis://synthetic.invalid',
          }),
        },
        {
          provide: ReportClock,
          useValue: { now: () => new Date('2026-10-22T00:00:00Z') },
        },
      ],
    }).compile();
    try {
      const result = await module.get(ReportHealthService).read(context);
      expect(
        result.sections.filter((row) => row.id.startsWith('queue:')),
      ).toEqual([]);
      expect(
        result.sections.find((row) => row.id === 'queueTelemetry'),
      ).toMatchObject({ status: 'UNAVAILABLE', metrics: [{ value: null }] });
    } finally {
      await module.close();
    }
  });
});
