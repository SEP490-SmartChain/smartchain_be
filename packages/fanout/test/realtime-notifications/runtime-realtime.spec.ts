import 'reflect-metadata';

import { ConfigService } from '@nestjs/config';
import type { ExecutionContext, CallHandler } from '@nestjs/common';
import { lastValueFrom, of, toArray } from 'rxjs';

import type { PrismaService } from '@orca/db';
import type { AuthPrincipal } from '@orca/iam';
import type { RealtimeBusMessage } from '@orca/shared';

import {
  CANONICAL_SELLER_OWNER_ID,
  CANONICAL_TENANT_ID,
  CANONICAL_WAREHOUSE_ID,
  CANONICAL_WAREHOUSE_STAFF_ID,
  COLLECTIONS,
  FixedRealtimeClock,
  InMemoryRealtimeBus,
  InMemoryRealtimePersistence,
  makeCanonicalNotification,
  makeCanonicalOutboxEvent,
  makeCanonicalPrincipal,
  resolvePrincipalChannels,
} from '../../src/lib/realtime-notifications/shared';
import { CommercialEventMapperService } from '../../src/lib/realtime-notifications/features/commercial-event-mapper';
import { OpsEventMapperService } from '../../src/lib/realtime-notifications/features/ops-event-mapper';
import {
  OutboxRealtimeRelayService,
  PrismaRealtimeNotificationPersistence,
  REDIS_EVENTS_CHANNEL,
  REDIS_WAKEUP_CHANNEL,
  RealtimeRlsContextInterceptor,
  RedisRealtimeEventBusAdapter,
  getActiveRealtimeDbScope,
  realtimeDbScopeFromPrincipal,
  type RedisPubSubClient,
} from '../../src/lib/realtime-notifications/runtime';

class FakeRedisCluster {
  private readonly listeners = new Map<
    string,
    Set<(channel: string, message: string) => void>
  >();

  createClient(): RedisPubSubClient {
    const clientListeners: Array<(channel: string, message: string) => void> =
      [];
    const subscriptions = new Set<string>();
    const client: RedisPubSubClient = {
      publish: async (channel: string, message: string) => {
        const subs = this.listeners.get(channel);
        if (!subs) return 0;
        for (const fn of subs) {
          fn(channel, message);
        }
        return subs.size;
      },
      subscribe: async (channel: string) => {
        subscriptions.add(channel);
        let set = this.listeners.get(channel);
        if (!set) {
          set = new Set();
          this.listeners.set(channel, set);
        }
        for (const fn of clientListeners) {
          set.add(fn);
        }
        return 1;
      },
      on: (event, listener) => {
        if (event === 'message') {
          const msgListener = listener as (
            channel: string,
            message: string,
          ) => void;
          clientListeners.push(msgListener);
          for (const ch of subscriptions) {
            this.listeners.get(ch)?.add(msgListener);
          }
        }
        return client;
      },
      quit: async () => 'OK',
    };
    return client;
  }
}

