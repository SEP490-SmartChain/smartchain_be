import {
  CANONICAL_IDS,
  COLLECTIONS,
  createTestApp,
  makeCanonicalActor,
  seedCanonicalMobileInboundScenario,
} from '../../src/lib/mobile-inbound/shared';
import {
  AsnLookupController,
  C03_CONTROLLERS,
  C03_PROVIDERS,
  C03_ROUTES,
} from '../../src/lib/mobile-inbound/features/asn-lookup';

const START_OPERATION_KEY = '33333333-3333-4333-8333-333333333333';

function createSubject() {
  const app = createTestApp({
    controllers: C03_CONTROLLERS,
    providers: C03_PROVIDERS,
  });
  return {
    app,
    controller: app.get(AsnLookupController),
    actor: makeCanonicalActor(),
    warehouseId: CANONICAL_IDS.WAREHOUSE_ID,
  };
}

describe('AsnLookupController.lookup', () => {
  it('returns seller, declared lines and quantities when scanning the ASN code', async () => {
    const { app, controller, actor, warehouseId } = createSubject();
    await seedCanonicalMobileInboundScenario(app.persistence, {
      multiLine: true,
    });

    const result = await controller.lookup(
      actor,
      warehouseId,
      '  ASN-2026-0800  ',
    );

    expect(result).toMatchObject({
      asnId: CANONICAL_IDS.ASN_ID,
      asnCode: 'ASN-2026-0800',
      externalReference: 'PO-SELLER-800',
      sellerName: 'Shop Thời Trang Local Brand',
      status: 'SUBMITTED',
      asnVersion: 1,
      receiptId: null,
      receiptVersion: null,
    });
    expect(result.lines).toHaveLength(2);
    expect(result.lines[0]).toMatchObject({
      inboundLineId: CANONICAL_IDS.LINE_1_ID,
      sku: 'SKU-SHIRT-800',
      declaredQty: 800,
    });
    expect(result.lines[1]).toMatchObject({
      inboundLineId: CANONICAL_IDS.LINE_2_ID,
      sku: 'SKU-HOODIE-200',
      declaredQty: 200,
    });
  });

  it('finds a shipment by external reference and by carton label', async () => {
    const { app, controller, actor, warehouseId } = createSubject();
    await seedCanonicalMobileInboundScenario(app.persistence);

    const byExternalReference = await controller.lookup(
      actor,
      warehouseId,
      'PO-SELLER-800',
    );
    const byCartonLabel = await controller.lookup(
      actor,
      warehouseId,
      'CTN-2026-0800-02',
    );

    expect(byExternalReference.asnId).toBe(CANONICAL_IDS.ASN_ID);
    expect(byCartonLabel.asnId).toBe(CANONICAL_IDS.ASN_ID);
  });

  it('rejects with INBOUND.ASN_NOT_FOUND when the code is unknown and creates no receipt', async () => {
    const { app, controller, actor, warehouseId } = createSubject();
    await seedCanonicalMobileInboundScenario(app.persistence);

    await expect(
      controller.lookup(actor, warehouseId, 'UNKNOWN-CODE'),
    ).rejects.toMatchObject({
      statusCode: 404,
      code: 'INBOUND.ASN_NOT_FOUND',
      message: 'Không tìm thấy phiếu gửi hàng',
    });

    const receipts = await app.persistence
      .collection(COLLECTIONS.INBOUND_RECEIPTS)
      .findMany(() => true);
    expect(receipts).toHaveLength(0);
    const shipments = await app.persistence
      .collection(COLLECTIONS.INBOUND_SHIPMENTS)
      .findMany(() => true);
    expect(shipments).toHaveLength(1);
  });

  it('does not expose DRAFT or CANCELLED shipments', async () => {
    const { app, controller, actor, warehouseId } = createSubject();
    await seedCanonicalMobileInboundScenario(app.persistence);
    await app.persistence
      .collection(COLLECTIONS.INBOUND_SHIPMENTS)
      .update(CANONICAL_IDS.ASN_ID, (asn) => ({ ...asn, status: 'CANCELLED' }));

    await expect(
      controller.lookup(actor, warehouseId, 'ASN-2026-0800'),
    ).rejects.toMatchObject({ code: 'INBOUND.ASN_NOT_FOUND' });
  });

  it('rejects with INBOUND.FORBIDDEN_WAREHOUSE_SCOPE for another warehouse', async () => {
    const { app, controller, warehouseId } = createSubject();
    await seedCanonicalMobileInboundScenario(app.persistence);
    const otherWarehouseActor = makeCanonicalActor({
      assignedWarehouseIds: [CANONICAL_IDS.OTHER_WAREHOUSE_ID],
    });

    await expect(
      controller.lookup(otherWarehouseActor, warehouseId, 'ASN-2026-0800'),
    ).rejects.toMatchObject({
      statusCode: 403,
      code: 'INBOUND.FORBIDDEN_WAREHOUSE_SCOPE',
    });
  });
});

