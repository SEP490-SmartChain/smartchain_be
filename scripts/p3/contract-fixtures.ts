/**
 * Canonical, synthetic P3 fixtures (build/test tooling only).
 *
 * Values are deterministic and contain no real customer data. The fixture
 * catalog is executed by the contract checker, validated by the BE DTO/global
 * validation rules in `contracts.spec.ts`, copied to the FE checkout, and
 * replayed against FR production Zod parsers in `tests/p3-contracts.test.mjs`.
 *
 * Every entry is `satisfies`-typed against the source-derived wire contract, so
 * a changed DTO/controller projection that is not reflected here cannot compile.
 */
import type { P3Requests, P3Responses } from './contracts';

/** Deterministic UUIDv4-shaped synthetic identifiers (never real records). */
export const P3_FIXTURE_IDS = {
  countOperation: '00000000-0000-4000-8000-000000000101',
  assignmentOperation: '00000000-0000-4000-8000-000000000102',
  observationOperation: '00000000-0000-4000-8000-000000000103',
  reviewOperation: '00000000-0000-4000-8000-000000000104',
  postOperation: '00000000-0000-4000-8000-000000000105',
  disposalRequestOperation: '00000000-0000-4000-8000-000000000106',
  disposalReviewOperation: '00000000-0000-4000-8000-000000000107',
  disposalExecuteOperation: '00000000-0000-4000-8000-000000000108',
  putbackRequestOperation: '00000000-0000-4000-8000-000000000109',
  putbackRetargetOperation: '00000000-0000-4000-8000-000000000110',
  putbackConfirmOperation: '00000000-0000-4000-8000-000000000111',
  returnRequestOperation: '00000000-0000-4000-8000-000000000112',
  returnAuthorizeOperation: '00000000-0000-4000-8000-000000000113',
  returnArrivalOperation: '00000000-0000-4000-8000-000000000114',
  returnInspectOperation: '00000000-0000-4000-8000-000000000115',
  returnReviewOperation: '00000000-0000-4000-8000-000000000116',
  returnStockOperation: '00000000-0000-4000-8000-000000000117',
  recallOperation: '00000000-0000-4000-8000-000000000118',
  recallNotifyOperation: '00000000-0000-4000-8000-000000000119',
  cursor: '00000000-0000-4000-8000-000000000120',
  warehouse: '00000000-0000-4000-8000-000000000121',
  bin: '00000000-0000-4000-8000-000000000122',
  quarantineBin: '00000000-0000-4000-8000-000000000123',
  staff: '00000000-0000-4000-8000-000000000124',
  manager: '00000000-0000-4000-8000-000000000125',
  stock: '00000000-0000-4000-8000-000000000126',
  count: '00000000-0000-4000-8000-000000000127',
  countLine: '00000000-0000-4000-8000-000000000128',
  disposal: '00000000-0000-4000-8000-000000000129',
  putback: '00000000-0000-4000-8000-000000000130',
  pickConfirmation: '00000000-0000-4000-8000-000000000131',
  fulfillmentOrder: '00000000-0000-4000-8000-000000000132',
  fulfillmentItemLot: '00000000-0000-4000-8000-000000000133',
  returnOrder: '00000000-0000-4000-8000-000000000134',
  returnLine: '00000000-0000-4000-8000-000000000135',
  lot: '00000000-0000-4000-8000-000000000136',
  product: '00000000-0000-4000-8000-000000000137',
  pick: '00000000-0000-4000-8000-000000000138',
  shipment: '00000000-0000-4000-8000-000000000139',
  order: '00000000-0000-4000-8000-000000000140',
  carrier: '00000000-0000-4000-8000-000000000141',
} as const;

const command = {
  operationId: P3_FIXTURE_IDS.countOperation,
  expectedVersion: 3,
} as const;

const canonicalEvidence = {
  contentType: 'image/png',
  fileSizeBytes: 12,
  sha256: '0'.repeat(64),
} as const;

const uploadContract = {
  method: 'PUT',
  uploadUrl: 'https://private.example.test/p3/upload?signature=synthetic',
  expiresInSeconds: 60,
  headers: { 'content-type': 'image/png' },
} as const;

