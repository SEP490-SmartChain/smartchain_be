import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { PrismaService, type OrcaDatabaseContext } from '@orca/db';
import { ApplicationError, RealtimeEventBusPort } from '@orca/shared';

export const SLA_SYSTEM_JOB = 'sla_monitor';
const DEFAULT_STALL_HOURS = 48;
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_CURSOR_TS_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

/**
 * Medium #4 (2026-11-23 review): Preserve full PostgreSQL TIMESTAMPTZ(6) microsecond precision
 * end-to-end by validating and forwarding the raw ISO-8601 string directly to SQL without
 * truncating through JavaScript Date (which only stores milliseconds).
 */
function parseExceptionCursor(before: string | undefined): {
  readonly cursorTsIso: string | null;
  readonly cursorId: string | null;
} {
  if (!before) return { cursorTsIso: null, cursorId: null };
  const parts = before.split('|');
  if (parts.length > 2) {
    throw new ApplicationError({
      category: 'VALIDATION',
      code: 'SLA.INVALID_CURSOR',
      message: 'The page cursor is invalid.',
    });
  }
  const [tsRaw, idRaw] = parts;
  if (
    !tsRaw ||
    !ISO_CURSOR_TS_PATTERN.test(tsRaw) ||
    !Number.isFinite(Date.parse(tsRaw))
  ) {
    throw new ApplicationError({
      category: 'VALIDATION',
      code: 'SLA.INVALID_CURSOR',
      message: 'The page cursor is invalid.',
    });
  }
  if (idRaw !== undefined) {
    if (!UUID_PATTERN.test(idRaw)) {
      throw new ApplicationError({
        category: 'VALIDATION',
        code: 'SLA.INVALID_CURSOR',
        message: 'The page cursor is invalid.',
      });
    }
    return { cursorTsIso: tsRaw, cursorId: idRaw };
  }
  return { cursorTsIso: tsRaw, cursorId: null };
}

export interface SlaScanResult {
  readonly openedHandoverOverdue: number;
  readonly openedTrackingStalled: number;
  readonly resolved: number;
}

export type SlaReason =
  | 'SLA.HANDOVER_OVERDUE'
  | 'SLA.TRACKING_STALLED'
  | 'DISPATCH.LABEL_RETRIES_EXHAUSTED';

export interface SlaExceptionView {
  readonly id: string;
  readonly reasonCode: SlaReason;
  readonly status: 'OPEN' | 'ASSIGNED' | 'RESOLVED';
  readonly aggregateType: 'fulfillment_order' | 'shipment';
  readonly aggregateId: string;
  readonly warehouseId: string;
  readonly warehouseCode: string;
  readonly trackingNumber: string | null;
  readonly fulfillmentOrderId: string | null;
  readonly orderCode: string | null;
  readonly parcelNo: number | null;
  readonly fulfillmentStatus: string | null;
  readonly readyAt: string | null;
  readonly deadline: string | null;
  readonly lastProgressAt: string | null;
  readonly stallHours: number | null;
  readonly isAssigned: boolean;
  readonly isAssignedToMe: boolean;
  readonly resolution: string | null;
  readonly canRetryLabel: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

interface ExceptionRow {
  readonly id: string;
  readonly reason_code: SlaReason;
  readonly status: SlaExceptionView['status'];
  readonly aggregate_type: SlaExceptionView['aggregateType'];
  readonly aggregate_id: string;
  readonly warehouse_id: string;
  readonly warehouse_code: string;
  readonly tracking_number: string | null;
  readonly fulfillment_order_id?: string | null;
  readonly order_code?: string | null;
  readonly parcel_no?: number | null;
  readonly fulfillment_status?: string | null;
  readonly ready_at: string | null;
  readonly deadline: string | null;
  readonly last_progress_at: string | null;
  readonly stall_hours: number | null;
  readonly assigned_to_me: boolean;
  readonly is_assigned: boolean;
  readonly resolution_ref: string | null;
  readonly can_retry_label: boolean;
  readonly created_at: Date;
  readonly created_at_iso_us?: string;
  readonly updated_at: Date;
}

/** Evidence timestamps are stored by PostgreSQL with an offset; the API contract is ISO 8601 UTC. */
function utc(value: string | null): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

function resolution(ref: string | null): string | null {
  // Only the automatic outcome is public; manual references could carry operator identifiers.
  return ref === 'AUTO:HANDED_OVER' || ref === 'AUTO:CARRIER_PROGRESS'
    ? ref
    : null;
}

/**
 * SS-1319 / UC-104 (BR-21): handover deadlines come from the warehouse calendar in PostgreSQL; this
 * service runs the scan as the scoped worker job and serves the Ops queue to platform operators.
 */
@Injectable()
export class SlaMonitorService {
  private readonly logger = new Logger(SlaMonitorService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    @Optional()
    @Inject(RealtimeEventBusPort)
    private readonly realtime?: RealtimeEventBusPort,
  ) {}

