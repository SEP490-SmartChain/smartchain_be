import {
  C06_PROVIDERS,
  COMMERCIAL_REALTIME_TOPICS,
  CommercialEventMapperService,
} from '../../src/lib/realtime-notifications/features/commercial-event-mapper';
import {
  CANONICAL_SELLER_OWNER_ID,
  CANONICAL_TENANT_ID,
  CANONICAL_WAREHOUSE_ID,
  CANONICAL_WAREHOUSE_STAFF_ID,
  type MappedNotificationIntent,
  type RealtimeMapperInput,
} from '../../src/lib/realtime-notifications/shared';

const BASE_OCCURRED_AT = '2026-11-24T04:15:00.000Z';

function makeInput(
  topic: string,
  overrides: Partial<RealtimeMapperInput> = {},
): RealtimeMapperInput {
  return {
    eventId: overrides.eventId ?? '10000000-0000-4000-8000-000000000001',
    topic,
    tenantId:
      overrides.tenantId !== undefined
        ? overrides.tenantId
        : CANONICAL_TENANT_ID,
    warehouseId:
      overrides.warehouseId !== undefined
        ? overrides.warehouseId
        : CANONICAL_WAREHOUSE_ID,
    recipientUserId: overrides.recipientUserId,
    payload: overrides.payload ?? {},
    occurredAt: overrides.occurredAt ?? BASE_OCCURRED_AT,
  };
}

function findByRole(
  notifications: readonly MappedNotificationIntent[],
  role: string,
): MappedNotificationIntent | undefined {
  return notifications.find((item) => item.target.targetRole === role);
}

function assertUniqueDedupKeys(
  notifications: readonly MappedNotificationIntent[],
): void {
  const keys = notifications.map((item) => item.dedupKey);
  expect(new Set(keys).size).toBe(keys.length);
  for (const item of notifications) {
    expect(item.targetPath.startsWith('/')).toBe(true);
    expect(item.targetPath.startsWith('//')).toBe(false);
  }
}