const downloadContract = {
  downloadUrl: 'https://private.example.test/p3/download?signature=synthetic',
  expiresInSeconds: 60,
} as const;

const resultContract = {
  id: P3_FIXTURE_IDS.count,
  version: 4,
  status: 'COUNTING',
} as const;

/** Canonical valid requests, one per contract root. */
export function requestFixtures(): P3Requests {
  return {
    countPlan: {
      operationId: P3_FIXTURE_IDS.countOperation,
      binIds: [P3_FIXTURE_IDS.bin],
      skuCodes: ['P3-SYNTHETIC-SKU'],
      countWindowStart: '2026-11-13T01:00:00.000Z',
      countWindowEnd: '2026-11-13T03:00:00.000Z',
      assigneeId: P3_FIXTURE_IDS.staff,
      reason: 'Periodic count fixture',
    },
    countAssignment: {
      operationId: P3_FIXTURE_IDS.assignmentOperation,
      expectedVersion: 2,
      assigneeId: P3_FIXTURE_IDS.staff,
      reason: 'Reassign blind count fixture',
    },
    countObservation: {
      operationId: P3_FIXTURE_IDS.observationOperation,
      expectedVersion: 3,
      lineId: P3_FIXTURE_IDS.countLine,
      binScan: 'BIN-P3-01',
      skuScan: 'P3-SYNTHETIC-SKU',
      lotScan: 'LOT-P3-001',
      observedQty: 0,
      evidence: canonicalEvidence,
    },
    countReview: {
      operationId: P3_FIXTURE_IDS.reviewOperation,
      expectedVersion: 4,
      decision: 'APPROVE',
      reason: 'Count difference reviewed',
    },
    countCommand: { ...command },
    countEvidence: { ...canonicalEvidence },
    workflowListQuery: { cursor: P3_FIXTURE_IDS.cursor },
    disposalRequest: {
      operationId: P3_FIXTURE_IDS.disposalRequestOperation,
      stockId: P3_FIXTURE_IDS.stock,
      qty: 2,
      reason: 'Expired stock disposal fixture',
      authorizationMode: 'CONSENT',
    },
    disposalReview: {
      operationId: P3_FIXTURE_IDS.disposalReviewOperation,
      expectedVersion: 1,
      decision: 'APPROVE',
      reason: 'Consent verified by manager',
    },
    disposalExecute: {
      operationId: P3_FIXTURE_IDS.disposalExecuteOperation,
      expectedVersion: 2,
      binScan: 'BIN-P3-01',
      skuScan: 'P3-SYNTHETIC-SKU',
      lotScan: 'LOT-P3-001',
      evidence: canonicalEvidence,
    },
    putbackRequest: {
      operationId: P3_FIXTURE_IDS.putbackRequestOperation,
      pickConfirmationId: P3_FIXTURE_IDS.pickConfirmation,
      toBinId: P3_FIXTURE_IDS.bin,
      assigneeId: P3_FIXTURE_IDS.staff,
      qty: 1,
      reason: 'Cancelled parcel putback fixture',
    },
    putbackRetarget: {
      operationId: P3_FIXTURE_IDS.putbackRetargetOperation,
      expectedVersion: 1,
      toBinId: P3_FIXTURE_IDS.quarantineBin,
      assigneeId: P3_FIXTURE_IDS.staff,
      reason: 'Retarget putback fixture',
    },
    putbackConfirm: {
      operationId: P3_FIXTURE_IDS.putbackConfirmOperation,
      expectedVersion: 2,
      binScan: 'BIN-P3-01',
      skuScan: 'P3-SYNTHETIC-SKU',
      lotScan: 'LOT-P3-001',
    },
    returnRequest: {
      operationId: P3_FIXTURE_IDS.returnRequestOperation,
      fulfillmentOrderId: P3_FIXTURE_IDS.fulfillmentOrder,
      reason: 'Post-delivery return fixture',
      lines: [
        {
          fulfillmentItemLotId: P3_FIXTURE_IDS.fulfillmentItemLot,
          qty: 1,
        },
      ],
      pickup: {
        name: 'Synthetic Recipient',
        phone: '0900000001',
        address: '1 Synthetic Street, Ward 1',
        provinceCode: 'HCM',
        wardCode: 'W01',
      },
    },
    returnAuthorize: {
      operationId: P3_FIXTURE_IDS.returnAuthorizeOperation,
      expectedVersion: 1,
      parcel: { weightG: 1200, lengthCm: 20, widthCm: 15, heightCm: 10 },
    },
    returnArrival: {
      operationId: P3_FIXTURE_IDS.returnArrivalOperation,
      expectedVersion: 2,
      parcelScan: 'RETURN-PARCEL-P3-001',
    },
    returnInspect: {
      operationId: P3_FIXTURE_IDS.returnInspectOperation,
      expectedVersion: 3,
      lineId: P3_FIXTURE_IDS.returnLine,
      receivedQty: 1,
      classification: 'ACCEPTED',
      evidence: canonicalEvidence,
    },
    returnReview: {
      operationId: P3_FIXTURE_IDS.returnReviewOperation,
      expectedVersion: 4,
      lineId: P3_FIXTURE_IDS.returnLine,
      decision: 'APPROVE',
      reason: 'Inspection verified by manager',
    },
    returnStock: {
      operationId: P3_FIXTURE_IDS.returnStockOperation,
      expectedVersion: 5,
      lineId: P3_FIXTURE_IDS.returnLine,
      toBinId: P3_FIXTURE_IDS.bin,
      destination: 'SELLABLE',
      binScan: 'BIN-P3-01',
      skuScan: 'P3-SYNTHETIC-SKU',
      lotScan: 'LOT-P3-001',
    },
    recall: {
      operationId: P3_FIXTURE_IDS.recallOperation,
      expectedVersion: 7,
      reason: 'Quality hold recall fixture',
    },
    recallNotify: {
      operationId: P3_FIXTURE_IDS.recallNotifyOperation,
      expectedVersion: 8,
      cursor: P3_FIXTURE_IDS.cursor,
    },
  };
}

