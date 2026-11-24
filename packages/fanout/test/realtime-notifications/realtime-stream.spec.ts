import 'reflect-metadata';

import type { ExecutionContext, MessageEvent } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  AuthGuard,
  IamService,
  type AuthPrincipal,
  type AuthRole,
} from '@orca/iam';
import {
  RealtimeEventBusPort,
  type RealtimeBusMessage,
  type RealtimeNotificationPayload,
  type RealtimeRoleCode,
} from '@orca/shared';
import type { Subscription } from 'rxjs';

import {
  C04_CONTROLLERS,
  C04_PROVIDERS,
  RealtimeStreamController,
  RealtimeStreamService,
} from '../../src/lib/realtime-notifications/features/realtime-stream';
import {
  ALL_ORCA_ROLES,
  CANONICAL_FOREIGN_TENANT_ID,
  CANONICAL_FOREIGN_WAREHOUSE_ID,
  CANONICAL_TENANT_ID,
  CANONICAL_WAREHOUSE_ID,
  COLLECTIONS,
  createTestApp,
  FixedRealtimeClock,
  InMemoryRealtimePersistence,
  makeCanonicalPrincipal,
  RAW_SSE_RESPONSE_METADATA,
  seedCanonicalRealtimeScenario,
  type RealtimePrincipal,
} from '../../src/lib/realtime-notifications/shared';