describe('CommercialEventMapperService (C06)', () => {
  const mapper = new CommercialEventMapperService();

  it('exports C06_PROVIDERS containing CommercialEventMapperService', () => {
    expect(C06_PROVIDERS).toEqual([CommercialEventMapperService]);
  });

  it('supports all Flow 4, 5, 8, 9, 10 and Cross-Role topics while rejecting C05/unknown topics', () => {
    for (const topic of Object.values(COMMERCIAL_REALTIME_TOPICS)) {
      expect(mapper.supports(topic)).toBe(true);
    }

    expect(mapper.supports('asn.arrived')).toBe(false);
    expect(mapper.supports('pick.wave_ready')).toBe(false);
    expect(mapper.supports('shipment.status_changed')).toBe(false);
    expect(mapper.supports('unknown.topic')).toBe(false);

    expect(mapper.map(makeInput('unknown.topic'))).toEqual({
      notifications: [],
      uiSyncs: [],
    });
  });

  describe('Flow 4 — Daily Inventory', () => {
    it('maps stock.low and inventory.low_stock to SELLER_OWNER and SELLER_STAFF', () => {
      for (const topic of ['stock.low', 'inventory.low_stock']) {
        const out = mapper.map(
          makeInput(topic, {
            payload: {
              eventId: 'evt-low',
              payload: {
                productId: 'prod-1',
                sku: 'SKU-100',
                availableQty: 3,
                level: 'LOW_STOCK',
              },
            },
          }),
        );

        expect(out.notifications).toHaveLength(2);
        assertUniqueDedupKeys(out.notifications);
        const owner = findByRole(out.notifications, 'SELLER_OWNER');
        const staff = findByRole(out.notifications, 'SELLER_STAFF');
        expect(owner?.severity).toBe('WARNING');
        expect(owner?.category).toBe('INVENTORY');
        expect(owner?.targetPath).toBe('/inventory');
        expect(owner?.uiSync?.syncAreas).toEqual(['inventory.stocks']);
        expect(owner?.params).toMatchObject({
          sku: 'SKU-100',
          availableQty: 3,
        });
        expect(staff?.target.actorScope).toBe('TENANT');
        expect(staff?.dedupKey).toBe(
          `${topic}:10000000-0000-4000-8000-000000000001:SELLER_STAFF`,
        );
      }
    });

    it('maps lot.near_expiry for NEAR_EXPIRY, NEAR_EXPIRY_LOCKED, and EXPIRED (including WAREHOUSE_MANAGER)', () => {
      const near = mapper.map(
        makeInput('lot.near_expiry', {
          payload: {
            payload: {
              lotId: 'lot-1',
              productId: 'prod-1',
              level: 'NEAR_EXPIRY',
              remainingDays: 10,
            },
          },
        }),
      );
      expect(near.notifications).toHaveLength(2);
      expect(near.notifications.every((n) => n.severity === 'WARNING')).toBe(
        true,
      );
      expect(
        findByRole(near.notifications, 'WAREHOUSE_MANAGER'),
      ).toBeUndefined();

      const locked = mapper.map(
        makeInput('lot.near_expiry', {
          payload: { lotId: 'lot-2', status: 'NEAR_EXPIRY_LOCKED' },
        }),
      );
      expect(locked.notifications).toHaveLength(2);
      expect(locked.notifications.every((n) => n.severity === 'CRITICAL')).toBe(
        true,
      );
      expect(
        findByRole(locked.notifications, 'WAREHOUSE_MANAGER'),
      ).toBeUndefined();

      const expired = mapper.map(
        makeInput('lot.near_expiry', {
          payload: { lotId: 'lot-3', level: 'EXPIRED', availableQty: 12 },
        }),
      );
      expect(expired.notifications).toHaveLength(3);
      assertUniqueDedupKeys(expired.notifications);
      const whManager = findByRole(expired.notifications, 'WAREHOUSE_MANAGER');
      expect(whManager).toMatchObject({
        severity: 'CRITICAL',
        category: 'INVENTORY',
        targetPath: '/warehouse/inventory',
        target: {
          actorScope: 'PLATFORM',
          tenantId: null,
          warehouseId: CANONICAL_WAREHOUSE_ID,
          targetRole: 'WAREHOUSE_MANAGER',
        },
        uiSync: {
          topic: 'lot.near_expiry',
          syncAreas: ['inventory.expiry', 'inventory.stocks'],
          status: 'EXPIRED',
        },
      });
    });
  });

  describe('Flow 5 — Google Sheet Sync, Order Exceptions & Webhook Exhaustion', () => {
    it('maps orders.sheet_sync_failed, order.on_hold, order.backorder, order.exception_corrected, and webhook.endpoint_exhausted', () => {
      const sheetFail = mapper.map(
        makeInput('orders.sheet_sync_failed', {
          payload: { syncId: 'sync-1', sheetName: 'Orders-Nov' },
        }),
      );
      expect(sheetFail.notifications).toHaveLength(2);
      expect(findByRole(sheetFail.notifications, 'SELLER_OWNER')).toMatchObject(
        {
          category: 'ORDER',
          severity: 'CRITICAL',
          targetPath: '/orders',
          uiSync: { syncAreas: ['outbound.orders'] },
        },
      );

      const onHold = mapper.map(
        makeInput('order.on_hold', { payload: { orderId: 'ord-1' } }),
      );
      expect(onHold.notifications).toHaveLength(2);
      expect(findByRole(onHold.notifications, 'SELLER_STAFF')?.severity).toBe(
        'WARNING',
      );

      const backorder = mapper.map(
        makeInput('order.backorder', { payload: { orderId: 'ord-2' } }),
      );
      expect(backorder.notifications).toHaveLength(2);
      expect(
        findByRole(backorder.notifications, 'SELLER_OWNER')?.severity,
      ).toBe('WARNING');

      const correctedWithWh = mapper.map(
        makeInput('order.exception_corrected', {
          payload: { orderId: 'ord-3' },
        }),
      );
      expect(correctedWithWh.notifications).toHaveLength(3);
      assertUniqueDedupKeys(correctedWithWh.notifications);
      expect(
        findByRole(correctedWithWh.notifications, 'WAREHOUSE_MANAGER'),
      ).toMatchObject({
        severity: 'INFO',
        targetPath: '/warehouse/picking',
        uiSync: { syncAreas: ['outbound.picking'] },
      });

      const correctedNoWh = mapper.map(
        makeInput('order.exception_corrected', {
          warehouseId: null,
          payload: { orderId: 'ord-4' },
        }),
      );
      expect(correctedNoWh.notifications).toHaveLength(2);
      expect(
        findByRole(correctedNoWh.notifications, 'WAREHOUSE_MANAGER'),
      ).toBeUndefined();

      const exhausted = mapper.map(
        makeInput('webhook.endpoint_exhausted', {
          payload: { endpointId: 'wh-1', secret: 'must-not-leak' },
        }),
      );
      expect(exhausted.notifications).toHaveLength(2);
      assertUniqueDedupKeys(exhausted.notifications);
      const sellerOwner = findByRole(exhausted.notifications, 'SELLER_OWNER');
      const admin = findByRole(exhausted.notifications, 'ORCA_ADMIN');
      expect(sellerOwner?.severity).toBe('CRITICAL');
      expect(sellerOwner?.targetPath).toBe('/settings/webhooks');
      expect(sellerOwner?.params['secret']).toBeUndefined();
      expect(admin?.severity).toBe('WARNING');
      expect(admin?.target.actorScope).toBe('PLATFORM');
    });
  });

  describe('Flow 8 — Carriers & Rates', () => {
    it('enforces transition-only guard on carrier.health_changed and maps severities', () => {
      const unchanged = mapper.map(
        makeInput('carrier.health_changed', {
          tenantId: null,
          payload: {
            carrierCode: 'GHN',
            previousStatus: 'OPEN',
            status: 'OPEN',
          },
        }),
      );
      expect(unchanged).toEqual({ notifications: [], uiSyncs: [] });

      const missingPrev = mapper.map(
        makeInput('carrier.health_changed', {
          tenantId: null,
          payload: { carrierCode: 'GHN', status: 'OPEN' },
        }),
      );
      expect(missingPrev).toEqual({ notifications: [], uiSyncs: [] });

      const cases: ReadonlyArray<
        readonly [string, string, 'CRITICAL' | 'WARNING' | 'SUCCESS']
      > = [
        ['CLOSED', 'OPEN', 'CRITICAL'],
        ['HEALTHY', 'DOWN', 'CRITICAL'],
        ['HEALTHY', 'UNHEALTHY', 'CRITICAL'],
        ['OPEN', 'HALF_OPEN', 'WARNING'],
        ['HEALTHY', 'DEGRADED', 'WARNING'],
        ['HALF_OPEN', 'CLOSED', 'SUCCESS'],
        ['DEGRADED', 'HEALTHY', 'SUCCESS'],
      ];

      for (const [prev, next, expectedSeverity] of cases) {
        const out = mapper.map(
          makeInput('carrier.health_changed', {
            tenantId: null,
            payload: {
              carrierId: 'car-1',
              carrierCode: 'GHN',
              previousStatus: prev,
              status: next,
            },
          }),
        );
        expect(out.notifications).toHaveLength(2);
        assertUniqueDedupKeys(out.notifications);
        expect(findByRole(out.notifications, 'OPS_DISPATCHER')?.severity).toBe(
          expectedSeverity,
        );
        expect(findByRole(out.notifications, 'ORCA_ADMIN')?.severity).toBe(
          expectedSeverity,
        );
      }
    });

    it('maps rate.collection_completed and rate.change_alert_created to ORCA_ADMIN', () => {
      const ok = mapper.map(
        makeInput('rate.collection_completed', {
          tenantId: null,
          warehouseId: null,
          payload: { collectionId: 'rc-1', failedCount: 0 },
        }),
      );
      expect(ok.notifications).toHaveLength(1);
      expect(ok.notifications[0]).toMatchObject({
        severity: 'SUCCESS',
        targetPath: '/admin/rates',
        target: { targetRole: 'ORCA_ADMIN', actorScope: 'PLATFORM' },
        uiSync: { syncAreas: ['rates.collection'] },
      });

      const warn = mapper.map(
        makeInput('rate.collection_completed', {
          tenantId: null,
          warehouseId: null,
          payload: { collectionId: 'rc-2', failedCount: 2 },
        }),
      );
      expect(warn.notifications[0]?.severity).toBe('WARNING');

      const alert = mapper.map(
        makeInput('rate.change_alert_created', {
          tenantId: null,
          warehouseId: null,
          payload: { alertId: 'ra-1' },
        }),
      );
      expect(alert.notifications).toHaveLength(1);
      expect(alert.notifications[0]?.severity).toBe('WARNING');
      expect(alert.notifications[0]?.targetPath).toBe('/admin/rates');
      expect(alert.notifications[0]?.uiSync?.syncAreas).toEqual([
        'rates.collection',
      ]);
    });
  });

  describe('Flow 9 — AI Forecast', () => {
    it('maps ai.forecast_completed and ai.forecast_failed to Seller roles', () => {
      const completed = mapper.map(
        makeInput('ai.forecast_completed', {
          payload: { runId: 'run-1' },
        }),
      );
      expect(completed.notifications).toHaveLength(2);
      expect(findByRole(completed.notifications, 'SELLER_OWNER')).toMatchObject(
        {
          severity: 'SUCCESS',
          targetPath: '/analytics/forecast',
          uiSync: { syncAreas: ['forecast.demand'], status: 'COMPLETED' },
        },
      );

      const failed = mapper.map(
        makeInput('ai.forecast_failed', {
          payload: { runId: 'run-2' },
        }),
      );
      expect(failed.notifications).toHaveLength(2);
      expect(findByRole(failed.notifications, 'SELLER_STAFF')?.severity).toBe(
        'WARNING',
      );
    });
  });

  describe('Flow 10 — Zero-Reload Commercial, SignNow, SePay, Invoices & Payouts', () => {
    it('maps commercial.contract_signed with shouldCloseSigningModal UI sync and Admin notice', () => {
      const out = mapper.map(
        makeInput('commercial.contract_signed', {
          payload: {
            contractId: 'contract-1',
            contractNumber: 'HD-2026-0001',
          },
        }),
      );

      expect(out.notifications).toHaveLength(2);
      assertUniqueDedupKeys(out.notifications);

      const seller = findByRole(out.notifications, 'SELLER_OWNER');
      expect(seller).toMatchObject({
        severity: 'SUCCESS',
        category: 'COMMERCIAL',
        targetPath: '/onboarding',
        resourceType: 'contract',
        resourceId: 'contract-1',
        uiSync: {
          topic: 'commercial.contract_signed',
          syncAreas: ['commercial.onboarding', 'commercial.billing'],
          status: 'SIGNED',
          meta: { shouldCloseSigningModal: true },
        },
      });

      const admin = findByRole(out.notifications, 'ORCA_ADMIN');
      expect(admin).toMatchObject({
        severity: 'INFO',
        targetPath: '/admin/tenants',
        target: { actorScope: 'PLATFORM', tenantId: null, warehouseId: null },
        uiSync: {
          syncAreas: ['commercial.onboarding'],
          status: 'SIGNED',
        },
      });
    });

    it('maps commercial.payment_posted with invoiceNumber, amountVnd, receiptId and Accountant sync', () => {
      const out = mapper.map(
        makeInput('commercial.payment_posted', {
          payload: {
            invoiceId: 'inv-1',
            invoiceNumber: 'INV-2026-0001',
            amountVnd: 1500000,
            receiptId: 'rcpt-1',
          },
        }),
      );

      expect(out.notifications).toHaveLength(2);
      assertUniqueDedupKeys(out.notifications);

      const seller = findByRole(out.notifications, 'SELLER_OWNER');
      expect(seller).toMatchObject({
        severity: 'SUCCESS',
        category: 'FINANCE',
        targetPath: '/billing',
        params: {
          invoiceNumber: 'INV-2026-0001',
          amountVnd: 1500000,
          receiptId: 'rcpt-1',
        },
        uiSync: {
          topic: 'commercial.payment_posted',
          syncAreas: [
            'commercial.onboarding',
            'commercial.billing',
            'commercial.unmatched',
          ],
          status: 'POSTED',
          meta: {
            invoiceNumber: 'INV-2026-0001',
            amountVnd: 1500000,
            receiptId: 'rcpt-1',
          },
        },
      });

      const accountant = findByRole(out.notifications, 'ORCA_ACCOUNTANT');
      expect(accountant).toMatchObject({
        severity: 'INFO',
        category: 'FINANCE',
        targetPath: '/reconciliation',
        target: { actorScope: 'PLATFORM', targetRole: 'ORCA_ACCOUNTANT' },
        uiSync: {
          syncAreas: ['commercial.unmatched'],
          status: 'POSTED',
        },
      });
    });

    it('maps commercial.service_activated with auth.profile and refreshProfile: true', () => {
      const out = mapper.map(
        makeInput('commercial.service_activated', {
          payload: { contractId: 'contract-1' },
        }),
      );

      expect(out.notifications).toHaveLength(2);
      assertUniqueDedupKeys(out.notifications);

      const seller = findByRole(out.notifications, 'SELLER_OWNER');
      expect(seller).toMatchObject({
        severity: 'SUCCESS',
        category: 'COMMERCIAL',
        targetPath: '/billing',
        uiSync: {
          topic: 'commercial.service_activated',
          syncAreas: [
            'commercial.onboarding',
            'commercial.billing',
            'auth.profile',
          ],
          status: 'ACTIVE',
          meta: { refreshProfile: true },
        },
      });

      const admin = findByRole(out.notifications, 'ORCA_ADMIN');
      expect(admin).toMatchObject({
        severity: 'SUCCESS',
        targetPath: '/admin/tenants',
        target: { actorScope: 'PLATFORM', targetRole: 'ORCA_ADMIN' },
      });
    });

    it('maps sepay.unmatched_received to ORCA_ACCOUNTANT', () => {
      const out = mapper.map(
        makeInput('sepay.unmatched_received', {
          tenantId: null,
          warehouseId: null,
          payload: {
            notificationId: 'notif-1',
            externalRef: 'SEPAY-TX-100',
            amountVnd: '2500000',
          },
        }),
      );

      expect(out.notifications).toHaveLength(1);
      expect(out.notifications[0]).toMatchObject({
        severity: 'WARNING',
        category: 'FINANCE',
        targetPath: '/reconciliation',
        target: {
          actorScope: 'PLATFORM',
          tenantId: null,
          warehouseId: null,
          targetRole: 'ORCA_ACCOUNTANT',
        },
        uiSync: {
          syncAreas: ['commercial.unmatched'],
        },
      });
    });

    it('maps remaining commercial lifecycle, invoices, and payout topics', () => {
      const inquiry = mapper.map(
        makeInput('commercial.custom_inquiry_submitted', {
          payload: { inquiryId: 'inq-1' },
        }),
      );
      expect(inquiry.notifications[0]?.target.targetRole).toBe('ORCA_ADMIN');

      const offered = mapper.map(
        makeInput('commercial.custom_contract_offered', {
          payload: { contractId: 'c-1' },
        }),
      );
      expect(offered.notifications[0]?.targetPath).toBe('/onboarding');

      const signing = mapper.map(
        makeInput('commercial.signing_requested', {
          payload: { contractId: 'c-1' },
        }),
      );
      expect(signing.notifications[0]?.target.targetRole).toBe('SELLER_OWNER');

      const planReq = mapper.map(
        makeInput('commercial.plan_change_requested', {
          payload: { changeId: 'pc-1' },
        }),
      );
      expect(planReq.notifications[0]?.target.targetRole).toBe('ORCA_ADMIN');

      const planSched = mapper.map(
        makeInput('commercial.plan_change_scheduled', {
          payload: { changeId: 'pc-1' },
        }),
      );
      expect(planSched.notifications[0]?.uiSync?.syncAreas).toEqual([
        'commercial.onboarding',
        'commercial.billing',
      ]);

      const planRej = mapper.map(
        makeInput('commercial.plan_change_rejected', {
          payload: { changeId: 'pc-1' },
        }),
      );
      expect(planRej.notifications[0]?.severity).toBe('WARNING');

      const planApp = mapper.map(
        makeInput('commercial.plan_change_applied', {
          payload: { changeId: 'pc-1' },
        }),
      );
      expect(planApp.notifications[0]?.uiSync).toMatchObject({
        syncAreas: [
          'commercial.onboarding',
          'commercial.billing',
          'auth.profile',
        ],
        meta: { refreshProfile: true },
      });

      const suspended = mapper.map(
        makeInput('commercial.service_status_changed', {
          payload: { status: 'SUSPENDED' },
        }),
      );
      expect(suspended.notifications[0]?.severity).toBe('WARNING');
      expect(suspended.notifications[0]?.uiSync?.meta).toEqual({
        refreshProfile: true,
      });

      const closedSvc = mapper.map(
        makeInput('commercial.service_status_changed', {
          payload: { status: 'CLOSED' },
        }),
      );
      expect(closedSvc.notifications[0]?.severity).toBe('CRITICAL');

      const activeSvc = mapper.map(
        makeInput('commercial.service_status_changed', {
          payload: { status: 'ACTIVE' },
        }),
      );
      expect(activeSvc.notifications[0]?.severity).toBe('SUCCESS');

      const tenantLocked = mapper.map(
        makeInput('tenant.status_changed', {
          payload: { status: 'LOCKED' },
        }),
      );
      expect(tenantLocked.notifications[0]?.severity).toBe('CRITICAL');
      expect(tenantLocked.notifications[0]?.uiSync?.syncAreas).toEqual([
        'auth.profile',
      ]);

      const closureReq = mapper.map(
        makeInput('commercial.closure_requested', {
          payload: { contractId: 'c-1' },
        }),
      );
      expect(closureReq.notifications[0]).toMatchObject({
        severity: 'WARNING',
        target: { targetRole: 'ORCA_ADMIN' },
      });

      const closed = mapper.map(
        makeInput('commercial.contract_closed', {
          payload: { contractId: 'c-1' },
        }),
      );
      expect(closed.notifications[0]).toMatchObject({
        severity: 'WARNING',
        target: { targetRole: 'SELLER_OWNER' },
        uiSync: {
          syncAreas: ['auth.profile', 'commercial.onboarding'],
          meta: { refreshProfile: true },
        },
      });

      const invIssued = mapper.map(
        makeInput('invoice.issued', { payload: { invoiceId: 'inv-1' } }),
      );
      expect(invIssued.notifications[0]).toMatchObject({
        category: 'FINANCE',
        severity: 'INFO',
        targetPath: '/billing',
      });

      const invDue = mapper.map(
        makeInput('invoice.due_soon', { payload: { invoiceId: 'inv-1' } }),
      );
      expect(invDue.notifications[0]?.severity).toBe('WARNING');

      for (const payoutTopic of [
        'payout.sent',
        'payout.confirmed',
        'payout.disputed',
        'payout.resolved',
        'payout.approved',
        'payout.paid',
      ]) {
        const payoutOut = mapper.map(
          makeInput(payoutTopic, { payload: { statementId: 'st-1' } }),
        );
        expect(payoutOut.notifications.length).toBeGreaterThanOrEqual(1);
        assertUniqueDedupKeys(payoutOut.notifications);
        const owner = findByRole(payoutOut.notifications, 'SELLER_OWNER');
        expect(owner).toMatchObject({
          category: 'FINANCE',
          targetPath: '/billing',
          uiSync: { syncAreas: ['commercial.billing'] },
        });
      }
    });
  });

  describe('Cross-Role Operational Flows', () => {
    it('notifies Seller immediately on return.arrived and syncs inventory on return.restocked', () => {
      const arrived = mapper.map(
        makeInput('return.arrived', {
          payload: { returnOrderId: 'ret-1' },
        }),
      );
      assertUniqueDedupKeys(arrived.notifications);
      expect(findByRole(arrived.notifications, 'SELLER_OWNER')).toMatchObject({
        targetPath: '/returns',
        uiSync: { syncAreas: ['returns.list'], status: 'ARRIVED' },
      });
      expect(findByRole(arrived.notifications, 'SELLER_STAFF')).toBeDefined();
      expect(
        findByRole(arrived.notifications, 'WAREHOUSE_MANAGER'),
      ).toBeDefined();

      const restocked = mapper.map(
        makeInput('return.restocked', {
          payload: { returnOrderId: 'ret-1' },
        }),
      );
      expect(
        findByRole(restocked.notifications, 'SELLER_OWNER')?.uiSync?.syncAreas,
      ).toEqual(['returns.list', 'inventory.stocks']);

      for (const topic of [
        'return.requested',
        'return.reverse_requested',
        'return.reverse_authorized',
        'return.inspected',
        'return.reviewed',
      ]) {
        const res = mapper.map(
          makeInput(topic, { payload: { returnOrderId: 'ret-1' } }),
        );
        expect(res.notifications.length).toBeGreaterThan(0);
        assertUniqueDedupKeys(res.notifications);
      }
    });

    it('maps claim.credit_posted as SUCCESS to Seller with claims.detail UI sync and covers claim lifecycle', () => {
      const credited = mapper.map(
        makeInput('claim.credit_posted', {
          payload: { claimId: 'clm-1', creditAmountVnd: 200000 },
        }),
      );
      assertUniqueDedupKeys(credited.notifications);
      const seller = findByRole(credited.notifications, 'SELLER_OWNER');
      expect(seller).toMatchObject({
        category: 'CLAIM',
        severity: 'SUCCESS',
        targetPath: '/claims/clm-1',
        uiSync: {
          syncAreas: ['claims.detail', 'commercial.billing'],
          status: 'CREDIT_POSTED',
        },
      });
      expect(
        findByRole(credited.notifications, 'ORCA_ACCOUNTANT'),
      ).toBeDefined();

      for (const topic of [
        'claim.opened',
        'claim.evidence_submitted',
        'claim.investigated',
        'claim.decided',
      ]) {
        const out = mapper.map(
          makeInput(topic, { payload: { claimId: 'clm-2' } }),
        );
        expect(out.notifications.length).toBeGreaterThan(0);
        assertUniqueDedupKeys(out.notifications);
      }
    });

    it('maps cycle counts, disposals, and recalls to the right roles', () => {
      const assigned = mapper.map(
        makeInput('count.assigned', {
          tenantId: null,
          payload: { countId: 'cnt-1', sku: 'SKU-1' },
        }),
      );
      expect(assigned.notifications).toHaveLength(1);
      expect(assigned.notifications[0]).toMatchObject({
        target: { targetRole: 'WAREHOUSE_STAFF' },
        uiSync: { syncAreas: ['counts.list'] },
      });

      const observed = mapper.map(
        makeInput('count.observed', {
          tenantId: null,
          payload: { countId: 'cnt-1', hasVariance: true },
        }),
      );
      expect(observed.notifications[0]).toMatchObject({
        severity: 'WARNING',
        target: { targetRole: 'WAREHOUSE_MANAGER' },
        uiSync: { syncAreas: ['counts.list'] },
      });

      const recount = mapper.map(
        makeInput('count.recount_requested', {
          tenantId: null,
          payload: { countId: 'cnt-1' },
        }),
      );
      expect(recount.notifications[0]).toMatchObject({
        severity: 'WARNING',
        target: { targetRole: 'WAREHOUSE_STAFF' },
        uiSync: { syncAreas: ['counts.list'] },
      });

      for (const disposalTopic of [
        'disposal.requested',
        'disposal.reviewed',
        'disposal.revoked',
        'disposal.executed',
      ]) {
        const res = mapper.map(
          makeInput(disposalTopic, { payload: { disposalId: 'disp-1' } }),
        );
        expect(res.notifications.length).toBeGreaterThanOrEqual(2);
        assertUniqueDedupKeys(res.notifications);
        expect(res.notifications[0]?.uiSync?.syncAreas).toContain(
          'disposals.list',
        );
      }

      const recalled = mapper.map(
        makeInput('lot.recalled', { payload: { lotId: 'lot-9' } }),
      );
      expect(recalled.notifications).toHaveLength(4);
      expect(
        recalled.notifications.every((n) => n.severity === 'CRITICAL'),
      ).toBe(true);

      const recallNotice = mapper.map(
        makeInput('recall.customer_notification', {
          payload: { lotId: 'lot-9', parcelId: 'prc-1', qty: 2 },
        }),
      );
      expect(recallNotice.notifications).toHaveLength(2);
      expect(recallNotice.notifications[0]?.severity).toBe('WARNING');
    });

    it('maps platform_user.warehouses_assigned to recipientUserId in PLATFORM scope with warehouses.assignments + auth.profile', () => {
      const out = mapper.map(
        makeInput('platform_user.warehouses_assigned', {
          tenantId: null,
          warehouseId: null,
          payload: {
            targetUserId: CANONICAL_WAREHOUSE_STAFF_ID,
            after: { warehouseIds: [CANONICAL_WAREHOUSE_ID] },
            updatedAt: BASE_OCCURRED_AT,
          },
        }),
      );

      expect(out.notifications).toHaveLength(1);
      expect(out.notifications[0]).toMatchObject({
        dedupKey: `platform_user.warehouses_assigned:10000000-0000-4000-8000-000000000001:${CANONICAL_WAREHOUSE_STAFF_ID}`,
        category: 'SYSTEM',
        severity: 'INFO',
        target: {
          actorScope: 'PLATFORM',
          tenantId: null,
          warehouseId: null,
          targetRole: null,
          recipientUserId: CANONICAL_WAREHOUSE_STAFF_ID,
        },
        params: {
          recipientUserId: CANONICAL_WAREHOUSE_STAFF_ID,
          warehouseCount: 1,
          updatedAt: BASE_OCCURRED_AT,
        },
        uiSync: {
          topic: 'platform_user.warehouses_assigned',
          syncAreas: ['warehouses.assignments', 'auth.profile'],
          meta: { refreshProfile: true },
        },
      });

      const missingUser = mapper.map(
        makeInput('platform_user.warehouses_assigned', {
          tenantId: null,
          warehouseId: null,
          recipientUserId: null,
          payload: {},
        }),
      );
      expect(missingUser).toEqual({ notifications: [], uiSyncs: [] });
    });
  });

  describe('Security, Financial Redaction & Missing-Tenant Guards', () => {
    it('redacts financial, COD, price, and contact fields for WAREHOUSE_STAFF while keeping Seller/Manager safe fields', () => {
      const review = mapper.map(
        makeInput('return.reviewed', {
          payload: {
            returnOrderId: 'ret-77',
            sku: 'SKU-SAFE',
            qty: 4,
            amountVnd: 500000,
            codAmountVnd: 350000,
            unitPrice: 125000,
            shippingFee: 25000,
            sellerEmail: 'seller@example.com',
            customerPhone: '0901234567',
          },
        }),
      );

      const staffNotice = findByRole(review.notifications, 'WAREHOUSE_STAFF');
      const ownerNotice = findByRole(review.notifications, 'SELLER_OWNER');

      expect(staffNotice).toBeDefined();
      expect(staffNotice?.params).toMatchObject({
        returnOrderId: 'ret-77',
        sku: 'SKU-SAFE',
        qty: 4,
      });
      expect(staffNotice?.params['amountVnd']).toBeUndefined();
      expect(staffNotice?.params['codAmountVnd']).toBeUndefined();
      expect(staffNotice?.params['unitPrice']).toBeUndefined();
      expect(staffNotice?.params['shippingFee']).toBeUndefined();
      expect(staffNotice?.params['sellerEmail']).toBeUndefined();
      expect(staffNotice?.params['customerPhone']).toBeUndefined();

      expect(ownerNotice?.params['amountVnd']).toBe(500000);
    });

    it('never emits TENANT notifications when tenantId is missing or blank', () => {
      const tenantOnlyTopics = [
        'stock.low',
        'inventory.low_stock',
        'orders.sheet_sync_failed',
        'order.on_hold',
        'order.backorder',
        'ai.forecast_completed',
        'ai.forecast_failed',
        'commercial.custom_contract_offered',
        'commercial.signing_requested',
        'commercial.plan_change_scheduled',
        'commercial.plan_change_rejected',
        'commercial.plan_change_applied',
        'commercial.service_status_changed',
        'tenant.status_changed',
        'commercial.contract_closed',
        'invoice.issued',
        'invoice.due_soon',
        'payout.sent',
        'recall.customer_notification',
      ];

      for (const topic of tenantOnlyTopics) {
        const withNull = mapper.map(
          makeInput(topic, {
            tenantId: null,
            payload: { tenantId: CANONICAL_TENANT_ID },
          }),
        );
        expect(withNull.notifications).toEqual([]);

        const withBlank = mapper.map(
          makeInput(topic, {
            tenantId: '   ',
            payload: { tenantId: CANONICAL_TENANT_ID },
          }),
        );
        expect(withBlank.notifications).toEqual([]);
      }

      const activatedNoTenant = mapper.map(
        makeInput('commercial.service_activated', {
          tenantId: null,
          recipientUserId: CANONICAL_SELLER_OWNER_ID,
          payload: { contractId: 'c-1' },
        }),
      );
      expect(
        activatedNoTenant.notifications.filter(
          (n) => n.target.actorScope === 'TENANT',
        ),
      ).toEqual([]);
    });
  });
});