const managerCountLine = {
  id: P3_FIXTURE_IDS.countLine,
  sku: 'P3-SYNTHETIC-SKU',
  lotCode: 'LOT-P3-001',
  binCode: 'BIN-P3-01',
  observedQty: 0,
  reviewStatus: 'APPROVED',
  hasEvidence: true,
  expectedQty: 2,
  varianceQty: -2,
  variancePercent: -100,
} as const;

/**
 * Staff projection of the same line: expected/variance keys must not exist at
 * all (not even as null), matching the service allowlist projection.
 */
export const STAFF_BLIND_COUNT_LINE = {
  id: P3_FIXTURE_IDS.countLine,
  sku: 'P3-SYNTHETIC-SKU',
  lotCode: 'LOT-P3-001',
  binCode: 'BIN-P3-01',
  observedQty: 0,
  reviewStatus: 'PENDING',
  hasEvidence: true,
} as const;

export const PII_CANARY = 'P3-CANARY-SYNTHETIC-RECIPIENT-ONLY' as const;
export const MASKED_PHONE_CANARY = '*********01' as const;

/** Canonical valid responses, one per contract root. */
export function responseFixtures(): P3Responses {
  return {
    countPage: {
      items: [
        {
          id: P3_FIXTURE_IDS.count,
          version: 4,
          status: 'COUNTING',
          round: 1,
          reviewReason: null,
          createReason: 'Periodic count fixture',
          countWindowStart: '2026-11-13T01:00:00.000Z',
          countWindowEnd: '2026-11-13T03:00:00.000Z',
          snapshotAt: '2026-11-13T00:59:00.000Z',
          assignedToPlatformUserId: P3_FIXTURE_IDS.staff,
          lines: [{ ...managerCountLine }],
        },
      ],
      nextCursor: null,
    },
    countOptions: {
      bins: [
        { id: P3_FIXTURE_IDS.bin, code: 'BIN-P3-01', barcode: 'BC-P3-01' },
      ],
      staff: [
        { id: P3_FIXTURE_IDS.staff, fullName: 'Synthetic Warehouse Staff' },
      ],
      skuCodes: ['P3-SYNTHETIC-SKU'],
    },
    countPlanResult: {
      id: P3_FIXTURE_IDS.count,
      version: 1,
      status: 'PLANNED',
      lineCount: 1,
    },
    countCommandResult: { ...resultContract },
    countEvidenceUpload: { ...uploadContract },
    evidenceDownload: { ...downloadContract },
    disposalPage: {
      items: [
        {
          id: P3_FIXTURE_IDS.disposal,
          version: 2,
          status: 'APPROVED',
          qty: 2,
          executedQty: 0,
          reason: 'Expired stock disposal fixture',
          reviewReason: 'Consent verified by manager',
          authorizationMode: 'CONSENT',
          policyExceptionCode: null,
          policyExpiresAt: null,
          sku: 'P3-SYNTHETIC-SKU',
          binCode: 'BIN-P3-01',
          lotCode: 'LOT-P3-001',
          hasEvidence: true,
        },
      ],
      nextCursor: null,
    },
    disposalCommandResult: {
      id: P3_FIXTURE_IDS.disposal,
      version: 1,
      status: 'REQUESTED',
    },
    disposalEvidenceUpload: { ...uploadContract },
    putbackPage: {
      items: [
        {
          id: P3_FIXTURE_IDS.putback,
          version: 2,
          status: 'OPEN',
          qty: 1,
          binCode: 'BIN-P3-01',
          lotCode: 'LOT-P3-001',
          sku: 'P3-SYNTHETIC-SKU',
        },
      ],
      nextCursor: null,
    },
    putbackOptions: {
      staff: [
        {
          id: P3_FIXTURE_IDS.staff,
          fullName: 'Synthetic Warehouse Staff',
        },
      ],
      sources: [
        {
          id: P3_FIXTURE_IDS.pickConfirmation,
          sku: 'P3-SYNTHETIC-SKU',
          lotCode: 'LOT-P3-001',
          qty: 1,
        },
      ],
      bins: [
        { id: P3_FIXTURE_IDS.bin, code: 'BIN-P3-01', zoneType: 'STORAGE' },
      ],
    },
    putbackCommandResult: {
      id: P3_FIXTURE_IDS.putback,
      version: 1,
      status: 'OPEN',
    },
    returnPage: {
      items: [
        {
          id: P3_FIXTURE_IDS.returnOrder,
          version: 4,
          fulfillmentOrderId: P3_FIXTURE_IDS.fulfillmentOrder,
          kind: 'POST_DELIVERY',
          status: 'ARRIVED',
          reason: 'Post-delivery return fixture',
          requestedAt: '2026-11-10T02:00:00.000Z',
          arrivedAt: '2026-11-12T04:00:00.000Z',
          inspectionDueAt: '2026-11-14T04:00:00.000Z',
          inspectionOverdue: false,
          reverseBookingState: 'UNKNOWN',
          reverseTrackingNumber: 'RETURN-TRACK-P3-001',
          reverseCarrierCode: 'GHN',
          reverseLabelShipmentId: null,
          reverseShipmentStatus: 'INTENT',
          warehouseNoticeStatus: 'SENT',
          lines: [
            {
              id: P3_FIXTURE_IDS.returnLine,
              sourceId: P3_FIXTURE_IDS.fulfillmentItemLot,
              lotId: P3_FIXTURE_IDS.lot,
              sku: 'P3-SYNTHETIC-SKU',
              lotCode: 'LOT-P3-001',
              requestedQty: 1,
              receivedQty: 1,
              restockedQty: 0,
              quarantinedQty: 0,
              classification: 'ACCEPTED',
              reviewed: true,
              hasEvidence: true,
              targetStockId: null,
              reviewReason: 'Inspection verified by manager',
            },
          ],
        },
      ],
      nextCursor: null,
    },
    returnEligiblePage: {
      items: [
        {
          id: P3_FIXTURE_IDS.fulfillmentItemLot,
          fulfillmentOrderId: P3_FIXTURE_IDS.fulfillmentOrder,
          orderCode: 'P3-SYNTHETIC-ORDER',
          parcelSequenceNo: 1,
          deliveredAt: '2026-10-01T03:00:00.000Z',
          sku: 'P3-SYNTHETIC-SKU',
          productName: 'P3 synthetic product',
          lotCode: 'LOT-P3-001',
          remainingQty: 1,
        },
      ],
      nextCursor: null,
    },
    returnBins: {
      items: [
        { id: P3_FIXTURE_IDS.bin, code: 'BIN-P3-01', zoneType: 'STORAGE' },
      ],
      truncated: false,
    },
    returnCommandResult: {
      id: P3_FIXTURE_IDS.returnOrder,
      version: 5,
      status: 'ARRIVED',
    },
    returnEvidenceUpload: { ...uploadContract },
    returnEvidenceDownload: { ...downloadContract },
    tracePage: {
      items: [
        {
          id: P3_FIXTURE_IDS.fulfillmentItemLot,
          lotId: P3_FIXTURE_IDS.lot,
          lotCode: 'LOT-P3-001',
          lotStatus: 'SELLABLE',
          lotVersion: 3,
          sku: 'P3-SYNTHETIC-SKU',
          binCode: 'BIN-P3-01',
          allocatedQty: 2,
          pickedQty: 2,
          returnedQty: 0,
          fulfillmentOrderId: P3_FIXTURE_IDS.fulfillmentOrder,
          orderId: P3_FIXTURE_IDS.order,
          status: 'HANDED_OVER',
          picks: [
            {
              id: P3_FIXTURE_IDS.pick,
              qty: 2,
              pickedAt: '2026-11-11T03:00:00.000Z',
              pickerId: P3_FIXTURE_IDS.staff,
            },
          ],
          shipments: [
            {
              id: P3_FIXTURE_IDS.shipment,
              trackingNumber: 'TRACK-P3-001',
              deliveredAt: '2026-11-12T03:00:00.000Z',
              status: 'DELIVERED',
            },
          ],
        },
      ],
      nextCursor: null,
    },
    parcelTracePage: {
      items: [
        {
          id: P3_FIXTURE_IDS.fulfillmentItemLot,
          lotId: P3_FIXTURE_IDS.lot,
          lotCode: 'LOT-P3-001',
          lotStatus: 'SELLABLE',
          lotVersion: 3,
          sku: 'P3-SYNTHETIC-SKU',
          binCode: 'BIN-P3-01',
          allocatedQty: 2,
          pickedQty: 2,
          returnedQty: 0,
          fulfillmentOrderId: P3_FIXTURE_IDS.fulfillmentOrder,
          orderId: P3_FIXTURE_IDS.order,
          status: 'HANDED_OVER',
          picks: [
            {
              id: P3_FIXTURE_IDS.pick,
              qty: 2,
              pickedAt: '2026-11-11T03:00:00.000Z',
              pickerId: P3_FIXTURE_IDS.staff,
            },
          ],
          shipments: [
            {
              id: P3_FIXTURE_IDS.shipment,
              trackingNumber: 'TRACK-P3-001',
              deliveredAt: '2026-11-12T03:00:00.000Z',
              status: 'DELIVERED',
            },
          ],
        },
      ],
      nextCursor: null,
    },
    affectedPage: {
      items: [
        {
          id: P3_FIXTURE_IDS.fulfillmentItemLot,
          orderId: P3_FIXTURE_IDS.order,
          parcelId: P3_FIXTURE_IDS.fulfillmentOrder,
          name: 'S***',
          phone: MASKED_PHONE_CANARY,
          qty: 2,
        },
      ],
      nextCursor: null,
    },
    recallResult: {
      id: P3_FIXTURE_IDS.lot,
      version: 8,
      status: 'RECALLED',
      releasedQty: 2,
      reallocatedQty: 2,
      recoveryCount: 1,
    },
    recallNotifyResult: {
      queued: 1,
      examined: 1,
      nextCursor: null,
    },
  };
}

