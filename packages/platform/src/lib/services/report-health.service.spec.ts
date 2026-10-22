import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { ReportQueryService } from './report-query.service';
import { ReportHealthService } from './report-health.service';
import { ReportClock } from '../domain/report-range';
import type { OrcaDatabaseContext } from '@orca/db';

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
});
