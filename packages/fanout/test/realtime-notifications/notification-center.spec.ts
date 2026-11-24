import 'reflect-metadata';

import { describe, expect, it, jest } from '@jest/globals';
import { RequestMethod, type ExecutionContext } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';

import {
  AuthGuard,
  IamService,
  type AuthPrincipal,
  type AuthRequest,
  type AuthRole,
} from '@orca/iam';

import {
  ALL_ORCA_ROLES,
  CANONICAL_FOREIGN_WAREHOUSE_ID,
  CANONICAL_TENANT_ID,
  CANONICAL_WAREHOUSE_ID,
  COLLECTIONS,
  RealtimeDomainError,
  createTestApp,
  makeCanonicalNotification,
  makeCanonicalPrincipal,
  seedCanonicalRealtimeScenario,
  type RealtimePrincipal,
} from '../../src/lib/realtime-notifications/shared';
import {
  C03_CONTROLLERS,
  C03_PROVIDERS,
  NotificationCenterController,
  NotificationCenterService,
  toRealtimePrincipal,
} from '../../src/lib/realtime-notifications/features/notification-center';

function buildAuthPrincipal(
  principal: RealtimePrincipal,
  extraRoles?: readonly AuthRole[],
): AuthPrincipal {
  return {
    userId: principal.userId,
    sessionId: '00000000-0000-4000-8000-000000000099',
    tenantId: principal.tenantId,
    actorScope: principal.actorScope,
    email: `${principal.userId}@orca.test`,
    fullName: 'Test Actor',
    phone: null,
    avatarUrl: null,
    roles: extraRoles ?? principal.roles,
    permissions: [],
    warehouseIds: principal.warehouseIds,
  };
}

function buildApp(nowIso = '2026-11-24T04:00:00.000Z') {
  const app = createTestApp({
    controllers: C03_CONTROLLERS,
    providers: C03_PROVIDERS,
    nowIso,
  });
  return {
    app,
    controller: app.get(NotificationCenterController),
    service: app.get(NotificationCenterService),
  };
}