describe('AsnLookupController.startInspection', () => {
  it('moves the ASN to RECEIVING and creates a receipt session', async () => {
    const { app, controller, actor, warehouseId } = createSubject();
    await seedCanonicalMobileInboundScenario(app.persistence);

    const session = await controller.startInspection(
      actor,
      warehouseId,
      CANONICAL_IDS.ASN_ID,
      { operationKey: START_OPERATION_KEY, expectedAsnVersion: 1 },
    );

    expect(session).toMatchObject({
      asnId: CANONICAL_IDS.ASN_ID,
      asnCode: 'ASN-2026-0800',
      sellerName: 'Shop Thời Trang Local Brand',
      receiptVersion: 1,
      receivingRound: 1,
      status: 'RECEIVING',
    });
    expect(session.receiptId).toMatch(/^[0-9a-f-]{36}$/);
    expect(session.lines[0]?.declaredQty).toBe(800);

    const asn = await app.persistence
      .collection(COLLECTIONS.INBOUND_SHIPMENTS)
      .findById(CANONICAL_IDS.ASN_ID);
    expect(asn).toMatchObject({ status: 'RECEIVING', version: 2 });
    expect(asn?.arrivedAt).not.toBeNull();

    const receipt = await app.persistence
      .collection(COLLECTIONS.INBOUND_RECEIPTS)
      .findById(session.receiptId);
    expect(receipt).toMatchObject({
      inboundShipmentId: CANONICAL_IDS.ASN_ID,
      receivedByPlatformUserId: CANONICAL_IDS.STAFF_USER_ID,
      operationKey: START_OPERATION_KEY,
      status: 'RECEIVING',
      receivingRound: 1,
    });
  });

  it('replays idempotently when the same operationKey is submitted again', async () => {
    const { app, controller, actor, warehouseId } = createSubject();
    await seedCanonicalMobileInboundScenario(app.persistence);
    const input = {
      operationKey: START_OPERATION_KEY,
      expectedAsnVersion: 1,
    };

    const first = await controller.startInspection(
      actor,
      warehouseId,
      CANONICAL_IDS.ASN_ID,
      input,
    );
    const second = await controller.startInspection(
      actor,
      warehouseId,
      CANONICAL_IDS.ASN_ID,
      input,
    );

    expect(second.receiptId).toBe(first.receiptId);
    expect(second.receiptVersion).toBe(first.receiptVersion);

    const asn = await app.persistence
      .collection(COLLECTIONS.INBOUND_SHIPMENTS)
      .findById(CANONICAL_IDS.ASN_ID);
    expect(asn?.version).toBe(2);
    const receipts = await app.persistence
      .collection(COLLECTIONS.INBOUND_RECEIPTS)
      .findMany(() => true);
    expect(receipts).toHaveLength(1);
  });

  it('rejects with INBOUND.VERSION_CONFLICT when the ASN version is stale', async () => {
    const { app, controller, actor, warehouseId } = createSubject();
    await seedCanonicalMobileInboundScenario(app.persistence);

    await expect(
      controller.startInspection(actor, warehouseId, CANONICAL_IDS.ASN_ID, {
        operationKey: START_OPERATION_KEY,
        expectedAsnVersion: 7,
      }),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'INBOUND.VERSION_CONFLICT',
    });

    const receipts = await app.persistence
      .collection(COLLECTIONS.INBOUND_RECEIPTS)
      .findMany(() => true);
    expect(receipts).toHaveLength(0);
  });

  it('returns the active session when inspection already started', async () => {
    const { app, controller, actor, warehouseId } = createSubject();
    await seedCanonicalMobileInboundScenario(app.persistence);
    const first = await controller.startInspection(
      actor,
      warehouseId,
      CANONICAL_IDS.ASN_ID,
      { operationKey: START_OPERATION_KEY, expectedAsnVersion: 1 },
    );

    const resumed = await controller.startInspection(
      actor,
      warehouseId,
      CANONICAL_IDS.ASN_ID,
      {
        operationKey: '44444444-4444-4444-8444-444444444444',
        expectedAsnVersion: 2,
      },
    );

    expect(resumed.receiptId).toBe(first.receiptId);
    const receipts = await app.persistence
      .collection(COLLECTIONS.INBOUND_RECEIPTS)
      .findMany(() => true);
    expect(receipts).toHaveLength(1);
  });

  it('rejects with INBOUND.ASN_NOT_FOUND when the ASN does not belong to the warehouse', async () => {
    const { controller, actor, warehouseId } = createSubject();
    await expect(
      controller.startInspection(actor, warehouseId, CANONICAL_IDS.ASN_ID, {
        operationKey: START_OPERATION_KEY,
        expectedAsnVersion: 1,
      }),
    ).rejects.toMatchObject({
      statusCode: 404,
      code: 'INBOUND.ASN_NOT_FOUND',
      message: 'Không tìm thấy phiếu gửi hàng',
    });
  });

  it('rejects with INBOUND.ASN_NOT_RECEIVABLE for a completed ASN', async () => {
    const { app, controller, actor, warehouseId } = createSubject();
    await seedCanonicalMobileInboundScenario(app.persistence);
    await app.persistence
      .collection(COLLECTIONS.INBOUND_SHIPMENTS)
      .update(CANONICAL_IDS.ASN_ID, (asn) => ({ ...asn, status: 'COMPLETED' }));

    await expect(
      controller.startInspection(actor, warehouseId, CANONICAL_IDS.ASN_ID, {
        operationKey: START_OPERATION_KEY,
        expectedAsnVersion: 1,
      }),
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'INBOUND.ASN_NOT_RECEIVABLE',
    });
  });

  it('rejects an operationKey that is not a UUIDv4', async () => {
    const { app, controller, actor, warehouseId } = createSubject();
    await seedCanonicalMobileInboundScenario(app.persistence);

    await expect(
      controller.startInspection(actor, warehouseId, CANONICAL_IDS.ASN_ID, {
        operationKey: 'not-a-uuid',
        expectedAsnVersion: 1,
      }),
    ).rejects.toMatchObject({
      statusCode: 400,
      code: 'INBOUND.MOBILE_INVALID_INPUT',
    });
  });
});

describe('C03 route precedence', () => {
  it('declares the static lookup route before the dynamic ASN route', () => {
    const staticRoutes = C03_ROUTES.filter(
      (route) => route.routeKind === 'STATIC',
    );
    const dynamicRoutes = C03_ROUTES.filter(
      (route) => route.routeKind === 'DYNAMIC',
    );

    expect(staticRoutes.map((route) => route.path)).toEqual(['/lookup']);
    expect(dynamicRoutes).toHaveLength(1);
    const staticIndex = C03_ROUTES.findIndex(
      (route) => route.path === '/lookup',
    );
    const dynamicIndex = C03_ROUTES.findIndex((route) =>
      route.path.includes(':asnId'),
    );
    expect(staticIndex).toBeLessThan(dynamicIndex);
  });
});