  stallHours(): number {
    const raw = this.config.get<string>('SLA_TRACKING_STALL_HOURS');
    if (raw === undefined || raw === '') return DEFAULT_STALL_HOURS;
    const value = Number(raw);
    if (!Number.isSafeInteger(value) || value < 1 || value > 720)
      throw new ApplicationError({
        category: 'VALIDATION',
        code: 'SLA.INVALID_STALL_HOURS',
        message: 'SLA_TRACKING_STALL_HOURS must be an integer from 1 to 720.',
      });
    return value;
  }

  async scan(now: Date): Promise<SlaScanResult> {
    const stallHours = this.stallHours();
    const result = await this.prisma.withSystemJobContext(
      SLA_SYSTEM_JOB,
      'exception.create',
      (tx) =>
        tx.$queryRaw<
          { result: SlaScanResult }[]
        >`SELECT orca_sla_scan(${now}::timestamptz, ${stallHours}::integer) AS result`,
      { jobId: 'sla-scan' },
    );
    const outcome = result[0]?.result ?? {
      openedHandoverOverdue: 0,
      openedTrackingStalled: 0,
      resolved: 0,
    };
    this.logger.log({ event: 'sla_scan_completed', ...outcome });
    const stamp = now.toISOString();
    if (outcome.openedHandoverOverdue > 0) {
      void this.realtime
        ?.emitDomainSignal({
          dedupKey: `sla-handover-overdue:${stamp}`,
          topic: 'sla.handover_overdue',
          payload: { count: outcome.openedHandoverOverdue, scannedAt: stamp },
        })
        .catch(() => undefined);
    }
    if (outcome.openedTrackingStalled > 0) {
      void this.realtime
        ?.emitDomainSignal({
          dedupKey: `sla-tracking-stalled:${stamp}`,
          topic: 'sla.tracking_stalled',
          payload: { count: outcome.openedTrackingStalled, scannedAt: stamp },
        })
        .catch(() => undefined);
    }
    return outcome;
  }

  async list(
    context: OrcaDatabaseContext,
    isOpenOnly: boolean,
    limit: number,
    before: string | undefined,
    warehouseId?: string,
    reasonCode?: SlaReason,
    sellerId?: string,
  ): Promise<{
    items: SlaExceptionView[];
    pagination: { limit: number; hasNext: boolean; nextCursor: string | null };
  }> {
    const { cursorTsIso, cursorId } = parseExceptionCursor(before);
    const rows = await this.prisma.withOrcaActor(
      { ...context, action: 'shipment.read' },
      (tx) =>
        tx.$queryRaw<
          ExceptionRow[]
        >`SELECT e.*, to_char(e.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at_iso_us FROM orca_sla_exceptions(${isOpenOnly}, ${limit + 1}::integer, ${cursorTsIso}::timestamptz, ${warehouseId ?? null}::uuid, ${reasonCode ?? null}::text, ${cursorId}::uuid, ${sellerId ?? null}::uuid) AS e`,
    );
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    return {
      items: page.map((row) => ({
        id: row.id,
        reasonCode: row.reason_code,
        status: row.status,
        aggregateType: row.aggregate_type,
        aggregateId: row.aggregate_id,
        warehouseId: row.warehouse_id,
        warehouseCode: row.warehouse_code,
        trackingNumber: row.tracking_number,
        fulfillmentOrderId: row.fulfillment_order_id ?? null,
        orderCode: row.order_code ?? null,
        parcelNo: row.parcel_no ?? null,
        fulfillmentStatus: row.fulfillment_status ?? null,
        readyAt: utc(row.ready_at),
        deadline: utc(row.deadline),
        lastProgressAt: utc(row.last_progress_at),
        stallHours: row.stall_hours,
        isAssigned: row.is_assigned,
        isAssignedToMe: row.assigned_to_me,
        resolution: resolution(row.resolution_ref),
        canRetryLabel: row.can_retry_label,
        createdAt: row.created_at.toISOString(),
        updatedAt: row.updated_at.toISOString(),
      })),
      pagination: {
        limit,
        hasNext: rows.length > limit,
        nextCursor:
          rows.length > limit && last
            ? `${last.created_at_iso_us ?? last.created_at.toISOString()}|${last.id}`
            : null,
      },
    };
  }

