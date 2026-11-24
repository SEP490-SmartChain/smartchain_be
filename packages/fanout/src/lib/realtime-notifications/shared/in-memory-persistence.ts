import {
  RealtimeEventBusPort,
  type RealtimeBusMessage,
  type RealtimeDomainSignal,
  type RealtimeWakeupTopic,
} from '@orca/shared';

import {
  COLLECTIONS,
  canonicalChannelKeys,
  newDocumentId,
  sanitizeParamsForRole,
  sanitizeTargetPath,
  toPayloadFromDoc,
  type CollectionMap,
  type CollectionName,
  type CollectionPort,
  type ContentPersistence,
  type InAppNotificationDoc,
  type RealtimeClockPort,
  type RealtimeEventMapperPort,
  RealtimeDomainError,
} from './entities';

export const REALTIME_PERSISTENCE_TOKEN = Symbol('REALTIME_PERSISTENCE_TOKEN');
export const REALTIME_CLOCK_TOKEN = Symbol('REALTIME_CLOCK_TOKEN');
export const REALTIME_EVENT_MAPPERS_TOKEN = Symbol(
  'REALTIME_EVENT_MAPPERS_TOKEN',
);

class InMemoryCollectionPort<T extends { readonly id: string }>
  implements CollectionPort<T>
{
  constructor(
    private readonly store: Map<string, T>,
    private readonly uniqueKey?: (doc: T) => string | null,
  ) {}

  async findById(id: string): Promise<T | null> {
    return this.store.get(id) ?? null;
  }

  async findOne(predicate: (doc: T) => boolean): Promise<T | null> {
    for (const doc of this.store.values()) {
      if (predicate(doc)) {
        return doc;
      }
    }
    return null;
  }

  async findMany(predicate: (doc: T) => boolean): Promise<readonly T[]> {
    const out: T[] = [];
    for (const doc of this.store.values()) {
      if (predicate(doc)) {
        out.push(doc);
      }
    }
    return out;
  }

  async insert(doc: T): Promise<T> {
    if (this.store.has(doc.id)) {
      throw new RealtimeDomainError(
        409,
        'REALTIME.DUPLICATE_ID',
        `Document ${doc.id} already exists.`,
      );
    }
    if (this.uniqueKey) {
      const key = this.uniqueKey(doc);
      if (key !== null) {
        for (const existing of this.store.values()) {
          if (this.uniqueKey(existing) === key) {
            throw new RealtimeDomainError(
              409,
              'REALTIME.DUPLICATE_KEY',
              `Unique constraint violated for key ${key}.`,
            );
          }
        }
      }
    }
    this.store.set(doc.id, doc);
    return doc;
  }

  async insertIfAbsent(doc: T): Promise<T> {
    if (this.store.has(doc.id)) {
      return this.store.get(doc.id) as T;
    }
    if (this.uniqueKey) {
      const key = this.uniqueKey(doc);
      if (key !== null) {
        for (const existing of this.store.values()) {
          if (this.uniqueKey(existing) === key) {
            return existing;
          }
        }
      }
    }
    this.store.set(doc.id, doc);
    return doc;
  }

  async update(id: string, updater: (current: T) => T): Promise<T> {
    const existing = this.store.get(id);
    if (!existing) {
      throw new RealtimeDomainError(
        404,
        'REALTIME.DOCUMENT_NOT_FOUND',
        `Document ${id} does not exist.`,
      );
    }
    const updated = updater(existing);
    this.store.set(id, updated);
    return updated;
  }

  async updateMany(
    predicate: (doc: T) => boolean,
    updater: (current: T) => T,
  ): Promise<number> {
    let count = 0;
    for (const [id, doc] of this.store.entries()) {
      if (predicate(doc)) {
        this.store.set(id, updater(doc));
        count += 1;
      }
    }
    return count;
  }
}