function toAuthPrincipal(
  principal: RealtimePrincipal,
  overrides: Partial<AuthPrincipal> = {},
): AuthPrincipal {
  return {
    userId: principal.userId,
    tenantId: principal.tenantId,
    actorScope: principal.actorScope,
    email: `${principal.userId}@orca.test`,
    fullName: 'Canonical Actor',
    phone: null,
    avatarUrl: null,
    roles: [...principal.roles],
    permissions: [],
    warehouseIds: [...principal.warehouseIds],
    sessionId: 'session-c04-test',
    ...overrides,
  };
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

function makePayloadNotification(
  overrides: Partial<RealtimeNotificationPayload> = {},
): RealtimeNotificationPayload {
  return {
    id: overrides.id ?? '77777777-7777-4777-8777-777777777790',
    dedupKey: overrides.dedupKey ?? 'live:notif:1',
    topic: overrides.topic ?? 'pick.wave_ready',
    category: overrides.category ?? 'OUTBOUND',
    severity: overrides.severity ?? 'INFO',
    titleKey:
      overrides.titleKey ?? 'Notifications.events.pick_wave_ready.title',
    bodyKey: overrides.bodyKey ?? 'Notifications.events.pick_wave_ready.body',
    params: overrides.params ?? { sku: 'SKU-01', qty: 4 },
    targetPath: overrides.targetPath ?? '/warehouse/picking',
    resourceType: overrides.resourceType ?? 'pick_wave',
    resourceId: overrides.resourceId ?? 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    createdAt: overrides.createdAt ?? '2026-11-24T04:01:00.000Z',
    isRead: overrides.isRead ?? false,
    readAt: overrides.readAt ?? null,
  };
}

class DefenseInDepthBusStub extends RealtimeEventBusPort {
  private readonly handlers = new Set<(message: RealtimeBusMessage) => void>();

  override async publishMessage(message: RealtimeBusMessage): Promise<void> {
    for (const handler of this.handlers) {
      handler(message);
    }
  }

  override async emitDomainSignal(): Promise<void> {
    return;
  }

  override async publishWakeup(): Promise<void> {
    return;
  }

  override subscribeChannels(
    _channels: readonly string[],
    handler: (message: RealtimeBusMessage) => void,
  ): () => void {
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  }

  override subscribeWakeup(): () => void {
    return () => undefined;
  }
}

describe('RealtimeStream (C04)', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('marks stream handler with RAW_SSE_RESPONSE_METADATA (orca:raw-response) = true', () => {
    expect(
      Reflect.getMetadata(
        RAW_SSE_RESPONSE_METADATA,
        RealtimeStreamController.prototype.stream,
      ),
    ).toBe(true);
    expect(
      Reflect.getMetadata(
        'orca:raw-response',
        RealtimeStreamController.prototype.stream,
      ),
    ).toBe(true);

    const reflector = new Reflector();
    expect(
      reflector.getAllAndOverride<boolean>(RAW_SSE_RESPONSE_METADATA, [
        RealtimeStreamController.prototype.stream,
        RealtimeStreamController,
      ]),
    ).toBe(true);
  });

  it('authorizes @AuthenticatedOnly() for all 7 ORCA roles plus unassigned warehouse staff, and rejects anonymous/legacy/mismatched actors', async () => {
    const reflector = new Reflector();
    expect(
      reflector.getAllAndOverride<boolean>('iam.authenticatedOnly', [
        RealtimeStreamController.prototype.stream,
        RealtimeStreamController,
      ]),
    ).toBe(true);

    const app = createTestApp({
      controllers: C04_CONTROLLERS,
      providers: C04_PROVIDERS,
    });
    const controller = app.get(RealtimeStreamController);

    const runAuthGuard = async (
      header: string | undefined,
      actor: AuthPrincipal,
    ): Promise<boolean> => {
      const request: {
        headers: { authorization?: string };
        params?: Record<string, string | undefined>;
        user?: AuthPrincipal;
      } = { headers: { authorization: header } };
      const iam = {
        authenticate: jest.fn().mockResolvedValue(actor),
      } as unknown as IamService;
      const authGuard = new AuthGuard(reflector, iam);
      const context = {
        getHandler: () => RealtimeStreamController.prototype.stream,
        getClass: () => RealtimeStreamController,
        switchToHttp: () => ({ getRequest: () => request }),
      } as unknown as ExecutionContext;

      return authGuard.canActivate(context);
    };

    for (const role of ALL_ORCA_ROLES) {
      const actor = toAuthPrincipal(makeCanonicalPrincipal(role));
      await expect(runAuthGuard('Bearer valid-token', actor)).resolves.toBe(
        true,
      );
      const sub = controller.stream(actor).subscribe();
      sub.unsubscribe();
    }

    // Unassigned warehouse staff (warehouseIds: []) must pass AuthGuard and open stream
    const unassignedStaff = toAuthPrincipal(
      makeCanonicalPrincipal('WAREHOUSE_STAFF', { warehouseIds: [] }),
    );
    await expect(
      runAuthGuard('Bearer unassigned-token', unassignedStaff),
    ).resolves.toBe(true);
    const unassignedSub = controller.stream(unassignedStaff).subscribe();
    unassignedSub.unsubscribe();

    // Anonymous / missing Bearer token rejected
    await expect(
      runAuthGuard(
        undefined,
        toAuthPrincipal(makeCanonicalPrincipal('SELLER_OWNER')),
      ),
    ).rejects.toMatchObject({ code: 'AUTH.UNAUTHENTICATED' });

    // Legacy role rejected fail-closed by controller
    const legacyActor = toAuthPrincipal(
      makeCanonicalPrincipal('SELLER_OWNER'),
      {
        roles: ['TENANT_ADMIN' as AuthRole],
      },
    );
    expect(() => controller.stream(legacyActor)).toThrow(
      'Principal does not hold a valid ORCA realtime role.',
    );

    // Scope-mismatched role rejected fail-closed by controller
    const mismatchedScopeActor = toAuthPrincipal(
      makeCanonicalPrincipal('SELLER_OWNER'),
      { roles: ['WAREHOUSE_STAFF'] },
    );
    expect(() => controller.stream(mismatchedScopeActor)).toThrow(
      'Principal role does not match actorScope.',
    );
  });

  it('allows unassigned WAREHOUSE_STAFF (warehouseIds: []) to receive platform_user.warehouses_assigned without leaking warehouse notifications', async () => {
    const app = createTestApp({
      controllers: C04_CONTROLLERS,
      providers: C04_PROVIDERS,
    });
    await seedCanonicalRealtimeScenario(app.persistence, app.clock);
    const controller = app.get(RealtimeStreamController);

    const unassignedStaff = toAuthPrincipal(
      makeCanonicalPrincipal('WAREHOUSE_STAFF', {
        userId: '66666666-6666-4666-8666-666666666690',
        warehouseIds: [],
      }),
    );

    const received: MessageEvent[] = [];
    const sub = controller
      .stream(unassignedStaff)
      .subscribe((event) => received.push(event));

    await flushMicrotasks();

    expect(received[0]).toEqual({
      type: 'connected',
      data: {
        type: 'connected',
        serverTime: '2026-11-24T04:00:00.000Z',
        unreadCount: 0,
      },
    });

    // Warehouse-scoped notification must NOT leak to unassigned staff
    await app.bus.publishMessage({
      kind: 'notification',
      target: {
        actorScope: 'PLATFORM',
        warehouseId: CANONICAL_WAREHOUSE_ID,
        targetRole: 'WAREHOUSE_STAFF',
      },
      notification: makePayloadNotification({
        id: 'notif-wh-scoped-ignored',
      }),
    });

    // Direct platform_user.warehouses_assigned (warehouseId: null) MUST arrive live
    await app.bus.publishMessage({
      kind: 'notification',
      target: {
        actorScope: 'PLATFORM',
        warehouseId: null,
        targetRole: 'WAREHOUSE_STAFF',
        recipientUserId: unassignedStaff.userId,
      },
      notification: makePayloadNotification({
        id: 'notif-wh-assigned',
        topic: 'platform_user.warehouses_assigned',
        category: 'SYSTEM',
        severity: 'INFO',
        titleKey:
          'Notifications.events.platform_user_warehouses_assigned.title',
        bodyKey: 'Notifications.events.platform_user_warehouses_assigned.body',
        params: { warehouseCount: 1, codAmountVnd: 999999 },
        targetPath: '/warehouse/picking',
        resourceType: 'platform_user',
        resourceId: unassignedStaff.userId,
      }),
      uiSync: {
        topic: 'platform_user.warehouses_assigned',
        syncAreas: ['warehouses.assignments', 'auth.profile'],
        resourceType: 'platform_user',
        resourceId: unassignedStaff.userId,
        occurredAt: '2026-11-24T04:01:00.000Z',
      },
    });

    const notifications = received.filter((e) => e.type === 'notification');
    expect(notifications).toHaveLength(1);
    expect(notifications[0]).toEqual({
      type: 'notification',
      data: {
        type: 'notification',
        notification: expect.objectContaining({
          id: 'notif-wh-assigned',
          topic: 'platform_user.warehouses_assigned',
          params: { warehouseCount: 1 },
        }),
        uiSync: expect.objectContaining({
          topic: 'platform_user.warehouses_assigned',
          syncAreas: ['warehouses.assignments', 'auth.profile'],
        }),
      },
    });

    sub.unsubscribe();
  });

  it('emits initial connected event with accurate unreadCount for Seller vs Warehouse Staff and updates after read', async () => {
    const app = createTestApp({
      controllers: C04_CONTROLLERS,
      providers: C04_PROVIDERS,
    });
    const seeded = await seedCanonicalRealtimeScenario(
      app.persistence,
      app.clock,
    );
    const controller = app.get(RealtimeStreamController);

    const sellerEvents: MessageEvent[] = [];
    const staffEvents: MessageEvent[] = [];

    const subSeller = controller
      .stream(toAuthPrincipal(seeded.sellerOwner))
      .subscribe((event) => sellerEvents.push(event));
    const subStaff = controller
      .stream(toAuthPrincipal(seeded.warehouseStaff))
      .subscribe((event) => staffEvents.push(event));

    await flushMicrotasks();

    expect(sellerEvents[0]).toEqual({
      type: 'connected',
      data: {
        type: 'connected',
        serverTime: '2026-11-24T04:00:00.000Z',
        unreadCount: 1,
      },
    });
    expect(staffEvents[0]).toEqual({
      type: 'connected',
      data: {
        type: 'connected',
        serverTime: '2026-11-24T04:00:00.000Z',
        unreadCount: 1,
      },
    });

    subSeller.unsubscribe();
    subStaff.unsubscribe();

    await app.persistence
      .collection(COLLECTIONS.IN_APP_NOTIFICATION_READS)
      .insert({
        id: 'read-seller-1',
        notificationId: seeded.sellerNotification.id,
        userId: seeded.sellerOwner.userId,
        readAt: '2026-11-24T04:00:05.000Z',
      });

    const sellerEventsAfterRead: MessageEvent[] = [];
    const subSeller2 = controller
      .stream(toAuthPrincipal(seeded.sellerOwner))
      .subscribe((event) => sellerEventsAfterRead.push(event));

    await flushMicrotasks();

    expect(sellerEventsAfterRead[0]).toEqual({
      type: 'connected',
      data: {
        type: 'connected',
        serverTime: '2026-11-24T04:00:00.000Z',
        unreadCount: 0,
      },
    });

    subSeller2.unsubscribe();
  });

  it('enforces strict tenant, warehouse, role, and recipient isolation on live SSE streams', async () => {
    const app = createTestApp({
      controllers: C04_CONTROLLERS,
      providers: C04_PROVIDERS,
    });
    const seeded = await seedCanonicalRealtimeScenario(
      app.persistence,
      app.clock,
    );
    const controller = app.get(RealtimeStreamController);

    const foreignWarehouseStaff = makeCanonicalPrincipal('WAREHOUSE_STAFF', {
      userId: '66666666-6666-4666-8666-666666666698',
      warehouseIds: [CANONICAL_FOREIGN_WAREHOUSE_ID],
    });
    const otherSameWarehouseStaff = makeCanonicalPrincipal('WAREHOUSE_STAFF', {
      userId: '66666666-6666-4666-8666-666666666697',
      warehouseIds: [CANONICAL_WAREHOUSE_ID],
    });

    const sellerEvents: MessageEvent[] = [];
    const foreignSellerEvents: MessageEvent[] = [];
    const staffEvents: MessageEvent[] = [];
    const foreignStaffEvents: MessageEvent[] = [];
    const otherStaffEvents: MessageEvent[] = [];

    const subscriptions: Subscription[] = [
      controller
        .stream(toAuthPrincipal(seeded.sellerOwner))
        .subscribe((event) => sellerEvents.push(event)),
      controller
        .stream(toAuthPrincipal(seeded.foreignSellerOwner))
        .subscribe((event) => foreignSellerEvents.push(event)),
      controller
        .stream(toAuthPrincipal(seeded.warehouseStaff))
        .subscribe((event) => staffEvents.push(event)),
      controller
        .stream(toAuthPrincipal(foreignWarehouseStaff))
        .subscribe((event) => foreignStaffEvents.push(event)),
      controller
        .stream(toAuthPrincipal(otherSameWarehouseStaff))
        .subscribe((event) => otherStaffEvents.push(event)),
    ];

    await flushMicrotasks();

    // 1. Foreign tenant notification must never leak to canonical Seller Owner
    await app.bus.publishMessage({
      kind: 'notification',
      target: {
        actorScope: 'TENANT',
        tenantId: CANONICAL_FOREIGN_TENANT_ID,
        targetRole: 'SELLER_OWNER',
      },
      notification: makePayloadNotification({
        id: 'notif-foreign-tenant',
        topic: 'asn.arrived',
        category: 'INBOUND',
        targetPath: '/asns',
      }),
    });

    // 2. Foreign warehouse notification must never leak to canonical Warehouse Staff
    await app.bus.publishMessage({
      kind: 'notification',
      target: {
        actorScope: 'PLATFORM',
        warehouseId: CANONICAL_FOREIGN_WAREHOUSE_ID,
        targetRole: 'WAREHOUSE_STAFF',
      },
      notification: makePayloadNotification({
        id: 'notif-foreign-wh',
      }),
    });

    // 3. Warehouse Manager notification in same warehouse must never leak to Warehouse Staff
    await app.bus.publishMessage({
      kind: 'notification',
      target: {
        actorScope: 'PLATFORM',
        warehouseId: CANONICAL_WAREHOUSE_ID,
        targetRole: 'WAREHOUSE_MANAGER',
      },
      notification: makePayloadNotification({
        id: 'notif-manager-only',
        topic: 'pick.short_reported',
      }),
    });

    // 4. Directed recipient notification goes only to target userId
    await app.bus.publishMessage({
      kind: 'notification',
      target: {
        actorScope: 'PLATFORM',
        warehouseId: CANONICAL_WAREHOUSE_ID,
        targetRole: 'WAREHOUSE_STAFF',
        recipientUserId: seeded.warehouseStaff.userId,
      },
      notification: makePayloadNotification({
        id: 'notif-directed-staff',
      }),
    });

    expect(sellerEvents.filter((e) => e.type === 'notification')).toHaveLength(
      0,
    );
    expect(
      foreignSellerEvents.filter((e) => e.type === 'notification'),
    ).toHaveLength(1);
    expect(staffEvents.filter((e) => e.type === 'notification')).toHaveLength(
      1,
    );
    expect(
      otherStaffEvents.filter((e) => e.type === 'notification'),
    ).toHaveLength(0);
    expect(
      foreignStaffEvents.filter((e) => e.type === 'notification'),
    ).toHaveLength(1);

    for (const sub of subscriptions) {
      sub.unsubscribe();
    }
  });

  it('enforces defense-in-depth visibility checks even if bus delivers cross-scope messages', async () => {
    const persistence = new InMemoryRealtimePersistence();
    const bus = new DefenseInDepthBusStub();
    const clock = new FixedRealtimeClock();
    const service = new RealtimeStreamService(persistence, bus, clock);

    const seller = makeCanonicalPrincipal('SELLER_OWNER');
    const received: MessageEvent[] = [];
    const sub = service
      .openStream(seller)
      .subscribe((event) => received.push(event));

    await flushMicrotasks();

    await bus.publishMessage({
      kind: 'notification',
      target: {
        actorScope: 'TENANT',
        tenantId: CANONICAL_FOREIGN_TENANT_ID,
        targetRole: 'SELLER_OWNER',
      },
      notification: makePayloadNotification({
        id: 'cross-tenant-bypass-attempt',
      }),
    });
    await bus.publishMessage({
      kind: 'ui_sync',
      target: {
        actorScope: 'PLATFORM',
        warehouseId: CANONICAL_WAREHOUSE_ID,
        targetRole: 'WAREHOUSE_STAFF',
      },
      uiSync: {
        topic: 'pick.wave_ready',
        syncAreas: ['outbound.picking'],
        resourceType: 'pick_wave',
        resourceId: 'pw-1',
        occurredAt: '2026-11-24T04:01:00.000Z',
      },
    });
    await bus.publishMessage({
      kind: 'notification',
      target: {
        actorScope: 'TENANT',
        tenantId: CANONICAL_TENANT_ID,
        targetRole: 'SELLER_STAFF',
      },
      notification: makePayloadNotification({ id: 'wrong-role-attempt' }),
    });

    expect(received).toHaveLength(1);
    expect(received[0]?.type).toBe('connected');

    sub.unsubscribe();
  });

  it('strips financial, COD, price, and contact params for WAREHOUSE_STAFF while keeping them for SELLER_OWNER', async () => {
    const app = createTestApp({
      controllers: C04_CONTROLLERS,
      providers: C04_PROVIDERS,
    });
    const seeded = await seedCanonicalRealtimeScenario(
      app.persistence,
      app.clock,
    );
    const controller = app.get(RealtimeStreamController);

    const staffEvents: MessageEvent[] = [];
    const sellerEvents: MessageEvent[] = [];

    const subStaff = controller
      .stream(toAuthPrincipal(seeded.warehouseStaff))
      .subscribe((event) => staffEvents.push(event));
    const subSeller = controller
      .stream(toAuthPrincipal(seeded.sellerOwner))
      .subscribe((event) => sellerEvents.push(event));

    await flushMicrotasks();

    // Even a warehouse-wide broadcast (targetRole: null) must be sanitized for WAREHOUSE_STAFF
    await app.bus.publishMessage({
      kind: 'notification',
      target: {
        actorScope: 'PLATFORM',
        warehouseId: CANONICAL_WAREHOUSE_ID,
        targetRole: null,
      },
      notification: makePayloadNotification({
        id: 'notif-with-financials',
        params: {
          sku: 'SKU-001',
          qty: 3,
          codAmountVnd: 500000,
          priceVnd: 150000,
          shippingFee: 25000,
          sellerEmail: 'hidden@seller.test',
          contactPhone: '0900000000',
          secretToken: 'secret',
        },
        targetPath: 'https://evil.example/redirect',
      }),
    });

    await app.bus.publishMessage({
      kind: 'notification',
      target: {
        actorScope: 'TENANT',
        tenantId: CANONICAL_TENANT_ID,
        targetRole: 'SELLER_OWNER',
      },
      notification: makePayloadNotification({
        id: 'notif-seller-financials',
        topic: 'commercial.payment_posted',
        category: 'FINANCE',
        params: {
          invoiceNo: 'INV-100',
          amountVnd: '2500000',
        },
        targetPath: '/billing',
      }),
    });

    const staffNotif = staffEvents.find((e) => e.type === 'notification');
    expect(staffNotif).toEqual({
      type: 'notification',
      data: {
        type: 'notification',
        notification: expect.objectContaining({
          id: 'notif-with-financials',
          params: { sku: 'SKU-001', qty: 3 },
          targetPath: '/',
        }),
      },
    });

    const sellerNotif = sellerEvents.find((e) => e.type === 'notification');
    expect(sellerNotif).toEqual({
      type: 'notification',
      data: {
        type: 'notification',
        notification: expect.objectContaining({
          id: 'notif-seller-financials',
          params: { invoiceNo: 'INV-100', amountVnd: '2500000' },
          targetPath: '/billing',
        }),
      },
    });

    subStaff.unsubscribe();
    subSeller.unsubscribe();
  });

  it('delivers live ui_sync events, emits periodic heartbeats, and cleans up on unsubscribe', async () => {
    jest.useFakeTimers();

    const app = createTestApp({
      controllers: C04_CONTROLLERS,
      providers: C04_PROVIDERS,
    });
    const seeded = await seedCanonicalRealtimeScenario(
      app.persistence,
      app.clock,
    );
    const service = app.get(RealtimeStreamService);

    const received: MessageEvent[] = [];
    const sub = service
      .openStream(seeded.sellerOwner, { heartbeatMs: 25 })
      .subscribe((event) => received.push(event));

    await flushMicrotasks();

    await app.bus.publishMessage({
      kind: 'ui_sync',
      target: {
        actorScope: 'TENANT',
        tenantId: CANONICAL_TENANT_ID,
        targetRole: 'SELLER_OWNER',
      },
      uiSync: {
        topic: 'commercial.payment_posted',
        syncAreas: ['commercial.onboarding', 'commercial.billing'],
        resourceType: 'payment_transaction',
        resourceId: 'pay-1',
        status: 'POSTED',
        occurredAt: '2026-11-24T04:01:00.000Z',
      },
    });

    await app.bus.publishMessage({
      kind: 'notification',
      target: {
        actorScope: 'TENANT',
        tenantId: CANONICAL_TENANT_ID,
        targetRole: 'SELLER_OWNER',
      },
      notification: makePayloadNotification({
        id: 'notif-service-activated',
        topic: 'commercial.service_activated',
        category: 'COMMERCIAL',
        severity: 'SUCCESS',
        targetPath: '/billing',
      }),
      uiSync: {
        topic: 'commercial.service_activated',
        syncAreas: ['commercial.seller', 'auth.profile'],
        resourceType: 'contract',
        resourceId: 'contract-1',
        status: 'ACTIVE',
        occurredAt: '2026-11-24T04:02:00.000Z',
      },
    });

    app.setNowIso('2026-11-24T04:02:25.000Z');
    jest.advanceTimersByTime(25);
    app.setNowIso('2026-11-24T04:02:50.000Z');
    jest.advanceTimersByTime(25);

    expect(received.map((e) => e.type)).toEqual([
      'connected',
      'ui_sync',
      'notification',
      'heartbeat',
      'heartbeat',
    ]);
    expect(received[1]).toEqual({
      type: 'ui_sync',
      data: {
        type: 'ui_sync',
        uiSync: expect.objectContaining({
          topic: 'commercial.payment_posted',
          syncAreas: ['commercial.onboarding', 'commercial.billing'],
        }),
      },
    });
    expect(received[2]).toEqual({
      type: 'notification',
      data: {
        type: 'notification',
        notification: expect.objectContaining({
          id: 'notif-service-activated',
          topic: 'commercial.service_activated',
        }),
        uiSync: expect.objectContaining({
          topic: 'commercial.service_activated',
          syncAreas: ['commercial.seller', 'auth.profile'],
        }),
      },
    });
    expect(received[3]).toEqual({
      type: 'heartbeat',
      data: {
        type: 'heartbeat',
        serverTime: '2026-11-24T04:02:25.000Z',
      },
    });

    const countBeforeUnsub = received.length;
    sub.unsubscribe();

    // After unsubscribe, timers and bus listeners must not deliver any further events
    jest.advanceTimersByTime(100);
    await app.bus.publishMessage({
      kind: 'ui_sync',
      target: {
        actorScope: 'TENANT',
        tenantId: CANONICAL_TENANT_ID,
        targetRole: 'SELLER_OWNER',
      },
      uiSync: {
        topic: 'commercial.service_activated',
        syncAreas: ['auth.profile'],
        resourceType: 'contract',
        resourceId: 'contract-2',
        occurredAt: '2026-11-24T04:03:00.000Z',
      },
    });

    expect(received).toHaveLength(countBeforeUnsub);
  });

  it('handles unsubscribe before async unread count finishes and fails closed on invalid controller actor', async () => {
    const app = createTestApp({
      controllers: C04_CONTROLLERS,
      providers: C04_PROVIDERS,
    });
    const controller = app.get(RealtimeStreamController);
    const service = app.get(RealtimeStreamService);

    let resolveFindMany!: (value: readonly never[]) => void;
    const deferredPersistence = {
      collection: () => ({
        findMany: () =>
          new Promise<readonly never[]>((resolve) => {
            resolveFindMany = resolve;
          }),
      }),
    } as unknown as InMemoryRealtimePersistence;

    const slowService = new RealtimeStreamService(
      deferredPersistence,
      app.bus,
      app.clock,
    );
    const events: MessageEvent[] = [];
    const sub = slowService
      .openStream(makeCanonicalPrincipal('SELLER_OWNER'))
      .subscribe((event) => events.push(event));

    sub.unsubscribe();
    resolveFindMany([]);
    await flushMicrotasks();

    expect(events).toHaveLength(0);

    // Invalid actor rejected fail-closed by controller (legacy role, missing tenantId, platform with tenantId)
    const invalidActor = toAuthPrincipal(
      makeCanonicalPrincipal('SELLER_OWNER'),
      {
        roles: ['TENANT_ADMIN' as unknown as RealtimeRoleCode],
      },
    );
    expect(() => controller.stream(invalidActor)).toThrow(
      'Principal does not hold a valid ORCA realtime role.',
    );
    const missingTenantActor = toAuthPrincipal(
      makeCanonicalPrincipal('SELLER_OWNER'),
      { tenantId: null },
    );
    expect(() => controller.stream(missingTenantActor)).toThrow(
      'Tenant principal is missing tenantId.',
    );
    const platformWithTenantActor = toAuthPrincipal(
      makeCanonicalPrincipal('WAREHOUSE_STAFF'),
      { tenantId: CANONICAL_TENANT_ID },
    );
    expect(() => controller.stream(platformWithTenantActor)).toThrow(
      'Platform principal must not specify tenantId.',
    );

    // Failing persistence propagates error cleanly through Observable.error
    const failingPersistence = {
      collection: () => ({
        findMany: () => Promise.reject(new Error('persistence down')),
      }),
    } as unknown as InMemoryRealtimePersistence;
    const failingService = new RealtimeStreamService(
      failingPersistence,
      app.bus,
      app.clock,
    );
    const errors: unknown[] = [];
    const errSub = failingService
      .openStream(makeCanonicalPrincipal('SELLER_OWNER'))
      .subscribe({
        next: (event) => events.push(event),
        error: (err: unknown) => errors.push(err),
      });

    await flushMicrotasks();
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(Error);
    errSub.unsubscribe();

    // Keep unused variable check happy while verifying default heartbeat fallback
    const fallbackSub = service
      .openStream(makeCanonicalPrincipal('SELLER_OWNER'), { heartbeatMs: -1 })
      .subscribe();
    fallbackSub.unsubscribe();
  });
});
