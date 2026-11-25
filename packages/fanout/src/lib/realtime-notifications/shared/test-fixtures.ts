import type { RealtimeRoleCode } from '@orca/shared';

import {
  COLLECTIONS,
  type ContentPersistence,
  type InAppNotificationDoc,
  type OutboxEventDoc,
  type RealtimeClockPort,
  type RealtimePrincipal,
} from './entities';

export const CANONICAL_TENANT_ID = '11111111-1111-4111-8111-111111111111';
export const CANONICAL_FOREIGN_TENANT_ID =
  '22222222-2222-4222-8222-222222222222';
export const CANONICAL_WAREHOUSE_ID = '33333333-3333-4333-8333-333333333333';
export const CANONICAL_FOREIGN_WAREHOUSE_ID =
  '44444444-4444-4444-8444-444444444444';
export const CANONICAL_SELLER_OWNER_ID = '55555555-5555-4555-8555-555555555555';
export const CANONICAL_SELLER_STAFF_ID = '55555555-5555-4555-8555-555555555556';
export const CANONICAL_WAREHOUSE_MANAGER_ID =
  '66666666-6666-4666-8666-666666666661';
export const CANONICAL_WAREHOUSE_STAFF_ID =
  '66666666-6666-4666-8666-666666666662';
export const CANONICAL_OPS_DISPATCHER_ID =
  '66666666-6666-4666-8666-666666666663';
export const CANONICAL_ACCOUNTANT_ID = '66666666-6666-4666-8666-666666666664';
export const CANONICAL_ADMIN_ID = '66666666-6666-4666-8666-666666666665';

const DEFAULT_USER_IDS: Readonly<Record<RealtimeRoleCode, string>> = {
  SELLER_OWNER: CANONICAL_SELLER_OWNER_ID,
  SELLER_STAFF: CANONICAL_SELLER_STAFF_ID,
  WAREHOUSE_MANAGER: CANONICAL_WAREHOUSE_MANAGER_ID,
  WAREHOUSE_STAFF: CANONICAL_WAREHOUSE_STAFF_ID,
  OPS_DISPATCHER: CANONICAL_OPS_DISPATCHER_ID,
  ORCA_ACCOUNTANT: CANONICAL_ACCOUNTANT_ID,
  ORCA_ADMIN: CANONICAL_ADMIN_ID,
};

export function makeCanonicalPrincipal(
  role: RealtimeRoleCode = 'SELLER_OWNER',
  overrides: Partial<RealtimePrincipal> = {},
): RealtimePrincipal {
  const isTenant = role === 'SELLER_OWNER' || role === 'SELLER_STAFF';
  return {
    userId: overrides.userId ?? DEFAULT_USER_IDS[role],
    actorScope: overrides.actorScope ?? (isTenant ? 'TENANT' : 'PLATFORM'),
    tenantId:
      overrides.tenantId !== undefined
        ? overrides.tenantId
        : isTenant
          ? CANONICAL_TENANT_ID
          : null,
    roles: overrides.roles ?? [role],
    warehouseIds:
      overrides.warehouseIds ??
      (isTenant || role === 'ORCA_ADMIN' || role === 'ORCA_ACCOUNTANT'
        ? []
        : [CANONICAL_WAREHOUSE_ID]),
  };
}

