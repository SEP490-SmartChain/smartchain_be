import {
  C05_PROVIDERS,
  OPS_EVENT_TOPICS,
  OpsEventMapperService,
} from '../../src/lib/realtime-notifications/features/ops-event-mapper';
import {
  CANONICAL_FOREIGN_TENANT_ID,
  CANONICAL_FOREIGN_WAREHOUSE_ID,
  CANONICAL_TENANT_ID,
  CANONICAL_WAREHOUSE_ID,
  COLLECTIONS,
  InMemoryRealtimePersistence,
  canonicalChannelKeys,
  isNotificationVisibleToPrincipal,
  makeCanonicalPrincipal,
  newDocumentId,
  type InAppNotificationDoc,
  type MappedNotificationIntent,
  type RealtimeMapperInput,
} from '../../src/lib/realtime-notifications/shared';

function at<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) {
    throw new Error(`Expected element at index ${index}`);
  }
  return item;
}

function makeInput(
  overrides: Partial<RealtimeMapperInput> = {},
): RealtimeMapperInput {
  return {
    eventId: overrides.eventId ?? '11111111-2222-4333-8444-555555555555',
    topic: overrides.topic ?? 'asn.arrived',
    tenantId:
      overrides.tenantId !== undefined
        ? overrides.tenantId
        : CANONICAL_TENANT_ID,
    warehouseId:
      overrides.warehouseId !== undefined
        ? overrides.warehouseId
        : CANONICAL_WAREHOUSE_ID,
    recipientUserId: overrides.recipientUserId ?? null,
    payload: overrides.payload ?? {},
    occurredAt: overrides.occurredAt ?? '2026-11-24T04:15:00.000Z',
  };
}

function toNotificationDoc(
  intent: MappedNotificationIntent,
  createdAt: string,
): InAppNotificationDoc {
  return {
    id: newDocumentId(),
    dedupKey: intent.dedupKey,
    topic: intent.topic,
    category: intent.category,
    severity: intent.severity,
    actorScope: intent.target.actorScope,
    tenantId:
      intent.target.actorScope === 'TENANT' ? intent.target.tenantId : null,
    warehouseId:
      intent.target.actorScope === 'PLATFORM'
        ? intent.target.warehouseId
        : null,
    targetRole: intent.target.targetRole,
    recipientUserId: intent.target.recipientUserId ?? null,
    titleKey: intent.titleKey,
    bodyKey: intent.bodyKey,
    params: intent.params,
    targetPath: intent.targetPath,
    resourceType: intent.resourceType,
    resourceId: intent.resourceId,
    createdAt,
  };
}

