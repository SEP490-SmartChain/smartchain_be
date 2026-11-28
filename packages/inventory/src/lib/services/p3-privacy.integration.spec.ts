import 'reflect-metadata';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { PrismaClient } from '@prisma/client';
import { type PrismaService, type OrcaRlsContext } from '@orca/db';
import { EvidenceStorage, type EvidenceObject } from '@orca/shared';

import { createInventoryIntegrationPrisma } from '../repositories/integration-prisma.fixture';
import { IntegrationPrincipals } from '../repositories/integration-principals.fixture';
import { InventoryClock } from '../adapters/inventory-clock';
import { workflowEvidenceObject } from '../domain/workflow-command';
import { InventoryRestorationService } from './inventory-restoration.service';
import { InventoryWorkflowService } from './inventory-workflow.service';
import { LotRecallService } from './lot-recall.service';
import { LotTraceService } from './lot-trace.service';
import { PrismaInventoryFacade } from './prisma-inventory-facade';
import { ReturnWorkflowService } from './return-workflow.service';

/**
 * P3 C10 — current-state privacy/evidence matrix on real restricted PostgreSQL.
 *
 * D04 locks the data-lifecycle policy but deliberately ships **no** purge or
 * anonymization implementation in P3 (PII lives in append-only operation
 * evidence, so redaction needs an approved correction mechanism that does not
 * exist yet). These tests therefore prove the protections that *do* exist
 * (masking, field projection, evidence authorization, live-role revocation,
 * immutability) and lock the **absence** of retention with an explicit
 * "PENDING retention implementation" test. They must never purge or anonymize.
 *
 * Gate: ORCA_DISPOSABLE_DB=1 + BILLING_TEST_APP_URL, executed by
 * `node scripts/p3/run-slice.mjs C10` (disposable, loopback-only PostgreSQL).
 * No mocked database; only the object-storage boundary is a recording fake.
 */
const enabled =
  process.env['ORCA_DISPOSABLE_DB'] === '1' &&
  !!process.env['BILLING_TEST_APP_URL'];
const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const PRIVACY_SCANNER = path.join(
  REPO_ROOT,
  'scripts/p3/check-privacy-evidence.mjs',
);

const RAW_RECIPIENT_NAME = 'Synthetic Canary Person';
const RAW_RECIPIENT_PHONE = '0900000123';
const RAW_RECIPIENT_ADDRESS = 'Synthetic private address';
const RAW_PICKUP_NAME = 'Synthetic Pickup Person';
const RAW_PICKUP_PHONE = '0912345678';
const RAW_PICKUP_ADDRESS = 'Synthetic pickup address';

class RecordingEvidenceStorage extends EvidenceStorage {
  readonly uploaded = new Set<string>();
  readonly downloads: string[] = [];

  async signUpload(input: EvidenceObject) {
    this.uploaded.add(input.objectKey);
    return {
      method: 'PUT' as const,
      uploadUrl: `https://private.example.test/upload/${input.objectKey}?X-Amz-Signature=[redacted]`,
      headers: { 'x-checksum-sha256': input.sha256 },
      expiresInSeconds: 300,
    };
  }

  async verify(input: EvidenceObject) {
    if (!this.uploaded.has(input.objectKey))
      throw new Error('Evidence bytes were not verified by storage');
  }

