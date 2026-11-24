import { AsyncLocalStorage } from 'node:async_hooks';
import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

import {
  PrismaService,
  type OrcaRlsAction,
  type OrcaRlsContext,
} from '@orca/db';
import type { AuthPrincipal } from '@orca/iam';
import type {
  RealtimeActorScope,
  RealtimeCategory,
  RealtimeParams,
  RealtimePrimitive,
  RealtimeRoleCode,
  RealtimeSeverity,
} from '@orca/shared';

import {
  ALL_ORCA_ROLES,
  COLLECTIONS,
  RealtimeDomainError,
  sanitizeTargetPath,
  type CollectionMap,
  type CollectionPort,
  type ContentPersistence,
  type InAppNotificationDoc,
  type InAppNotificationReadDoc,
  type OutboxEventDoc,
  type RelayCursorDoc,
} from '../shared';

export interface RealtimeDbScope {
  readonly actorScope: 'TENANT' | 'PLATFORM' | 'SYSTEM';
  readonly sellerUserId?: string;
  readonly platformUserId?: string;
  readonly tenantId?: string;
  readonly warehouseId?: string;
  readonly systemJob?: string;
  readonly jobId?: string;
  readonly action: OrcaRlsAction;
}

const REALTIME_DB_SCOPE_STORAGE = new AsyncLocalStorage<RealtimeDbScope>();

interface ActiveTransactionContext {
  readonly tx: Prisma.TransactionClient;
  readonly scope: RealtimeDbScope;
}

const ACTIVE_TX_STORAGE = new AsyncLocalStorage<ActiveTransactionContext>();

const ALLOWED_ROLE_SET: ReadonlySet<string> = new Set<string>(ALL_ORCA_ROLES);

export function runWithRealtimeDbScope<T>(
  scope: RealtimeDbScope,
  fn: () => T,
): T {
  return REALTIME_DB_SCOPE_STORAGE.run(scope, fn);
}

export function getActiveRealtimeDbScope(): RealtimeDbScope | undefined {
  return REALTIME_DB_SCOPE_STORAGE.getStore();
}

export function realtimeDbScopeFromPrincipal(
  actor: AuthPrincipal,
  action: OrcaRlsAction = 'in_app_notification.read',
): RealtimeDbScope | null {
  if (!actor || !actor.userId || !Array.isArray(actor.roles)) {
    return null;
  }
  const hasValidRole = actor.roles.some((role) => ALLOWED_ROLE_SET.has(role));
  if (!hasValidRole) {
    return null;
  }
  if (actor.actorScope === 'TENANT') {
    if (!actor.tenantId) {
      return null;
    }
    return {
      actorScope: 'TENANT',
      sellerUserId: actor.userId,
      tenantId: actor.tenantId,
      action,
    };
  }
  if (actor.actorScope === 'PLATFORM') {
    return {
      actorScope: 'PLATFORM',
      platformUserId: actor.userId,
      action,
    };
  }
  return null;
}

export interface SepayPostedContextRow {
  readonly tenantId: string;
  readonly invoiceId: string | null;
  readonly receiptId: string;
}

const CATEGORY_SET: ReadonlySet<string> = new Set<RealtimeCategory>([
  'INBOUND',
  'OUTBOUND',
  'SHIPMENT',
  'INVENTORY',
  'ORDER',
  'COMMERCIAL',
  'FINANCE',
  'CLAIM',
  'SYSTEM',
]);

const SEVERITY_SET: ReadonlySet<string> = new Set<RealtimeSeverity>([
  'INFO',
  'SUCCESS',
  'WARNING',
  'CRITICAL',
]);

function normalizeCategory(raw: string): RealtimeCategory {
  return CATEGORY_SET.has(raw) ? (raw as RealtimeCategory) : 'SYSTEM';
}

function normalizeSeverity(raw: string): RealtimeSeverity {
  return SEVERITY_SET.has(raw) ? (raw as RealtimeSeverity) : 'INFO';
}