describe('OpsEventMapperService (C05 — Flows 1, 2, 3, 6, 7)', () => {
  let mapper: OpsEventMapperService;

  beforeEach(() => {
    mapper = new OpsEventMapperService();
  });

  it('exports OpsEventMapperService in C05_PROVIDERS and strictly identifies supported topics', () => {
    expect(C05_PROVIDERS).toEqual([OpsEventMapperService]);
    expect(OPS_EVENT_TOPICS).toHaveLength(28);

    for (const topic of OPS_EVENT_TOPICS) {
      expect(mapper.supports(topic)).toBe(true);
    }

    const unsupported = [
      'commercial.service_activated',
      'commercial.payment_posted',
      'stock.low',
      'return.requested',
      'ai.forecast_completed',
      'unknown.event',
      '',
    ];
    for (const topic of unsupported) {
      expect(mapper.supports(topic)).toBe(false);
      expect(mapper.map(makeInput({ topic }))).toEqual({
        notifications: [],
        uiSyncs: [],
      });
    }
  });

  describe('seller review required after packing', () => {
    const orderId = '30000000-0000-4000-8000-000000000001';
    const parcelId = '30000000-0000-4000-8000-000000000002';
    const data = {
      orderId,
      fulfillmentOrderId: parcelId,
      orderCode: 'D11-001',
      parcelNumber: 2,
    };
    const topic = 'shipment.seller_review_required';

    it.each(['28000', '23000'])(
      'notifies only the shop Owner of the changed price %s with service name and exact parcel link',
      (amountVnd) => {
        const input = makeInput({
          topic,
          payload: {
            ...data,
            reason: 'PRICE_CHANGED',
            previousCarrierName: 'GHN',
            previousServiceName: 'Standard',
            previousAmountVnd: '25000',
            amountVnd,
            purchaseVnd: '20000',
            markupVnd: '5000',
            tenantId: CANONICAL_FOREIGN_TENANT_ID,
            recipientPhone: '0900000001',
          },
        });
        const result = mapper.map(input);
        expect(result.notifications).toHaveLength(1);
        expect(result.uiSyncs).toHaveLength(1);
        const notice = at(result.notifications, 0);
        expect(notice).toMatchObject({
          targetPath: `/orders?orderId=${orderId}&parcelId=${parcelId}`,
          titleKey: 'Notifications.events.seller_dispatch_price_changed.title',
          bodyKey: 'Notifications.events.seller_dispatch_price_changed.body',
          category: 'OUTBOUND',
          severity: 'WARNING',
          resourceType: 'order',
          resourceId: orderId,
        });
        expect(notice.params).toEqual({
          orderCode: data.orderCode,
          parcelNumber: data.parcelNumber,
          serviceName: 'GHN · Standard',
          previousAmountVnd: '25000',
          amountVnd,
        });
        expect(canonicalChannelKeys(notice.target)).toEqual([
          `orca:rt:tenant:${CANONICAL_TENANT_ID}:SELLER_OWNER`,
        ]);
        const doc = toNotificationDoc(notice, input.occurredAt);
        expect(
          isNotificationVisibleToPrincipal(
            doc,
            makeCanonicalPrincipal('SELLER_OWNER'),
          ),
        ).toBe(true);
        expect(
          isNotificationVisibleToPrincipal(
            doc,
            makeCanonicalPrincipal('SELLER_STAFF'),
          ),
        ).toBe(false);
        expect(
          isNotificationVisibleToPrincipal(
            doc,
            makeCanonicalPrincipal('SELLER_OWNER', {
              tenantId: CANONICAL_FOREIGN_TENANT_ID,
            }),
          ),
        ).toBe(false);
        expect(at(result.uiSyncs, 0)).toMatchObject({
          target: notice.target,
          uiSync: {
            syncAreas: ['outbound.orders'],
            resourceId: orderId,
            status: 'PRICE_CHANGED',
          },
        });
        expect(at(mapper.map(input).notifications, 0).dedupKey).toBe(
          notice.dedupKey,
        );
      },
    );

    it('notifies about a replacement service independently of a price change, with service name and legacy fallback', () => {
      const withService = mapper.map(
        makeInput({
          topic,
          payload: {
            ...data,
            reason: 'SERVICE_UNAVAILABLE',
            previousCarrierName: 'GHN',
            previousServiceName: 'Express',
            previousAmountVnd: '25000',
          },
        }),
      );
      const notice = at(withService.notifications, 0);
      expect(notice.bodyKey).toBe(
        'Notifications.events.seller_dispatch_service_unavailable.body',
      );
      expect(notice.params).toEqual({
        orderCode: data.orderCode,
        parcelNumber: data.parcelNumber,
        serviceName: 'GHN · Express',
      });
      expect(at(withService.uiSyncs, 0).uiSync.status).toBe(
        'SERVICE_UNAVAILABLE',
      );

      const legacyWithoutService = mapper.map(
        makeInput({
          topic,
          payload: {
            ...data,
            reason: 'SERVICE_UNAVAILABLE',
            previousAmountVnd: '25000',
          },
        }),
      );
      const legacyNotice = at(legacyWithoutService.notifications, 0);
      expect(legacyNotice.bodyKey).toBe(
        'Notifications.events.seller_dispatch_service_unavailable.bodyWithoutService',
      );
      expect(legacyNotice.params).toEqual({
        orderCode: data.orderCode,
        parcelNumber: data.parcelNumber,
      });
    });

    it('skips events with missing persisted scope or malformed review details', () => {
      const valid = {
        ...data,
        reason: 'PRICE_CHANGED',
        previousAmountVnd: '25000',
        amountVnd: '28000',
      };
      for (const input of [
        makeInput({
          topic,
          tenantId: null,
          payload: { ...valid, tenantId: CANONICAL_TENANT_ID },
        }),
        makeInput({
          topic,
          payload: { ...valid, fulfillmentOrderId: '../other' },
        }),
        makeInput({ topic, payload: { ...valid, amountVnd: null } }),
        makeInput({ topic, payload: { ...valid, reason: 'BACKORDER' } }),
      ]) {
        expect(mapper.map(input)).toEqual({ notifications: [], uiSyncs: [] });
      }
    });
  });

  describe('Flow 1 — Inbound', () => {
    it('maps asn.submitted and asn.cancelled to WAREHOUSE_MANAGER and WAREHOUSE_STAFF with inbound.asn sync', () => {
      const submitted = mapper.map(
        makeInput({
          topic: 'asn.submitted',
          payload: { asnId: 'asn-1', asnCode: 'ASN-001' },
        }),
      );
      expect(submitted.notifications).toHaveLength(2);
      expect(submitted.notifications.map((n) => n.target.targetRole)).toEqual([
        'WAREHOUSE_MANAGER',
        'WAREHOUSE_STAFF',
      ]);
      for (const n of submitted.notifications) {
        expect(n.severity).toBe('INFO');
        expect(n.category).toBe('INBOUND');
        expect(n.targetPath).toBe('/warehouse/inbound');
        expect(n.resourceType).toBe('asn');
        expect(n.resourceId).toBe('asn-1');
        expect(n.titleKey).toBe('Notifications.events.asn_submitted.title');
        expect(n.bodyKey).toBe('Notifications.events.asn_submitted.body');
      }
      expect(
        submitted.uiSyncs.every((u) =>
          u.uiSync.syncAreas.includes('inbound.asn'),
        ),
      ).toBe(true);

      const cancelled = mapper.map(
        makeInput({
          topic: 'asn.cancelled',
          payload: { asnId: 'asn-2', asnCode: 'ASN-002' },
        }),
      );
      expect(cancelled.notifications).toHaveLength(2);
      expect(cancelled.notifications.map((n) => n.target.targetRole)).toEqual([
        'WAREHOUSE_MANAGER',
        'WAREHOUSE_STAFF',
      ]);
      expect(
        cancelled.notifications.every((n) => n.severity === 'WARNING'),
      ).toBe(true);
      expect(
        cancelled.notifications.every(
          (n) => n.targetPath === '/warehouse/inbound',
        ),
      ).toBe(true);
    });

    it('maps asn.arrived immediately to Seller (tenant broadcast) with canonical keys and inbound.asn + inbound.receipt sync', () => {
      const result = mapper.map(
        makeInput({
          topic: 'asn.arrived',
          payload: {
            asnId: 'asn-100',
            asnCode: 'ASN-2026-100',
            receiptId: 'rec-100',
          },
        }),
      );
      expect(result.notifications).toHaveLength(1);
      const notif = at(result.notifications, 0);
      expect(notif.target).toEqual({
        actorScope: 'TENANT',
        tenantId: CANONICAL_TENANT_ID,
        targetRole: null,
        warehouseId: null,
        recipientUserId: null,
      });
      expect(notif.severity).toBe('INFO');
      expect(notif.targetPath).toBe('/asns');
      expect(notif.titleKey).toBe('Notifications.events.asn_arrived.title');
      expect(notif.bodyKey).toBe('Notifications.events.asn_arrived.body');
      expect(notif.params).toMatchObject({
        asnId: 'asn-100',
        asnCode: 'ASN-2026-100',
        receiptId: 'rec-100',
      });
      expect(result.uiSyncs).toHaveLength(1);
      expect(at(result.uiSyncs, 0).uiSync.syncAreas).toEqual([
        'inbound.asn',
        'inbound.receipt',
      ]);

      expect(canonicalChannelKeys(notif.target)).toEqual([
        `orca:rt:tenant:${CANONICAL_TENANT_ID}:SELLER_OWNER`,
        `orca:rt:tenant:${CANONICAL_TENANT_ID}:SELLER_STAFF`,
      ]);

      const doc = toNotificationDoc(notif, '2026-11-24T04:15:00.000Z');
      expect(
        isNotificationVisibleToPrincipal(
          doc,
          makeCanonicalPrincipal('SELLER_OWNER'),
        ),
      ).toBe(true);
      expect(
        isNotificationVisibleToPrincipal(
          doc,
          makeCanonicalPrincipal('SELLER_STAFF'),
        ),
      ).toBe(true);
      expect(
        isNotificationVisibleToPrincipal(
          doc,
          makeCanonicalPrincipal('SELLER_OWNER', {
            tenantId: CANONICAL_FOREIGN_TENANT_ID,
          }),
        ),
      ).toBe(false);
    });

    it('maps inbound.discrepancy.seller_notified and receipt.discrepancy_reported to SELLER_OWNER + WAREHOUSE_MANAGER', () => {
      for (const topic of [
        'inbound.discrepancy.seller_notified',
        'receipt.discrepancy_reported',
      ] as const) {
        const withReceipt = mapper.map(
          makeInput({
            topic,
            payload: { receiptId: 'rec-55', asnCode: 'ASN-055' },
          }),
        );
        expect(withReceipt.notifications).toHaveLength(2);
        expect(
          withReceipt.notifications.map((n) => n.target.targetRole),
        ).toEqual(['SELLER_OWNER', 'WAREHOUSE_MANAGER']);
        for (const n of withReceipt.notifications) {
          expect(n.severity).toBe('WARNING');
          expect(n.targetPath).toBe('/inbound/receipts/rec-55');
        }
        expect(at(withReceipt.notifications, 0).dedupKey).not.toBe(
          at(withReceipt.notifications, 1).dedupKey,
        );
        expect(at(withReceipt.uiSyncs, 0).uiSync.syncAreas).toEqual([
          'inbound.receipt',
        ]);

        const withoutReceipt = mapper.map(
          makeInput({
            topic,
            payload: { asnId: 'asn-55' },
          }),
        );
        expect(at(withoutReceipt.notifications, 0).targetPath).toBe('/asns');
      }
    });

    it('maps receipt.reviewed APPROVE to Seller (SUCCESS) and RETURN to WAREHOUSE_STAFF (CRITICAL)', () => {
      const approved = mapper.map(
        makeInput({
          topic: 'receipt.reviewed',
          payload: {
            receiptId: 'rec-9',
            reviewId: 'rev-9',
            decision: 'APPROVE',
          },
        }),
      );
      expect(approved.notifications).toHaveLength(1);
      expect(at(approved.notifications, 0).target.actorScope).toBe('TENANT');
      expect(at(approved.notifications, 0).severity).toBe('SUCCESS');
      expect(at(approved.notifications, 0).targetPath).toBe('/asns');
      expect(at(approved.uiSyncs, 0).uiSync.syncAreas).toEqual([
        'inbound.receipt',
      ]);

      const returned = mapper.map(
        makeInput({
          topic: 'receipt.reviewed',
          payload: { receiptId: 'rec-9', reviewId: 'rev-9', action: 'RETURN' },
        }),
      );
      expect(returned.notifications).toHaveLength(1);
      expect(at(returned.notifications, 0).target.actorScope).toBe('PLATFORM');
      expect(at(returned.notifications, 0).target.targetRole).toBe(
        'WAREHOUSE_STAFF',
      );
      expect(at(returned.notifications, 0).severity).toBe('CRITICAL');
      expect(at(returned.notifications, 0).targetPath).toBe(
        '/warehouse/inbound/receipts/rec-9',
      );
      expect(at(returned.uiSyncs, 0).uiSync.syncAreas).toEqual([
        'inbound.receipt',
      ]);

      const unknownDecision = mapper.map(
        makeInput({
          topic: 'receipt.reviewed',
          payload: { receiptId: 'rec-9', decision: 'PENDING' },
        }),
      );
      expect(unknownDecision).toEqual({ notifications: [], uiSyncs: [] });
    });

    it('maps asn.received and putaway.completed to Seller with SUCCESS and expected syncAreas', () => {
      const received = mapper.map(
        makeInput({
          topic: 'asn.received',
          payload: { asnId: 'asn-11', receiptId: 'rec-11', acceptedQty: 10 },
        }),
      );
      expect(received.notifications).toHaveLength(1);
      expect(at(received.notifications, 0).target.actorScope).toBe('TENANT');
      expect(at(received.notifications, 0).severity).toBe('SUCCESS');
      expect(at(received.uiSyncs, 0).uiSync.syncAreas).toEqual([
        'inbound.asn',
        'inbound.receipt',
      ]);

      const putaway = mapper.map(
        makeInput({
          topic: 'putaway.completed',
          payload: { putawayId: 'put-11', sku: 'SKU-11', qty: 10 },
        }),
      );
      expect(putaway.notifications).toHaveLength(1);
      expect(at(putaway.notifications, 0).target.actorScope).toBe('TENANT');
      expect(at(putaway.notifications, 0).severity).toBe('SUCCESS');
      expect(at(putaway.notifications, 0).targetPath).toBe('/inventory');
      expect(at(putaway.uiSyncs, 0).uiSync.syncAreas).toEqual([
        'inbound.putaway',
        'inventory.stocks',
      ]);
    });
  });

  it('does not broadcast a pick wave event with a missing recipient', () => {
    expect(
      mapper.map(
        makeInput({
          topic: 'pick.wave_ready',
          recipientUserId: null,
          payload: { waveId: 'pw-1' },
        }),
      ).notifications,
    ).toEqual([]);
  });

  describe('Flow 2 — Outbound Pipeline', () => {
    it('maps all 8 outbound pipeline topics to exact roles, severities, paths, and syncAreas', () => {
      const wave = mapper.map(
        makeInput({
          topic: 'pick.wave_ready',
          recipientUserId: 'assigned-staff',
          payload: {
            pickWaveId: 'pw-1',
            waveCode: 'PICK-00000000-0000-4000-8000-000000000001',
            orderCount: 4,
          },
        }),
      );
      expect(wave.notifications.map((n) => n.target.targetRole)).toEqual([
        'WAREHOUSE_STAFF',
      ]);
      expect(at(wave.notifications, 0)).toMatchObject({
        severity: 'INFO',
        target: {
          recipientUserId: 'assigned-staff',
          warehouseId: CANONICAL_WAREHOUSE_ID,
        },
        targetPath: `/warehouse/picking?warehouse=${CANONICAL_WAREHOUSE_ID}&wave=pw-1`,
        params: {
          waveCode: 'PICK-00000000-0000-4000-8000-000000000001',
          orderCount: 4,
        },
      });
      expect(at(wave.uiSyncs, 0).uiSync.syncAreas).toEqual([
        'outbound.picking',
      ]);

      const shortReported = mapper.map(
        makeInput({
          topic: 'pick.short_reported',
          payload: { pickLineId: 'pl-1', shortageId: 'sh-1', sku: 'SKU-1' },
        }),
      );
      expect(
        shortReported.notifications.map((n) => n.target.targetRole),
      ).toEqual(['WAREHOUSE_MANAGER', 'OPS_DISPATCHER']);
      expect(
        shortReported.notifications.every(
          (n) =>
            n.severity === 'CRITICAL' && n.targetPath === '/warehouse/picking',
        ),
      ).toBe(true);
      expect(at(shortReported.uiSyncs, 0).uiSync.syncAreas).toEqual([
        'outbound.picking',
      ]);

      const shortReplaced = mapper.map(
        makeInput({
          topic: 'pick.short_replaced',
          payload: { shortageId: 'sh-1', sku: 'SKU-1' },
        }),
      );
      expect(
        shortReplaced.notifications.map((n) => n.target.targetRole),
      ).toEqual(['WAREHOUSE_STAFF']);
      expect(at(shortReplaced.notifications, 0).severity).toBe('INFO');
      expect(at(shortReplaced.notifications, 0).targetPath).toBe(
        '/warehouse/picking',
      );

      const cancelled = mapper.map(
        makeInput({
          topic: 'order.cancellation_requested',
          payload: { orderId: 'ord-9', orderCode: 'ORD-009' },
        }),
      );
      expect(cancelled.notifications.map((n) => n.target.targetRole)).toEqual([
        'WAREHOUSE_STAFF',
        'WAREHOUSE_MANAGER',
      ]);
      expect(
        cancelled.notifications.every(
          (n) =>
            n.severity === 'CRITICAL' && n.targetPath === '/warehouse/picking',
        ),
      ).toBe(true);
      expect(at(cancelled.uiSyncs, 0).uiSync.syncAreas).toEqual([
        'outbound.picking',
        'outbound.packing',
        'outbound.orders',
      ]);

      const readyPacking = mapper.map(
        makeInput({
          topic: 'order.picked_ready_for_packing',
          payload: { fulfillmentOrderId: 'fo-1' },
        }),
      );
      expect(
        readyPacking.notifications.map((n) => n.target.targetRole),
      ).toEqual(['WAREHOUSE_STAFF']);
      expect(at(readyPacking.notifications, 0)).toMatchObject({
        severity: 'INFO',
        targetPath: '/warehouse/packing',
      });
      expect(at(readyPacking.uiSyncs, 0).uiSync.syncAreas).toEqual([
        'outbound.packing',
        'outbound.picking',
      ]);

      const labelReady = mapper.map(
        makeInput({
          topic: 'shipment.label_ready',
          payload: { shipmentId: 'shp-1', trackingNumber: 'TRK-1' },
        }),
      );
      expect(labelReady.notifications.map((n) => n.target.targetRole)).toEqual([
        'WAREHOUSE_STAFF',
      ]);
      expect(at(labelReady.notifications, 0)).toMatchObject({
        severity: 'SUCCESS',
        targetPath: '/warehouse/packing',
      });
      expect(at(labelReady.uiSyncs, 0).uiSync.syncAreas).toEqual([
        'outbound.packing',
        'outbound.handover',
      ]);

      const labelFailed = mapper.map(
        makeInput({
          topic: 'shipment.label_failed',
          payload: { shipmentId: 'shp-2' },
        }),
      );
      expect(labelFailed.notifications.map((n) => n.target.targetRole)).toEqual(
        ['OPS_DISPATCHER', 'WAREHOUSE_MANAGER'],
      );
      expect(
        labelFailed.notifications.every(
          (n) => n.severity === 'CRITICAL' && n.targetPath === '/shipments',
        ),
      ).toBe(true);
      expect(at(labelFailed.uiSyncs, 0).uiSync.syncAreas).toEqual([
        'outbound.packing',
        'shipments.tracking',
      ]);

      const handedOver = mapper.map(
        makeInput({
          topic: 'parcel.handed_over',
          payload: { shipmentId: 'shp-3', orderId: 'ord-3' },
        }),
      );
      expect(handedOver.notifications).toHaveLength(1);
      expect(at(handedOver.notifications, 0).target.actorScope).toBe('TENANT');
      expect(at(handedOver.notifications, 0).severity).toBe('SUCCESS');
      expect(at(handedOver.notifications, 0).targetPath).toBe('/orders');
      expect(at(handedOver.uiSyncs, 0).uiSync.syncAreas).toEqual([
        'outbound.handover',
        'outbound.orders',
        'shipments.tracking',
      ]);
    });
  });

  describe('Flow 3 — Shipment Tracking & Daily SLA', () => {
    it('strictly suppresses intermediate transit statuses on shipment.status_changed (zero notifications, zero uiSyncs)', () => {
      const noisyStatuses = [
        'IN_TRANSIT',
        'PICKED_UP',
        'OUT_FOR_DELIVERY',
        'PENDING',
        'LABEL_CREATED',
        'AT_SORTING_HUB',
        '',
      ];
      for (const status of noisyStatuses) {
        expect(
          mapper.map(
            makeInput({
              topic: 'shipment.status_changed',
              payload: { shipmentId: 'shp-1', status },
            }),
          ),
        ).toEqual({ notifications: [], uiSyncs: [] });

        expect(
          mapper.map(
            makeInput({
              topic: 'shipment.status_changed',
              payload: { shipmentId: 'shp-1', canonicalStatus: status },
            }),
          ),
        ).toEqual({ notifications: [], uiSyncs: [] });
      }
    });

    it('emits shipment.status_changed for DELIVERED, DELIVERY_FAILED, RETURNING, and alerts OPS_DISPATCHER on LOST', () => {
      const cases: ReadonlyArray<{
        status: string;
        severity: 'SUCCESS' | 'WARNING' | 'CRITICAL';
        roles: readonly (string | null)[];
      }> = [
        { status: 'DELIVERED', severity: 'SUCCESS', roles: [null] },
        { status: 'DELIVERY_FAILED', severity: 'WARNING', roles: [null] },
        { status: 'RETURNING', severity: 'WARNING', roles: [null] },
        {
          status: 'LOST',
          severity: 'CRITICAL',
          roles: [null, 'OPS_DISPATCHER'],
        },
      ];

      for (const testCase of cases) {
        const res = mapper.map(
          makeInput({
            topic: 'shipment.status_changed',
            payload: { shipmentId: 'shp-10', canonicalStatus: testCase.status },
          }),
        );
        expect(res.notifications).toHaveLength(testCase.roles.length);
        expect(res.notifications.map((n) => n.target.targetRole)).toEqual(
          testCase.roles,
        );
        expect(
          res.notifications.every((n) => n.severity === testCase.severity),
        ).toBe(true);
        expect(res.uiSyncs.length).toBe(testCase.roles.length);
        expect(at(res.uiSyncs, 0).uiSync.syncAreas).toEqual([
          'shipments.tracking',
          'outbound.orders',
        ]);
      }
    });

    it('maps shipment.returned and all 3 SLA/handover exception topics', () => {
      const returned = mapper.map(
        makeInput({
          topic: 'shipment.returned',
          payload: { shipmentId: 'shp-20', returnOrderId: 'ret-20' },
        }),
      );
      expect(returned.notifications).toHaveLength(2);
      expect(at(returned.notifications, 0).target.actorScope).toBe('TENANT');
      expect(at(returned.notifications, 0).targetPath).toBe('/returns');
      expect(at(returned.notifications, 1).target.targetRole).toBe(
        'WAREHOUSE_MANAGER',
      );
      expect(at(returned.notifications, 1).targetPath).toBe(
        '/warehouse/returns',
      );
      expect(
        returned.notifications.every((n) => n.severity === 'WARNING'),
      ).toBe(true);
      expect(at(returned.uiSyncs, 0).uiSync.syncAreas).toEqual([
        'shipments.tracking',
        'returns.list',
      ]);

      const overdue = mapper.map(
        makeInput({
          topic: 'sla.handover_overdue',
          payload: { exceptionId: 'exc-1' },
        }),
      );
      expect(overdue.notifications.map((n) => n.target.targetRole)).toEqual([
        'WAREHOUSE_MANAGER',
        'OPS_DISPATCHER',
      ]);
      expect(at(overdue.notifications, 0)).toMatchObject({
        severity: 'CRITICAL',
        targetPath: '/exceptions',
      });
      expect(at(overdue.uiSyncs, 0).uiSync.syncAreas).toEqual([
        'sla.exceptions',
        'outbound.handover',
      ]);

      const stalled = mapper.map(
        makeInput({
          topic: 'sla.tracking_stalled',
          payload: { exceptionId: 'exc-2', stallHours: 52 },
        }),
      );
      expect(stalled.notifications.map((n) => n.target.targetRole)).toEqual([
        'OPS_DISPATCHER',
      ]);
      expect(at(stalled.notifications, 0)).toMatchObject({
        severity: 'WARNING',
        targetPath: '/exceptions',
      });
      expect(at(stalled.uiSyncs, 0).uiSync.syncAreas).toEqual([
        'sla.exceptions',
        'shipments.tracking',
      ]);

      const mismatch = mapper.map(
        makeInput({
          topic: 'handover.carrier_pickup_mismatch',
          payload: { manifestId: 'man-1' },
        }),
      );
      expect(mismatch.notifications.map((n) => n.target.targetRole)).toEqual([
        'OPS_DISPATCHER',
        'WAREHOUSE_MANAGER',
      ]);
      expect(at(mismatch.notifications, 0)).toMatchObject({
        severity: 'CRITICAL',
        targetPath: '/exceptions',
      });
      expect(at(mismatch.uiSyncs, 0).uiSync.syncAreas).toEqual([
        'sla.exceptions',
        'outbound.handover',
      ]);
    });
  });

  describe('Flow 6 — Warehouse Putaway & Bin Override', () => {
    it('maps all 4 putaway/putback topics with /warehouse/putaway and inbound.putaway sync', () => {
      const expected: ReadonlyArray<{
        topic: string;
        role: string;
        severity: string;
      }> = [
        {
          topic: 'putaway.plan_ready',
          role: 'WAREHOUSE_STAFF',
          severity: 'INFO',
        },
        {
          topic: 'putaway.capacity_required',
          role: 'WAREHOUSE_MANAGER',
          severity: 'WARNING',
        },
        {
          topic: 'putaway.bin_overridden',
          role: 'WAREHOUSE_STAFF',
          severity: 'INFO',
        },
        {
          topic: 'putback.retargeted',
          role: 'WAREHOUSE_STAFF',
          severity: 'INFO',
        },
      ];

      for (const item of expected) {
        const res = mapper.map(
          makeInput({
            topic: item.topic,
            payload: { putawayId: 'pw-1', binCode: 'A-01-02' },
          }),
        );
        expect(res.notifications).toHaveLength(1);
        expect(at(res.notifications, 0).target.targetRole).toBe(item.role);
        expect(at(res.notifications, 0).severity).toBe(item.severity);
        expect(at(res.notifications, 0).targetPath).toBe('/warehouse/putaway');
        expect(at(res.uiSyncs, 0).uiSync.syncAreas).toEqual([
          'inbound.putaway',
        ]);
      }
    });
  });

  describe('Flow 7 — Seller Inventory Withdrawal', () => {
    it('maps withdrawal.created and withdrawal.dispatched cleanly', () => {
      const created = mapper.map(
        makeInput({
          topic: 'withdrawal.created',
          payload: { withdrawalId: 'wd-1', withdrawalCode: 'WD-001' },
        }),
      );
      expect(created.notifications.map((n) => n.target.targetRole)).toEqual([
        'WAREHOUSE_MANAGER',
        'WAREHOUSE_STAFF',
      ]);
      expect(
        created.notifications.every(
          (n) =>
            n.severity === 'INFO' && n.targetPath === '/warehouse/withdrawals',
        ),
      ).toBe(true);
      expect(at(created.uiSyncs, 0).uiSync.syncAreas).toEqual([
        'inventory.withdrawals',
      ]);

      const dispatched = mapper.map(
        makeInput({
          topic: 'withdrawal.dispatched',
          payload: { withdrawalId: 'wd-1', withdrawalCode: 'WD-001' },
        }),
      );
      expect(dispatched.notifications).toHaveLength(1);
      expect(at(dispatched.notifications, 0).target.actorScope).toBe('TENANT');
      expect(at(dispatched.notifications, 0).severity).toBe('SUCCESS');
      expect(at(dispatched.notifications, 0).targetPath).toBe(
        '/inventory/withdrawals',
      );
      expect(at(dispatched.uiSyncs, 0).uiSync.syncAreas).toEqual([
        'inventory.withdrawals',
        'inventory.stocks',
      ]);
    });
  });

  describe('Security, Redaction, Deduplication & Persistence Isolation', () => {
    it('redacts financial, price, COD, contact, address, and secret fields for WAREHOUSE_STAFF', () => {
      const output = mapper.map(
        makeInput({
          topic: 'order.cancellation_requested',
          payload: {
            orderId: 'ord-77',
            orderNumber: 'ORD-077',
            orderCode: 'ORD-077',
            sku: 'SKU-77',
            qty: 3,
            codAmount: 450000,
            codAmountVnd: 450000,
            priceVnd: 150000,
            shippingFee: 25000,
            sellerEmail: 'owner@seller.vn',
            recipientPhone: '0901234567',
            customerContact: '0987654321',
            shippingAddress: '123 Secret St',
            orderValue: 450000,
            secretToken: 'tok_live_123',
            nested: { ignoreMe: true },
          },
        }),
      );

      const staffNotif = output.notifications.find(
        (n) => n.target.targetRole === 'WAREHOUSE_STAFF',
      );
      const managerNotif = output.notifications.find(
        (n) => n.target.targetRole === 'WAREHOUSE_MANAGER',
      );
      expect(staffNotif).toBeDefined();
      expect(managerNotif).toBeDefined();
      if (!staffNotif || !managerNotif) {
        throw new Error('Expected both staff and manager notifications');
      }

      expect(staffNotif.params).toEqual({
        orderId: 'ord-77',
        orderNumber: 'ORD-077',
        sku: 'SKU-77',
        qty: 3,
      });
      expect(managerNotif.params['secretToken']).toBeUndefined();
      expect(managerNotif.params['nested']).toBeUndefined();
      expect(managerNotif.params['orderCode']).toBe('ORD-077');
      expect(managerNotif.params['orderNumber']).toBe('ORD-077');
    });

    it('produces deterministic, role-unique dedupKeys that insert cleanly into InMemoryRealtimePersistence', async () => {
      const persistence = new InMemoryRealtimePersistence();
      const col = persistence.collection(COLLECTIONS.IN_APP_NOTIFICATIONS);

      const input = makeInput({
        topic: 'order.cancellation_requested',
        eventId: 'evt-multi-role-1',
        payload: { orderId: 'ord-1' },
      });

      const first = mapper.map(input);
      const second = mapper.map(input);

      expect(first.notifications.map((n) => n.dedupKey)).toEqual(
        second.notifications.map((n) => n.dedupKey),
      );
      expect(new Set(first.notifications.map((n) => n.dedupKey)).size).toBe(2);

      for (const intent of first.notifications) {
        await col.insert(toNotificationDoc(intent, input.occurredAt));
      }
      for (const intent of second.notifications) {
        await col.insertIfAbsent(toNotificationDoc(intent, input.occurredAt));
      }

      const stored = await col.findMany(() => true);
      expect(stored).toHaveLength(2);

      const staff = makeCanonicalPrincipal('WAREHOUSE_STAFF');
      const foreignStaff = makeCanonicalPrincipal('WAREHOUSE_STAFF', {
        warehouseIds: [CANONICAL_FOREIGN_WAREHOUSE_ID],
      });
      const seller = makeCanonicalPrincipal('SELLER_OWNER');

      expect(
        stored.filter((doc) => isNotificationVisibleToPrincipal(doc, staff)),
      ).toHaveLength(1);
      expect(
        stored.filter((doc) =>
          isNotificationVisibleToPrincipal(doc, foreignStaff),
        ),
      ).toHaveLength(0);
      expect(
        stored.filter((doc) => isNotificationVisibleToPrincipal(doc, seller)),
      ).toHaveLength(0);
    });

    it('fails closed when tenantId is missing on TENANT-scoped events and guards against unsafe path traversal', () => {
      const noTenant = mapper.map(
        makeInput({
          topic: 'asn.arrived',
          tenantId: null,
          payload: { asnId: 'asn-1' },
        }),
      );
      expect(noTenant).toEqual({ notifications: [], uiSyncs: [] });

      const traversal = mapper.map(
        makeInput({
          topic: 'receipt.reviewed',
          payload: { receiptId: '..', action: 'RETURN' },
        }),
      );
      expect(at(traversal.notifications, 0).targetPath).toBe(
        '/warehouse/inbound',
      );
    });
  });
});
