import {
  COLLECTIONS,
  type BinLocationDoc,
  type ContentPersistence,
  type InboundLineDoc,
  type InboundReceiptDoc,
  type InboundShipmentDoc,
  type MobileActorPrincipal,
  type ReceiptEvidenceDoc,
} from './entities';

export const CANONICAL_IDS = {
  TENANT_ID: '00000100-0000-4000-8000-000000000001',
  WAREHOUSE_ID: '00000400-0000-4000-8000-000000000001',
  OTHER_WAREHOUSE_ID: '00000400-0000-4000-8000-000000000002',
  STAFF_USER_ID: '00000200-0000-4000-8000-000000000011',
  ASN_ID: '00000500-0000-4000-8000-000000000001',
  LINE_1_ID: '00000510-0000-4000-8000-000000000001',
  LINE_2_ID: '00000510-0000-4000-8000-000000000002',
  PRODUCT_1_ID: '00000300-0000-4000-8000-000000000001',
  PRODUCT_2_ID: '00000300-0000-4000-8000-000000000002',
  RECEIPT_ID: '00000520-0000-4000-8000-000000000001',
  VIDEO_EVIDENCE_ID: '00000530-0000-4000-8000-000000000001',
  ZONE_STORAGE_ID: '00000410-0000-4000-8000-000000000001',
  BIN_STORAGE_ID: '00000420-0000-4000-8000-000000000001',
} as const;

export function makeCanonicalActor(
  overrides?: Partial<MobileActorPrincipal>,
): MobileActorPrincipal {
  return {
    platformUserId: CANONICAL_IDS.STAFF_USER_ID,
    actorScope: 'PLATFORM',
    roles: ['WAREHOUSE_STAFF'],
    assignedWarehouseIds: [CANONICAL_IDS.WAREHOUSE_ID],
    ...overrides,
  };
}

export function makeCanonicalAsn(
  overrides?: Partial<InboundShipmentDoc>,
): InboundShipmentDoc {
  return {
    id: CANONICAL_IDS.ASN_ID,
    tenantId: CANONICAL_IDS.TENANT_ID,
    sellerName: 'Shop Thời Trang Local Brand',
    warehouseId: CANONICAL_IDS.WAREHOUSE_ID,
    asnCode: 'ASN-2026-0800',
    externalReference: 'PO-SELLER-800',
    cartonLabelRefs: ['CTN-2026-0800-01', 'CTN-2026-0800-02'],
    cartonCount: 2,
    status: 'SUBMITTED',
    expectedArrivalAt: '2026-11-15T09:00:00.000Z',
    arrivedAt: null,
    version: 1,
    createdAt: '2026-11-14T08:00:00.000Z',
    updatedAt: '2026-11-14T08:00:00.000Z',
    ...overrides,
  };
}

export function makeCanonicalInboundLine(
  overrides?: Partial<InboundLineDoc>,
): InboundLineDoc {
  return {
    id: CANONICAL_IDS.LINE_1_ID,
    tenantId: CANONICAL_IDS.TENANT_ID,
    warehouseId: CANONICAL_IDS.WAREHOUSE_ID,
    inboundShipmentId: CANONICAL_IDS.ASN_ID,
    lineNo: 1,
    productId: CANONICAL_IDS.PRODUCT_1_ID,
    sku: 'SKU-SHIRT-800',
    productName: 'Áo thun Cotton ORCA Basic',
    declaredQty: 800,
    declaredLotCode: 'LOT-SHIRT-202611',
    declaredExpiryOn: null,
    unitWeightG: 200,
    unitVolumeM3: '0.000500',
    ...overrides,
  };
}

export function makeCanonicalSecondInboundLine(
  overrides?: Partial<InboundLineDoc>,
): InboundLineDoc {
  return makeCanonicalInboundLine({
    id: CANONICAL_IDS.LINE_2_ID,
    lineNo: 2,
    productId: CANONICAL_IDS.PRODUCT_2_ID,
    sku: 'SKU-HOODIE-200',
    productName: 'Áo khoác Hoodie ORCA',
    declaredQty: 200,
    declaredLotCode: 'LOT-HOODIE-202611',
    unitWeightG: 500,
    unitVolumeM3: '0.001500',
    ...overrides,
  });
}

