import {
  Inject,
  Injectable,
  Logger,
  Optional,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';

import { RealtimeEventBusPort } from '@orca/shared';

import {
  COLLECTIONS,
  REALTIME_CLOCK_TOKEN,
  REALTIME_PERSISTENCE_TOKEN,
  newDocumentId,
  sanitizeParamsForRole,
  sanitizeTargetPath,
  toPayloadFromDoc,
  type ContentPersistence,
  type InAppNotificationDoc,
  type OutboxEventDoc,
  type RealtimeClockPort,
  type RealtimeEventMapperPort,
  type RelayCursorDoc,
} from '../shared';
import { CommercialEventMapperService } from '../features/commercial-event-mapper';
import { OpsEventMapperService } from '../features/ops-event-mapper';
import { PrismaRealtimeNotificationPersistence } from './prisma-realtime-notification.persistence';

export const OUTBOX_RELAY_CURSOR_ID = 'outbox_realtime_relay_v1';
export const OUTBOX_RELAY_POLL_INTERVAL_MS_TOKEN = Symbol(
  'OUTBOX_RELAY_POLL_INTERVAL_MS_TOKEN',
);

const DEFAULT_POLL_INTERVAL_MS = 2_000;

function compareOutboxAsc(a: OutboxEventDoc, b: OutboxEventDoc): number {
  const timeA = Date.parse(a.createdAt);
  const timeB = Date.parse(b.createdAt);
  if (Number.isFinite(timeA) && Number.isFinite(timeB) && timeA !== timeB) {
    return timeA - timeB;
  }
  if (a.createdAt !== b.createdAt) {
    return a.createdAt < b.createdAt ? -1 : 1;
  }
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1;
}

function isAfterCursor(
  event: OutboxEventDoc,
  cursor: RelayCursorDoc | null,
): boolean {
  if (!cursor) return true;
  const cursorTime = Date.parse(cursor.lastCreatedAt);
  const eventTime = Date.parse(event.createdAt);
  if (
    Number.isFinite(cursorTime) &&
    Number.isFinite(eventTime) &&
    eventTime !== cursorTime
  ) {
    return eventTime > cursorTime;
  }
  if (event.createdAt !== cursor.lastCreatedAt) {
    return event.createdAt > cursor.lastCreatedAt;
  }
  return event.id > cursor.lastEventId;
}

@Injectable()
export class OutboxRealtimeRelayService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(OutboxRealtimeRelayService.name);
  private readonly pollIntervalMs: number;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private unsubscribeWakeup: (() => void) | null = null;
  private inFlightDrain: Promise<number> | null = null;
  private drainQueued = false;

  constructor(
    @Inject(REALTIME_PERSISTENCE_TOKEN)
    private readonly persistence: ContentPersistence,
    @Inject(RealtimeEventBusPort)
    private readonly bus: RealtimeEventBusPort,
    private readonly opsMapper: OpsEventMapperService,
    private readonly commercialMapper: CommercialEventMapperService,
    @Optional()
    @Inject(REALTIME_CLOCK_TOKEN)
    private readonly clock?: RealtimeClockPort,
    @Optional()
    @Inject(OUTBOX_RELAY_POLL_INTERVAL_MS_TOKEN)
    pollIntervalMs?: number,
  ) {
    this.pollIntervalMs =
      typeof pollIntervalMs === 'number' && Number.isFinite(pollIntervalMs)
        ? pollIntervalMs
        : DEFAULT_POLL_INTERVAL_MS;
  }

  onModuleInit(): void {
    this.unsubscribeWakeup = this.bus.subscribeWakeup('outbox_realtime', () => {
      void this.triggerDrain().catch((error: unknown) => {
        const msg = error instanceof Error ? error.message : String(error);
        this.logger.warn(`Outbox realtime wakeup drain failed: ${msg}`);
      });
    });

    if (this.pollIntervalMs > 0) {
      this.pollTimer = setInterval(() => {
        void this.triggerDrain().catch((error: unknown) => {
          const msg = error instanceof Error ? error.message : String(error);
          this.logger.warn(`Outbox realtime interval drain failed: ${msg}`);
        });
      }, this.pollIntervalMs);
    }
  }

  onModuleDestroy(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.unsubscribeWakeup) {
      this.unsubscribeWakeup();
      this.unsubscribeWakeup = null;
    }
  }

  /**
   * Coalesces concurrent wakeups/polls into serialized sequential drains so
   * cursor progression remains strictly ordered.
   */
  async triggerDrain(): Promise<number> {
    if (this.inFlightDrain) {
      this.drainQueued = true;
      return this.inFlightDrain;
    }

    let totalProcessed = 0;
    const execute = async (): Promise<number> => {
      do {
        this.drainQueued = false;
        totalProcessed += await this.relayOnce();
      } while (this.drainQueued);
      return totalProcessed;
    };

    const promise = execute().finally(() => {
      if (this.inFlightDrain === promise) {
        this.inFlightDrain = null;
      }
    });
    this.inFlightDrain = promise;
    return promise;
  }

  async relayOnce(batchLimit = 100): Promise<number> {
    const cursorCol = this.persistence.collection(COLLECTIONS.RELAY_CURSORS);
    const currentCursor = await cursorCol.findById(OUTBOX_RELAY_CURSOR_ID);
    const events = await this.fetchEventsAfter(currentCursor, batchLimit);
    if (events.length === 0) {
      return 0;
    }

    const mappers: readonly RealtimeEventMapperPort[] = [
      this.opsMapper,
      this.commercialMapper,
    ];
    let latestEvent: OutboxEventDoc | null = null;
    let processedCount = 0;

    for (const event of events) {
      const recipientUserId =
        typeof event.payload['recipientUserId'] === 'string'
          ? event.payload['recipientUserId']
          : null;
      const warehouseFromPayload =
        typeof event.payload['warehouseId'] === 'string'
          ? event.payload['warehouseId']
          : null;

      for (const mapper of mappers) {
        if (!mapper.supports(event.type)) {
          continue;
        }
        const output = mapper.map({
          eventId: event.id,
          topic: event.type,
          tenantId: event.tenantId,
          warehouseId: event.warehouseId ?? warehouseFromPayload,
          recipientUserId,
          payload: event.payload,
          occurredAt: event.createdAt,
        });

        for (const intent of output.notifications) {
          const sanitizedParams = sanitizeParamsForRole(
            intent.params,
            intent.target.targetRole,
          );
          const candidate: InAppNotificationDoc = {
            id: newDocumentId(),
            dedupKey: intent.dedupKey,
            topic: intent.topic,
            category: intent.category,
            severity: intent.severity,
            actorScope: intent.target.actorScope,
            tenantId:
              intent.target.actorScope === 'TENANT'
                ? intent.target.tenantId
                : null,
            warehouseId:
              intent.target.actorScope === 'PLATFORM'
                ? intent.target.warehouseId
                : null,
            targetRole: intent.target.targetRole,
            recipientUserId: intent.target.recipientUserId ?? null,
            titleKey: intent.titleKey,
            bodyKey: intent.bodyKey,
            params: sanitizedParams,
            targetPath: sanitizeTargetPath(intent.targetPath),
            resourceType: intent.resourceType,
            resourceId: intent.resourceId,
            createdAt: event.createdAt,
          };

          const saved = await this.persistNotification(candidate);
          await this.bus.publishMessage({
            kind: 'notification',
            target: intent.target,
            notification: toPayloadFromDoc(saved),
            uiSync: intent.uiSync,
          });
        }

        for (const sync of output.uiSyncs) {
          await this.bus.publishMessage({
            kind: 'ui_sync',
            target: sync.target,
            uiSync: sync.uiSync,
          });
        }
      }

      latestEvent = event;
      processedCount += 1;
    }

    if (latestEvent) {
      const nextCursor: RelayCursorDoc = {
        id: OUTBOX_RELAY_CURSOR_ID,
        lastCreatedAt: latestEvent.createdAt,
        lastEventId: latestEvent.id,
        updatedAt: this.clock?.nowIso() ?? new Date().toISOString(),
      };
      if (currentCursor) {
        await cursorCol.update(OUTBOX_RELAY_CURSOR_ID, () => nextCursor);
      } else {
        await cursorCol.insertIfAbsent(nextCursor);
      }
    }

    return processedCount;
  }

  private async fetchEventsAfter(
    cursor: RelayCursorDoc | null,
    batchLimit: number,
  ): Promise<readonly OutboxEventDoc[]> {
    if (this.persistence instanceof PrismaRealtimeNotificationPersistence) {
      return this.persistence.pollOutboxEventsAfter(
        cursor
          ? {
              lastCreatedAt: cursor.lastCreatedAt,
              lastEventId: cursor.lastEventId,
            }
          : null,
        batchLimit,
      );
    }

    const outboxCol = this.persistence.collection(COLLECTIONS.OUTBOX_EVENTS);
    const matching = await outboxCol.findMany((row) =>
      isAfterCursor(row, cursor),
    );
    return [...matching].sort(compareOutboxAsc).slice(0, batchLimit);
  }

  private async persistNotification(
    doc: InAppNotificationDoc,
  ): Promise<InAppNotificationDoc> {
    if (this.persistence instanceof PrismaRealtimeNotificationPersistence) {
      const saved = await this.persistence.recordNotificationIdempotent(doc);
      return saved.doc;
    }
    return this.persistence
      .collection(COLLECTIONS.IN_APP_NOTIFICATIONS)
      .insertIfAbsent(doc);
  }
}
