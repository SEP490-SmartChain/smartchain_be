import 'reflect-metadata';

import { readFileSync } from 'node:fs';
import path from 'node:path';

import {
  RequestMethod,
  type ExecutionContext,
  type MessageEvent,
} from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { AuthGuard, IamService, type AuthPrincipal } from '@orca/iam';
import type {
  RealtimeNotificationPayload,
  RealtimeUiSyncPayload,
} from '@orca/shared';

import {
  COMMERCIAL_REALTIME_TOPICS,
  CommercialEventMapperService,
  SYNC_AREAS,
} from '../../src/lib/realtime-notifications/features/commercial-event-mapper';
import { NotificationCenterController } from '../../src/lib/realtime-notifications/features/notification-center/notification-center.controller';
import { NotificationCenterService } from '../../src/lib/realtime-notifications/features/notification-center/notification-center.service';
import { OpsEventMapperService } from '../../src/lib/realtime-notifications/features/ops-event-mapper';
import { RealtimeStreamController } from '../../src/lib/realtime-notifications/features/realtime-stream/realtime-stream.controller';
import { RealtimeStreamService } from '../../src/lib/realtime-notifications/features/realtime-stream/realtime-stream.service';
import {
  OutboxRealtimeRelayService,
  RedisRealtimeEventBusAdapter,
  type RedisPubSubClient,
} from '../../src/lib/realtime-notifications/runtime';
import {
  ALL_ORCA_ROLES,
  CANONICAL_FOREIGN_TENANT_ID,
  CANONICAL_FOREIGN_WAREHOUSE_ID,
  CANONICAL_SELLER_OWNER_ID,
  CANONICAL_TENANT_ID,
  CANONICAL_WAREHOUSE_ID,
  CANONICAL_WAREHOUSE_STAFF_ID,
  COLLECTIONS,
  FixedRealtimeClock,
  InMemoryRealtimePersistence,
  RAW_SSE_RESPONSE_METADATA,
  makeCanonicalOutboxEvent,
  makeCanonicalPrincipal,
  type RealtimePrincipal,
} from '../../src/lib/realtime-notifications/shared';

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

interface ParsedSseNotification {
  readonly type: 'notification';
  readonly notification: RealtimeNotificationPayload;
  readonly uiSync?: RealtimeUiSyncPayload;
}

interface ParsedSseUiSync {
  readonly type: 'ui_sync';
  readonly uiSync: RealtimeUiSyncPayload;
}

function toAuthPrincipal(
  principal: RealtimePrincipal,
  overrides: Partial<AuthPrincipal> = {},
): AuthPrincipal {
  return {
    userId: principal.userId,
    sessionId: '00000000-0000-4000-8000-0000000000e2',
    tenantId: principal.tenantId,
    actorScope: principal.actorScope,
    email: `${principal.userId}@orca.test`,
    fullName: 'E2E Actor',
    phone: null,
    avatarUrl: null,
    roles: [...principal.roles],
    permissions: [],
    warehouseIds: [...principal.warehouseIds],
    ...overrides,
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

function notificationEventsFrom(
  events: readonly MessageEvent[],
): readonly ParsedSseNotification[] {
  const result: ParsedSseNotification[] = [];
  for (const event of events) {
    const data = asRecord(event.data);
    if (!data || data['type'] !== 'notification') continue;
    result.push({
      type: 'notification',
      notification: data['notification'] as RealtimeNotificationPayload,
      uiSync: data['uiSync'] as RealtimeUiSyncPayload | undefined,
    });
  }
  return result;
}

function uiSyncEventsFrom(
  events: readonly MessageEvent[],
): readonly ParsedSseUiSync[] {
  const result: ParsedSseUiSync[] = [];
  for (const event of events) {
    const data = asRecord(event.data);
    if (!data) continue;
    if (data['type'] === 'ui_sync' && data['uiSync']) {
      result.push({
        type: 'ui_sync',
        uiSync: data['uiSync'] as RealtimeUiSyncPayload,
      });
    } else if (data['type'] === 'notification' && data['uiSync']) {
      result.push({
        type: 'ui_sync',
        uiSync: data['uiSync'] as RealtimeUiSyncPayload,
      });
    }
  }
  return result;
}

async function flushMicrotasks(ticks = 6): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    await Promise.resolve();
  }
}