  async assign(
    context: OrcaDatabaseContext,
    exceptionId: string,
  ): Promise<{ id: string; status: 'ASSIGNED' }> {
    try {
      const rows = await this.prisma.withOrcaActor(
        { ...context, action: 'shipment.update' },
        (tx) =>
          tx.$queryRaw<
            { result: { id: string; status: 'ASSIGNED' } }[]
          >`SELECT orca_sla_assign_exception(${exceptionId}::uuid) AS result`,
      );
      const result = rows[0]?.result;
      if (!result)
        throw new ApplicationError({
          category: 'DEPENDENCY_UNAVAILABLE',
          code: 'SLA.ASSIGN_FAILED',
          message: 'The breach could not be assigned. Retry.',
        });
      return result;
    } catch (error) {
      if (error instanceof ApplicationError) throw error;
      const message = error instanceof Error ? error.message : '';
      if (message.includes('SLA_EXCEPTION_NOT_FOUND'))
        throw new ApplicationError({
          category: 'NOT_FOUND',
          code: 'SLA.EXCEPTION_NOT_FOUND',
          message: 'The SLA breach is unavailable.',
          cause: error,
        });
      if (message.includes('SLA_EXCEPTION_RESOLVED'))
        throw new ApplicationError({
          category: 'BUSINESS_RULE',
          code: 'SLA.EXCEPTION_RESOLVED',
          message: 'The breach has already been resolved.',
          cause: error,
        });
      if (message.includes('SLA_EXCEPTION_ASSIGNED'))
        throw new ApplicationError({
          category: 'CONFLICT',
          code: 'SLA.EXCEPTION_ASSIGNED',
          message: 'Another operator already owns this breach.',
          cause: error,
        });
      throw error;
    }
  }

  async retryLabel(
    context: OrcaDatabaseContext,
    exceptionId: string,
  ): Promise<{ id: string; status: 'ASSIGNED' }> {
    try {
      const rows = await this.prisma.withOrcaActor(
        { ...context, action: 'shipment.update' },
        (tx) => tx.$queryRaw<{ result: { id: string; status: 'ASSIGNED' } }[]>`
          SELECT orca_dispatch_retry_label(${exceptionId}::uuid) AS result`,
      );
      const result = rows[0]?.result;
      if (!result)
        throw new ApplicationError({
          category: 'DEPENDENCY_UNAVAILABLE',
          code: 'DISPATCH.LABEL_RETRY_FAILED',
          message: 'The label retry could not be scheduled.',
        });
      return result;
    } catch (error) {
      if (error instanceof ApplicationError) throw error;
      const message = error instanceof Error ? error.message : '';
      if (message.includes('DISPATCH_LABEL_EXCEPTION_NOT_OWNED'))
        throw new ApplicationError({
          category: 'AUTHORIZATION',
          code: 'DISPATCH.LABEL_EXCEPTION_NOT_OWNED',
          message: 'Assign this label exception to yourself before retrying.',
          cause: error,
        });
      if (message.includes('DISPATCH_LABEL_RETRY_NOT_AVAILABLE'))
        throw new ApplicationError({
          category: 'CONFLICT',
          code: 'DISPATCH.LABEL_RETRY_NOT_AVAILABLE',
          message: 'The shipment is no longer eligible for a label retry.',
          cause: error,
        });
      throw error;
    }
  }
}