function normalizeRole(raw: string | null): RealtimeRoleCode | null {
  if (!raw || !ALLOWED_ROLE_SET.has(raw)) {
    return null;
  }
  return raw as RealtimeRoleCode;
}

function normalizeParams(raw: unknown): RealtimeParams {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const out: Record<string, RealtimePrimitive> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean' ||
      value === null
    ) {
      out[key] = value;
    }
  }
  return out;
}

function toNotificationDoc(row: {
  readonly id: string;
  readonly dedupKey: string;
  readonly topic: string;
  readonly category: string;
  readonly severity: string;
  readonly actorScope: string;
  readonly tenantId: string | null;
  readonly warehouseId: string | null;
  readonly targetRole: string | null;
  readonly recipientUserId: string | null;
  readonly titleKey: string;
  readonly bodyKey: string;
  readonly params: unknown;
  readonly targetPath: string;
  readonly resourceType: string;
  readonly resourceId: string | null;
  readonly createdAt: Date;
}): InAppNotificationDoc {
  const scope: RealtimeActorScope =
    row.actorScope === 'TENANT' ? 'TENANT' : 'PLATFORM';
  return {
    id: row.id,
    dedupKey: row.dedupKey,
    topic: row.topic,
    category: normalizeCategory(row.category),
    severity: normalizeSeverity(row.severity),
    actorScope: scope,
    tenantId: row.tenantId,
    warehouseId: row.warehouseId,
    targetRole: normalizeRole(row.targetRole),
    recipientUserId: row.recipientUserId,
    titleKey: row.titleKey,
    bodyKey: row.bodyKey,
    params: normalizeParams(row.params),
    targetPath: sanitizeTargetPath(row.targetPath),
    resourceType: row.resourceType,
    resourceId: row.resourceId,
    createdAt: row.createdAt.toISOString(),
  };
}

function toReadDoc(row: {
  readonly notificationId: string;
  readonly userId: string;
  readonly readAt: Date;
}): InAppNotificationReadDoc {
  return {
    id: `${row.notificationId}:${row.userId}`,
    notificationId: row.notificationId,
    userId: row.userId,
    readAt: row.readAt.toISOString(),
  };
}

function toOutboxDoc(row: {
  readonly id: string;
  readonly tenantId: string | null;
  readonly warehouseId: string | null;
  readonly ownerScope: string;
  readonly aggregateType: string;
  readonly aggregateId: string;
  readonly type: string;
  readonly payload: unknown;
  readonly createdAt: Date;
}): OutboxEventDoc {
  const payloadObj =
    row.payload &&
    typeof row.payload === 'object' &&
    !Array.isArray(row.payload)
      ? (row.payload as Readonly<Record<string, unknown>>)
      : {};
  return {
    id: row.id,
    tenantId: row.tenantId,
    warehouseId: row.warehouseId,
    ownerScope: row.ownerScope === 'PLATFORM' ? 'PLATFORM' : 'TENANT',
    aggregateType: row.aggregateType,
    aggregateId: row.aggregateId,
    type: row.type,
    payload: payloadObj,
    createdAt: row.createdAt.toISOString(),
  };
}

function toOrcaRlsContext(
  scope: RealtimeDbScope,
  actionOverride?: OrcaRlsAction,
): OrcaRlsContext {
  const action = actionOverride ?? scope.action;
  if (scope.actorScope === 'TENANT') {
    if (!scope.sellerUserId || !scope.tenantId) {
      throw new RealtimeDomainError(
        401,
        'REALTIME.UNAUTHENTICATED',
        'Tenant database scope requires sellerUserId and tenantId.',
      );
    }
    return {
      actorScope: 'TENANT',
      sellerUserId: scope.sellerUserId,
      tenantId: scope.tenantId,
      ...(scope.warehouseId ? { warehouseId: scope.warehouseId } : {}),
      action,
    };
  }
  if (scope.actorScope === 'PLATFORM') {
    if (!scope.platformUserId) {
      throw new RealtimeDomainError(
        401,
        'REALTIME.UNAUTHENTICATED',
        'Platform database scope requires platformUserId.',
      );
    }
    return {
      actorScope: 'PLATFORM',
      platformUserId: scope.platformUserId,
      ...(scope.warehouseId ? { warehouseId: scope.warehouseId } : {}),
      ...(scope.tenantId ? { tenantId: scope.tenantId } : {}),
      action,
    };
  }
  return {
    actorScope: 'SYSTEM',
    systemJob: scope.systemJob ?? 'outbox_realtime_relay',
    ...(scope.jobId ? { jobId: scope.jobId } : {}),
    ...(scope.tenantId ? { tenantId: scope.tenantId } : {}),
    action,
  };
}