describe('C03 NotificationCenterController & NotificationCenterService', () => {
  describe('route precedence and guard metadata', () => {
    it('declares static routes (unread-count, read-all) strictly before dynamic :id/read', () => {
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

      const routeMeta = routeMethods.map((name) => {
        const fn = Object.getOwnPropertyDescriptor(proto, name)
          ?.value as object;
        return {
          name,
          path: Reflect.getMetadata(PATH_METADATA, fn) as string,
          method: Reflect.getMetadata(METHOD_METADATA, fn) as RequestMethod,
        };
      });

      expect(routeMeta).toEqual([
        {
          name: 'getUnreadCount',
          path: 'unread-count',
          method: RequestMethod.GET,
        },
        { name: 'markAllRead', path: 'read-all', method: RequestMethod.POST },
        { name: 'list', path: '/', method: RequestMethod.GET },
        { name: 'markRead', path: ':id/read', method: RequestMethod.POST },
      ]);

      const unreadIndex = routeMethods.indexOf('getUnreadCount');
      const readAllIndex = routeMethods.indexOf('markAllRead');
      const dynamicIndex = routeMethods.indexOf('markRead');
      expect(unreadIndex).toBeLessThan(dynamicIndex);
      expect(readAllIndex).toBeLessThan(dynamicIndex);
    });

    it('allows all 7 ORCA roles including unassigned WAREHOUSE_STAFF via @AuthenticatedOnly() and fails closed on anonymous or invalid/legacy roles', async () => {
      const reflector = new Reflector();
      const authenticateMock =
        jest.fn<(token: string) => Promise<AuthPrincipal>>();
      const iam = { authenticate: authenticateMock } as unknown as IamService;
      const authGuard = new AuthGuard(reflector, iam);
      const proto = NotificationCenterController.prototype;
      const handlerNames = [
        'getUnreadCount',
        'markAllRead',
        'list',
        'markRead',
      ] as const;

      for (const methodName of handlerNames) {
        const handlerFn = Object.getOwnPropertyDescriptor(proto, methodName)
          ?.value as (...args: unknown[]) => unknown;

        const anonCtx = {
          getHandler: () => handlerFn,
          getClass: () => NotificationCenterController,
          switchToHttp: () => ({
            getRequest: () => ({ headers: {} }) as AuthRequest,
          }),
        } as unknown as ExecutionContext;
        await expect(authGuard.canActivate(anonCtx)).rejects.toMatchObject({
          code: 'AUTH.UNAUTHENTICATED',
        });

        for (const role of ALL_ORCA_ROLES) {
          const principal = buildAuthPrincipal(makeCanonicalPrincipal(role));
          authenticateMock.mockResolvedValue(principal);
          const req: AuthRequest = {
            headers: { authorization: 'Bearer valid-jwt' },
            params: {},
          };
          const ctx = {
            getHandler: () => handlerFn,
            getClass: () => NotificationCenterController,
            switchToHttp: () => ({ getRequest: () => req }),
          } as unknown as ExecutionContext;

          await expect(authGuard.canActivate(ctx)).resolves.toBe(true);
        }

        // Unassigned WAREHOUSE_STAFF (warehouseIds: []) must pass @AuthenticatedOnly()
        const unassignedStaff = buildAuthPrincipal(
          makeCanonicalPrincipal('WAREHOUSE_STAFF', { warehouseIds: [] }),
        );
        authenticateMock.mockResolvedValue(unassignedStaff);
        const unassignedReq: AuthRequest = {
          headers: { authorization: 'Bearer unassigned-staff-jwt' },
          params: {},
        };
        const unassignedCtx = {
          getHandler: () => handlerFn,
          getClass: () => NotificationCenterController,
          switchToHttp: () => ({ getRequest: () => unassignedReq }),
        } as unknown as ExecutionContext;

        await expect(authGuard.canActivate(unassignedCtx)).resolves.toBe(true);
      }

      // Controller fails closed with 403 REALTIME.FORBIDDEN on legacy/invalid/mismatched roles
      const { app, controller } = buildApp();
      const seeded = await seedCanonicalRealtimeScenario(
        app.persistence,
        app.clock,
      );
      const unassignedStaff = makeCanonicalPrincipal('WAREHOUSE_STAFF', {
        warehouseIds: [],
      });
      const assignedNotice = makeCanonicalNotification({
        id: '77777777-7777-4777-8777-777777777777',
        dedupKey: `platform_user.warehouses_assigned:${unassignedStaff.userId}`,
        topic: 'platform_user.warehouses_assigned',
        category: 'SYSTEM',
        severity: 'INFO',
        actorScope: 'PLATFORM',
        tenantId: null,
        warehouseId: null,
        targetRole: 'WAREHOUSE_STAFF',
        recipientUserId: unassignedStaff.userId,
        targetPath: '/warehouse',
        createdAt: '2026-11-24T04:05:00.000Z',
      });
      await app.persistence
        .collection(COLLECTIONS.IN_APP_NOTIFICATIONS)
        .insert(assignedNotice);

      // Unassigned WAREHOUSE_STAFF sees platform_user.warehouses_assigned but NOT warehouse-scoped notifications
      const unassignedActor = buildAuthPrincipal(unassignedStaff);
      const unassignedList = await controller.list(unassignedActor, {});
      expect(unassignedList.items.map((item) => item.id)).toEqual([
        assignedNotice.id,
      ]);
      expect(unassignedList.unreadCount).toBe(1);

      const legacyActors: readonly AuthPrincipal[] = [
        buildAuthPrincipal(makeCanonicalPrincipal('ORCA_ADMIN'), [
          'SUPER_ADMIN',
        ]),
        buildAuthPrincipal(makeCanonicalPrincipal('SELLER_OWNER'), [
          'TENANT_ADMIN',
        ]),
        buildAuthPrincipal(makeCanonicalPrincipal('SELLER_OWNER'), []),
        buildAuthPrincipal(makeCanonicalPrincipal('SELLER_OWNER'), [
          'ORCA_ADMIN',
        ]),
        buildAuthPrincipal(
          makeCanonicalPrincipal('SELLER_OWNER', { tenantId: null }),
          ['SELLER_OWNER'],
        ),
      ];

      for (const badActor of legacyActors) {
        await expect(controller.getUnreadCount(badActor)).rejects.toMatchObject(
          {
            statusCode: 403,
            code: 'REALTIME.FORBIDDEN',
          },
        );
        await expect(controller.list(badActor, {})).rejects.toMatchObject({
          statusCode: 403,
          code: 'REALTIME.FORBIDDEN',
        });
        await expect(
          controller.markRead(badActor, seeded.sellerNotification.id),
        ).rejects.toMatchObject({
          statusCode: 403,
          code: 'REALTIME.FORBIDDEN',
        });
        await expect(controller.markAllRead(badActor)).rejects.toMatchObject({
          statusCode: 403,
          code: 'REALTIME.FORBIDDEN',
        });
      }
    });

    it('converts AuthPrincipal to RealtimePrincipal fail-closed', () => {
      const seller = makeCanonicalPrincipal('SELLER_OWNER');
      expect(
        toRealtimePrincipal(
          buildAuthPrincipal(seller, ['SELLER_OWNER', 'TENANT_ADMIN']),
        ),
      ).toEqual({
        userId: seller.userId,
        actorScope: 'TENANT',
        tenantId: CANONICAL_TENANT_ID,
        roles: ['SELLER_OWNER'],
        warehouseIds: [],
      });

      expect(() =>
        toRealtimePrincipal(buildAuthPrincipal(seller, ['TENANT_ADMIN'])),
      ).toThrow(RealtimeDomainError);

      expect(() =>
        toRealtimePrincipal(
          buildAuthPrincipal({ ...seller, tenantId: null }, ['SELLER_OWNER']),
        ),
      ).toThrow(RealtimeDomainError);
    });
  });

  describe('tenant, warehouse, role, and recipient isolation', () => {
    it('isolates notifications strictly across tenants, warehouses, roles, and recipients', async () => {
      const { app, controller, service } = buildApp();
      const seeded = await seedCanonicalRealtimeScenario(
        app.persistence,
        app.clock,
      );

      const sellerList = await controller.list(
        buildAuthPrincipal(seeded.sellerOwner),
        {},
      );
      expect(sellerList.unreadCount).toBe(1);
      expect(sellerList.items.map((i) => i.id)).toEqual([
        seeded.sellerNotification.id,
      ]);

      const foreignList = await controller.list(
        buildAuthPrincipal(seeded.foreignSellerOwner),
        {},
      );
      expect(foreignList.unreadCount).toBe(1);
      expect(foreignList.items.map((i) => i.id)).toEqual([
        seeded.foreignSellerNotification.id,
      ]);

      const staffList = await service.list(seeded.warehouseStaff);
      expect(staffList.unreadCount).toBe(1);
      expect(staffList.items.map((i) => i.id)).toEqual([
        seeded.warehouseStaffNotification.id,
      ]);

      const managerList = await service.list(seeded.warehouseManager);
      expect(managerList.unreadCount).toBe(1);
      expect(managerList.items.map((i) => i.id)).toEqual([
        seeded.warehouseManagerNotification.id,
      ]);

      const accountantList = await service.list(seeded.accountant);
      expect(accountantList.unreadCount).toBe(1);
      expect(accountantList.items.map((i) => i.id)).toEqual([
        seeded.accountantNotification.id,
      ]);

      const foreignWhStaff = makeCanonicalPrincipal('WAREHOUSE_STAFF', {
        userId: '66666666-6666-4666-8666-666666666698',
        warehouseIds: [CANONICAL_FOREIGN_WAREHOUSE_ID],
      });
      const foreignWhList = await service.list(foreignWhStaff);
      expect(foreignWhList.unreadCount).toBe(0);
      expect(foreignWhList.items).toEqual([]);

      // Direct recipientUserId visibility
      const directStaffNotif = makeCanonicalNotification({
        id: '77777777-7777-4777-8777-777777777720',
        dedupKey: 'direct:staff:1',
        actorScope: 'PLATFORM',
        tenantId: null,
        warehouseId: CANONICAL_WAREHOUSE_ID,
        targetRole: 'WAREHOUSE_STAFF',
        recipientUserId: seeded.warehouseStaff.userId,
        createdAt: '2026-11-24T04:01:00.000Z',
      });
      await app.persistence
        .collection(COLLECTIONS.IN_APP_NOTIFICATIONS)
        .insert(directStaffNotif);

      const otherWhStaff = makeCanonicalPrincipal('WAREHOUSE_STAFF', {
        userId: '66666666-6666-4666-8666-666666666697',
      });
      const targetedOwnerList = await service.list(seeded.warehouseStaff);
      expect(targetedOwnerList.items.map((i) => i.id)).toEqual([
        directStaffNotif.id,
        seeded.warehouseStaffNotification.id,
      ]);
      const otherStaffList = await service.list(otherWhStaff);
      expect(otherStaffList.items.map((i) => i.id)).toEqual([
        seeded.warehouseStaffNotification.id,
      ]);
    });

    it('returns 404 REALTIME.NOTIFICATION_NOT_FOUND when marking foreign or missing notification as read', async () => {
      const { app, controller } = buildApp();
      const seeded = await seedCanonicalRealtimeScenario(
        app.persistence,
        app.clock,
      );

      // Cross-tenant attempt
      await expect(
        controller.markRead(
          buildAuthPrincipal(seeded.sellerOwner),
          seeded.foreignSellerNotification.id,
        ),
      ).rejects.toMatchObject({
        statusCode: 404,
        code: 'REALTIME.NOTIFICATION_NOT_FOUND',
      });

      // Cross-role attempt (warehouse staff cannot mark warehouse manager notification)
      await expect(
        controller.markRead(
          buildAuthPrincipal(seeded.warehouseStaff),
          seeded.warehouseManagerNotification.id,
        ),
      ).rejects.toMatchObject({
        statusCode: 404,
        code: 'REALTIME.NOTIFICATION_NOT_FOUND',
      });

      // Cross-warehouse attempt
      const foreignWhStaff = makeCanonicalPrincipal('WAREHOUSE_STAFF', {
        userId: '66666666-6666-4666-8666-666666666698',
        warehouseIds: [CANONICAL_FOREIGN_WAREHOUSE_ID],
      });
      await expect(
        controller.markRead(
          buildAuthPrincipal(foreignWhStaff),
          seeded.warehouseStaffNotification.id,
        ),
      ).rejects.toMatchObject({
        statusCode: 404,
        code: 'REALTIME.NOTIFICATION_NOT_FOUND',
      });

      // Missing ID
      await expect(
        controller.markRead(
          buildAuthPrincipal(seeded.sellerOwner),
          '77777777-7777-4777-8777-777777777799',
        ),
      ).rejects.toMatchObject({
        statusCode: 404,
        code: 'REALTIME.NOTIFICATION_NOT_FOUND',
      });
    });
  });

  describe('role-based parameter redaction', () => {
    it('redacts financial, COD, price, and contact params for WAREHOUSE_STAFF', async () => {
      const { app, service } = buildApp();
      const staff = makeCanonicalPrincipal('WAREHOUSE_STAFF');
      const accountant = makeCanonicalPrincipal('ORCA_ACCOUNTANT');

      await app.persistence.collection(COLLECTIONS.IN_APP_NOTIFICATIONS).insert(
        makeCanonicalNotification({
          id: '77777777-7777-4777-8777-777777777730',
          dedupKey: 'sensitive:wh-staff',
          actorScope: 'PLATFORM',
          tenantId: null,
          warehouseId: CANONICAL_WAREHOUSE_ID,
          targetRole: 'WAREHOUSE_STAFF',
          params: {
            sku: 'SKU-ABC',
            qty: 4,
            codAmountVnd: 750000,
            priceVnd: 150000,
            shippingFee: 25000,
            sellerEmail: 'hidden@seller.vn',
            customerPhone: '0901234567',
            apiSecret: 'whsec_123',
          },
        }),
      );
      await app.persistence.collection(COLLECTIONS.IN_APP_NOTIFICATIONS).insert(
        makeCanonicalNotification({
          id: '77777777-7777-4777-8777-777777777731',
          dedupKey: 'sensitive:accountant',
          actorScope: 'PLATFORM',
          tenantId: null,
          warehouseId: null,
          targetRole: 'ORCA_ACCOUNTANT',
          params: {
            invoiceNo: 'INV-009',
            amountVnd: 1500000,
          },
        }),
      );

      const staffRes = await service.list(staff);
      expect(staffRes.items).toHaveLength(1);
      expect(staffRes.items[0]?.params).toEqual({ sku: 'SKU-ABC', qty: 4 });

      const accountantRes = await service.list(accountant);
      expect(accountantRes.items).toHaveLength(1);
      expect(accountantRes.items[0]?.params).toEqual({
        invoiceNo: 'INV-009',
        amountVnd: 1500000,
      });
    });
  });

  describe('deterministic sorting, cursor pagination, filtering, and validation', () => {
    it('sorts deterministically DESC by (createdAt, id) and paginates via opaque cursor', async () => {
      const { app, controller } = buildApp();
      const sellerOwner = makeCanonicalPrincipal('SELLER_OWNER');
      const actor = buildAuthPrincipal(sellerOwner);
      const col = app.persistence.collection(COLLECTIONS.IN_APP_NOTIFICATIONS);

      // Insert out of order, including identical createdAt tie-breaker
      await col.insert(
        makeCanonicalNotification({
          id: '77777777-7777-4777-8777-777777777701',
          dedupKey: 'k1',
          category: 'INBOUND',
          createdAt: '2026-11-24T04:00:00.000Z',
        }),
      );
      await col.insert(
        makeCanonicalNotification({
          id: '77777777-7777-4777-8777-777777777703',
          dedupKey: 'k3',
          category: 'COMMERCIAL',
          createdAt: '2026-11-24T04:01:00.000Z',
        }),
      );
      await col.insert(
        makeCanonicalNotification({
          id: '77777777-7777-4777-8777-777777777702',
          dedupKey: 'k2',
          category: 'INBOUND',
          createdAt: '2026-11-24T04:01:00.000Z',
        }),
      );

      const p1 = await controller.list(actor, { limit: '1' });
      expect(p1.unreadCount).toBe(3);
      expect(p1.items.map((i) => i.id)).toEqual([
        '77777777-7777-4777-8777-777777777703',
      ]);
      expect(p1.pagination).toEqual({
        limit: 1,
        hasNext: true,
        nextCursor: expect.any(String),
      });

      const p2 = await controller.list(actor, {
        limit: '1',
        cursor: p1.pagination.nextCursor ?? undefined,
      });
      expect(p2.items.map((i) => i.id)).toEqual([
        '77777777-7777-4777-8777-777777777702',
      ]);
      expect(p2.pagination.hasNext).toBe(true);

      const p3 = await controller.list(actor, {
        limit: '1',
        cursor: p2.pagination.nextCursor ?? undefined,
      });
      expect(p3.items.map((i) => i.id)).toEqual([
        '77777777-7777-4777-8777-777777777701',
      ]);
      expect(p3.pagination).toEqual({
        limit: 1,
        hasNext: false,
        nextCursor: null,
      });

      // Category filter preserves global unreadCount while filtering items
      const inboundOnly = await controller.list(actor, { category: 'INBOUND' });
      expect(inboundOnly.unreadCount).toBe(3);
      expect(inboundOnly.items.map((i) => i.id)).toEqual([
        '77777777-7777-4777-8777-777777777702',
        '77777777-7777-4777-8777-777777777701',
      ]);

      // Mark middle item read and test unreadOnly=true
      await controller.markRead(actor, '77777777-7777-4777-8777-777777777702');
      const unreadList = await controller.list(actor, { unreadOnly: 'true' });
      expect(unreadList.unreadCount).toBe(2);
      expect(unreadList.items.map((i) => i.id)).toEqual([
        '77777777-7777-4777-8777-777777777703',
        '77777777-7777-4777-8777-777777777701',
      ]);
    });

    it('rejects invalid query params (limit, category, unreadOnly, cursor) with 400 REALTIME.INVALID_QUERY', async () => {
      const { controller, service } = buildApp();
      const principal = makeCanonicalPrincipal('SELLER_OWNER');
      const actor = buildAuthPrincipal(principal);

      const badControllerQueries: ReadonlyArray<
        Record<string, string | undefined>
      > = [
        { limit: '0' },
        { limit: '101' },
        { limit: '1.5' },
        { limit: 'abc' },
        { limit: '' },
        { category: 'UNKNOWN_CATEGORY' },
        { category: '' },
        { unreadOnly: 'yes' },
        { cursor: '' },
        { cursor: 'not-valid-base64-json' },
        {
          cursor: Buffer.from('{"v":1,"createdAt":"bad","id":"bad"}').toString(
            'base64url',
          ),
        },
      ];

      for (const query of badControllerQueries) {
        await expect(controller.list(actor, query)).rejects.toMatchObject({
          statusCode: 400,
          code: 'REALTIME.INVALID_QUERY',
        });
      }

      await expect(service.list(principal, { limit: 0 })).rejects.toMatchObject(
        {
          statusCode: 400,
          code: 'REALTIME.INVALID_QUERY',
        },
      );
      await expect(
        service.list(principal, { limit: 101 }),
      ).rejects.toMatchObject({
        statusCode: 400,
        code: 'REALTIME.INVALID_QUERY',
      });
      await expect(
        service.list(principal, { limit: Number.NaN }),
      ).rejects.toMatchObject({
        statusCode: 400,
        code: 'REALTIME.INVALID_QUERY',
      });
    });
  });

  describe('idempotent markRead and scoped markAllRead', () => {
    it('keeps read receipts idempotent per user without affecting other users or tenants', async () => {
      const { app, controller } = buildApp('2026-11-24T04:05:00.000Z');
      const seeded = await seedCanonicalRealtimeScenario(
        app.persistence,
        app.clock,
      );

      // Add a second notification for the same tenant (role-neutral for owner & staff)
      const sharedTenantNotif = makeCanonicalNotification({
        id: '77777777-7777-4777-8777-777777777750',
        dedupKey: 'shared-tenant:1',
        targetRole: null,
        createdAt: '2026-11-24T04:02:00.000Z',
      });
      await app.persistence
        .collection(COLLECTIONS.IN_APP_NOTIFICATIONS)
        .insert(sharedTenantNotif);

      const ownerActor = buildAuthPrincipal(seeded.sellerOwner);
      const secondOwnerActor = buildAuthPrincipal(
        makeCanonicalPrincipal('SELLER_OWNER', {
          userId: '55555555-5555-4555-8555-555555555588',
        }),
      );

      expect(await controller.getUnreadCount(ownerActor)).toEqual({
        unreadCount: 2,
      });
      expect(await controller.getUnreadCount(secondOwnerActor)).toEqual({
        unreadCount: 2,
      });

      const firstMark = await controller.markRead(
        ownerActor,
        seeded.sellerNotification.id,
      );
      expect(firstMark).toEqual({
        id: seeded.sellerNotification.id,
        readAt: '2026-11-24T04:05:00.000Z',
        unreadCount: 1,
      });

      // Advance clock and replay markRead — readAt must remain the original timestamp
      app.setNowIso('2026-11-24T04:10:00.000Z');
      const replayMark = await controller.markRead(
        ownerActor,
        seeded.sellerNotification.id,
      );
      expect(replayMark).toEqual({
        id: seeded.sellerNotification.id,
        readAt: '2026-11-24T04:05:00.000Z',
        unreadCount: 1,
      });

      // Second owner in same tenant still sees 2 unread
      expect(await controller.getUnreadCount(secondOwnerActor)).toEqual({
        unreadCount: 2,
      });

      // markAllRead for first owner only marks remaining 1 visible item
      const markAllRes = await controller.markAllRead(ownerActor);
      expect(markAllRes).toEqual({ markedCount: 1, unreadCount: 0 });
      expect(await controller.getUnreadCount(ownerActor)).toEqual({
        unreadCount: 0,
      });

      // Replay markAllRead returns markedCount: 0
      expect(await controller.markAllRead(ownerActor)).toEqual({
        markedCount: 0,
        unreadCount: 0,
      });

      // Other users/tenants remain completely untouched
      expect(await controller.getUnreadCount(secondOwnerActor)).toEqual({
        unreadCount: 2,
      });
      expect(
        await controller.getUnreadCount(
          buildAuthPrincipal(seeded.foreignSellerOwner),
        ),
      ).toEqual({ unreadCount: 1 });
      expect(
        await controller.getUnreadCount(
          buildAuthPrincipal(seeded.warehouseStaff),
        ),
      ).toEqual({ unreadCount: 1 });
    });

    it('supports optional beforeIso cutoff in markAllRead and works without optional DI clock', async () => {
      const { app } = buildApp();
      const seller = makeCanonicalPrincipal('SELLER_OWNER');
      const col = app.persistence.collection(COLLECTIONS.IN_APP_NOTIFICATIONS);

      await col.insert(
        makeCanonicalNotification({
          id: '77777777-7777-4777-8777-777777777761',
          dedupKey: 'cutoff-1',
          createdAt: '2026-11-24T03:00:00.000Z',
        }),
      );
      await col.insert(
        makeCanonicalNotification({
          id: '77777777-7777-4777-8777-777777777762',
          dedupKey: 'cutoff-2',
          createdAt: '2026-11-24T05:00:00.000Z',
        }),
      );

      // Construct directly with only persistence (optional _bus & clock omitted)
      const standaloneService = new NotificationCenterService(app.persistence);
      const res = await standaloneService.markAllRead(
        seller,
        '2026-11-24T04:00:00.000Z',
      );
      expect(res).toEqual({ markedCount: 1, unreadCount: 1 });

      const remaining = await standaloneService.list(seller, {
        unreadOnly: true,
      });
      expect(remaining.items.map((i) => i.id)).toEqual([
        '77777777-7777-4777-8777-777777777762',
      ]);
    });
  });
});