export function makeCanonicalReceipt(
  overrides?: Partial<InboundReceiptDoc>,
): InboundReceiptDoc {
  return {
    id: CANONICAL_IDS.RECEIPT_ID,
    tenantId: CANONICAL_IDS.TENANT_ID,
    warehouseId: CANONICAL_IDS.WAREHOUSE_ID,
    inboundShipmentId: CANONICAL_IDS.ASN_ID,
    receivedByPlatformUserId: CANONICAL_IDS.STAFF_USER_ID,
    operationKey: '11111111-1111-4111-8111-111111111111',
    status: 'RECEIVING',
    receivingRound: 1,
    version: 1,
    startedAt: '2026-11-15T10:00:00.000Z',
    completedAt: null,
    createdAt: '2026-11-15T10:00:00.000Z',
    updatedAt: '2026-11-15T10:00:00.000Z',
    ...overrides,
  };
}

export function makeCanonicalVideoEvidence(
  overrides?: Partial<ReceiptEvidenceDoc>,
): ReceiptEvidenceDoc {
  return {
    id: CANONICAL_IDS.VIDEO_EVIDENCE_ID,
    tenantId: CANONICAL_IDS.TENANT_ID,
    warehouseId: CANONICAL_IDS.WAREHOUSE_ID,
    receiptId: CANONICAL_IDS.RECEIPT_ID,
    receivingRecordId: null,
    uploadedByPlatformUserId: CANONICAL_IDS.STAFF_USER_ID,
    operationKey: '22222222-2222-4222-8222-222222222222',
    objectKey: `evidence/${CANONICAL_IDS.TENANT_ID}/${CANONICAL_IDS.RECEIPT_ID}/unboxing.mp4`,
    contentType: 'video/mp4',
    fileSizeBytes: 15_728_640,
    sha256: 'a'.repeat(64),
    note: 'Video quay quá trình mở kiện và kiểm đếm thực tế trên điện thoại',
    receivingRound: 1,
    createdAt: '2026-11-15T10:01:00.000Z',
    verifiedAt: '2026-11-15T10:02:00.000Z',
    deletedAt: null,
    ...overrides,
  };
}

export function makeCanonicalBinLocation(
  overrides?: Partial<BinLocationDoc>,
): BinLocationDoc {
  return {
    id: CANONICAL_IDS.BIN_STORAGE_ID,
    warehouseId: CANONICAL_IDS.WAREHOUSE_ID,
    zoneId: CANONICAL_IDS.ZONE_STORAGE_ID,
    zoneCode: 'ZONE-A',
    zoneType: 'STORAGE',
    code: 'BIN-A01-R02-S01',
    barcode: 'QR-BIN-A01-R02-S01',
    isActive: true,
    maxWeightG: 500_000,
    maxVolumeM3: '5.000000',
    availableWeightG: 450_000,
    availableVolumeM3: '4.500000',
    ...overrides,
  };
}

export async function seedCanonicalMobileInboundScenario(
  persistence: ContentPersistence,
  options?: { multiLine?: boolean; preArrivedReceipt?: boolean },
): Promise<{
  asn: InboundShipmentDoc;
  lines: readonly InboundLineDoc[];
  bin: BinLocationDoc;
  receipt?: InboundReceiptDoc;
}> {
  const asn = makeCanonicalAsn(
    options?.preArrivedReceipt
      ? {
          status: 'RECEIVING',
          arrivedAt: '2026-11-15T10:00:00.000Z',
          version: 2,
        }
      : undefined,
  );
  await persistence.collection(COLLECTIONS.INBOUND_SHIPMENTS).insert(asn);

  const line1 = makeCanonicalInboundLine();
  await persistence.collection(COLLECTIONS.INBOUND_LINES).insert(line1);
  const lines: InboundLineDoc[] = [line1];

  if (options?.multiLine) {
    const line2 = makeCanonicalSecondInboundLine();
    await persistence.collection(COLLECTIONS.INBOUND_LINES).insert(line2);
    lines.push(line2);
  }

  const bin = makeCanonicalBinLocation();
  await persistence.collection(COLLECTIONS.BIN_LOCATIONS).insert(bin);

  let receipt: InboundReceiptDoc | undefined;
  if (options?.preArrivedReceipt) {
    receipt = makeCanonicalReceipt();
    await persistence.collection(COLLECTIONS.INBOUND_RECEIPTS).insert(receipt);
  }

  return { asn, lines, bin, receipt };
}