export type CanonicalFixtures = {
  requests: P3Requests;
  responses: P3Responses;
  privacy: {
    staffBlindCountLine: typeof STAFF_BLIND_COUNT_LINE;
    managerCountLine: typeof managerCountLine;
    piiCanary: typeof PII_CANARY;
    maskedPhoneCanary: typeof MASKED_PHONE_CANARY;
  };
};

export function canonicalFixtures(): CanonicalFixtures {
  return {
    requests: requestFixtures(),
    responses: responseFixtures(),
    privacy: {
      staffBlindCountLine: { ...STAFF_BLIND_COUNT_LINE },
      managerCountLine: { ...managerCountLine },
      piiCanary: PII_CANARY,
      maskedPhoneCanary: MASKED_PHONE_CANARY,
    },
  };
}

/** Request fixtures that must be rejected by the real DTO/global validation. */
export const INVALID_REQUEST_FIXTURES: ReadonlyArray<{
  contract: keyof P3Requests;
  label: string;
  payload: unknown;
}> = [
  {
    contract: 'countPlan',
    label: 'missing required operationId',
    payload: {
      assigneeId: P3_FIXTURE_IDS.staff,
      reason: 'Missing operation id',
    },
  },
  {
    contract: 'countPlan',
    label: 'operationId is not UUIDv4',
    payload: {
      operationId: 'not-a-uuid',
      assigneeId: P3_FIXTURE_IDS.staff,
      reason: 'Invalid operation id',
    },
  },
  {
    contract: 'countPlan',
    label: 'unknown field is forbidden by the global pipe',
    payload: {
      operationId: P3_FIXTURE_IDS.countOperation,
      assigneeId: P3_FIXTURE_IDS.staff,
      reason: 'Unknown field fixture',
      unexpectedField: true,
    },
  },
  {
    contract: 'countPlan',
    label: 'reason shorter than 3 characters',
    payload: {
      operationId: P3_FIXTURE_IDS.countOperation,
      assigneeId: P3_FIXTURE_IDS.staff,
      reason: 'ab',
    },
  },
  {
    contract: 'countObservation',
    label: 'observedQty below zero',
    payload: {
      ...requestFixtures().countObservation,
      observedQty: -1,
    },
  },
  {
    contract: 'countObservation',
    label: 'observedQty is not an integer',
    payload: {
      ...requestFixtures().countObservation,
      observedQty: 1.5,
    },
  },
  {
    contract: 'countObservation',
    label: 'evidence content type is not allowed',
    payload: {
      ...requestFixtures().countObservation,
      evidence: {
        contentType: 'image/gif',
        fileSizeBytes: 12,
        sha256: '0'.repeat(64),
      },
    },
  },
  {
    contract: 'countObservation',
    label: 'evidence sha256 is not 64 lowercase hex',
    payload: {
      ...requestFixtures().countObservation,
      evidence: {
        contentType: 'image/png',
        fileSizeBytes: 12,
        sha256: 'A'.repeat(64),
      },
    },
  },
  {
    contract: 'returnRequest',
    label: 'empty lines array',
    payload: { ...requestFixtures().returnRequest, lines: [] },
  },
  {
    contract: 'returnRequest',
    label: 'pickup phone too short',
    payload: {
      ...requestFixtures().returnRequest,
      pickup: { ...requestFixtures().returnRequest.pickup, phone: '0900' },
    },
  },
  {
    contract: 'returnAuthorize',
    label: 'parcel weight below one gram',
    payload: {
      ...requestFixtures().returnAuthorize,
      parcel: { ...requestFixtures().returnAuthorize.parcel, weightG: 0 },
    },
  },
  {
    contract: 'returnInspect',
    label: 'classification outside the return enum',
    payload: {
      ...requestFixtures().returnInspect,
      classification: 'RESTOCKED',
    },
  },
  {
    contract: 'returnReview',
    label: 'decision reuses the count enum (REJECT not CORRECT)',
    payload: { ...requestFixtures().returnReview, decision: 'REJECT' },
  },
  {
    contract: 'returnStock',
    label: 'destination outside SELLABLE|QUARANTINE',
    payload: { ...requestFixtures().returnStock, destination: 'DONATE' },
  },
  {
    contract: 'recall',
    label: 'reason too short',
    payload: {
      operationId: P3_FIXTURE_IDS.recallOperation,
      expectedVersion: 7,
      reason: 'x',
    },
  },
  {
    contract: 'countCommand',
    label: 'expectedVersion below one',
    payload: {
      operationId: P3_FIXTURE_IDS.postOperation,
      expectedVersion: 0,
    },
  },
  {
    contract: 'recallNotify',
    label: 'cursor is not a UUID',
    payload: {
      operationId: P3_FIXTURE_IDS.recallNotifyOperation,
      expectedVersion: 8,
      cursor: 'cursor-1',
    },
  },
];
