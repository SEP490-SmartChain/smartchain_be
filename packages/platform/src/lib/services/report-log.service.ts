import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createConnection, Schema, Types, type Connection } from 'mongoose';

import type { CursorPaginatedData } from '@orca/shared';
import type { OrcaDatabaseContext } from '@orca/db';
import type { LogQueryDto } from '../dto/report-query.dto';
import { ReportClock, reportError, reportRange } from '../domain/report-range';
import { ReportQueryService } from './report-query.service';

export interface TechnicalRecord {
  actorId: string;
  ownerScope: 'TENANT' | 'PLATFORM';
  tenantId: string | null;
  warehouseId: string | null;
  kind: 'API' | 'SCAN';
  route: string;
  method: string;
  outcome: 'ACCEPTED' | 'REJECTED';
  statusCode: number;
  durationMs: number;
  correlationId: string;
  createdAt: Date;
}
const immutableString = { type: String, immutable: true } as const;
export const TechnicalLogSchema = new Schema(
  {
    actorId: immutableString,
    ownerScope: immutableString,
    tenantId: immutableString,
    warehouseId: immutableString,
    kind: { ...immutableString, enum: ['API', 'SCAN'], required: true },
    route: immutableString,
    method: immutableString,
    outcome: {
      ...immutableString,
      enum: ['ACCEPTED', 'REJECTED'],
      required: true,
    },
    statusCode: { type: Number, immutable: true },
    durationMs: { type: Number, min: 0, immutable: true },
    correlationId: immutableString,
    createdAt: { type: Date, immutable: true, required: true },
  },
  { collection: 'technical_request_logs', strict: 'throw', versionKey: false },
);
TechnicalLogSchema.index({ warehouseId: 1, createdAt: -1 });
TechnicalLogSchema.index({ createdAt: 1 }, { expireAfterSeconds: 90 * 86400 });
export interface AuditRecordView {
  id: string;
  at: string;
  actorId: string | null;
  action: string;
  entityType: string;
  entityId: string;
  changes: { field: string; before: string | null; after: string | null }[];
  correlationId: string | null;
}
const ALLOWED_FIELDS = [
  'status',
  'isActive',
  'version',
  'roleCodes',
  'warehouseIds',
  'reason',
];
/** Fixed fields only. Arbitrary snapshots, URLs, tokens, contact and request payloads never leave Mongo. */
export function auditChanges(
  before: unknown,
  after: unknown,
): AuditRecordView['changes'] {
  const object = (value: unknown): Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  const safe = (value: unknown): string | null => {
    if (value == null) return null;
    if (Array.isArray(value))
      return value.length <= 100 &&
        value.every(
          (x) => typeof x === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(x),
        )
        ? value.join(', ')
        : '[redacted]';
    if (!['string', 'number', 'boolean'].includes(typeof value))
      return '[redacted]';
    return String(value)
      .slice(0, 500)
      .replace(
        /Bearer\s+\S+|eyJ[A-Za-z0-9_.-]+|(?:api[_-]?key|password|secret|token)\s*[:=]\s*\S+/gi,
        '[redacted]',
      )
      .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[redacted]')
      .replace(/\+?\d[\d ()-]{8,}\d/g, '[redacted]');
  };
  const previous = object(before),
    next = object(after);
  return ALLOWED_FIELDS.filter(
    (field) => field in previous || field in next,
  ).map((field) => ({
    field,
    before: safe(previous[field]),
    after: safe(next[field]),
  }));
}