export class InMemoryRealtimePersistence implements ContentPersistence {
  private readonly stores = new Map<CollectionName, Map<string, unknown>>([
    [COLLECTIONS.IN_APP_NOTIFICATIONS, new Map()],
    [COLLECTIONS.IN_APP_NOTIFICATION_READS, new Map()],
    [COLLECTIONS.OUTBOX_EVENTS, new Map()],
    [COLLECTIONS.RELAY_CURSORS, new Map()],
  ]);

  collection<K extends keyof CollectionMap>(
    name: K,
  ): CollectionPort<CollectionMap[K]> {
    const rawStore = this.stores.get(name) as
      | Map<string, CollectionMap[K]>
      | undefined;
    if (!rawStore) {
      throw new Error(`Unknown collection: ${name}`);
    }
    if (name === COLLECTIONS.IN_APP_NOTIFICATIONS) {
      return new InMemoryCollectionPort(
        rawStore,
        (doc) => (doc as unknown as InAppNotificationDoc).dedupKey,
      );
    }
    return new InMemoryCollectionPort(rawStore);
  }

  async runInTransaction<R>(
    _lockKey: string,
    fn: (tx: ContentPersistence) => Promise<R>,
  ): Promise<R> {
    const snapshot = new Map<CollectionName, Map<string, unknown>>();
    for (const [k, v] of this.stores.entries()) {
      snapshot.set(k, new Map(v));
    }
    try {
      return await fn(this);
    } catch (error) {
      this.stores.clear();
      for (const [k, v] of snapshot.entries()) {
        this.stores.set(k, v);
      }
      throw error;
    }
  }
}

export class FixedRealtimeClock implements RealtimeClockPort {
  constructor(private currentIso = '2026-11-24T04:00:00.000Z') {}

  setNowIso(iso: string): void {
    this.currentIso = iso;
  }

  now(): Date {
    return new Date(this.currentIso);
  }

  nowIso(): string {
    return this.currentIso;
  }
}

export class InMemoryRealtimeBus extends RealtimeEventBusPort {
  readonly publishedMessages: RealtimeBusMessage[] = [];
  readonly emittedSignals: RealtimeDomainSignal[] = [];
  readonly wakeups: RealtimeWakeupTopic[] = [];

  private readonly channelSubscribers = new Map<
    string,
    Set<(msg: RealtimeBusMessage) => void>
  >();
  private readonly wakeupSubscribers = new Map<
    RealtimeWakeupTopic,
    Set<() => void>
  >();
  private mappers: readonly RealtimeEventMapperPort[] = [];
  private persistence?: ContentPersistence;
  private clock?: RealtimeClockPort;

  attachRuntime(options: {
    readonly persistence: ContentPersistence;
    readonly clock: RealtimeClockPort;
    readonly mappers?: readonly RealtimeEventMapperPort[];
  }): void {
    this.persistence = options.persistence;
    this.clock = options.clock;
    if (options.mappers) {
      this.mappers = options.mappers;
    }
  }

  override async publishMessage(message: RealtimeBusMessage): Promise<void> {
    this.publishedMessages.push(message);
    const channels = canonicalChannelKeys(message.target);
    const delivered = new Set<(msg: RealtimeBusMessage) => void>();
    for (const ch of channels) {
      const handlers = this.channelSubscribers.get(ch);
      if (!handlers) continue;
      for (const fn of handlers) {
        if (!delivered.has(fn)) {
          delivered.add(fn);
          fn(message);
        }
      }
    }
  }