describe('Wave 3 Realtime Notifications Runtime (C11)', () => {
  const opsMapper = new OpsEventMapperService();
  const commercialMapper = new CommercialEventMapperService();

  it('derives RLS scope for TENANT, PLATFORM (even warehouseIds=[]), and rejects legacy actors', () => {
    const tenantScope = realtimeDbScopeFromPrincipal({
      userId: CANONICAL_SELLER_OWNER_ID,
      sessionId: 'sess-1',
      actorScope: 'TENANT',
      tenantId: CANONICAL_TENANT_ID,
      email: 'seller@orca.test',
      fullName: 'Seller Owner',
      phone: null,
      avatarUrl: null,
      roles: ['SELLER_OWNER'],
      permissions: [],
      warehouseIds: [],
    });
    expect(tenantScope).toEqual({
      actorScope: 'TENANT',
      sellerUserId: CANONICAL_SELLER_OWNER_ID,
      tenantId: CANONICAL_TENANT_ID,
      action: 'in_app_notification.read',
    });

    const unassignedStaffScope = realtimeDbScopeFromPrincipal(
      {
        userId: CANONICAL_WAREHOUSE_STAFF_ID,
        sessionId: 'sess-2',
        actorScope: 'PLATFORM',
        tenantId: null,
        email: 'staff@orca.test',
        fullName: 'Warehouse Staff',
        phone: null,
        avatarUrl: null,
        roles: ['WAREHOUSE_STAFF'],
        permissions: [],
        warehouseIds: [],
      },
      'in_app_notification.update',
    );
    expect(unassignedStaffScope).toEqual({
      actorScope: 'PLATFORM',
      platformUserId: CANONICAL_WAREHOUSE_STAFF_ID,
      action: 'in_app_notification.update',
    });

    const legacyScope = realtimeDbScopeFromPrincipal({
      userId: CANONICAL_SELLER_OWNER_ID,
      sessionId: 'sess-3',
      actorScope: 'TENANT',
      tenantId: CANONICAL_TENANT_ID,
      email: 'legacy@orca.test',
      fullName: 'Legacy User',
      phone: null,
      avatarUrl: null,
      roles: ['TENANT_ADMIN'],
      permissions: [],
    });
    expect(legacyScope).toBeNull();
  });

  it('RealtimeRlsContextInterceptor binds AsyncLocalStorage RLS scope across HTTP + Observable', async () => {
    const interceptor = new RealtimeRlsContextInterceptor();
    const principal: AuthPrincipal = {
      userId: CANONICAL_SELLER_OWNER_ID,
      sessionId: 'sess-1',
      actorScope: 'TENANT',
      tenantId: CANONICAL_TENANT_ID,
      email: 'seller@orca.test',
      fullName: 'Seller',
      phone: null,
      avatarUrl: null,
      roles: ['SELLER_OWNER'],
      permissions: [],
    };
    const context = {
      getType: () => 'http',
      switchToHttp: () => ({
        getRequest: () => ({
          url: '/api/v1/notifications/stream',
          method: 'GET',
          headers: {},
          user: principal,
        }),
      }),
    } as unknown as ExecutionContext;

    let observedScope: ReturnType<typeof getActiveRealtimeDbScope>;
    const handler: CallHandler = {
      handle: () => {
        observedScope = getActiveRealtimeDbScope();
        return of('connected-frame');
      },
    };

    const emissions = await lastValueFrom(
      interceptor.intercept(context, handler).pipe(toArray()),
    );
    expect(emissions).toEqual(['connected-frame']);
    expect(observedScope?.tenantId).toBe(CANONICAL_TENANT_ID);
    expect(observedScope?.action).toBe('in_app_notification.read');
    expect(getActiveRealtimeDbScope()).toBeUndefined();
  });

  it('PrismaRealtimeNotificationPersistence calls SECURITY DEFINER insert and orca_sepay_posted_context safely', async () => {
    const queryCalls: string[] = [];
    const mockTx = {
      $queryRaw: jest.fn(async (strings: TemplateStringsArray) => {
        const sql = strings.join(' ');
        queryCalls.push(sql);
        if (sql.includes('orca_sepay_posted_context')) {
          return [
            {
              tenantId: CANONICAL_TENANT_ID,
              invoiceId: '88888888-8888-4888-8888-888888888802',
              receiptId: '88888888-8888-4888-8888-888888888803',
            },
          ];
        }
        return [];
      }),
    };
    const mockPrisma = {
      $queryRaw: jest.fn(async (strings: TemplateStringsArray) => {
        const sql = strings.join(' ');
        queryCalls.push(sql);
        if (sql.includes('orca_record_in_app_notification')) {
          return [{ id: '77777777-7777-4777-8777-777777777701' }];
        }
        return [];
      }),
      $transaction: jest.fn(
        async (fn: (tx: typeof mockTx) => Promise<unknown>) => fn(mockTx),
      ),
    } as unknown as PrismaService;

    const persistence = new PrismaRealtimeNotificationPersistence(mockPrisma);
    const notif = makeCanonicalNotification();
    const recorded = await persistence.recordNotificationIdempotent(notif);
    expect(recorded.inserted).toBe(true);
    expect(recorded.doc.id).toBe(notif.id);
    expect(
      queryCalls.some((s) => s.includes('orca_record_in_app_notification')),
    ).toBe(true);

    const sepayCtx = await persistence.querySepayPostedContext(
      'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    );
    expect(sepayCtx).toEqual({
      tenantId: CANONICAL_TENANT_ID,
      invoiceId: '88888888-8888-4888-8888-888888888802',
      receiptId: '88888888-8888-4888-8888-888888888803',
    });
    expect(
      queryCalls.some(
        (s) => s.includes('set_config') && s.includes('SEPAY_WEBHOOK'),
      ),
    ).toBe(true);
  });

  it('RedisRealtimeEventBusAdapter publishes cross-node events & 0ms wakeups over Redis Pub/Sub', async () => {
    const cluster = new FakeRedisCluster();
    const persistence = new InMemoryRealtimePersistence();
    const clock = new FixedRealtimeClock();

    const apiNode = new RedisRealtimeEventBusAdapter(
      new ConfigService({ REDIS_URL: 'redis://127.0.0.1:6379' }),
      persistence,
      opsMapper,
      commercialMapper,
      clock,
      () => cluster.createClient(),
    );
    const workerNode = new RedisRealtimeEventBusAdapter(
      new ConfigService({ REDIS_URL: 'redis://127.0.0.1:6379' }),
      persistence,
      opsMapper,
      commercialMapper,
      clock,
      () => cluster.createClient(),
    );

    await apiNode.onModuleInit();
    await workerNode.onModuleInit();

    const received: RealtimeBusMessage[] = [];
    const sellerPrincipal = makeCanonicalPrincipal('SELLER_OWNER');
    const unsubEvents = apiNode.subscribeChannels(
      resolvePrincipalChannels(sellerPrincipal),
      (msg) => received.push(msg),
    );

    let activationWakeups = 0;
    const unsubWakeup = workerNode.subscribeWakeup(
      'commercial_activation',
      () => {
        activationWakeups += 1;
      },
    );
    const pickWaveWakeup = jest.fn();
    const unsubPickWave = workerNode.subscribeWakeup(
      'pick_wave',
      pickWaveWakeup,
    );

    await apiNode.emitDomainSignal({
      dedupKey: 'payment-posted-1',
      topic: 'commercial.payment_posted',
      tenantId: CANONICAL_TENANT_ID,
      payload: {
        invoiceNumber: 'INV-2026-0001',
        amountVnd: 1500000,
        receiptId: 'rec-1',
      },
    });
    await apiNode.publishWakeup('commercial_activation');
    await apiNode.publishWakeup('pick_wave');

    expect(activationWakeups).toBe(1);
    expect(pickWaveWakeup).toHaveBeenCalledTimes(1);
    expect(
      received.some(
        (m) =>
          m.kind === 'notification' &&
          m.notification.topic === 'commercial.payment_posted',
      ),
    ).toBe(true);

    unsubEvents();
    unsubWakeup();
    unsubPickWave();
    await apiNode.onModuleDestroy();
    await workerNode.onModuleDestroy();
    expect(REDIS_EVENTS_CHANNEL).toBe('orca:realtime:events');
    expect(REDIS_WAKEUP_CHANNEL).toBe('orca:realtime:wakeup');
  });

  it('OutboxRealtimeRelayService relays outbox events (including mobile-inbound) on 0ms wakeup and advances cursor', async () => {
    const persistence = new InMemoryRealtimePersistence();
    const clock = new FixedRealtimeClock();
    const bus = new InMemoryRealtimeBus();
    bus.attachRuntime({ persistence, clock });

    const outboxCol = persistence.collection(COLLECTIONS.OUTBOX_EVENTS);
    await outboxCol.insert(
      makeCanonicalOutboxEvent({
        id: '99999999-9999-4999-8999-999999999911',
        type: 'inbound.discrepancy.seller_notified',
        tenantId: CANONICAL_TENANT_ID,
        warehouseId: CANONICAL_WAREHOUSE_ID,
        payload: {
          asnCode: 'ASN-2026-888',
          receiptId: 'rec-888',
          discrepancyCount: 2,
        },
        createdAt: '2026-11-24T04:01:00.000Z',
      }),
    );

    const relay = new OutboxRealtimeRelayService(
      persistence,
      bus,
      opsMapper,
      commercialMapper,
      clock,
      0,
    );
    relay.onModuleInit();

    const sellerMessages: RealtimeBusMessage[] = [];
    const seller = makeCanonicalPrincipal('SELLER_OWNER');
    bus.subscribeChannels(resolvePrincipalChannels(seller), (msg) =>
      sellerMessages.push(msg),
    );

    await bus.publishWakeup('outbox_realtime');
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(
      sellerMessages.some(
        (m) =>
          m.kind === 'notification' &&
          m.notification.topic === 'inbound.discrepancy.seller_notified',
      ),
    ).toBe(true);

    const stored = await persistence
      .collection(COLLECTIONS.IN_APP_NOTIFICATIONS)
      .findMany(() => true);
    expect(stored.length).toBeGreaterThanOrEqual(1);

    const secondPass = await relay.triggerDrain();
    expect(secondPass).toBe(0);
    relay.onModuleDestroy();
  });
});