@Injectable()
export class ReportLogService implements OnModuleDestroy {
  private readonly logger = new Logger(ReportLogService.name);
  private connection?: Connection;
  private ready?: Promise<Connection>;
  constructor(
    private readonly config: ConfigService,
    private readonly reports: ReportQueryService,
    private readonly clock: ReportClock,
  ) {}
  private connect(): Promise<Connection> {
    if (!this.ready) {
      const url = this.config.get<string>('MONGO_URL');
      if (!url)
        return Promise.reject(
          reportError(
            'REPORT_LOGS_UNAVAILABLE',
            'Log storage is unavailable.',
            'DEPENDENCY_UNAVAILABLE',
          ),
        );
      const connection = createConnection(url, {
        serverSelectionTimeoutMS: 2000,
        connectTimeoutMS: 2000,
        socketTimeoutMS: 3000,
        waitQueueTimeoutMS: 2000,
        maxPoolSize: 3,
        bufferCommands: false,
      });
      this.connection = connection;
      this.ready = connection
        .asPromise()
        .then(async (connected) => {
          await connected
            .model('TechnicalRequestLog', TechnicalLogSchema)
            .init();
          return connected;
        })
        .catch(async () => {
          await connection.close().catch(() => undefined);
          this.connection = undefined;
          this.ready = undefined;
          throw reportError(
            'REPORT_LOGS_UNAVAILABLE',
            'Log storage is unavailable.',
            'DEPENDENCY_UNAVAILABLE',
          );
        });
    }
    return this.ready;
  }
  /** Best-effort technical telemetry is separate from canonical, durable business audit/outbox. */
  async observe(record: TechnicalRecord): Promise<void> {
    try {
      const connection = await this.connect();
      await connection.model('TechnicalRequestLog').create(record);
    } catch {
      this.logger.warn({ event: 'TECHNICAL_TELEMETRY_GAP', kind: record.kind });
    }
  }
  async audit(
    context: OrcaDatabaseContext,
    query: LogQueryDto,
  ): Promise<CursorPaginatedData<AuditRecordView>> {
    if (context.action !== 'report_audit.read')
      throw reportError(
        'REPORT_SCOPE_DENIED',
        'Admin audit authority required.',
        'AUTHORIZATION',
      );
    await this.reports.authorize(context);
    const range = reportRange(query, this.clock.now());
    if (query.warehouseId || query.kind)
      throw reportError(
        'REPORT_FILTER_INVALID',
        'Warehouse and technical-kind filters do not apply to user audit.',
      );
    try {
      const connection = await this.connect();
      const records = await connection
        .collection('audit_logs')
        .find(
          {
            created_at: { $gte: range.start, $lt: range.end },
            ...(query.cursor
              ? { _id: { $lt: new Types.ObjectId(query.cursor) } }
              : {}),
            ...(query.actorId ? { user_id: query.actorId } : {}),
            ...(query.entityId ? { entity_id: query.entityId } : {}),
            ...(query.action ? { action: query.action } : {}),
          },
          {
            projection: {
              user_id: 1,
              action: 1,
              entity_type: 1,
              entity_id: 1,
              before: 1,
              after: 1,
              outbox_event_id: 1,
              created_at: 1,
            },
            maxTimeMS: 3000,
          },
        )
        .sort({ _id: -1 })
        .limit(query.limit + 1)
        .toArray();
      // A nonempty result proves the source exists. Only empty reads need a
      // metadata probe to distinguish no matches from unprovisioned storage.
      if (
        records.length === 0 &&
        !(await connection.db
          ?.listCollections({ name: 'audit_logs' }, { nameOnly: true })
          .hasNext())
      )
        throw reportError(
          'REPORT_LOGS_UNAVAILABLE',
          'Audit source has not been provisioned.',
          'DEPENDENCY_UNAVAILABLE',
        );
      const items = records.slice(0, query.limit).map((row) => ({
        id: String(row['_id']),
        at: new Date(row['created_at']).toISOString(),
        actorId: typeof row['user_id'] === 'string' ? row['user_id'] : null,
        action: String(row['action']),
        entityType: String(row['entity_type']),
        entityId: String(row['entity_id']),
        changes: auditChanges(row['before'], row['after']),
        correlationId:
          typeof row['outbox_event_id'] === 'string'
            ? row['outbox_event_id']
            : null,
      }));
      return {
        items,
        pagination: {
          limit: query.limit,
          hasNext: records.length > query.limit,
          nextCursor:
            records.length > query.limit ? (items.at(-1)?.id ?? null) : null,
        },
      };
    } catch {
      throw reportError(
        'REPORT_LOGS_UNAVAILABLE',
        'Audit search is unavailable; no empty-success fallback.',
        'DEPENDENCY_UNAVAILABLE',
      );
    }
  }
  async technical(
    context: OrcaDatabaseContext,
    query: LogQueryDto,
  ): Promise<CursorPaginatedData<TechnicalRecord & { id: string }>> {
    if (context.action !== 'report_logs.read')
      throw reportError(
        'REPORT_SCOPE_DENIED',
        'Technical-log authority required.',
        'AUTHORIZATION',
      );
    if (context.warehouseId !== query.warehouseId)
      throw reportError(
        'REPORT_SCOPE_DENIED',
        'Technical log filter must match the authorized warehouse.',
        'AUTHORIZATION',
      );
    await this.reports.authorize(context);
    const range = reportRange(query, this.clock.now());
    if (query.action || query.entityId)
      throw reportError(
        'REPORT_FILTER_INVALID',
        'Use actor, warehouse and kind to filter technical attempts.',
      );
    try {
      const connection = await this.connect();
      const records = await connection
        .model<TechnicalRecord>('TechnicalRequestLog')
        .find({
          createdAt: { $gte: range.start, $lt: range.end },
          ...(query.warehouseId
            ? { warehouseId: query.warehouseId.toLowerCase() }
            : {}),
          ...(query.kind ? { kind: query.kind } : {}),
          ...(query.actorId ? { actorId: query.actorId } : {}),
          ...(query.cursor
            ? { _id: { $lt: new Types.ObjectId(query.cursor) } }
            : {}),
        })
        .select(
          'actorId ownerScope tenantId warehouseId kind route method outcome statusCode durationMs correlationId createdAt',
        )
        .sort({ _id: -1 })
        .limit(query.limit + 1)
        .maxTimeMS(3000)
        .lean()
        .exec();
      const items = records.slice(0, query.limit).map((row) => ({
        id: String(row._id),
        actorId: row.actorId,
        ownerScope: row.ownerScope,
        tenantId: row.tenantId,
        warehouseId: row.warehouseId,
        kind: row.kind,
        route: row.route,
        method: row.method,
        outcome: row.outcome,
        statusCode: row.statusCode,
        durationMs: row.durationMs,
        correlationId: row.correlationId,
        createdAt: row.createdAt,
      }));
      return {
        items,
        pagination: {
          limit: query.limit,
          hasNext: records.length > query.limit,
          nextCursor:
            records.length > query.limit ? (items.at(-1)?.id ?? null) : null,
        },
      };
    } catch {
      throw reportError(
        'REPORT_LOGS_UNAVAILABLE',
        'Technical attempts are unavailable.',
        'DEPENDENCY_UNAVAILABLE',
      );
    }
  }
  async onModuleDestroy(): Promise<void> {
    await this.connection?.close();
  }
}