  async signDownload(objectKey: string) {
    this.downloads.push(objectKey);
    return {
      downloadUrl: `https://private.example.test/download/${objectKey}?X-Amz-Expires=300&X-Amz-Signature=[redacted]`,
      expiresInSeconds: 300,
    };
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Expected a JSON object');
  // Runtime-validated above; the cast only narrows the JSON value type.
  return value as Record<string, unknown>;
}

async function sqlStateOf(operation: Promise<unknown>): Promise<string> {
  try {
    await operation;
    return 'NO_ERROR';
  } catch (error) {
    const failure = error as {
      code?: unknown;
      meta?: { code?: unknown };
      message?: unknown;
    };
    const text = `${String(failure.code ?? '')} ${String(failure.meta?.code ?? '')} ${String(failure.message ?? '')}`;
    const matched = /\b(23514|23505|42501)\b/.exec(text);
    return matched?.[1] ?? `UNEXPECTED:${text.slice(0, 120)}`;
  }
}

(enabled ? describe : describe.skip)(
  'P3 privacy, evidence authorization and retention current state',
  () => {
    let owner: PrismaClient;
    let app: PrismaService;
    let principals: IntegrationPrincipals;
    let returnWorkflow: ReturnWorkflowService;
    let workflow: InventoryWorkflowService;
    let recall: LotRecallService;
    let trace: LotTraceService;
    let storage: RecordingEvidenceStorage;
    let artifactRoot: string;

    let tenantId: string;
    let otherTenantId: string;
    let warehouseId: string;
    let foreignWarehouseId: string;
    let sellerId: string;
    let otherSellerId: string;
    let staffId: string;
    let managerId: string;
    let opsId: string;
    let revokedStaffId: string;
    let carrierId: string;
    let carrierServiceId: string;
    let carrierAccountId: string;

    const evidence = {
      contentType: 'image/png' as const,
      fileSizeBytes: 32,
      sha256: 'a'.repeat(64),
    };

    function platformContext(
      action: OrcaRlsContext['action'],
      who: 'staff' | 'manager' | 'ops' | 'revoked' = 'staff',
      warehouse = warehouseId,
    ): Extract<OrcaRlsContext, { actorScope: 'PLATFORM' }> {
      const platformUserId =
        who === 'staff'
          ? staffId
          : who === 'manager'
            ? managerId
            : who === 'ops'
              ? opsId
              : revokedStaffId;
      return {
        actorScope: 'PLATFORM',
        platformUserId,
        warehouseId: warehouse,
        action,
      };
    }

    function sellerContext(
      tenant: string,
      sellerUserId: string,
      action: OrcaRlsContext['action'],
    ): Extract<OrcaRlsContext, { actorScope: 'TENANT' }> {
      return {
        actorScope: 'TENANT',
        sellerUserId,
        tenantId: tenant,
        warehouseId,
        action,
      };
    }

    beforeAll(async () => {
      for (const key of ['BILLING_TEST_OWNER_URL', 'BILLING_TEST_APP_URL']) {
        const url = new URL(process.env[key] ?? '');
        if (url.hostname !== '127.0.0.1' || !url.pathname.endsWith('_test'))
          throw new Error('Disposable database required');
      }
      owner = new PrismaClient({
        datasources: { db: { url: process.env['BILLING_TEST_OWNER_URL'] } },
      });
      app = createInventoryIntegrationPrisma({
        datasources: { db: { url: process.env['BILLING_TEST_APP_URL'] } },
      });
      principals = new IntegrationPrincipals(owner);
      storage = new RecordingEvidenceStorage();
      const clock = new InventoryClock();
      returnWorkflow = new ReturnWorkflowService(app, clock, storage);
      workflow = new InventoryWorkflowService(
        app,
        new PrismaInventoryFacade(app, clock),
        new InventoryRestorationService(app, clock),
        storage,
      );
      recall = new LotRecallService(app, clock);
      trace = new LotTraceService(app);

      tenantId = (
        await owner.tenant.create({
          data: { id: randomUUID(), name: 'P3 Privacy', slug: randomUUID() },
        })
      ).id;
      otherTenantId = (
        await owner.tenant.create({
          data: {
            id: randomUUID(),
            name: 'P3 Privacy Other',
            slug: randomUUID(),
          },
        })
      ).id;
      warehouseId = (
        await owner.warehouse.create({
          data: {
            id: randomUUID(),
            code: randomUUID(),
            name: 'P3 Privacy warehouse',
            address: 'Synthetic address',
            provinceCode: '01',
            wardCode: '00001',
            latitude: 21,
            longitude: 105,
            dailyCapacity: 1000,
            operatingStartMinute: 0,
            operatingEndMinute: 1440,
          },
        })
      ).id;
      foreignWarehouseId = (
        await owner.warehouse.create({
          data: {
            id: randomUUID(),
            code: randomUUID(),
            name: 'P3 Privacy unassigned warehouse',
            address: 'Synthetic address',
            provinceCode: '01',
            wardCode: '00001',
            latitude: 21,
            longitude: 105,
            dailyCapacity: 1000,
            operatingStartMinute: 0,
            operatingEndMinute: 1440,
          },
        })
      ).id;
      sellerId = await principals.sellerUser(tenantId, 'SELLER_OWNER');
      otherSellerId = await principals.sellerUser(
        otherTenantId,
        'SELLER_OWNER',
      );
      staffId = await principals.platformUser('WAREHOUSE_STAFF');
      managerId = await principals.platformUser('WAREHOUSE_MANAGER');
      opsId = await principals.platformUser('OPS_DISPATCHER');
      revokedStaffId = await principals.platformUser('WAREHOUSE_STAFF');
      for (const principal of [staffId, managerId, opsId, revokedStaffId])
        await principals.assignWarehouse(principal, warehouseId);
      carrierId = (
        await owner.carrier.create({
          data: {
            id: randomUUID(),
            code: randomUUID(),
            name: 'Synthetic carrier',
          },
        })
      ).id;
      carrierServiceId = (
        await owner.carrierService.create({
          data: {
            id: randomUUID(),
            carrierId,
            code: 'SYNTHETIC',
            name: 'Synthetic',
            transportMode: 'ROAD',
            volumetricDivisor: 5000,
          },
        })
      ).id;
      carrierAccountId = (
        await owner.carrierAccount.create({
          data: {
            id: randomUUID(),
            warehouseId,
            carrierId,
            environment: 'SANDBOX',
            authType: 'API_TOKEN',
            encryptedCredentials: { fixture: true },
            maskedPreview: 'synthetic',
            pickupMapping: {},
            status: 'CONNECTED',
            keyVersion: 'synthetic',
          },
        })
      ).id;
      await owner.standardShipmentStatus.upsert({
        where: { code: 'P3_DELIVERED' },
        create: {
          code: 'P3_DELIVERED',
          name: 'Synthetic Delivered',
          isTerminal: true,
        },
        update: {},
      });
      artifactRoot = mkdtempSync(path.join(os.tmpdir(), 'p3-privacy-spec-'));
    });

    afterAll(async () => {
      if (artifactRoot) rmSync(artifactRoot, { recursive: true, force: true });
      await app?.$disconnect();
      await owner?.$disconnect();
    });

    async function stockPosition() {
      const product = await owner.product.create({
        data: {
          id: randomUUID(),
          tenantId,
          sku: randomUUID(),
          name: 'Synthetic SKU',
          weightG: 100,
          // Keep the manual-authorization privacy checks on oversized source measurements.
          lengthCm: 201,
          widthCm: 10,
          heightCm: 10,
          declaredValue: '1000',
          trackExpiry: false,
        },
      });
      const lot = await owner.productLot.create({
        data: {
          id: randomUUID(),
          tenantId,
          productId: product.id,
          lotCode: randomUUID(),
          status: 'SELLABLE',
          firstReceivedAt: new Date(),
        },
      });
      const zone = await owner.warehouseZone.create({
        data: {
          id: randomUUID(),
          warehouseId,
          code: randomUUID(),
          zoneType: 'STORAGE',
          isActive: true,
        },
      });
      const bin = await owner.binLocation.create({
        data: {
          id: randomUUID(),
          warehouseId,
          zoneId: zone.id,
          code: randomUUID(),
          barcode: randomUUID(),
          maxWeightG: 1000000n,
          maxVolumeM3: '10',
          isActive: true,
        },
      });
      const stock = await owner.inventoryStock.create({
        data: {
          id: randomUUID(),
          tenantId,
          warehouseId,
          productId: product.id,
          lotId: lot.id,
          binId: bin.id,
          stockState: 'SELLABLE',
          onHandQty: 10,
          unitWeightG: 100,
          unitVolumeM3: '0.001',
        },
      });
      return { product, lot, bin, stock };
    }

    async function fixture(picked = 2) {
      const position = await stockPosition();
      const { product, lot, bin, stock } = position;
      await owner.inventoryStock.update({
        where: { id: stock.id },
        data: { onHandQty: 10 - picked },
      });
      const parent = await owner.order.create({
        data: {
          id: randomUUID(),
          tenantId,
          externalOrderCode: randomUUID(),
          sourceChannel: 'SYNTHETIC',
          recipientName: RAW_RECIPIENT_NAME,
          recipientPhone: RAW_RECIPIENT_PHONE,
          recipientAddress: RAW_RECIPIENT_ADDRESS,
          toProvinceCode: '01',
          toWardCode: '00001',
          declaredValue: 0,
          codAmount: 0,
          totalAmount: 0,
          shippingFeePayer: 'SENDER',
          customerShippingFee: 0,
          status: 'DELIVERED',
        },
      });
      const original = await owner.orderItem.create({
        data: {
          id: randomUUID(),
          tenantId,
          orderId: parent.id,
          productId: product.id,
          qty: 4,
          unitPrice: 0,
        },
      });
      const parcel = await owner.fulfillmentOrder.create({
        data: {
          id: randomUUID(),
          tenantId,
          parentOrderId: parent.id,
          warehouseId,
          sequenceNo: 1,
          codAmount: 0,
          chargeableWeightG: 400,
          status: 'PACKED',
        },
      });
      const item = await owner.fulfillmentOrderItem.create({
        data: {
          id: randomUUID(),
          tenantId,
          fulfillmentOrderId: parcel.id,
          productId: product.id,
          qty: 4,
          warehouseId,
          parentOrderItemId: original.id,
        },
      });
      const source = await owner.fulfillmentItemLot.create({
        data: {
          id: randomUUID(),
          tenantId,
          warehouseId,
          fulfillmentItemId: item.id,
          productId: product.id,
          lotId: lot.id,
          binId: bin.id,
          stockId: stock.id,
          allocatedQty: 4,
          pickedQty: picked,
          returnedQty: 0,
        },
      });
      if (picked) {
        const proof = await owner.pickConfirmation.create({
          data: {
            id: randomUUID(),
            tenantId,
            warehouseId,
            fulfillmentItemLotId: source.id,
            qty: picked,
            pickedByPlatformUserId: staffId,
            pickedAt: new Date(),
            operationKey: randomUUID(),
          },
        });
        await owner.inventoryTransaction.create({
          data: {
            id: randomUUID(),
            tenantId,
            warehouseId,
            productId: product.id,
            stockId: stock.id,
            lotId: lot.id,
            binId: bin.id,
            type: 'PICK',
            onHandDelta: -picked,
            reservedDelta: -picked,
            onHandAfter: 10 - picked,
            reservedAfter: 0,
            refType: 'pick_confirmation',
            refId: proof.id,
            operationKey: randomUUID(),
            actorScope: 'PLATFORM',
            actorPlatformUserId: staffId,
          },
        });
        await owner.packingRecord.create({
          data: {
            id: randomUUID(),
            tenantId,
            warehouseId,
            fulfillmentOrderId: parcel.id,
            contentVerifiedAt: new Date(),
            actualWeightG: 400,
            actualLengthCm: 201,
            actualWidthCm: 10,
            actualHeightCm: 10,
            packedByPlatformUserId: staffId,
            packedAt: new Date(),
          },
        });
      }
      const shipment = picked
        ? await owner.shipment.create({
            data: {
              id: randomUUID(),
              tenantId,
              fulfillmentOrderId: parcel.id,
              warehouseId,
              carrierId,
              serviceId: carrierServiceId,
              carrierAccountId,
              trackingNumber: randomUUID(),
              chargeableWeightG: 400,
              shippingFee: 0,
              status: 'P3_DELIVERED',
              deliveredAt: new Date(Date.now() - 86400000),
              bookingState: 'COMPLETED',
              active: false,
            },
          })
        : null;
      return {
        ...position,
        parent,
        original,
        parcel,
        item,
        source,
        shipment,
      };
    }

    function returnRequest(f: Awaited<ReturnType<typeof fixture>>) {
      return {
        operationId: randomUUID(),
        fulfillmentOrderId: f.parcel.id,
        reason: 'Synthetic customer return',
        lines: [{ fulfillmentItemLotId: f.source.id, qty: 2 }],
        pickup: {
          name: RAW_PICKUP_NAME,
          phone: RAW_PICKUP_PHONE,
          address: RAW_PICKUP_ADDRESS,
          provinceCode: '01',
          wardCode: '00001',
        },
      };
    }

    async function arrivedReturn() {
      const f = await fixture();
      const request = returnRequest(f);
      const created = await returnWorkflow.request(
        request,
        sellerContext(tenantId, sellerId, 'returns.create'),
      );
      await returnWorkflow.authorize(
        created.id,
        {
          operationId: randomUUID(),
          expectedVersion: 1,
          parcel: { weightG: 500, lengthCm: 10, widthCm: 10, heightCm: 10 },
        },
        platformContext('returns.update', 'ops'),
      );
      await returnWorkflow.arrive(
        created.id,
        {
          operationId: randomUUID(),
          expectedVersion: 2,
          parcelScan: created.id,
        },
        platformContext('return_receipt.update'),
      );
      const line = await owner.returnLine.findFirstOrThrow({
        where: { returnOrderId: created.id },
      });
      return { f, request, returnId: created.id, lineId: line.id };
    }

    async function inspectedReturn() {
      const base = await arrivedReturn();
      await returnWorkflow.evidence(
        base.returnId,
        base.lineId,
        evidence,
        platformContext('return_qc.update'),
      );
      await returnWorkflow.inspect(
        base.returnId,
        {
          operationId: randomUUID(),
          expectedVersion: 3,
          lineId: base.lineId,
          receivedQty: 2,
          classification: 'ACCEPTED',
          evidence,
        },
        platformContext('return_qc.update'),
      );
      return base;
    }

    function runPrivacyScanner(directory: string) {
      const child = spawnSync(process.execPath, [PRIVACY_SCANNER, directory], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
      });
      return {
        status: child.status ?? -1,
        output: `${child.stdout ?? ''}${child.stderr ?? ''}`,
      };
    }

    it('masks affected recipients and audits recall.exported without raw contact data', async () => {
      const f = await fixture();

      const affected = await trace.affected(
        f.lot.id,
        platformContext('trace.read', 'ops'),
      );

      const item = affected.items[0];
      expect(item).toBeDefined();
      expect(item).toMatchObject({
        orderId: f.parent.id,
        parcelId: f.parcel.id,
        name: 'S***',
        phone: '*******123',
        qty: 2,
      });
      expect(item?.name).toMatch(/^[A-Z]\*{3}$/);
      expect(item?.phone).toMatch(/^\*{7}123$/);
      const serialized = JSON.stringify(affected.items);
      expect(serialized).not.toContain(RAW_RECIPIENT_NAME);
      expect(serialized).not.toContain(RAW_RECIPIENT_PHONE);
      expect(serialized).not.toContain(RAW_RECIPIENT_ADDRESS);

      const exported = await owner.outboxEvent.findMany({
        where: { aggregateId: f.lot.id, type: 'recall.exported' },
      });
      expect(exported).toHaveLength(1);
      const payload = asRecord(exported[0]?.payload);
      expect(Object.keys(payload).sort()).toEqual([
        'actorId',
        'cursor',
        'rowIds',
        'version',
        'warehouseId',
      ]);
      expect(payload).toMatchObject({
        version: 1,
        actorId: opsId,
        warehouseId,
        cursor: null,
        rowIds: [item?.id],
      });
      const auditText = JSON.stringify(payload);
      expect(auditText).not.toContain(RAW_RECIPIENT_NAME);
      expect(auditText).not.toContain(RAW_RECIPIENT_PHONE);
      expect(auditText).not.toContain(RAW_RECIPIENT_ADDRESS);
    });

    it('queues recall notices with only lotId/parcelId/orderId/qty and no contact PII', async () => {
      const f = await fixture();

      const recalled = await recall.recall(
        f.lot.id,
        {
          operationId: randomUUID(),
          expectedVersion: 1,
          reason: 'Synthetic recall for privacy canary',
        },
        platformContext('recall.update', 'ops'),
      );
      expect(recalled).toMatchObject({ status: 'RECALLED', recoveryCount: 1 });
      const lot = await owner.productLot.findUniqueOrThrow({
        where: { id: f.lot.id },
      });
      const notified = await trace.notify(
        f.lot.id,
        { operationId: randomUUID(), expectedVersion: lot.version },
        platformContext('recall.update', 'ops'),
      );
      expect(notified).toMatchObject({ queued: 1, examined: 1 });

      const events = await owner.outboxEvent.findMany({
        where: {
          type: 'recall.customer_notification',
          aggregateId: f.parcel.id,
        },
      });
      expect(events).toHaveLength(1);
      // The DB trigger wraps seller notices in the signed fanout envelope and
      // canonicalizes the affected-customer projection to exactly four keys.
      const envelope = asRecord(events[0]?.payload);
      expect(Object.keys(envelope).sort()).toEqual([
        'eventId',
        'eventType',
        'occurredAt',
        'ownerScope',
        'payload',
        'recordedAt',
        'schemaVersion',
        'tenantId',
        'warehouseId',
      ]);
      expect(envelope).toMatchObject({
        eventType: 'recall.customer_notification',
        ownerScope: 'TENANT',
        tenantId,
        warehouseId,
      });
      const payload = asRecord(envelope['payload']);
      expect(Object.keys(payload).sort()).toEqual([
        'lotId',
        'orderId',
        'parcelId',
        'qty',
      ]);
      expect(payload).toMatchObject({
        lotId: f.lot.id,
        orderId: f.parent.id,
        parcelId: f.parcel.id,
        qty: 2,
      });
      const payloadText = JSON.stringify(events[0]?.payload);
      expect(payloadText).not.toContain(RAW_RECIPIENT_NAME);
      expect(payloadText).not.toContain(RAW_RECIPIENT_PHONE);
      expect(payloadText).not.toContain(RAW_RECIPIENT_ADDRESS);
    });

    it('omits expectedQty and variance from the Staff count projection while Manager receives them', async () => {
      const f = await stockPosition();
      const cycleCount = await owner.cycleCount.create({
        data: {
          id: randomUUID(),
          warehouseId,
          status: 'PLANNED',
          snapshotAt: new Date(),
          movementCutoffRef: `privacy-canary:${randomUUID()}`,
          assignedToPlatformUserId: staffId,
        },
      });
      const line = await owner.cycleCountLine.create({
        data: {
          id: randomUUID(),
          cycleCountId: cycleCount.id,
          warehouseId,
          tenantId,
          stockId: f.stock.id,
          expectedQty: 10,
          reviewStatus: 'PENDING',
        },
      });
      await workflow.countEvidence(
        cycleCount.id,
        line.id,
        evidence,
        platformContext('count_internal.update'),
      );
      const observed = await workflow.observe(
        cycleCount.id,
        {
          operationId: randomUUID(),
          expectedVersion: 1,
          lineId: line.id,
          observedQty: 8,
          evidence,
          binScan: f.bin.code,
          skuScan: f.product.sku,
          lotScan: f.lot.lotCode,
        },
        platformContext('count_internal.update'),
      );
      expect(observed.status).toBe('REVIEW');

      const staffProjection = await workflow.counts(
        platformContext('count_internal.read'),
      );
      const managerProjection = await workflow.counts(
        platformContext('count_internal.read', 'manager'),
      );
      const staffLine = staffProjection.items.find(
        (row) => row.id === cycleCount.id,
      )?.lines[0];
      const managerLine = managerProjection.items.find(
        (row) => row.id === cycleCount.id,
      )?.lines[0];
      expect(staffLine).toMatchObject({
        id: line.id,
        observedQty: 8,
        hasEvidence: true,
      });
      expect(staffLine).not.toHaveProperty('expectedQty');
      expect(staffLine).not.toHaveProperty('varianceQty');
      expect(staffLine).not.toHaveProperty('variancePercent');
      expect(JSON.stringify(staffProjection)).not.toContain('expectedQty');
      expect(JSON.stringify(staffProjection)).not.toContain('variance');
      expect(managerLine).toMatchObject({
        expectedQty: 10,
        varianceQty: -2,
        variancePercent: -20,
      });
    });

    it('authorizes evidence upload/download by live role, warehouse and tenant scope; verification is mandatory', async () => {
      const { f, returnId, lineId } = await arrivedReturn();
      await expect(
        returnWorkflow.download(
          returnId,
          lineId,
          platformContext('returns.read'),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.NOT_FOUND' });
      await expect(
        returnWorkflow.evidence(
          returnId,
          lineId,
          evidence,
          platformContext('return_qc.update', 'manager'),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.FORBIDDEN' });
      await expect(
        returnWorkflow.evidence(
          returnId,
          lineId,
          evidence,
          platformContext('return_qc.update', 'staff', foreignWarehouseId),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.FORBIDDEN' });

      const upload = await returnWorkflow.evidence(
        returnId,
        lineId,
        evidence,
        platformContext('return_qc.update'),
      );
      expect(upload.method).toBe('PUT');
      expect(upload.uploadUrl).toMatch(/^https:\/\/private\.example\.test\//);
      expect(upload.expiresInSeconds).toBeGreaterThan(0);
      expect(upload.expiresInSeconds).toBeLessThanOrEqual(900);

      const objectKey = workflowEvidenceObject(
        warehouseId,
        lineId,
        staffId,
        evidence,
      ).objectKey;
      storage.uploaded.delete(objectKey);
      await expect(
        returnWorkflow.inspect(
          returnId,
          {
            operationId: randomUUID(),
            expectedVersion: 3,
            lineId,
            receivedQty: 2,
            classification: 'ACCEPTED',
            evidence,
          },
          platformContext('return_qc.update'),
        ),
      ).rejects.toThrow('Evidence bytes were not verified by storage');
      const unreviewed = await owner.returnLine.findUniqueOrThrow({
        where: { id: lineId },
      });
      expect(unreviewed).toMatchObject({
        evidenceKey: null,
        inspectedAt: null,
        classification: 'PENDING',
      });

      await returnWorkflow.evidence(
        returnId,
        lineId,
        evidence,
        platformContext('return_qc.update'),
      );
      const inspected = await returnWorkflow.inspect(
        returnId,
        {
          operationId: randomUUID(),
          expectedVersion: 3,
          lineId,
          receivedQty: 2,
          classification: 'ACCEPTED',
          evidence,
        },
        platformContext('return_qc.update'),
      );
      expect(inspected.status).toBe('REVIEW_PENDING');

      const staffDownload = await returnWorkflow.download(
        returnId,
        lineId,
        platformContext('returns.read'),
      );
      expect(staffDownload.expiresInSeconds).toBeGreaterThan(0);
      expect(staffDownload.expiresInSeconds).toBeLessThanOrEqual(900);
      expect(staffDownload.downloadUrl).toContain(
        'private.example.test/download/',
      );
      const sellerDownload = await returnWorkflow.download(
        returnId,
        lineId,
        sellerContext(tenantId, sellerId, 'returns.read'),
      );
      expect(sellerDownload.downloadUrl).toContain(
        'private.example.test/download/',
      );
      await expect(
        returnWorkflow.download(
          returnId,
          lineId,
          sellerContext(otherTenantId, otherSellerId, 'returns.read'),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.NOT_FOUND' });
      expect(storage.downloads).toHaveLength(2);

      const lineRow = await owner.returnLine.findUniqueOrThrow({
        where: { id: lineId },
      });
      expect(lineRow.evidenceKey).toBe(objectKey);
      expect(JSON.stringify(lineRow.evidenceMetadata)).not.toContain(
        RAW_RECIPIENT_PHONE,
      );
      expect(f.parent.id).toBeTruthy();
    });

    it('denies a fresh evidence download after the warehouse assignment is revoked, before storage is called', async () => {
      const { returnId, lineId } = await inspectedReturn();
      const signaturesBefore = storage.downloads.length;

      const first = await returnWorkflow.download(
        returnId,
        lineId,
        platformContext('returns.read', 'revoked'),
      );
      expect(first.expiresInSeconds).toBe(300);
      expect(storage.downloads).toHaveLength(signaturesBefore + 1);

      const revoked = await owner.platformUserWarehouse.updateMany({
        where: { platformUserId: revokedStaffId, warehouseId },
        data: { revokedAt: new Date() },
      });
      expect(revoked.count).toBe(1);

      // A URL already issued cannot be revoked (it expires); but a *new*
      // download must re-authorize the live role and fail before the storage
      // boundary is reached.
      await expect(
        returnWorkflow.download(
          returnId,
          lineId,
          platformContext('returns.read', 'revoked'),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.FORBIDDEN' });
      expect(storage.downloads).toHaveLength(signaturesBefore + 1);
    });

    it('blocks direct UPDATE/DELETE on append-only operation evidence that holds pickup PII', async () => {
      const f = await fixture();
      const request = returnRequest(f);
      const created = await returnWorkflow.request(
        request,
        sellerContext(tenantId, sellerId, 'returns.create'),
      );
      const operationRecord =
        await owner.inventoryOperationRecord.findUniqueOrThrow({
          where: {
            tenantId_operationKey: {
              tenantId,
              operationKey: `workflow:${request.operationId}`,
            },
          },
        });
      const journalText = JSON.stringify(operationRecord.result);
      expect(journalText).toContain(RAW_PICKUP_NAME);
      expect(journalText).toContain(RAW_PICKUP_PHONE);
      expect(journalText).toContain(RAW_PICKUP_ADDRESS);

      const updateState = await sqlStateOf(
        owner.$executeRaw`UPDATE inventory_operation_records SET result = '{"tampered":true}'::jsonb WHERE id = ${operationRecord.id}::uuid`,
      );
      const deleteState = await sqlStateOf(
        owner.$executeRaw`DELETE FROM inventory_operation_records WHERE id = ${operationRecord.id}::uuid`,
      );
      expect(updateState).toBe('23514');
      expect(deleteState).toBe('23514');

      const untouched = await owner.inventoryOperationRecord.findUniqueOrThrow({
        where: { id: operationRecord.id },
      });
      expect(JSON.stringify(untouched.result)).toBe(journalText);
      const returnRow = await owner.returnOrder.findUniqueOrThrow({
        where: { id: created.id },
      });
      expect(returnRow).toMatchObject({ status: 'REQUESTED', version: 1 });
      expect(JSON.stringify(returnRow.pickupAddress)).toContain(
        RAW_PICKUP_PHONE,
      );

      const movement = await owner.inventoryTransaction.findFirstOrThrow({
        where: { tenantId, type: 'PICK' },
      });
      expect(
        await sqlStateOf(
          owner.$executeRaw`UPDATE inventory_transactions SET on_hand_delta = 0 WHERE id = ${movement.id}::uuid`,
        ),
      ).toBe('23514');
      expect(
        await sqlStateOf(
          owner.$executeRaw`DELETE FROM inventory_transactions WHERE id = ${movement.id}::uuid`,
        ),
      ).toBe('23514');
      expect(
        await owner.inventoryTransaction.findUniqueOrThrow({
          where: { id: movement.id },
        }),
      ).toMatchObject({ onHandDelta: -2 });
    });

    it('PENDING retention implementation: PII still present until approved redaction exists', async () => {
      // D04 locks the policy (24-month terminal-order cutoff in
      // Asia/Ho_Chi_Minh) but P3 ships no retention/redaction implementation.
      // This test intentionally locks the current state instead of pretending
      // the criterion is met; it must be replaced with cutoff/hold/replay
      // assertions when an approved redaction mechanism lands (Gate 3/4).
      const cutoff = new Date();
      cutoff.setUTCFullYear(cutoff.getUTCFullYear() - 2);
      const retired = await owner.order.create({
        data: {
          id: randomUUID(),
          tenantId,
          externalOrderCode: randomUUID(),
          sourceChannel: 'SYNTHETIC',
          recipientName: RAW_RECIPIENT_NAME,
          recipientPhone: RAW_RECIPIENT_PHONE,
          recipientAddress: RAW_RECIPIENT_ADDRESS,
          toProvinceCode: '01',
          toWardCode: '00001',
          declaredValue: 0,
          codAmount: 0,
          totalAmount: 0,
          shippingFeePayer: 'SENDER',
          customerShippingFee: 0,
          status: 'DELIVERED',
          createdAt: new Date('2024-06-15T00:00:00Z'),
        },
      });
      expect(retired.createdAt.getTime()).toBeLessThan(cutoff.getTime());

      const stored = await owner.order.findUniqueOrThrow({
        where: { id: retired.id },
      });
      expect(stored).toMatchObject({
        recipientName: RAW_RECIPIENT_NAME,
        recipientPhone: RAW_RECIPIENT_PHONE,
        recipientAddress: RAW_RECIPIENT_ADDRESS,
        status: 'DELIVERED',
      });

      // Expiring SLA-risk alerts does not redact recipient/contact PII. Keep
      // checking the missing P3 retention mechanism independently of that job.
      const retentionFunctions = await owner.$queryRaw<
        { count: bigint }[]
      >`SELECT count(*)::bigint AS count FROM pg_proc WHERE proname ~* '(retention|redact|anonymi[sz]e|purge)' AND proname <> 'orca_sla_risk_purge_expired'`;
      expect(Number(retentionFunctions[0]?.count ?? -1n)).toBe(0);
    });

    it('records the full PITR drill as PREPARED; execution is owned by C12', () => {
      const runner = path.join(REPO_ROOT, 'scripts/run-pitr-drill.mjs');
      const guide = path.join(REPO_ROOT, 'docs/PITR-RECOVERY-DRILL.md');

      expect(existsSync(runner)).toBe(true);
      expect(existsSync(guide)).toBe(true);
      expect(readFileSync(runner, 'utf8')).toContain('PITR-RESULT.json');
      expect(readFileSync(guide, 'utf8')).toContain('PITR-RESULT.json');
    });

    it('passes the privacy evidence harness on masked canaries and fails raw PII artifacts', async () => {
      const f = await fixture();
      const affected = await trace.affected(
        f.lot.id,
        platformContext('trace.read', 'ops'),
      );
      const exported = await owner.outboxEvent.findFirstOrThrow({
        where: { aggregateId: f.lot.id, type: 'recall.exported' },
      });
      const item = affected.items[0];
      if (!item) throw new Error('Affected canary row is required');

      const passDirectory = path.join(artifactRoot, 'masked-artifacts');
      mkdirSync(passDirectory, { recursive: true });
      writeFileSync(
        path.join(passDirectory, 'response.json'),
        JSON.stringify({
          affected: affected.items,
          recallExported: asRecord(exported.payload),
        }),
      );
      writeFileSync(
        path.join(passDirectory, 'export.csv'),
        `orderId,name,phone\n${item.orderId},${item.name},${item.phone}\n`,
      );
      writeFileSync(
        path.join(passDirectory, 'audit.log'),
        `recall.exported aggregateId=${f.lot.id} actorId=${opsId} rows=1\n`,
      );
      writeFileSync(
        path.join(passDirectory, 'urls.txt'),
        `https://private.example.test/evidence/${f.lot.id}?X-Amz-Expires=300&X-Amz-Signature=%5Bredacted%5D\n`,
      );
      const pass = runPrivacyScanner(passDirectory);
      expect(pass.status).toBe(0);
      expect(pass.output).toContain('P3 PRIVACY EVIDENCE: PASS');

      const leakDirectory = path.join(artifactRoot, 'raw-pii-artifact');
      mkdirSync(leakDirectory, { recursive: true });
      writeFileSync(
        path.join(leakDirectory, 'leak.json'),
        JSON.stringify({
          recipientName: RAW_RECIPIENT_NAME,
          recipientPhone: RAW_RECIPIENT_PHONE,
          recipientAddress: RAW_RECIPIENT_ADDRESS,
          otp: '123456',
          objectKey: workflowEvidenceObject(
            warehouseId,
            randomUUID(),
            staffId,
            evidence,
          ).objectKey,
        }),
      );
      const leak = runPrivacyScanner(leakDirectory);
      expect(leak.status).toBe(1);
      expect(leak.output).toContain('P3 PRIVACY EVIDENCE: FAIL');
      expect(leak.output).not.toContain(RAW_RECIPIENT_PHONE);
    });
  },
);
