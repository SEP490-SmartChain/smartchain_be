import {
  Inject,
  Injectable,
  Logger,
  Optional,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

import {
  RealtimeEventBusPort,
  type RealtimeBusMessage,
  type RealtimeDomainSignal,
  type RealtimeWakeupTopic,
} from '@orca/shared';

import {
  COLLECTIONS,
  REALTIME_CLOCK_TOKEN,
  REALTIME_PERSISTENCE_TOKEN,
  canonicalChannelKeys,
  newDocumentId,
  sanitizeParamsForRole,
  sanitizeTargetPath,
  toPayloadFromDoc,
  type ContentPersistence,
  type InAppNotificationDoc,
  type RealtimeClockPort,
  type RealtimeEventMapperPort,
} from '../shared';
import { CommercialEventMapperService } from '../features/commercial-event-mapper';
import { OpsEventMapperService } from '../features/ops-event-mapper';
import { PrismaRealtimeNotificationPersistence } from './prisma-realtime-notification.persistence';

export const REDIS_EVENTS_CHANNEL = 'orca:realtime:events';
export const REDIS_WAKEUP_CHANNEL = 'orca:realtime:wakeup';
export const REDIS_CLIENT_FACTORY_TOKEN = Symbol('REDIS_CLIENT_FACTORY_TOKEN');

export interface RedisPubSubClient {
  publish(channel: string, message: string): Promise<number>;
  subscribe(channel: string): Promise<unknown>;
  on(
    event: 'message',
    listener: (channel: string, message: string) => void,
  ): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
  quit(): Promise<unknown>;
}

export type RedisClientFactory = (
  redisUrl: string,
  role: 'pub' | 'sub',
) => RedisPubSubClient;

const VALID_WAKEUPS: ReadonlySet<string> = new Set<RealtimeWakeupTopic>([
  'asn_receipt_notification',
  'commercial_signnow',
  'commercial_activation',
  'pick_wave',
  'outbox_realtime',
  'order_outbox',
  'allocation_relay',
  'dispatch_relay',
]);

function isWakeupTopic(raw: string): raw is RealtimeWakeupTopic {
  return VALID_WAKEUPS.has(raw);
}

function defaultRedisFactory(
  redisUrl: string,
  _role: 'pub' | 'sub',
): RedisPubSubClient {
  const client = new Redis(redisUrl, {
    maxRetriesPerRequest: 2,
    enableReadyCheck: false,
  });
  return client as unknown as RedisPubSubClient;
}

@Injectable()
export class RedisRealtimeEventBusAdapter
  extends RealtimeEventBusPort
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(RedisRealtimeEventBusAdapter.name);
  private readonly channelSubscribers = new Map<
    string,
    Set<(message: RealtimeBusMessage) => void>
  >();
  private readonly wakeupSubscribers = new Map<
    RealtimeWakeupTopic,
    Set<() => void>
  >();
  private pubClient: RedisPubSubClient | null = null;
  private subClient: RedisPubSubClient | null = null;

  constructor(
    @Optional() private readonly config?: ConfigService,
    @Optional()
    @Inject(REALTIME_PERSISTENCE_TOKEN)
    private readonly persistence?: ContentPersistence,
    @Optional() private readonly opsMapper?: OpsEventMapperService,
    @Optional()
    private readonly commercialMapper?: CommercialEventMapperService,
    @Optional()
    @Inject(REALTIME_CLOCK_TOKEN)
    private readonly clock?: RealtimeClockPort,
    @Optional()
    @Inject(REDIS_CLIENT_FACTORY_TOKEN)
    private readonly redisFactory?: RedisClientFactory,
  ) {
    super();
  }

  async onModuleInit(): Promise<void> {
    const redisUrl =
      this.config?.get<string>('REDIS_URL')?.trim() ??
      process.env['REDIS_URL']?.trim();
    if (!redisUrl) {
      return;
    }

    const factory = this.redisFactory ?? defaultRedisFactory;
    try {
      const pub = factory(redisUrl, 'pub');
      const sub = factory(redisUrl, 'sub');
      pub.on('error', (err) => {
        this.logger.warn(`Redis realtime publisher error: ${err.message}`);
      });
      sub.on('error', (err) => {
        this.logger.warn(`Redis realtime subscriber error: ${err.message}`);
      });
      sub.on('message', (channel, rawPayload) => {
        this.handleRedisMessage(channel, rawPayload);
      });
      await sub.subscribe(REDIS_EVENTS_CHANNEL);
      await sub.subscribe(REDIS_WAKEUP_CHANNEL);
      this.pubClient = pub;
      this.subClient = sub;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.warn(
        `Redis Pub/Sub unavailable; falling back to in-process dispatch: ${msg}`,
      );
      this.pubClient = null;
      this.subClient = null;
    }
  }

  async onModuleDestroy(): Promise<void> {
    const pub = this.pubClient;
    const sub = this.subClient;
    this.pubClient = null;
    this.subClient = null;
    await Promise.all([
      pub ? pub.quit().catch(() => undefined) : Promise.resolve(),
      sub ? sub.quit().catch(() => undefined) : Promise.resolve(),
    ]);
  }

  override async publishMessage(message: RealtimeBusMessage): Promise<void> {
    if (this.pubClient) {
      try {
        await this.pubClient.publish(
          REDIS_EVENTS_CHANNEL,
          JSON.stringify(message),
        );
        return;
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        this.logger.warn(
          `Redis publishMessage failed, falling back to local dispatch: ${msg}`,
        );
      }
    }
    this.dispatchLocalMessage(message);
  }

  override async emitDomainSignal(signal: RealtimeDomainSignal): Promise<void> {
    const mappers: readonly RealtimeEventMapperPort[] = [
      ...(this.opsMapper ? [this.opsMapper] : []),
      ...(this.commercialMapper ? [this.commercialMapper] : []),
    ];
    if (mappers.length === 0) {
      return;
    }

    const nowIso =
      signal.occurredAt ?? this.clock?.nowIso() ?? new Date().toISOString();

    for (const mapper of mappers) {
      if (!mapper.supports(signal.topic)) {
        continue;
      }
      try {
        const output = mapper.map({
          eventId: signal.dedupKey,
          topic: signal.topic,
          tenantId: signal.tenantId ?? null,
          warehouseId: signal.warehouseId ?? null,
          recipientUserId: signal.recipientUserId ?? null,
          payload: signal.payload,
          occurredAt: nowIso,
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
            createdAt: nowIso,
          };

          const saved = await this.persistNotification(candidate);
          await this.publishMessage({
            kind: 'notification',
            target: intent.target,
            notification: toPayloadFromDoc(saved),
            uiSync: intent.uiSync,
          });
        }

        for (const sync of output.uiSyncs) {
          await this.publishMessage({
            kind: 'ui_sync',
            target: sync.target,
            uiSync: sync.uiSync,
          });
        }
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        this.logger.error(
          `Failed emitting domain signal "${signal.topic}" (${signal.dedupKey}): ${msg}`,
        );
      }
    }
  }

  override async publishWakeup(topic: RealtimeWakeupTopic): Promise<void> {
    if (this.pubClient) {
      try {
        await this.pubClient.publish(REDIS_WAKEUP_CHANNEL, topic);
        return;
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        this.logger.warn(
          `Redis publishWakeup failed, falling back to local wakeup: ${msg}`,
        );
      }
    }
    this.dispatchLocalWakeup(topic);
  }

  override subscribeChannels(
    channels: readonly string[],
    handler: (message: RealtimeBusMessage) => void,
  ): () => void {
    for (const ch of channels) {
      let set = this.channelSubscribers.get(ch);
      if (!set) {
        set = new Set();
        this.channelSubscribers.set(ch, set);
      }
      set.add(handler);
    }
    return () => {
      for (const ch of channels) {
        this.channelSubscribers.get(ch)?.delete(handler);
      }
    };
  }

  override subscribeWakeup(
    topic: RealtimeWakeupTopic,
    handler: () => void,
  ): () => void {
    let set = this.wakeupSubscribers.get(topic);
    if (!set) {
      set = new Set();
      this.wakeupSubscribers.set(topic, set);
    }
    set.add(handler);
    return () => {
      this.wakeupSubscribers.get(topic)?.delete(handler);
    };
  }

  private async persistNotification(
    doc: InAppNotificationDoc,
  ): Promise<InAppNotificationDoc> {
    if (!this.persistence) {
      return doc;
    }
    if (this.persistence instanceof PrismaRealtimeNotificationPersistence) {
      const res = await this.persistence.recordNotificationIdempotent(doc);
      return res.doc;
    }
    return this.persistence
      .collection(COLLECTIONS.IN_APP_NOTIFICATIONS)
      .insertIfAbsent(doc);
  }

  private handleRedisMessage(channel: string, rawPayload: string): void {
    if (channel === REDIS_WAKEUP_CHANNEL) {
      const trimmed = rawPayload.trim();
      if (isWakeupTopic(trimmed)) {
        this.dispatchLocalWakeup(trimmed);
      }
      return;
    }
    if (channel !== REDIS_EVENTS_CHANNEL) {
      return;
    }
    try {
      const parsed: unknown = JSON.parse(rawPayload);
      if (
        parsed &&
        typeof parsed === 'object' &&
        !Array.isArray(parsed) &&
        ((parsed as RealtimeBusMessage).kind === 'notification' ||
          (parsed as RealtimeBusMessage).kind === 'ui_sync')
      ) {
        this.dispatchLocalMessage(parsed as RealtimeBusMessage);
      }
    } catch {
      this.logger.warn('Ignored malformed realtime payload from Redis');
    }
  }

  private dispatchLocalMessage(message: RealtimeBusMessage): void {
    const channels = canonicalChannelKeys(message.target);
    const delivered = new Set<(message: RealtimeBusMessage) => void>();
    for (const ch of channels) {
      const handlers = this.channelSubscribers.get(ch);
      if (!handlers) continue;
      for (const fn of handlers) {
        if (!delivered.has(fn)) {
          delivered.add(fn);
          try {
            fn(message);
          } catch {
            // Isolate faulty stream subscribers
          }
        }
      }
    }
  }

  private dispatchLocalWakeup(topic: RealtimeWakeupTopic): void {
    const handlers = this.wakeupSubscribers.get(topic);
    if (!handlers) return;
    for (const fn of handlers) {
      try {
        fn();
      } catch {
        // Isolate faulty wakeup callbacks
      }
    }
  }
}
