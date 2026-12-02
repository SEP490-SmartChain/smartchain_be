import 'reflect-metadata';

import { ConfigService } from '@nestjs/config';

import { PrismaService, type OrcaDatabaseContext } from '@orca/db';

import { SlaMonitorRunner } from '../tracking-worker.module';
import { SlaMonitorService } from './sla-monitor.service';

const context = {
  actorScope: 'PLATFORM',
  platformUserId: '00000000-0000-4000-8000-000000000002',
  action: 'shipment.read',
} as unknown as OrcaDatabaseContext;
const exceptionId = '00000000-0000-4000-8000-000000000100';

function exceptionRow(overrides: Record<string, unknown> = {}) {
  return {
    id: exceptionId,
    reason_code: 'SLA.TRACKING_STALLED',
    status: 'OPEN',
    aggregate_type: 'shipment',
    aggregate_id: '00000000-0000-4000-8000-000000000200',
    warehouse_id: '00000000-0000-4000-8000-000000000300',
    warehouse_code: 'HCM-01',
    tracking_number: 'GHN-1',
    ready_at: null,
    deadline: null,
    last_progress_at: '2026-10-20T08:00:00+07:00',
    stall_hours: 48,
    assigned_to_me: false,
    is_assigned: false,
    resolution_ref: null,
    can_retry_label: false,
    created_at: new Date('2026-10-22T01:00:00.000Z'),
    created_at_iso_us: undefined as string | undefined,
    updated_at: new Date('2026-10-22T01:00:00.000Z'),
    ...overrides,
  };
}