export function makeCanonicalNotification(
  overrides: Partial<InAppNotificationDoc> = {},
): InAppNotificationDoc {
  const actorScope = overrides.actorScope ?? 'TENANT';
  return {
    id: overrides.id ?? '77777777-7777-4777-8777-777777777701',
    dedupKey:
      overrides.dedupKey ??
      'commercial.service_activated:11111111-1111-4111-8111-111111111111:SELLER_OWNER',
    topic: overrides.topic ?? 'commercial.service_activated',
    category: overrides.category ?? 'COMMERCIAL',
    severity: overrides.severity ?? 'SUCCESS',
    actorScope,
    tenantId:
      overrides.tenantId !== undefined
        ? overrides.tenantId
        : actorScope === 'TENANT'
          ? CANONICAL_TENANT_ID
          : null,
    warehouseId:
      overrides.warehouseId !== undefined
        ? overrides.warehouseId
        : actorScope === 'PLATFORM'
          ? CANONICAL_WAREHOUSE_ID
          : null,
    targetRole:
      overrides.targetRole !== undefined
        ? overrides.targetRole
        : actorScope === 'TENANT'
          ? 'SELLER_OWNER'
          : 'WAREHOUSE_MANAGER',
    recipientUserId: overrides.recipientUserId ?? null,
    titleKey:
      overrides.titleKey ??
      'Notifications.events.commercial_service_activated.title',
    bodyKey:
      overrides.bodyKey ??
      'Notifications.events.commercial_service_activated.body',
    params: overrides.params ?? { tenantId: CANONICAL_TENANT_ID },
    targetPath: overrides.targetPath ?? '/billing',
    resourceType: overrides.resourceType ?? 'contract',
    resourceId: overrides.resourceId ?? '88888888-8888-4888-8888-888888888801',
    createdAt: overrides.createdAt ?? '2026-11-24T04:00:00.000Z',
  };
}

export function makeCanonicalOutboxEvent(
  overrides: Partial<OutboxEventDoc> = {},
): OutboxEventDoc {
  const ownerScope = overrides.ownerScope ?? 'TENANT';
  return {
    id: overrides.id ?? '99999999-9999-4999-8999-999999999901',
    tenantId:
      overrides.tenantId !== undefined
        ? overrides.tenantId
        : ownerScope === 'TENANT'
          ? CANONICAL_TENANT_ID
          : null,
    warehouseId:
      overrides.warehouseId !== undefined
        ? overrides.warehouseId
        : CANONICAL_WAREHOUSE_ID,
    ownerScope,
    aggregateType: overrides.aggregateType ?? 'asn',
    aggregateId:
      overrides.aggregateId ?? 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    type: overrides.type ?? 'asn.arrived',
    payload: overrides.payload ?? {
      version: 1,
      asnId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      asnCode: 'ASN-2026-001',
      receiptId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    },
    createdAt: overrides.createdAt ?? '2026-11-24T04:00:00.000Z',
  };
}

export interface SeededRealtimeScenario {
  readonly sellerOwner: RealtimePrincipal;
  readonly foreignSellerOwner: RealtimePrincipal;
  readonly warehouseStaff: RealtimePrincipal;
  readonly warehouseManager: RealtimePrincipal;
  readonly opsDispatcher: RealtimePrincipal;
  readonly accountant: RealtimePrincipal;
  readonly admin: RealtimePrincipal;
  readonly sellerNotification: InAppNotificationDoc;
  readonly foreignSellerNotification: InAppNotificationDoc;
  readonly warehouseStaffNotification: InAppNotificationDoc;
  readonly warehouseManagerNotification: InAppNotificationDoc;
  readonly accountantNotification: InAppNotificationDoc;
}