const MAX_READ_FETCH_LIMIT = 500;

@Injectable()
export class PrismaRealtimeNotificationPersistence
  implements ContentPersistence
{
  private readonly relayCursors = new Map<string, RelayCursorDoc>();

  constructor(private readonly prisma: PrismaService) {}

  collection<K extends keyof CollectionMap>(
    name: K,
  ): CollectionPort<CollectionMap[K]> {
    switch (name) {
      case COLLECTIONS.IN_APP_NOTIFICATIONS:
        return this.createNotificationCollection() as unknown as CollectionPort<
          CollectionMap[K]
        >;
      case COLLECTIONS.IN_APP_NOTIFICATION_READS:
        return this.createReadCollection() as unknown as CollectionPort<
          CollectionMap[K]
        >;
      case COLLECTIONS.OUTBOX_EVENTS:
        return this.createOutboxCollection() as unknown as CollectionPort<
          CollectionMap[K]
        >;
      case COLLECTIONS.RELAY_CURSORS:
        return this.createRelayCursorCollection() as unknown as CollectionPort<
          CollectionMap[K]
        >;
      default:
        throw new Error(`Unsupported realtime collection: ${String(name)}`);
    }
  }

  async runInTransaction<R>(
    _lockKey: string,
    fn: (tx: ContentPersistence) => Promise<R>,
  ): Promise<R> {
    const existing = ACTIVE_TX_STORAGE.getStore();
    if (existing) {
      return fn(this);
    }
    const scope = this.resolveScope('in_app_notification.update');
    return this.prisma.withOrcaContext(toOrcaRlsContext(scope), async (tx) => {
      return ACTIVE_TX_STORAGE.run({ tx, scope }, () => fn(this));
    });
  }

  /**
   * Inserts a persistent notification idempotently using the `SECURITY DEFINER`
   * SQL helper so both `orca_app` (API/webhooks) and `orca_worker_app` can write.
   * Returns both the stored document and whether this call inserted a new row.
   */
  async recordNotificationIdempotent(doc: InAppNotificationDoc): Promise<{
    readonly doc: InAppNotificationDoc;
    readonly inserted: boolean;
  }> {
    const paramsJson = JSON.stringify(doc.params ?? {});
    const createdAtDate = new Date(doc.createdAt);
    const createdAtParam = Number.isNaN(createdAtDate.getTime())
      ? new Date()
      : createdAtDate;

    const rows = await this.prisma.$queryRaw<Array<{ readonly id: string }>>`
      SELECT public.orca_record_in_app_notification(
        ${doc.id}::uuid,
        ${doc.dedupKey}::text,
        ${doc.topic}::text,
        ${doc.category}::text,
        ${doc.severity}::text,
        ${doc.actorScope}::text,
        ${doc.tenantId}::uuid,
        ${doc.warehouseId}::uuid,
        ${doc.targetRole}::text,
        ${doc.recipientUserId}::uuid,
        ${doc.titleKey}::text,
        ${doc.bodyKey}::text,
        ${paramsJson}::jsonb,
        ${sanitizeTargetPath(doc.targetPath)}::text,
        ${doc.resourceType}::text,
        ${doc.resourceId}::text,
        ${createdAtParam}::timestamptz
      ) AS id
    `;

    const savedId = rows[0]?.id ?? doc.id;
    return {
      doc: {
        ...doc,
        id: savedId,
      },
      inserted: savedId === doc.id,
    };
  }

  /**
   * Queries newly added outbox events strictly after `(createdAt, id)` under
   * `SYSTEM` `outbox_realtime_relay` scope for incremental worker fanout.
   */
  async pollOutboxEventsAfter(
    cursor: {
      readonly lastCreatedAt: string;
      readonly lastEventId: string;
    } | null,
    limit = 100,
  ): Promise<readonly OutboxEventDoc[]> {
    const take = Math.max(1, Math.min(limit, 500));
    return this.runScopedTx(
      'outbox.read',
      async (tx) => {
        const rows = await tx.outboxEvent.findMany({
          where: cursor
            ? {
                OR: [
                  { createdAt: { gt: new Date(cursor.lastCreatedAt) } },
                  {
                    createdAt: new Date(cursor.lastCreatedAt),
                    id: { gt: cursor.lastEventId },
                  },
                ],
              }
            : undefined,
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          take,
          select: {
            id: true,
            tenantId: true,
            warehouseId: true,
            ownerScope: true,
            aggregateType: true,
            aggregateId: true,
            type: true,
            payload: true,
            createdAt: true,
          },
        });
        return rows.map(toOutboxDoc);
      },
      {
        actorScope: 'SYSTEM',
        systemJob: 'outbox_realtime_relay',
        action: 'outbox.read',
      },
    );
  }

  /**
   * Resolves `{ tenantId, invoiceId, receiptId }` after SePay POSTED using the
   * narrow `SECURITY DEFINER` SQL function under `SEPAY_WEBHOOK` scope.
   */
  async querySepayPostedContext(
    notificationId: string,
    tx?: Prisma.TransactionClient,
  ): Promise<SepayPostedContextRow | null> {
    if (tx) {
      const rows = await tx.$queryRaw<SepayPostedContextRow[]>`
        SELECT "tenantId", "invoiceId", "receiptId"
        FROM public.orca_sepay_posted_context(${notificationId}::uuid)
      `;
      return rows[0] ?? null;
    }

    return this.prisma.$transaction(async (localTx) => {
      await localTx.$queryRaw`SELECT
        set_config('app.actor_scope', 'SEPAY_WEBHOOK', true),
        set_config('app.orca_action', 'sepay_webhook.create', true)
      `;
      const rows = await localTx.$queryRaw<SepayPostedContextRow[]>`
        SELECT "tenantId", "invoiceId", "receiptId"
        FROM public.orca_sepay_posted_context(${notificationId}::uuid)
      `;
      return rows[0] ?? null;
    });
  }

  private resolveScope(defaultAction: OrcaRlsAction): RealtimeDbScope {
    const bound = REALTIME_DB_SCOPE_STORAGE.getStore();
    if (bound) {
      return bound;
    }
    if (process.env['ORCA_PROCESS_TYPE'] === 'worker') {
      return {
        actorScope: 'SYSTEM',
        systemJob: 'outbox_realtime_relay',
        action: defaultAction,
      };
    }
    throw new RealtimeDomainError(
      401,
      'REALTIME.UNAUTHENTICATED',
      'Realtime database scope is missing.',
    );
  }

  private async runScopedTx<R>(
    action: OrcaRlsAction,
    fn: (tx: Prisma.TransactionClient) => Promise<R>,
    explicitScope?: RealtimeDbScope,
  ): Promise<R> {
    const active = ACTIVE_TX_STORAGE.getStore();
    if (active && !explicitScope) {
      return fn(active.tx);
    }
    const scope = explicitScope ?? this.resolveScope(action);
    return this.prisma.withOrcaContext(toOrcaRlsContext(scope, action), (tx) =>
      fn(tx),
    );
  }

  private createNotificationCollection(): CollectionPort<InAppNotificationDoc> {
    return {
      findById: async (id) => {
        return this.runScopedTx('in_app_notification.read', async (tx) => {
          const row = await tx.inAppNotification.findFirst({
            where: { id },
          });
          return row ? toNotificationDoc(row) : null;
        });
      },
      findOne: async (predicate) => {
        const docs = await this.findAllVisibleNotifications();
        return docs.find(predicate) ?? null;
      },
      findMany: async (predicate) => {
        const docs = await this.findAllVisibleNotifications();
        return docs.filter(predicate);
      },
      insert: async (doc) => {
        const { doc: saved, inserted } =
          await this.recordNotificationIdempotent(doc);
        if (!inserted) {
          throw new RealtimeDomainError(
            409,
            'REALTIME.DUPLICATE_KEY',
            `Notification dedupKey ${doc.dedupKey} already exists.`,
          );
        }
        return saved;
      },
      insertIfAbsent: async (doc) => {
        const { doc: saved } = await this.recordNotificationIdempotent(doc);
        return saved;
      },
      update: async () => {
        throw new RealtimeDomainError(
          403,
          'REALTIME.FORBIDDEN',
          'Notifications are immutable.',
        );
      },
      updateMany: async () => 0,
    };
  }

  private async findAllVisibleNotifications(): Promise<
    readonly InAppNotificationDoc[]
  > {
    return this.runScopedTx('in_app_notification.read', async (tx) => {
      const rows = await tx.inAppNotification.findMany({
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: MAX_READ_FETCH_LIMIT,
      });
      return rows.map(toNotificationDoc);
    });
  }

  private createReadCollection(): CollectionPort<InAppNotificationReadDoc> {
    const fetchReads = async (
      tx: Prisma.TransactionClient,
      userIdFilter?: string,
    ): Promise<readonly InAppNotificationReadDoc[]> => {
      const rows = await tx.inAppNotificationRead.findMany({
        where: userIdFilter ? { userId: userIdFilter } : undefined,
        orderBy: { readAt: 'desc' },
        take: MAX_READ_FETCH_LIMIT * 2,
      });
      return rows.map(toReadDoc);
    };

    const insertReadIfAbsent = async (
      tx: Prisma.TransactionClient,
      doc: InAppNotificationReadDoc,
    ): Promise<InAppNotificationReadDoc> => {
      const readAtDate = new Date(doc.readAt);
      const safeDate = Number.isNaN(readAtDate.getTime())
        ? new Date()
        : readAtDate;
      await tx.$executeRaw`
        INSERT INTO public.in_app_notification_reads (notification_id, user_id, read_at)
        VALUES (${doc.notificationId}::uuid, ${doc.userId}::uuid, ${safeDate}::timestamptz)
        ON CONFLICT (notification_id, user_id) DO NOTHING
      `;
      const existing = await tx.inAppNotificationRead.findUnique({
        where: {
          notificationId_userId: {
            notificationId: doc.notificationId,
            userId: doc.userId,
          },
        },
      });
      return existing ? toReadDoc(existing) : doc;
    };

    return {
      findById: async (compositeId) => {
        const [notificationId, userId] = compositeId.split(':');
        if (!notificationId || !userId) return null;
        return this.runScopedTx('in_app_notification.read', async (tx) => {
          const row = await tx.inAppNotificationRead.findUnique({
            where: {
              notificationId_userId: { notificationId, userId },
            },
          });
          return row ? toReadDoc(row) : null;
        });
      },
      findOne: async (predicate) => {
        const docs = await this.runScopedTx(
          'in_app_notification.read',
          async (tx) => {
            const scope = REALTIME_DB_SCOPE_STORAGE.getStore();
            const uid = scope?.sellerUserId ?? scope?.platformUserId;
            return fetchReads(tx, uid);
          },
        );
        return docs.find(predicate) ?? null;
      },
      findMany: async (predicate) => {
        const docs = await this.runScopedTx(
          'in_app_notification.read',
          async (tx) => {
            const scope = REALTIME_DB_SCOPE_STORAGE.getStore();
            const uid = scope?.sellerUserId ?? scope?.platformUserId;
            return fetchReads(tx, uid);
          },
        );
        return docs.filter(predicate);
      },
      insert: async (doc) => {
        return this.runScopedTx('in_app_notification.update', async (tx) => {
          return insertReadIfAbsent(tx, doc);
        });
      },
      insertIfAbsent: async (doc) => {
        return this.runScopedTx('in_app_notification.update', async (tx) => {
          return insertReadIfAbsent(tx, doc);
        });
      },
      update: async (compositeId, updater) => {
        const [notificationId, userId] = compositeId.split(':');
        if (!notificationId || !userId) {
          throw new RealtimeDomainError(
            404,
            'REALTIME.NOTIFICATION_NOT_FOUND',
            'Notification read record not found.',
          );
        }
        return this.runScopedTx('in_app_notification.update', async (tx) => {
          const row = await tx.inAppNotificationRead.findUnique({
            where: { notificationId_userId: { notificationId, userId } },
          });
          if (!row) {
            throw new RealtimeDomainError(
              404,
              'REALTIME.NOTIFICATION_NOT_FOUND',
              'Notification read record not found.',
            );
          }
          const next = updater(toReadDoc(row));
          const updated = await tx.inAppNotificationRead.update({
            where: { notificationId_userId: { notificationId, userId } },
            data: { readAt: new Date(next.readAt) },
          });
          return toReadDoc(updated);
        });
      },
      updateMany: async () => 0,
    };
  }

  private createOutboxCollection(): CollectionPort<OutboxEventDoc> {
    return {
      findById: async (id) => {
        return this.runScopedTx(
          'outbox.read',
          async (tx) => {
            const row = await tx.outboxEvent.findFirst({
              where: { id },
              select: {
                id: true,
                tenantId: true,
                warehouseId: true,
                ownerScope: true,
                aggregateType: true,
                aggregateId: true,
                type: true,
                payload: true,
                createdAt: true,
              },
            });
            return row ? toOutboxDoc(row) : null;
          },
          {
            actorScope: 'SYSTEM',
            systemJob: 'outbox_realtime_relay',
            action: 'outbox.read',
          },
        );
      },
      findOne: async (predicate) => {
        const items = await this.pollOutboxEventsAfter(null, 200);
        return items.find(predicate) ?? null;
      },
      findMany: async (predicate) => {
        const items = await this.pollOutboxEventsAfter(null, 200);
        return items.filter(predicate);
      },
      insert: async () => {
        throw new RealtimeDomainError(
          403,
          'REALTIME.FORBIDDEN',
          'Outbox writes belong to domain transactions.',
        );
      },
      insertIfAbsent: async (doc) => doc,
      update: async (docId) => {
        throw new RealtimeDomainError(
          403,
          'REALTIME.FORBIDDEN',
          `Outbox row ${docId} is immutable in realtime relay.`,
        );
      },
      updateMany: async () => 0,
    };
  }

  private createRelayCursorCollection(): CollectionPort<RelayCursorDoc> {
    return {
      findById: async (id) => this.relayCursors.get(id) ?? null,
      findOne: async (predicate) => {
        for (const doc of this.relayCursors.values()) {
          if (predicate(doc)) return doc;
        }
        return null;
      },
      findMany: async (predicate) => {
        const out: RelayCursorDoc[] = [];
        for (const doc of this.relayCursors.values()) {
          if (predicate(doc)) out.push(doc);
        }
        return out;
      },
      insert: async (doc) => {
        this.relayCursors.set(doc.id, doc);
        return doc;
      },
      insertIfAbsent: async (doc) => {
        const existing = this.relayCursors.get(doc.id);
        if (existing) return existing;
        this.relayCursors.set(doc.id, doc);
        return doc;
      },
      update: async (id, updater) => {
        const current = this.relayCursors.get(id);
        if (!current) {
          throw new RealtimeDomainError(
            404,
            'REALTIME.DOCUMENT_NOT_FOUND',
            `Cursor ${id} not found.`,
          );
        }
        const next = updater(current);
        this.relayCursors.set(id, next);
        return next;
      },
      updateMany: async () => 0,
    };
  }
}