  override async emitDomainSignal(signal: RealtimeDomainSignal): Promise<void> {
    this.emittedSignals.push(signal);
    const nowIso =
      signal.occurredAt ?? this.clock?.nowIso() ?? new Date().toISOString();
    for (const mapper of this.mappers) {
      if (!mapper.supports(signal.topic)) continue;
      const mapped = mapper.map({
        eventId: signal.dedupKey,
        topic: signal.topic,
        tenantId: signal.tenantId ?? null,
        warehouseId: signal.warehouseId ?? null,
        recipientUserId: signal.recipientUserId ?? null,
        payload: signal.payload,
        occurredAt: nowIso,
      });
      for (const item of mapped.notifications) {
        const sanitizedParams = sanitizeParamsForRole(
          item.params,
          item.target.targetRole,
        );
        const doc: InAppNotificationDoc = {
          id: newDocumentId(),
          dedupKey: item.dedupKey,
          topic: item.topic,
          category: item.category,
          severity: item.severity,
          actorScope: item.target.actorScope,
          tenantId:
            item.target.actorScope === 'TENANT' ? item.target.tenantId : null,
          warehouseId:
            item.target.actorScope === 'PLATFORM'
              ? item.target.warehouseId
              : null,
          targetRole: item.target.targetRole,
          recipientUserId: item.target.recipientUserId ?? null,
          titleKey: item.titleKey,
          bodyKey: item.bodyKey,
          params: sanitizedParams,
          targetPath: sanitizeTargetPath(item.targetPath),
          resourceType: item.resourceType,
          resourceId: item.resourceId,
          createdAt: nowIso,
        };
        const saved = this.persistence
          ? await this.persistence
              .collection(COLLECTIONS.IN_APP_NOTIFICATIONS)
              .insertIfAbsent(doc)
          : doc;
        await this.publishMessage({
          kind: 'notification',
          target: item.target,
          notification: toPayloadFromDoc(saved),
          uiSync: item.uiSync,
        });
      }
      for (const sync of mapped.uiSyncs) {
        await this.publishMessage({
          kind: 'ui_sync',
          target: sync.target,
          uiSync: sync.uiSync,
        });
      }
    }
  }

  override async publishWakeup(topic: RealtimeWakeupTopic): Promise<void> {
    this.wakeups.push(topic);
    const handlers = this.wakeupSubscribers.get(topic);
    if (!handlers) return;
    for (const fn of handlers) {
      fn();
    }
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
}

export interface CreateTestAppOptions<TControllers, TProviders> {
  readonly controllers: readonly TControllers[];
  readonly providers: readonly TProviders[];
  readonly nowIso?: string;
}

export interface TestAppHarness {
  readonly persistence: InMemoryRealtimePersistence;
  readonly bus: InMemoryRealtimeBus;
  readonly clock: FixedRealtimeClock;
  setNowIso(iso: string): void;
  get<T>(typeOrToken: new (...args: never[]) => T): T;
}

export function createTestApp<
  TControllers extends new (...args: never[]) => object,
  TProviders extends new (...args: never[]) => object,
>(options: CreateTestAppOptions<TControllers, TProviders>): TestAppHarness {
  const persistence = new InMemoryRealtimePersistence();
  const clock = new FixedRealtimeClock(
    options.nowIso ?? '2026-11-24T04:00:00.000Z',
  );
  const bus = new InMemoryRealtimeBus();
  bus.attachRuntime({ persistence, clock });

  const instances = new Map<unknown, unknown>();
  instances.set(REALTIME_PERSISTENCE_TOKEN, persistence);
  instances.set(REALTIME_CLOCK_TOKEN, clock);
  instances.set(RealtimeEventBusPort, bus);

  for (const ProviderCls of options.providers) {
    const Ctor = ProviderCls as unknown as new (
      p: ContentPersistence,
      b: RealtimeEventBusPort,
      c: RealtimeClockPort,
    ) => unknown;
    const instance = new Ctor(persistence, bus, clock);
    instances.set(ProviderCls, instance);
  }

  for (const ControllerCls of options.controllers) {
    const providerInstances = options.providers.map((p) => instances.get(p));
    const Ctor = ControllerCls as unknown as new (
      ...deps: unknown[]
    ) => unknown;
    const instance = new Ctor(...providerInstances, persistence, bus, clock);
    instances.set(ControllerCls, instance);
  }

  return {
    persistence,
    bus,
    clock,
    setNowIso(iso: string) {
      clock.setNowIso(iso);
    },
    get<T>(typeOrToken: new (...args: never[]) => T): T {
      const found = instances.get(typeOrToken);
      if (!found) {
        throw new Error(
          `Type or token ${typeOrToken.name} not registered in createTestApp`,
        );
      }
      return found as T;
    },
  };
}