describe('SlaMonitorService', () => {
  const queryRaw = jest.fn();
  const withSystemJobContext = jest.fn();
  let settings: Record<string, string | undefined>;
  let service: SlaMonitorService;

  beforeEach(() => {
    jest.resetAllMocks();
    settings = {};
    const run = async (...args: unknown[]): Promise<unknown> => {
      const work = args.find(
        (
          arg,
        ): arg is (tx: { $queryRaw: typeof queryRaw }) => Promise<unknown> =>
          typeof arg === 'function',
      );
      return work?.({ $queryRaw: queryRaw });
    };
    withSystemJobContext.mockImplementation(run);
    const prisma = {
      withOrcaActor: run,
      withSystemJobContext,
    } as unknown as PrismaService;
    service = new SlaMonitorService(prisma, {
      get: (key: string) => settings[key],
    } as unknown as ConfigService);
  });

  describe('scan', () => {
    it('runs the scan as the sla_monitor job with the configured stall threshold', async () => {
      settings['SLA_TRACKING_STALL_HOURS'] = '72';
      queryRaw.mockResolvedValueOnce([
        {
          result: {
            openedHandoverOverdue: 1,
            openedTrackingStalled: 0,
            resolved: 2,
          },
        },
      ]);
      const now = new Date('2026-10-22T07:00:00.000Z');

      await expect(service.scan(now)).resolves.toEqual({
        openedHandoverOverdue: 1,
        openedTrackingStalled: 0,
        resolved: 2,
      });

      expect(withSystemJobContext.mock.calls[0]?.slice(0, 2)).toEqual([
        'sla_monitor',
        'exception.create',
      ]);
      expect(queryRaw.mock.calls[0]?.slice(1)).toEqual([now, 72]);
    });

    it.each(['0', '721', '1.5', 'abc'])(
      'rejects with SLA.INVALID_STALL_HOURS when the threshold is %s',
      async (value) => {
        settings['SLA_TRACKING_STALL_HOURS'] = value;

        await expect(service.scan(new Date())).rejects.toMatchObject({
          code: 'SLA.INVALID_STALL_HOURS',
        });

        expect(queryRaw).not.toHaveBeenCalled();
      },
    );
  });

  describe('list', () => {
    it('returns UTC evidence clocks and hides manual resolution references', async () => {
      queryRaw.mockResolvedValueOnce([
        exceptionRow(),
        exceptionRow({
          id: '00000000-0000-4000-8000-000000000101',
          status: 'RESOLVED',
          resolution_ref: 'MANUAL:operator-id',
        }),
        exceptionRow({ id: '00000000-0000-4000-8000-000000000102' }),
      ]);

      const page = await service.list(context, false, 2, undefined);

      expect(page.items).toHaveLength(2);
      expect(page.items[0]).toMatchObject({
        lastProgressAt: '2026-10-20T01:00:00.000Z',
        trackingNumber: 'GHN-1',
        isAssignedToMe: false,
      });
      expect(page.items[1]?.resolution).toBeNull();
      expect(page.pagination).toEqual({
        limit: 2,
        hasNext: true,
        nextCursor:
          '2026-10-22T01:00:00.000Z|00000000-0000-4000-8000-000000000101',
      });
      expect(queryRaw.mock.calls[0]?.slice(1)).toEqual([
        false,
        3,
        null,
        null,
        null,
        null,
        null,
      ]);
    });

    it('passes warehouseId, reasonCode, and composite (microsecond-timestamp|uuid) cursor directly to SQL without JS Date truncation (M5 + Medium #4)', async () => {
      const warehouseId = '00000000-0000-4000-8000-000000000300';
      const cursorId = '00000000-0000-4000-8000-000000000199';
      const cursorIsoUs = '2026-10-22T01:00:00.123456Z';
      queryRaw.mockResolvedValueOnce([
        exceptionRow({
          reason_code: 'SLA.HANDOVER_OVERDUE',
          warehouse_id: warehouseId,
          created_at: new Date('2026-10-22T01:00:00.123Z'),
          created_at_iso_us: cursorIsoUs,
        }),
      ]);

      const page = await service.list(
        context,
        true,
        50,
        `${cursorIsoUs}|${cursorId}`,
        warehouseId,
        'SLA.HANDOVER_OVERDUE',
      );

      expect(page.items).toHaveLength(1);
      expect(page.items[0]?.reasonCode).toBe('SLA.HANDOVER_OVERDUE');
      expect(queryRaw.mock.calls[0]?.slice(1)).toEqual([
        true,
        51,
        cursorIsoUs,
        warehouseId,
        'SLA.HANDOVER_OVERDUE',
        cursorId,
        null,
      ]);
    });

    it('paginates >50 rows sharing an identical microsecond timestamp via SQL ISO string without losing rows (Medium #4)', async () => {
      const sharedUs = '2026-11-23T01:00:00.123456Z';
      const all55 = Array.from({ length: 55 }, (_, i) => {
        const suffix = String(55 - i).padStart(12, '0');
        return exceptionRow({
          id: `00006891-0000-4000-8000-${suffix}`,
          reason_code: 'SLA.HANDOVER_OVERDUE',
          created_at: new Date('2026-11-23T01:00:00.123Z'),
          created_at_iso_us: sharedUs,
        });
      });

      // Simulate PostgreSQL composite (created_at, id) < (cursorTsIso::timestamptz, cursorId) with full microsecond precision.
      queryRaw.mockImplementation(async (...args: unknown[]) => {
        const limitPlusOne = Number(args[2]);
        const cursorTsIso = args[3] as string | null;
        const cursorId = args[6] as string | null;
        const filtered = all55.filter((row) => {
          if (!cursorTsIso) return true;
          const rowIso = row.created_at_iso_us ?? row.created_at.toISOString();
          if (rowIso < cursorTsIso) return true;
          if (rowIso === cursorTsIso && cursorId) {
            return row.id < cursorId;
          }
          return false;
        });
        return filtered.slice(0, limitPlusOne);
      });

      const seenIds: string[] = [];
      let cursor: string | undefined;
      for (let pageNo = 0; pageNo < 5; pageNo += 1) {
        const res = await service.list(
          context,
          true,
          50,
          cursor,
          '00000000-0000-4000-8000-000000000300',
          'SLA.HANDOVER_OVERDUE',
        );
        seenIds.push(...res.items.map((item) => item.id));
        if (!res.pagination.hasNext) break;
        expect(res.pagination.nextCursor).toBe(
          `${sharedUs}|00006891-0000-4000-8000-000000000006`,
        );
        cursor = res.pagination.nextCursor ?? undefined;
      }

      expect(seenIds).toHaveLength(55);
      expect(new Set(seenIds).size).toBe(55);
      // Page 2 received the exact 6-digit microsecond timestamp string, never JS Date .123Z!
      expect(queryRaw.mock.calls[1]?.[3]).toBe(sharedUs);
    });

    it('accepts legacy timestamp-only cursor and rejects malformed composite cursors', async () => {
      const cursorIso = '2026-10-22T01:00:00.000Z';
      queryRaw.mockResolvedValueOnce([]);
      await service.list(context, true, 10, cursorIso);
      expect(queryRaw.mock.calls[0]?.slice(1)).toEqual([
        true,
        11,
        cursorIso,
        null,
        null,
        null,
        null,
      ]);

      await expect(
        service.list(context, true, 10, `${cursorIso}|not-a-uuid`),
      ).rejects.toMatchObject({ code: 'SLA.INVALID_CURSOR' });
    });

    it('maps operational parcel identity for handover-overdue exceptions without exposing PII', async () => {
      const foId = '00000000-0000-4000-8000-000000000250';
      queryRaw.mockResolvedValueOnce([
        exceptionRow({
          reason_code: 'SLA.HANDOVER_OVERDUE',
          aggregate_type: 'fulfillment_order',
          aggregate_id: foId,
          tracking_number: null,
          fulfillment_order_id: foId,
          order_code: 'UC166-DEMO-06',
          parcel_no: 1,
          fulfillment_status: 'PACKED',
          deadline: '2026-11-23T21:00:00+07:00',
          last_progress_at: null,
          stall_hours: null,
        }),
      ]);

      const page = await service.list(
        context,
        true,
        20,
        undefined,
        '00000000-0000-4000-8000-000000000300',
        'SLA.HANDOVER_OVERDUE',
      );

      expect(page.items).toHaveLength(1);
      expect(page.items[0]).toMatchObject({
        reasonCode: 'SLA.HANDOVER_OVERDUE',
        aggregateType: 'fulfillment_order',
        aggregateId: foId,
        fulfillmentOrderId: foId,
        orderCode: 'UC166-DEMO-06',
        parcelNo: 1,
        fulfillmentStatus: 'PACKED',
        deadline: '2026-11-23T14:00:00.000Z',
      });
    });

    it('rejects with SLA.INVALID_CURSOR for a malformed cursor', async () => {
      await expect(
        service.list(context, true, 10, 'not-a-date'),
      ).rejects.toMatchObject({ code: 'SLA.INVALID_CURSOR' });

      expect(queryRaw).not.toHaveBeenCalled();
    });

    it('forwards optional sellerId filter as the 7th parameter to orca_sla_exceptions', async () => {
      const warehouseId = '00000000-0000-4000-8000-000000000300';
      const sellerId = '00000000-0000-4000-8000-000000000400';
      queryRaw.mockResolvedValueOnce([]);

      await service.list(
        context,
        true,
        20,
        undefined,
        warehouseId,
        'SLA.HANDOVER_OVERDUE',
        sellerId,
      );

      expect(queryRaw.mock.calls[0]?.slice(1)).toEqual([
        true,
        21,
        null,
        warehouseId,
        'SLA.HANDOVER_OVERDUE',
        null,
        sellerId,
      ]);
    });
  });

  describe('assign', () => {
    it.each([
      ['SLA_EXCEPTION_NOT_FOUND', 'SLA.EXCEPTION_NOT_FOUND'],
      ['SLA_EXCEPTION_RESOLVED', 'SLA.EXCEPTION_RESOLVED'],
      ['SLA_EXCEPTION_ASSIGNED', 'SLA.EXCEPTION_ASSIGNED'],
    ])('maps %s to %s', async (databaseCode, code) => {
      queryRaw.mockRejectedValueOnce(new Error(`ERROR: ${databaseCode}`));

      await expect(service.assign(context, exceptionId)).rejects.toMatchObject({
        code,
      });
    });

    it('returns the assigned breach', async () => {
      queryRaw.mockResolvedValueOnce([
        { result: { id: exceptionId, status: 'ASSIGNED' } },
      ]);

      await expect(service.assign(context, exceptionId)).resolves.toEqual({
        id: exceptionId,
        status: 'ASSIGNED',
      });
    });
  });

  describe('retryLabel', () => {
    it('schedules only an explicitly owned label exception', async () => {
      const updateContext = {
        ...context,
        action: 'shipment.update',
      } as OrcaDatabaseContext;
      queryRaw.mockResolvedValueOnce([
        { result: { id: exceptionId, status: 'ASSIGNED' } },
      ]);
      await expect(
        service.retryLabel(updateContext, exceptionId),
      ).resolves.toEqual({
        id: exceptionId,
        status: 'ASSIGNED',
      });
      expect(queryRaw.mock.calls[0]?.[1]).toBe(exceptionId);
    });

    it.each([
      [
        'DISPATCH_LABEL_EXCEPTION_NOT_OWNED',
        'DISPATCH.LABEL_EXCEPTION_NOT_OWNED',
      ],
      [
        'DISPATCH_LABEL_RETRY_NOT_AVAILABLE',
        'DISPATCH.LABEL_RETRY_NOT_AVAILABLE',
      ],
    ])('maps %s to %s', async (databaseCode, code) => {
      const updateContext = {
        ...context,
        action: 'shipment.update',
      } as OrcaDatabaseContext;
      queryRaw.mockRejectedValueOnce(new Error(`ERROR: ${databaseCode}`));
      await expect(
        service.retryLabel(updateContext, exceptionId),
      ).rejects.toMatchObject({ code });
    });
  });

  describe('SlaMonitorRunner', () => {
    beforeEach(() => {
      jest.useFakeTimers();
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('runs an initial scan on boot and periodic scans when SLA_MONITOR_ENABLED=true', async () => {
      const scan = jest.fn().mockResolvedValue({
        openedHandoverOverdue: 0,
        openedTrackingStalled: 0,
        resolved: 0,
      });
      const monitor = {
        stallHours: jest.fn().mockReturnValue(48),
        scan,
      } as unknown as SlaMonitorService;
      const runner = new SlaMonitorRunner(monitor, {
        get: (key: string) =>
          key === 'SLA_MONITOR_ENABLED'
            ? 'true'
            : key === 'SLA_SCAN_INTERVAL_MS'
              ? '10000'
              : undefined,
      } as unknown as ConfigService);

      runner.onModuleInit();
      expect(scan).not.toHaveBeenCalled();

      await jest.advanceTimersByTimeAsync(0);
      expect(scan).toHaveBeenCalledTimes(1);

      await jest.advanceTimersByTimeAsync(10_000);
      expect(scan).toHaveBeenCalledTimes(2);

      runner.onModuleDestroy();
      await jest.advanceTimersByTimeAsync(20_000);
      expect(scan).toHaveBeenCalledTimes(2);
    });

    it('does nothing when SLA_MONITOR_ENABLED is not true', async () => {
      const scan = jest.fn();
      const monitor = {
        stallHours: jest.fn(),
        scan,
      } as unknown as SlaMonitorService;
      const runner = new SlaMonitorRunner(monitor, {
        get: () => 'false',
      } as unknown as ConfigService);

      runner.onModuleInit();
      await jest.advanceTimersByTimeAsync(60_000);
      expect(scan).not.toHaveBeenCalled();
      runner.onModuleDestroy();
    });
  });
});