export async function seedCanonicalRealtimeScenario(
  persistence: ContentPersistence,
  clock?: RealtimeClockPort,
): Promise<SeededRealtimeScenario> {
  const nowIso = clock?.nowIso() ?? '2026-11-24T04:00:00.000Z';
  const sellerOwner = makeCanonicalPrincipal('SELLER_OWNER');
  const foreignSellerOwner = makeCanonicalPrincipal('SELLER_OWNER', {
    userId: '55555555-5555-4555-8555-555555555599',
    tenantId: CANONICAL_FOREIGN_TENANT_ID,
  });
  const warehouseStaff = makeCanonicalPrincipal('WAREHOUSE_STAFF');
  const warehouseManager = makeCanonicalPrincipal('WAREHOUSE_MANAGER');
  const opsDispatcher = makeCanonicalPrincipal('OPS_DISPATCHER');
  const accountant = makeCanonicalPrincipal('ORCA_ACCOUNTANT');
  const admin = makeCanonicalPrincipal('ORCA_ADMIN');

  const sellerNotification = makeCanonicalNotification({
    id: '77777777-7777-4777-8777-777777777701',
    createdAt: nowIso,
  });
  const foreignSellerNotification = makeCanonicalNotification({
    id: '77777777-7777-4777-8777-777777777702',
    dedupKey: `asn.arrived:foreign:${CANONICAL_FOREIGN_TENANT_ID}`,
    topic: 'asn.arrived',
    category: 'INBOUND',
    severity: 'INFO',
    tenantId: CANONICAL_FOREIGN_TENANT_ID,
    targetPath: '/asns',
    createdAt: '2026-11-24T03:59:00.000Z',
  });
  const warehouseStaffNotification = makeCanonicalNotification({
    id: '77777777-7777-4777-8777-777777777703',
    dedupKey: `pick.wave_ready:wave-1:${CANONICAL_WAREHOUSE_ID}`,
    topic: 'pick.wave_ready',
    category: 'OUTBOUND',
    severity: 'INFO',
    actorScope: 'PLATFORM',
    tenantId: null,
    warehouseId: CANONICAL_WAREHOUSE_ID,
    targetRole: 'WAREHOUSE_STAFF',
    titleKey: 'Notifications.events.pick_wave_ready.title',
    bodyKey: 'Notifications.events.pick_wave_ready.body',
    params: { waveCode: 'PW-001', orderCount: 5 },
    targetPath: '/warehouse/picking',
    resourceType: 'pick_wave',
    resourceId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    createdAt: '2026-11-24T03:58:00.000Z',
  });
  const warehouseManagerNotification = makeCanonicalNotification({
    id: '77777777-7777-4777-8777-777777777704',
    dedupKey: `pick.short_reported:short-1:${CANONICAL_WAREHOUSE_ID}`,
    topic: 'pick.short_reported',
    category: 'OUTBOUND',
    severity: 'CRITICAL',
    actorScope: 'PLATFORM',
    tenantId: null,
    warehouseId: CANONICAL_WAREHOUSE_ID,
    targetRole: 'WAREHOUSE_MANAGER',
    titleKey: 'Notifications.events.pick_short_reported.title',
    bodyKey: 'Notifications.events.pick_short_reported.body',
    params: { sku: 'SKU-001', remainingQty: 2 },
    targetPath: '/warehouse/picking',
    resourceType: 'pick_line',
    resourceId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    createdAt: '2026-11-24T03:57:00.000Z',
  });
  const accountantNotification = makeCanonicalNotification({
    id: '77777777-7777-4777-8777-777777777705',
    dedupKey: 'sepay.unmatched_received:notif-1:ORCA_ACCOUNTANT',
    topic: 'sepay.unmatched_received',
    category: 'FINANCE',
    severity: 'WARNING',
    actorScope: 'PLATFORM',
    tenantId: null,
    warehouseId: null,
    targetRole: 'ORCA_ACCOUNTANT',
    titleKey: 'Notifications.events.sepay_unmatched_received.title',
    bodyKey: 'Notifications.events.sepay_unmatched_received.body',
    params: { externalRef: 'SEPAY-TX-100', amountVnd: '2500000' },
    targetPath: '/reconciliation',
    resourceType: 'payment_notification',
    resourceId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    createdAt: '2026-11-24T03:56:00.000Z',
  });

  const col = persistence.collection(COLLECTIONS.IN_APP_NOTIFICATIONS);
  await col.insert(sellerNotification);
  await col.insert(foreignSellerNotification);
  await col.insert(warehouseStaffNotification);
  await col.insert(warehouseManagerNotification);
  await col.insert(accountantNotification);

  return {
    sellerOwner,
    foreignSellerOwner,
    warehouseStaff,
    warehouseManager,
    opsDispatcher,
    accountant,
    admin,
    sellerNotification,
    foreignSellerNotification,
    warehouseStaffNotification,
    warehouseManagerNotification,
    accountantNotification,
  };
}