describe('Cross-Package Realtime Notifications E2E Gate (C12)', () => {
  const backendRoot = path.resolve(__dirname, '../../../..');

  interface E2EHarness {
    readonly persistence: InMemoryRealtimePersistence;
    readonly clock: FixedRealtimeClock;
    readonly apiBus: RedisRealtimeEventBusAdapter;
    readonly workerBus: RedisRealtimeEventBusAdapter;
    readonly relay: OutboxRealtimeRelayService;
    readonly streamController: RealtimeStreamController;
    readonly centerController: NotificationCenterController;
    readonly subscribeActor: (
      actor: AuthPrincipal,
      sink: MessageEvent[],
    ) => { unsubscribe: () => void };
    readonly teardown: () => Promise<void>;
  }

  async function buildHarness(): Promise<E2EHarness> {
    const persistence = new InMemoryRealtimePersistence();
    const clock = new FixedRealtimeClock('2026-11-24T05:00:00.000Z');
    const opsMapper = new OpsEventMapperService();
    const commercialMapper = new CommercialEventMapperService();
    const cluster = new FakeRedisCluster();
    const config = new ConfigService({ REDIS_URL: 'redis://127.0.0.1:6379' });

    const apiBus = new RedisRealtimeEventBusAdapter(
      config,
      persistence,
      opsMapper,
      commercialMapper,
      clock,
      () => cluster.createClient(),
    );
    const workerBus = new RedisRealtimeEventBusAdapter(
      config,
      persistence,
      opsMapper,
      commercialMapper,
      clock,
      () => cluster.createClient(),
    );

    await apiBus.onModuleInit();
    await workerBus.onModuleInit();

    const relay = new OutboxRealtimeRelayService(
      persistence,
      workerBus,
      opsMapper,
      commercialMapper,
      clock,
      0,
    );
    relay.onModuleInit();

    const streamService = new RealtimeStreamService(persistence, apiBus, clock);
    const streamController = new RealtimeStreamController(streamService);
    const centerService = new NotificationCenterService(
      persistence,
      apiBus,
      clock,
    );
    const centerController = new NotificationCenterController(centerService);
    const activeSubs = new Set<{ unsubscribe: () => void }>();

    return {
      persistence,
      clock,
      apiBus,
      workerBus,
      relay,
      streamController,
      centerController,
      subscribeActor: (actor, sink) => {
        const sub = streamController.stream(actor).subscribe((evt) => {
          sink.push(evt);
        });
        activeSubs.add(sub);
        return sub;
      },
      teardown: async () => {
        for (const sub of activeSubs) {
          sub.unsubscribe();
        }
        activeSubs.clear();
        relay.onModuleDestroy();
        await apiBus.onModuleDestroy();
        await workerBus.onModuleDestroy();
      },
    };
  }

  describe('Route Precedence & TransformInterceptor Raw SSE Pass-Through', () => {
    it('registers RealtimeStreamController before NotificationCenterController in AppModule and marks SSE raw response', () => {
      const appModuleSource = readFileSync(
        path.join(backendRoot, 'apps/api/src/app/app.module.ts'),
        'utf8',
      );
      const controllersBlockStart = appModuleSource.indexOf('controllers: [');
      expect(controllersBlockStart).toBeGreaterThan(-1);
      const streamControllerPos = appModuleSource.indexOf(
        'RealtimeStreamController',
        controllersBlockStart,
      );
      const centerControllerPos = appModuleSource.indexOf(
        'NotificationCenterController',
        controllersBlockStart,
      );
      expect(streamControllerPos).toBeGreaterThan(controllersBlockStart);
      expect(centerControllerPos).toBeGreaterThan(streamControllerPos);

      const proto = NotificationCenterController.prototype;
      const routeMethods = Object.getOwnPropertyNames(proto).filter((name) => {
        const fn: unknown = Object.getOwnPropertyDescriptor(proto, name)?.value;
        return (
          typeof fn === 'function' && Reflect.hasMetadata(METHOD_METADATA, fn)
        );
      });
      expect(routeMethods).toEqual([
        'getUnreadCount',
        'markAllRead',
        'list',
        'markRead',
      ]);
      const staticReadAll = Reflect.getMetadata(
        PATH_METADATA,
        Object.getOwnPropertyDescriptor(proto, 'markAllRead')?.value as object,
      );
      const dynamicMarkRead = Reflect.getMetadata(
        PATH_METADATA,
        Object.getOwnPropertyDescriptor(proto, 'markRead')?.value as object,
      );
      expect(staticReadAll).toBe('read-all');
      expect(dynamicMarkRead).toBe(':id/read');
      expect(Reflect.getMetadata(METHOD_METADATA, proto.markRead)).toBe(
        RequestMethod.POST,
      );

      const rawDecoratorSource = readFileSync(
        path.join(
          backendRoot,
          'apps/api/src/app/common/http/raw-response.decorator.ts',
        ),
        'utf8',
      );
      expect(RAW_SSE_RESPONSE_METADATA).toBe('orca:raw-response');
      expect(rawDecoratorSource).toContain(
        `RAW_RESPONSE_METADATA = '${RAW_SSE_RESPONSE_METADATA}'`,
      );
      const reflector = new Reflector();
      expect(
        reflector.getAllAndOverride<boolean>(RAW_SSE_RESPONSE_METADATA, [
          RealtimeStreamController.prototype.stream,
          RealtimeStreamController,
        ]),
      ).toBe(true);
    });
  });

  describe('Flow 10 Zero-Reload (SePay, Manual Reconciliation, SignNow)', () => {
    it('delivers SePay payment_posted & service_activated over worker->Redis->SSE and unlocks profile + idempotent markRead', async () => {
      const harness = await buildHarness();
      try {
        const seller = toAuthPrincipal(makeCanonicalPrincipal('SELLER_OWNER'));
        const sellerEvents: MessageEvent[] = [];
        const sub = harness.streamController
          .stream(seller)
          .subscribe((evt) => sellerEvents.push(evt));

        await flushMicrotasks();
        expect(asRecord(sellerEvents[0]?.data)?.['type']).toBe('connected');

        await harness.workerBus.emitDomainSignal({
          dedupKey: 'sepay:e2e-inv-1',
          topic: COMMERCIAL_REALTIME_TOPICS.COMMERCIAL_PAYMENT_POSTED,
          tenantId: CANONICAL_TENANT_ID,
          payload: {
            invoiceId: '88888888-8888-4888-8888-888888888811',
            invoiceNumber: 'INV-2026-091',
            amountVnd: 2_500_000,
            receiptId: '88888888-8888-4888-8888-888888888812',
          },
        });
        await harness.workerBus.emitDomainSignal({
          dedupKey: 'activate:e2e-inv-1',
          topic: COMMERCIAL_REALTIME_TOPICS.COMMERCIAL_SERVICE_ACTIVATED,
          tenantId: CANONICAL_TENANT_ID,
          payload: {
            contractId: '88888888-8888-4888-8888-888888888810',
            serviceStatus: 'ACTIVE',
          },
        });
        await flushMicrotasks();

        const pushed = notificationEventsFrom(sellerEvents);
        expect(pushed.map((entry) => entry.notification.topic)).toEqual([
          'commercial.payment_posted',
          'commercial.service_activated',
        ]);

        const paymentSync = pushed[0]?.uiSync;
        expect(paymentSync?.status).toBe('POSTED');
        expect(paymentSync?.syncAreas).toEqual(
          expect.arrayContaining([
            SYNC_AREAS.COMMERCIAL_ONBOARDING,
            SYNC_AREAS.COMMERCIAL_BILLING,
            SYNC_AREAS.COMMERCIAL_UNMATCHED,
          ]),
        );
        expect(paymentSync?.meta).toMatchObject({
          invoiceNumber: 'INV-2026-091',
          amountVnd: 2_500_000,
          receiptId: '88888888-8888-4888-8888-888888888812',
        });

        const activatedSync = pushed[1]?.uiSync;
        expect(activatedSync?.status).toBe('ACTIVE');
        expect(activatedSync?.syncAreas).toEqual(
          expect.arrayContaining([
            SYNC_AREAS.COMMERCIAL_ONBOARDING,
            SYNC_AREAS.COMMERCIAL_BILLING,
            SYNC_AREAS.AUTH_PROFILE,
          ]),
        );
        expect(activatedSync?.meta).toMatchObject({ refreshProfile: true });

        const listRes = await harness.centerController.list(seller, {
          limit: '10',
        });
        expect(listRes.unreadCount).toBe(2);
        expect(listRes.items).toHaveLength(2);
        const firstId = listRes.items[0]?.id;
        expect(firstId).toBeDefined();
        if (!firstId) throw new Error('Expected persisted notification ID');

        const readOnce = await harness.centerController.markRead(
          seller,
          firstId,
        );
        expect(readOnce.unreadCount).toBe(1);
        const readTwice = await harness.centerController.markRead(
          seller,
          firstId,
        );
        expect(readTwice.unreadCount).toBe(1);

        sub.unsubscribe();
      } finally {
        await harness.teardown();
      }
    });

    it('isolates sepay.unmatched_received to Accountant and pushes bank_receipt_posted live to Seller', async () => {
      const harness = await buildHarness();
      try {
        const seller = toAuthPrincipal(makeCanonicalPrincipal('SELLER_OWNER'));
        const accountant = toAuthPrincipal(
          makeCanonicalPrincipal('ORCA_ACCOUNTANT'),
        );
        const sellerEvents: MessageEvent[] = [];
        const accountantEvents: MessageEvent[] = [];

        const subSeller = harness.streamController
          .stream(seller)
          .subscribe((evt) => sellerEvents.push(evt));
        const subAcc = harness.streamController
          .stream(accountant)
          .subscribe((evt) => accountantEvents.push(evt));
        await flushMicrotasks();

        await harness.workerBus.emitDomainSignal({
          dedupKey: 'sepay-unmatched:e2e-1',
          topic: COMMERCIAL_REALTIME_TOPICS.SEPAY_UNMATCHED_RECEIVED,
          tenantId: null,
          payload: {
            notificationId: '88888888-8888-4888-8888-888888888821',
            transactionId: 'TX-UNMATCHED-01',
            amountVnd: 990_000,
          },
        });
        await flushMicrotasks();

        expect(notificationEventsFrom(sellerEvents)).toHaveLength(0);
        const accUnmatched = notificationEventsFrom(accountantEvents);
        expect(accUnmatched).toHaveLength(1);
        expect(accUnmatched[0]?.notification.topic).toBe(
          'sepay.unmatched_received',
        );
        expect(accUnmatched[0]?.uiSync?.syncAreas).toContain(
          SYNC_AREAS.COMMERCIAL_UNMATCHED,
        );

        await harness.workerBus.emitDomainSignal({
          dedupKey: 'bank-receipt:e2e-1',
          topic: COMMERCIAL_REALTIME_TOPICS.COMMERCIAL_BANK_RECEIPT_POSTED,
          tenantId: CANONICAL_TENANT_ID,
          payload: {
            invoiceId: '88888888-8888-4888-8888-888888888822',
            invoiceNumber: 'INV-MANUAL-02',
            amountVnd: 990_000,
            receiptId: '88888888-8888-4888-8888-888888888823',
          },
        });
        await flushMicrotasks();

        const sellerNotifs = notificationEventsFrom(sellerEvents);
        expect(sellerNotifs).toHaveLength(1);
        expect(sellerNotifs[0]?.notification.topic).toBe(
          'commercial.bank_receipt_posted',
        );
        expect(sellerNotifs[0]?.uiSync?.status).toBe('POSTED');
        expect(sellerNotifs[0]?.uiSync?.syncAreas).toContain(
          SYNC_AREAS.COMMERCIAL_ONBOARDING,
        );

        subSeller.unsubscribe();
        subAcc.unsubscribe();
      } finally {
        await harness.teardown();
      }
    });

    it('pushes commercial.contract_signed SignNow zero-reload close-modal ui_sync to Seller', async () => {
      const harness = await buildHarness();
      try {
        const seller = toAuthPrincipal(makeCanonicalPrincipal('SELLER_OWNER'));
        const admin = toAuthPrincipal(makeCanonicalPrincipal('ORCA_ADMIN'));
        const sellerEvents: MessageEvent[] = [];
        const adminEvents: MessageEvent[] = [];

        const subSeller = harness.streamController
          .stream(seller)
          .subscribe((evt) => sellerEvents.push(evt));
        const subAdmin = harness.streamController
          .stream(admin)
          .subscribe((evt) => adminEvents.push(evt));
        await flushMicrotasks();

        await harness.workerBus.emitDomainSignal({
          dedupKey: 'signnow:e2e-signed-1',
          topic: COMMERCIAL_REALTIME_TOPICS.COMMERCIAL_CONTRACT_SIGNED,
          tenantId: CANONICAL_TENANT_ID,
          payload: {
            contractId: '88888888-8888-4888-8888-888888888830',
          },
        });
        await flushMicrotasks();

        const sellerNotifs = notificationEventsFrom(sellerEvents);
        expect(sellerNotifs).toHaveLength(1);
        expect(sellerNotifs[0]?.notification.topic).toBe(
          'commercial.contract_signed',
        );
        expect(sellerNotifs[0]?.uiSync?.status).toBe('SIGNED');
        expect(sellerNotifs[0]?.uiSync?.meta).toMatchObject({
          shouldCloseSigningModal: true,
        });
        expect(sellerNotifs[0]?.uiSync?.syncAreas).toEqual(
          expect.arrayContaining([
            SYNC_AREAS.COMMERCIAL_ONBOARDING,
            SYNC_AREAS.COMMERCIAL_BILLING,
          ]),
        );

        const adminNotifs = notificationEventsFrom(adminEvents);
        expect(adminNotifs).toHaveLength(1);
        expect(adminNotifs[0]?.notification.topic).toBe(
          'commercial.contract_signed',
        );

        subSeller.unsubscribe();
        subAdmin.unsubscribe();
      } finally {
        await harness.teardown();
      }
    });
  });

  describe('Flows 1-3 Outbox Relay, Noise Filter, Isolation & Redaction', () => {
    it('relays Flows 1-3 via outbox wakeup and suppresses IN_TRANSIT noise while alerting DELIVERED/LOST', async () => {
      const harness = await buildHarness();
      try {
        const seller = toAuthPrincipal(makeCanonicalPrincipal('SELLER_OWNER'));
        const staff = toAuthPrincipal(
          makeCanonicalPrincipal('WAREHOUSE_STAFF'),
        );
        const peer = toAuthPrincipal(
          makeCanonicalPrincipal('WAREHOUSE_STAFF', {
            userId: '33333333-3333-4333-8333-333333333398',
          }),
        );
        const dispatcher = toAuthPrincipal(
          makeCanonicalPrincipal('OPS_DISPATCHER'),
        );

        const sellerEvents: MessageEvent[] = [];
        const staffEvents: MessageEvent[] = [];
        const peerEvents: MessageEvent[] = [];
        const dispatcherEvents: MessageEvent[] = [];

        const subSeller = harness.subscribeActor(seller, sellerEvents);
        const subStaff = harness.subscribeActor(staff, staffEvents);
        const subPeer = harness.subscribeActor(peer, peerEvents);
        const subDisp = harness.subscribeActor(dispatcher, dispatcherEvents);
        await flushMicrotasks();

        const outboxCol = harness.persistence.collection(
          COLLECTIONS.OUTBOX_EVENTS,
        );
        const eventsToInsert = [
          makeCanonicalOutboxEvent({
            id: '99999999-9999-4999-8999-999999999801',
            type: 'asn.arrived',
            tenantId: CANONICAL_TENANT_ID,
            warehouseId: CANONICAL_WAREHOUSE_ID,
            payload: { asnId: 'asn-e2e-1', asnCode: 'ASN-E2E-1' },
            createdAt: '2026-11-24T05:00:01.000Z',
          }),
          makeCanonicalOutboxEvent({
            id: '99999999-9999-4999-8999-999999999802',
            type: 'putaway.completed',
            tenantId: CANONICAL_TENANT_ID,
            warehouseId: CANONICAL_WAREHOUSE_ID,
            payload: { asnId: 'asn-e2e-1', sku: 'SKU-E2E-1', qty: 12 },
            createdAt: '2026-11-24T05:00:02.000Z',
          }),
          makeCanonicalOutboxEvent({
            id: '99999999-9999-4999-8999-999999999803',
            type: 'pick.wave_ready',
            ownerScope: 'PLATFORM',
            aggregateType: 'pick_wave',
            aggregateId: 'wave-e2e-1',
            warehouseId: CANONICAL_WAREHOUSE_ID,
            payload: {
              waveId: 'wave-e2e-1',
              waveCode: 'PICK-E2E-1',
              warehouseId: CANONICAL_WAREHOUSE_ID,
              recipientUserId: staff.userId,
              orderCount: 4,
            },
            createdAt: '2026-11-24T05:00:03.000Z',
          }),
          makeCanonicalOutboxEvent({
            id: '99999999-9999-4999-8999-999999999804',
            type: 'shipment.status_changed',
            tenantId: CANONICAL_TENANT_ID,
            warehouseId: CANONICAL_WAREHOUSE_ID,
            payload: {
              shipmentId: 'shp-noise-1',
              canonicalStatus: 'IN_TRANSIT',
            },
            createdAt: '2026-11-24T05:00:04.000Z',
          }),
          makeCanonicalOutboxEvent({
            id: '99999999-9999-4999-8999-999999999805',
            type: 'shipment.status_changed',
            tenantId: CANONICAL_TENANT_ID,
            warehouseId: CANONICAL_WAREHOUSE_ID,
            payload: { shipmentId: 'shp-ok-1', canonicalStatus: 'DELIVERED' },
            createdAt: '2026-11-24T05:00:05.000Z',
          }),
          makeCanonicalOutboxEvent({
            id: '99999999-9999-4999-8999-999999999806',
            type: 'shipment.status_changed',
            tenantId: CANONICAL_TENANT_ID,
            warehouseId: CANONICAL_WAREHOUSE_ID,
            payload: { shipmentId: 'shp-lost-1', canonicalStatus: 'LOST' },
            createdAt: '2026-11-24T05:00:06.000Z',
          }),
        ];
        for (const row of eventsToInsert) {
          await outboxCol.insert(row);
        }

        await harness.apiBus.publishWakeup('outbox_realtime');
        await new Promise((resolve) => setTimeout(resolve, 20));
        await flushMicrotasks();

        const sellerNotifs = notificationEventsFrom(sellerEvents);
        expect(sellerNotifs.map((n) => n.notification.topic)).toEqual([
          'asn.arrived',
          'putaway.completed',
          'shipment.status_changed',
          'shipment.status_changed',
        ]);
        const sellerShipmentStatuses = sellerNotifs
          .filter((n) => n.notification.topic === 'shipment.status_changed')
          .map((n) => n.uiSync?.status);
        expect(sellerShipmentStatuses).toEqual(['DELIVERED', 'LOST']);
        expect(
          uiSyncEventsFrom(sellerEvents).some((s) =>
            s.uiSync.syncAreas.includes('shipments.tracking'),
          ),
        ).toBe(true);

        const staffNotifs = notificationEventsFrom(staffEvents);
        expect(staffNotifs.map((n) => n.notification.topic)).toEqual([
          'pick.wave_ready',
        ]);

        expect(staffNotifs[0]?.notification.resourceId).toBe('wave-e2e-1');
        expect(notificationEventsFrom(peerEvents)).toEqual([]);

        const dispatcherNotifs = notificationEventsFrom(dispatcherEvents);
        expect(dispatcherNotifs).toHaveLength(1);
        expect(dispatcherNotifs[0]?.notification.severity).toBe('CRITICAL');
        expect(dispatcherNotifs[0]?.uiSync?.status).toBe('LOST');

        subSeller.unsubscribe();
        subStaff.unsubscribe();
        subPeer.unsubscribe();
        subDisp.unsubscribe();
      } finally {
        await harness.teardown();
      }
    });

    it('enforces tenant and warehouse isolation and redacts financial/PII params from WAREHOUSE_STAFF', async () => {
      const harness = await buildHarness();
      try {
        const sellerA = toAuthPrincipal(makeCanonicalPrincipal('SELLER_OWNER'));
        const sellerB = toAuthPrincipal(
          makeCanonicalPrincipal('SELLER_OWNER', {
            userId: '11111111-1111-4111-8111-111111111199',
            tenantId: CANONICAL_FOREIGN_TENANT_ID,
          }),
        );
        const staffA = toAuthPrincipal(
          makeCanonicalPrincipal('WAREHOUSE_STAFF'),
        );
        const staffB = toAuthPrincipal(
          makeCanonicalPrincipal('WAREHOUSE_STAFF', {
            userId: '33333333-3333-4333-8333-333333333399',
            warehouseIds: [CANONICAL_FOREIGN_WAREHOUSE_ID],
          }),
        );
        const managerA = toAuthPrincipal(
          makeCanonicalPrincipal('WAREHOUSE_MANAGER'),
        );

        const sellerBEvents: MessageEvent[] = [];
        const staffAEvents: MessageEvent[] = [];
        const staffBEvents: MessageEvent[] = [];

        const subSellerB = harness.streamController
          .stream(sellerB)
          .subscribe((evt) => sellerBEvents.push(evt));
        const subStaffA = harness.streamController
          .stream(staffA)
          .subscribe((evt) => staffAEvents.push(evt));
        const subStaffB = harness.streamController
          .stream(staffB)
          .subscribe((evt) => staffBEvents.push(evt));
        await flushMicrotasks();

        await harness.workerBus.emitDomainSignal({
          dedupKey: 'cancel:e2e-redact-1',
          topic: 'order.cancellation_requested',
          tenantId: CANONICAL_TENANT_ID,
          warehouseId: CANONICAL_WAREHOUSE_ID,
          payload: {
            orderId: 'ord-e2e-88',
            orderNumber: 'ORD-E2E-88',
            sku: 'SKU-E2E-88',
            qty: 2,
            amountVnd: 890_000,
            codAmount: 890_000,
            email: 'buyer@orca.test',
            phone: '0909998888',
            secret: 'whsec_test_123',
            token: 'tok_live_abc',
          },
        });
        await harness.workerBus.emitDomainSignal({
          dedupKey: 'payment:tenantA-only',
          topic: COMMERCIAL_REALTIME_TOPICS.COMMERCIAL_PAYMENT_POSTED,
          tenantId: CANONICAL_TENANT_ID,
          payload: {
            invoiceId: '88888888-8888-4888-8888-888888888855',
            invoiceNumber: 'INV-A-01',
            amountVnd: 1_000_000,
            receiptId: 'rec-A-01',
          },
        });
        await flushMicrotasks();

        // Cross-tenant & cross-warehouse SSE isolation
        expect(notificationEventsFrom(sellerBEvents)).toHaveLength(0);
        expect(notificationEventsFrom(staffBEvents)).toHaveLength(0);

        // Staff A SSE payload must be redacted
        const staffSse = notificationEventsFrom(staffAEvents);
        expect(staffSse).toHaveLength(1);
        const sseParams = staffSse[0]?.notification.params ?? {};
        expect(sseParams).toMatchObject({
          orderId: 'ord-e2e-88',
          orderNumber: 'ORD-E2E-88',
          sku: 'SKU-E2E-88',
          qty: 2,
        });
        for (const forbiddenKey of [
          'amountVnd',
          'codAmount',
          'email',
          'phone',
          'secret',
          'token',
        ]) {
          expect(sseParams[forbiddenKey]).toBeUndefined();
        }

        // Staff A REST list must also be redacted while manager preserves order details & tenant B cannot see or mark Tenant A notifications read
        const staffList = await harness.centerController.list(staffA);
        expect(staffList.items).toHaveLength(1);
        expect(staffList.items[0]?.params['codAmount']).toBeUndefined();
        expect(staffList.items[0]?.params['amountVnd']).toBeUndefined();
        expect(staffList.items[0]?.params['secret']).toBeUndefined();

        const managerList = await harness.centerController.list(managerA);
        expect(managerList.items).toHaveLength(1);

        const sellerAList = await harness.centerController.list(sellerA);
        expect(sellerAList.items).toHaveLength(1);
        const tenantANotifId = sellerAList.items[0]?.id;
        expect(tenantANotifId).toBeDefined();
        if (!tenantANotifId) throw new Error('Expected Tenant A notif id');

        const sellerBList = await harness.centerController.list(sellerB);
        expect(sellerBList.items).toHaveLength(0);
        await expect(
          harness.centerController.markRead(sellerB, tenantANotifId),
        ).rejects.toMatchObject({
          code: 'REALTIME.NOTIFICATION_NOT_FOUND',
        });

        const staffBList = await harness.centerController.list(staffB);
        expect(staffBList.items).toHaveLength(0);

        subSellerB.unsubscribe();
        subStaffA.unsubscribe();
        subStaffB.unsubscribe();
      } finally {
        await harness.teardown();
      }
    });

    it('permits unassigned WAREHOUSE_STAFF (warehouseIds=[]) via @AuthenticatedOnly and delivers platform_user.warehouses_assigned', async () => {
      const harness = await buildHarness();
      try {
        const unassignedStaff = toAuthPrincipal(
          makeCanonicalPrincipal('WAREHOUSE_STAFF', {
            userId: CANONICAL_WAREHOUSE_STAFF_ID,
            warehouseIds: [],
          }),
        );
        const otherStaff = toAuthPrincipal(
          makeCanonicalPrincipal('WAREHOUSE_STAFF', {
            userId: '33333333-3333-4333-8333-333333333388',
            warehouseIds: [],
          }),
        );

        const reflector = new Reflector();
        const iam = {
          authenticate: jest.fn().mockResolvedValue(unassignedStaff),
        } as unknown as IamService;
        const guard = new AuthGuard(reflector, iam);
        const request: {
          headers: { authorization?: string };
          params?: Record<string, string | undefined>;
          user?: AuthPrincipal;
        } = { headers: { authorization: 'Bearer valid-unassigned-staff' } };
        const canActivate = await guard.canActivate({
          getHandler: () => RealtimeStreamController.prototype.stream,
          getClass: () => RealtimeStreamController,
          switchToHttp: () => ({ getRequest: () => request }),
        } as unknown as ExecutionContext);
        expect(canActivate).toBe(true);

        const unassignedEvents: MessageEvent[] = [];
        const otherEvents: MessageEvent[] = [];
        const subTarget = harness.streamController
          .stream(unassignedStaff)
          .subscribe((evt) => unassignedEvents.push(evt));
        const subOther = harness.streamController
          .stream(otherStaff)
          .subscribe((evt) => otherEvents.push(evt));
        await flushMicrotasks();

        // Warehouse operational notification in WH-01 must NOT reach unassigned staff (warehouseIds: [])
        await harness.workerBus.emitDomainSignal({
          dedupKey: 'wh-only-op:e2e-1',
          topic: 'pick.wave_ready',
          tenantId: CANONICAL_TENANT_ID,
          warehouseId: CANONICAL_WAREHOUSE_ID,
          payload: { waveId: 'wave-99', orderCount: 3 },
        });

        // Personal warehouse assignment MUST reach unassignedStaff (recipientUserId match) with warehouses.assignments + auth.profile sync
        await harness.workerBus.emitDomainSignal({
          dedupKey: 'wh-assign:e2e-1',
          topic: COMMERCIAL_REALTIME_TOPICS.PLATFORM_USER_WAREHOUSES_ASSIGNED,
          tenantId: null,
          warehouseId: null,
          recipientUserId: unassignedStaff.userId,
          payload: {
            recipientUserId: unassignedStaff.userId,
            warehouseIds: [CANONICAL_WAREHOUSE_ID],
            warehouseCount: 1,
          },
        });
        await flushMicrotasks();

        const targetNotifs = notificationEventsFrom(unassignedEvents);
        expect(targetNotifs).toHaveLength(1);
        expect(targetNotifs[0]?.notification.topic).toBe(
          'platform_user.warehouses_assigned',
        );
        expect(targetNotifs[0]?.notification.resourceType).toBe(
          'platform_user',
        );
        expect(targetNotifs[0]?.uiSync?.syncAreas).toEqual(
          expect.arrayContaining([
            SYNC_AREAS.WAREHOUSES_ASSIGNMENTS,
            SYNC_AREAS.AUTH_PROFILE,
          ]),
        );
        expect(targetNotifs[0]?.uiSync?.meta).toMatchObject({
          refreshProfile: true,
        });

        expect(notificationEventsFrom(otherEvents)).toHaveLength(0);

        const targetRestList =
          await harness.centerController.list(unassignedStaff);
        expect(targetRestList.items.map((item) => item.topic)).toEqual([
          'platform_user.warehouses_assigned',
        ]);

        // Legacy/scope-mismatched roles still fail closed across all 7 ORCA roles baseline
        expect(ALL_ORCA_ROLES).toHaveLength(7);
        const legacyPrincipal: AuthPrincipal = {
          ...unassignedStaff,
          roles: ['TENANT_ADMIN'],
        };
        expect(() => harness.streamController.stream(legacyPrincipal)).toThrow(
          'Principal does not hold a valid ORCA realtime role.',
        );

        subTarget.unsubscribe();
        subOther.unsubscribe();
      } finally {
        await harness.teardown();
      }
    });
  });
});
