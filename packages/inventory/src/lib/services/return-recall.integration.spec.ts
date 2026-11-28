import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { type PrismaService, type OrcaRlsContext } from '@orca/db';
import { EvidenceStorage, type EvidenceObject } from '@orca/shared';
import { createInventoryIntegrationPrisma } from '../repositories/integration-prisma.fixture';
import { IntegrationPrincipals } from '../repositories/integration-principals.fixture';
import { InventoryClock } from '../adapters/inventory-clock';
import { ReturnWorkflowService } from './return-workflow.service';
import { ReturnStockService } from './return-stock.service';
import { LotRecallService } from './lot-recall.service';
import { LotTraceService } from './lot-trace.service';
import { ReturnsIngestService } from '../returns-worker.module';
const enabled =
  process.env['ORCA_DISPOSABLE_DB'] === '1' &&
  !!process.env['BILLING_TEST_APP_URL'];
class PrivateEvidence extends EvidenceStorage {
  readonly objects = new Set<string>();
  async signUpload(o: EvidenceObject) {
    this.objects.add(o.objectKey);
    return {
      method: 'PUT' as const,
      uploadUrl: 'https://private.example.test/upload',
      headers: {},
      expiresInSeconds: 60,
    };
  }
  async verify(o: EvidenceObject) {
    if (!this.objects.has(o.objectKey)) throw new Error('No verified upload');
  }
  async signDownload() {
    return {
      downloadUrl: 'https://private.example.test/download',
      expiresInSeconds: 60,
    };
  }
}
(enabled ? describe : describe.skip)(
  'P3 return and recall workflows on restricted PostgreSQL',
  () => {
    let owner: PrismaClient,
      app: PrismaService,
      worker: PrismaService,
      principals: IntegrationPrincipals,
      service: ReturnWorkflowService,
      physical: ReturnStockService,
      recall: LotRecallService,
      trace: LotTraceService;
    let tenantId: string,
      warehouseId: string,
      sellerId: string,
      staffId: string,
      managerId: string,
      opsId: string,
      accountId: string,
      carrierId: string,
      carrierServiceId: string;
    const clock = new InventoryClock(),
      storage = new PrivateEvidence(),
      evidence = {
        contentType: 'image/png' as const,
        fileSizeBytes: 32,
        sha256: 'a'.repeat(64),
      };
    function platform(
      action: OrcaRlsContext['action'],
      who: 'staff' | 'manager' | 'ops' = 'staff',
    ): Extract<OrcaRlsContext, { actorScope: 'PLATFORM' }> {
      return {
        actorScope: 'PLATFORM',
        platformUserId:
          who === 'staff' ? staffId : who === 'manager' ? managerId : opsId,
        warehouseId,
        action,
      };
    }
    function seller(action: OrcaRlsContext['action']): OrcaRlsContext {
      return {
        actorScope: 'TENANT',
        sellerUserId: sellerId,
        tenantId,
        warehouseId,
        action,
      };
    }
    beforeAll(async () => {
      for (const key of [
        'BILLING_TEST_OWNER_URL',
        'BILLING_TEST_APP_URL',
        'BILLING_TEST_WORKER_URL',
      ]) {
        const u = new URL(process.env[key] ?? '');
        if (u.hostname !== '127.0.0.1' || !u.pathname.endsWith('_test'))
          throw new Error('Disposable DB required');
      }
      owner = new PrismaClient({
        datasources: { db: { url: process.env['BILLING_TEST_OWNER_URL'] } },
      });
      app = createInventoryIntegrationPrisma({
        datasources: { db: { url: process.env['BILLING_TEST_APP_URL'] } },
      });
      worker = createInventoryIntegrationPrisma({
        datasources: { db: { url: process.env['BILLING_TEST_WORKER_URL'] } },
      });
      principals = new IntegrationPrincipals(owner);
      tenantId = (
        await owner.tenant.create({
          data: { id: randomUUID(), name: 'Synthetic P3', slug: randomUUID() },
        })
      ).id;
      warehouseId = (
        await owner.warehouse.create({
          data: {
            id: randomUUID(),
            code: randomUUID(),
            name: 'P3 synthetic',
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
      staffId = await principals.platformUser('WAREHOUSE_STAFF');
      managerId = await principals.platformUser('WAREHOUSE_MANAGER');
      opsId = await principals.platformUser('OPS_DISPATCHER');
      for (const id of [staffId, managerId, opsId])
        await principals.assignWarehouse(id, warehouseId);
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
      accountId = (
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
      service = new ReturnWorkflowService(app, clock, storage);
      physical = new ReturnStockService(app, clock);
      recall = new LotRecallService(app, clock);
      trace = new LotTraceService(app);
      await contract();
    });
    afterAll(async () => {
      await app?.$disconnect();
      await worker?.$disconnect();
      await owner?.$disconnect();
    });
    async function contract() {
      const admin = await principals.platformUser('ORCA_ADMIN'),
        code = randomUUID();
      const plan = await owner.subscriptionPlan.create({
        data: {
          id: randomUUID(),
          code,
          name: 'Synthetic P3',
          orderQuota: 100,
          apiCallQuota: 0,
        },
      });
      const version = await owner.servicePlanVersion.create({
        data: {
          id: randomUUID(),
          planId: plan.id,
          versionNo: 1,
          monthlyFeeVnd: '0',
          salesOrderAllowance: 100,
          storageAllowanceM3: '0',
          warehouseAllowance: 1,
          includedServices: {},
          effectiveFrom: new Date('2026-01-01'),
          publishedByPlatformUserId: admin,
        },
      });
      const tariff = await owner.serviceTariffVersion.create({
        data: {
          id: randomUUID(),
          code,
          versionNo: 1,
          effectiveFrom: new Date('2026-01-01'),
          status: 'DRAFT',
          publishedByPlatformUserId: admin,
        },
      });
      await owner.serviceTariffLine.create({
        data: {
          id: randomUUID(),
          tariffVersionId: tariff.id,
          feeType: 'RETURN_HANDLING',
          unit: 'PARCEL',
          lowerBound: '0',
          unitPriceVnd: '250',
          roundingPolicy: { version: 1, rounding: 'CEIL_VND' },
        },
      });
      await owner.serviceTariffVersion.update({
        where: { id: tariff.id },
        data: { status: 'PUBLISHED' },
      });
      const freight = await owner.sellerFreightTariffVersion.create({
        data: {
          id: randomUUID(),
          code,
          versionNo: 1,
          effectiveFrom: new Date('2026-01-01'),
          status: 'PUBLISHED',
          referenceBasis: {},
        },
      });
      const c = await owner.sellerContract.create({
        data: {
          id: randomUUID(),
          tenantId,
          contractKind: 'CUSTOM',
          agreementVersionRef: 'Synthetic P3',
          planVersionId: version.id,
          serviceTariffVersionId: tariff.id,
          freightTariffVersionId: freight.id,
          status: 'CONFIRMED',
          confirmedByPlatformUserId: admin,
          confirmedAt: new Date('2026-01-01'),
          signedEvidenceKey: 'synthetic-private-contract',
          effectiveFrom: new Date('2026-01-01'),
          depositRequiredVnd: '0',
          creditLimitVnd: '5000000',
          claimCapVnd: '1000000',
        },
      });
      await owner.tenant.update({
        where: { id: tenantId },
        data: { currentContractId: c.id },
      });
    }
    async function fixture(picked = 4) {
      const product = await owner.product.create({
        data: {
          id: randomUUID(),
          tenantId,
          sku: randomUUID(),
          name: 'Synthetic SKU',
          weightG: 100,
          // This suite exercises the manual measurement fallback for oversized sources.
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
          onHandQty: 10 - picked,
          unitWeightG: 100,
          unitVolumeM3: '0.001',
        },
      });
      const parent = await owner.order.create({
        data: {
          id: randomUUID(),
          tenantId,
          externalOrderCode: randomUUID(),
          sourceChannel: 'SYNTHETIC',
          recipientName: 'Synthetic Person',
          recipientPhone: '0000000123',
          recipientAddress: 'Synthetic private address',
          toProvinceCode: '01',
          toWardCode: '00001',
          declaredValue: 0,
          codAmount: 0,
          totalAmount: 0,
          shippingFeePayer: 'SENDER',
          customerShippingFee: 0,
          status: picked ? 'DELIVERED' : 'ALLOCATED',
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
          status: picked ? 'PACKED' : 'STOCK_RESERVED',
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
              carrierAccountId: accountId,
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
        product,
        lot,
        bin,
        stock,
        parent,
        parcel,
        item,
        source,
        shipment,
      };
    }
    function request(f: Awaited<ReturnType<typeof fixture>>, qty = 2) {
      return {
        operationId: randomUUID(),
        fulfillmentOrderId: f.parcel.id,
        reason: 'Synthetic customer return',
        lines: [{ fulfillmentItemLotId: f.source.id, qty }],
        pickup: {
          name: 'Synthetic',
          phone: '0000000000',
          address: 'Synthetic pickup address',
          provinceCode: '01',
          wardCode: '00001',
        },
      };
    }
    async function inspected(
      f: Awaited<ReturnType<typeof fixture>>,
      classification: 'ACCEPTED' | 'DAMAGED' | 'UNKNOWN' = 'ACCEPTED',
    ) {
      const r = await service.request(request(f), seller('returns.create'));
      await service.authorize(
        r.id,
        {
          operationId: randomUUID(),
          expectedVersion: 1,
          parcel: { weightG: 500, lengthCm: 10, widthCm: 10, heightCm: 10 },
        },
        platform('returns.update', 'ops'),
      );
      await service.arrive(
        r.id,
        { operationId: randomUUID(), expectedVersion: 2, parcelScan: r.id },
        platform('return_receipt.update'),
      );
      const row = await owner.returnLine.findFirstOrThrow({
        where: { returnOrderId: r.id },
      });
      await service.evidence(
        r.id,
        row.id,
        evidence,
        platform('return_qc.update'),
      );
      await service.inspect(
        r.id,
        {
          operationId: randomUUID(),
          expectedVersion: 3,
          lineId: row.id,
          receivedQty: 2,
          classification,
          evidence,
        },
        platform('return_qc.update'),
      );
      return { id: r.id, lineId: row.id };
    }
    it('returns one request on concurrent replay and rejects changed payload without increasing stock', async () => {
      const f = await fixture(),
        input = request(f);
      const [a, b] = await Promise.all([
        service.request(input, seller('returns.create')),
        service.request(input, seller('returns.create')),
      ]);
      expect(a).toEqual(b);
      await expect(
        service.request(
          { ...input, reason: 'Different content' },
          seller('returns.create'),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.IDEMPOTENCY_CONFLICT' });
      expect(
        (
          await owner.inventoryStock.findUniqueOrThrow({
            where: { id: f.stock.id },
          })
        ).onHandQty,
      ).toBe(6);
    });
    it('serializes cumulative partial requests and isolates foreign seller and warehouse', async () => {
      const f = await fixture();
      const results = await Promise.allSettled([
        service.request(request(f, 3), seller('returns.create')),
        service.request(request(f, 3), seller('returns.create')),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(
        await owner.returnLine.aggregate({
          where: { fulfillmentItemLotId: f.source.id },
          _sum: { requestedQty: true },
        }),
      ).toMatchObject({ _sum: { requestedQty: 3 } });
      const foreign = await owner.tenant.create({
          data: {
            id: randomUUID(),
            slug: randomUUID(),
            name: 'Other synthetic seller',
          },
        }),
        uid = await principals.sellerUser(foreign.id, 'SELLER_OWNER');
      await expect(
        service.request(request(f), {
          actorScope: 'TENANT',
          sellerUserId: uid,
          tenantId: foreign.id,
          warehouseId,
          action: 'returns.create',
        }),
      ).rejects.toMatchObject({ code: 'INVENTORY.NOT_FOUND' });
      await expect(
        service.list({
          ...platform('returns.read'),
          warehouseId: randomUUID(),
        }),
      ).rejects.toMatchObject({ code: 'INVENTORY.FORBIDDEN' });
    });
    it('rejects an out of window child and Staff approval without changing evidence', async () => {
      const f = await fixture();
      await owner.shipment.update({
        where: { id: f.shipment?.id },
        data: { deliveredAt: new Date(Date.now() - 8 * 86400000) },
      });
      await expect(
        service.request(request(f), seller('returns.create')),
      ).rejects.toMatchObject({ code: 'INVENTORY.RETURN_WINDOW_CLOSED' });
      const fresh = await fixture(),
        r = await inspected(fresh);
      await expect(
        service.review(
          r.id,
          {
            operationId: randomUUID(),
            expectedVersion: 4,
            lineId: r.lineId,
            decision: 'APPROVE',
            reason: 'Forged approval',
          },
          platform('return_review.update'),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.FORBIDDEN' });
      await expect(
        app.withOrcaContext(platform('return_qc.update'), (tx) =>
          tx.returnLine.update({
            where: { id: r.lineId },
            data: { reviewedAt: new Date(), reviewedByPlatformUserId: staffId },
          }),
        ),
      ).rejects.toThrow();
    });
    it('starts QC at physical arrival, requires independent review and commits stock and one handling intent exactly once', async () => {
      const f = await fixture(),
        r = await inspected(f);
      const header = await owner.returnOrder.findUniqueOrThrow({
        where: { id: r.id },
      });
      expect(
        (header.inspectionDueAt?.getTime() ?? 0) -
          (header.arrivedAt?.getTime() ?? 0),
      ).toBe(48 * 3600000);
      const cmd = {
        operationId: randomUUID(),
        expectedVersion: 4,
        lineId: r.lineId,
        toBinId: f.bin.id,
        destination: 'SELLABLE' as const,
        binScan: f.bin.code,
        skuScan: f.product.sku,
        lotScan: f.lot.lotCode,
      };
      await expect(
        physical.confirm(r.id, cmd, platform('inventory.update')),
      ).rejects.toMatchObject({ code: 'INVENTORY.APPROVAL_REQUIRED' });
      await service.review(
        r.id,
        {
          operationId: randomUUID(),
          expectedVersion: 4,
          lineId: r.lineId,
          decision: 'APPROVE',
          reason: 'Independent Manager review',
        },
        platform('return_review.update', 'manager'),
      );
      const input = { ...cmd, expectedVersion: 5 };
      const [a, b] = await Promise.all([
        physical.confirm(r.id, input, platform('inventory.update')),
        physical.confirm(r.id, input, platform('inventory.update')),
      ]);
      expect(a).toEqual(b);
      expect(a.status).toBe('COMPLETED');
      expect(
        (
          await owner.inventoryStock.findUniqueOrThrow({
            where: { id: f.stock.id },
          })
        ).onHandQty,
      ).toBe(8);
      expect(
        await owner.inventoryTransaction.count({
          where: { refId: r.lineId, type: 'RETURN' },
        }),
      ).toBe(1);
      expect(
        await owner.outboxEvent.count({
          where: { aggregateId: r.id, type: 'billing.service_requested' },
        }),
      ).toBe(1);
      const payload = JSON.stringify(
        await service.list(platform('returns.read')),
      );
      expect(payload).not.toContain('Synthetic private address');
      expect(payload).not.toContain('codAmount');
    });
    it('rejects wrong scans and newly recalled lots, while allowing reviewed goods into quarantine', async () => {
      const f = await fixture(),
        r = await inspected(f);
      await service.review(
        r.id,
        {
          operationId: randomUUID(),
          expectedVersion: 4,
          lineId: r.lineId,
          decision: 'APPROVE',
          reason: 'Manager checked',
        },
        platform('return_review.update', 'manager'),
      );
      await owner.productLot.update({
        where: { id: f.lot.id },
        data: { status: 'RECALLED' },
      });
      const input = {
        operationId: randomUUID(),
        expectedVersion: 5,
        lineId: r.lineId,
        toBinId: f.bin.id,
        destination: 'SELLABLE' as const,
        binScan: f.bin.code,
        skuScan: f.product.sku,
        lotScan: f.lot.lotCode,
      };
      await expect(
        physical.confirm(r.id, input, platform('inventory.update')),
      ).rejects.toMatchObject({ code: 'INVENTORY.LOT_NOT_ELIGIBLE' });
      const zone = await owner.warehouseZone.create({
          data: {
            id: randomUUID(),
            warehouseId,
            code: randomUUID(),
            zoneType: 'QUARANTINE',
            isActive: true,
          },
        }),
        bin = await owner.binLocation.create({
          data: {
            id: randomUUID(),
            warehouseId,
            zoneId: zone.id,
            code: randomUUID(),
            barcode: randomUUID(),
            maxWeightG: 100000n,
            maxVolumeM3: '10',
            isActive: true,
          },
        });
      await expect(
        physical.confirm(
          r.id,
          {
            ...input,
            toBinId: bin.id,
            destination: 'QUARANTINE',
            binScan: 'wrong',
          },
          platform('inventory.update'),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.SCAN_MISMATCH' });
      await physical.confirm(
        r.id,
        {
          ...input,
          toBinId: bin.id,
          destination: 'QUARANTINE',
          binScan: bin.code,
        },
        platform('inventory.update'),
      );
      expect(
        await owner.inventoryStock.findFirst({
          where: { lotId: f.lot.id, binId: bin.id },
        }),
      ).toMatchObject({
        stockState: 'QUARANTINE',
        onHandQty: 2,
        availableQty: 2,
      });
    });
    it('consumes duplicate failed-delivery events through a restricted worker without setting physical arrival', async () => {
      const f = await fixture();
      if (!f.shipment) throw new Error('Picked shipment required');
      await owner.standardShipmentStatus.upsert({
        where: { code: 'RETURNING' },
        create: { code: 'RETURNING', name: 'Returning' },
        update: {},
      });
      await owner.shipment.update({
        where: { id: f.shipment.id },
        data: { status: 'RETURNING', deliveredAt: null },
      });
      const ids: string[] = [];
      for (let i = 0; i < 2; i++)
        ids.push(
          (
            await owner.outboxEvent.create({
              data: {
                id: randomUUID(),
                tenantId,
                warehouseId,
                ownerScope: 'TENANT',
                aggregateType: 'shipment',
                aggregateId: f.shipment.id,
                type: 'shipment.returned',
                payload: {
                  shipmentId: f.shipment.id,
                  fulfillmentOrderId: f.parcel.id,
                  orderId: f.parent.id,
                  carrierCode: 'SYNTHETIC',
                  externalEventId: randomUUID(),
                  eventTime: new Date().toISOString(),
                  previousStatus: 'IN_TRANSIT',
                  status: 'RETURNING',
                  correlationId: randomUUID(),
                },
              },
            })
          ).id,
        );
      const signedId = randomUUID();
      await owner.outboxEvent.create({
        data: {
          id: signedId,
          tenantId,
          warehouseId,
          ownerScope: 'TENANT',
          aggregateType: 'shipment',
          aggregateId: f.shipment.id,
          type: 'shipment.returned',
          schemaVersion: 1,
          payload: {
            eventId: signedId,
            eventType: 'shipment.returned',
            schemaVersion: 1,
            tenantId,
            warehouseId,
            ownerScope: 'TENANT',
            occurredAt: new Date().toISOString(),
            recordedAt: new Date().toISOString(),
            payload: {
              shipmentId: f.shipment.id,
              fulfillmentOrderId: f.parcel.id,
              orderId: f.parent.id,
              carrierCode: 'SYNTHETIC',
              externalEventId: randomUUID(),
              eventTime: new Date().toISOString(),
              previousStatus: 'IN_TRANSIT',
              status: 'RETURNING',
              correlationId: randomUUID(),
            },
          },
        },
      });
      const ingest = new ReturnsIngestService(worker);
      const a = await ingest.processOne(),
        b = await ingest.processOne();
      expect(a).toBe(b);
      expect(await ingest.processOne()).toBe(a);
      expect(
        await owner.returnOrder.findUnique({ where: { id: a ?? '' } }),
      ).toMatchObject({ arrivedAt: null, status: 'IN_TRANSIT' });
      await expect(
        app.withSystemJobContext(
          'returns_ingest',
          'returns.create',
          (tx) =>
            tx.$queryRaw`SELECT public.orca_ingest_failed_return(${ids[0]}::uuid)`,
        ),
      ).rejects.toThrow();
    });
    it('traces picks and masks affected customers; rejects forward trace for Manager', async () => {
      const f = await fixture();
      const forward = await trace.trace(
        'lot',
        f.lot.id,
        platform('trace.read', 'ops'),
      );
      expect(forward.items[0]).toMatchObject({
        lotId: f.lot.id,
        pickedQty: 4,
        returnedQty: 0,
        fulfillmentOrderId: f.parcel.id,
      });
      expect(forward.items[0]?.picks[0]).toMatchObject({
        qty: 4,
        pickerId: staffId,
      });
      expect(
        (
          await trace.trace(
            'parcel',
            f.parcel.id,
            platform('trace.read', 'manager'),
          )
        ).items,
      ).toHaveLength(1);
      await expect(
        trace.trace('lot', f.lot.id, platform('trace.read', 'manager')),
      ).rejects.toMatchObject({ code: 'INVENTORY.FORBIDDEN' });
      const affected = await trace.affected(
        f.lot.id,
        platform('trace.read', 'ops'),
      );
      expect(affected.items[0]).toMatchObject({
        name: 'S***',
        phone: '*******123',
      });
      expect(
        await owner.outboxEvent.count({
          where: { aggregateId: f.lot.id, type: 'recall.exported' },
        }),
      ).toBe(1);
    });
    it('blocks a recalled lot and atomically releases and replaces an unpicked reservation; replay has no additional effects', async () => {
      const f = await fixture(0);
      await owner.inventoryStock.update({
        where: { id: f.stock.id },
        data: { reservedQty: 4 },
      });
      const hold = await owner.inventoryReservation.create({
        data: {
          id: randomUUID(),
          tenantId,
          warehouseId,
          productId: f.product.id,
          fulfillmentOrderId: f.parcel.id,
          stockId: f.stock.id,
          fulfillmentItemLotId: f.source.id,
          qty: 4,
          status: 'ACTIVE',
          expiresAt: new Date(Date.now() + 1800000),
          operationKey: randomUUID(),
        },
      });
      const alternative = await owner.productLot.create({
        data: {
          id: randomUUID(),
          tenantId,
          productId: f.product.id,
          lotCode: randomUUID(),
          status: 'SELLABLE',
          firstReceivedAt: new Date(),
        },
      });
      const replacementBin = await owner.binLocation.create({
        data: {
          id: randomUUID(),
          warehouseId,
          zoneId: f.bin.zoneId,
          code: randomUUID(),
          barcode: randomUUID(),
          maxWeightG: 100000n,
          maxVolumeM3: '10',
          isActive: true,
        },
      });
      const replacement = await owner.inventoryStock.create({
        data: {
          id: randomUUID(),
          tenantId,
          warehouseId,
          productId: f.product.id,
          lotId: alternative.id,
          binId: replacementBin.id,
          stockState: 'SELLABLE',
          onHandQty: 4,
          unitWeightG: 100,
          unitVolumeM3: '0.001',
        },
      });
      const input = {
        operationId: randomUUID(),
        expectedVersion: 1,
        reason: 'Synthetic recall notice',
      };
      const result = await recall.recall(
        f.lot.id,
        input,
        platform('recall.update', 'ops'),
      );
      expect(result).toMatchObject({
        status: 'RECALLED',
        releasedQty: 4,
        reallocatedQty: 4,
        recoveryCount: 0,
      });
      expect(
        await recall.recall(f.lot.id, input, platform('recall.update', 'ops')),
      ).toEqual(result);
      expect(
        await owner.inventoryReservation.findUnique({ where: { id: hold.id } }),
      ).toMatchObject({ status: 'RELEASED' });
      expect(
        await owner.inventoryStock.findUnique({
          where: { id: replacement.id },
        }),
      ).toMatchObject({ reservedQty: 4 });
    });
    it('keeps picked provenance and opens recovery instead of cancelling delivered goods', async () => {
      const f = await fixture();
      const result = await recall.recall(
        f.lot.id,
        {
          operationId: randomUUID(),
          expectedVersion: 1,
          reason: 'Synthetic picked recovery',
        },
        platform('recall.update', 'ops'),
      );
      expect(result.recoveryCount).toBe(1);
      expect(
        await owner.fulfillmentItemLot.findUnique({
          where: { id: f.source.id },
        }),
      ).toMatchObject({ pickedQty: 4, returnedQty: 0 });
      expect(
        await owner.fulfillmentOrder.findUnique({ where: { id: f.parcel.id } }),
      ).toMatchObject({ status: 'PACKED' });
      expect(
        await owner.operationalException.findFirst({
          where: { aggregateId: f.parcel.id, reasonCode: 'RECALL_RECOVERY' },
        }),
      ).toMatchObject({ status: 'OPEN' });
    });
    it('rolls back an invalid bin or missing tariff without a physical movement or fee', async () => {
      const f = await fixture(),
        r = await inspected(f);
      await service.review(
        r.id,
        {
          operationId: randomUUID(),
          expectedVersion: 4,
          lineId: r.lineId,
          decision: 'APPROVE',
          reason: 'Manager reviewed actual goods',
        },
        platform('return_review.update', 'manager'),
      );
      const input = {
        operationId: randomUUID(),
        expectedVersion: 5,
        lineId: r.lineId,
        toBinId: f.bin.id,
        destination: 'SELLABLE' as const,
        binScan: f.bin.code,
        skuScan: f.product.sku,
        lotScan: f.lot.lotCode,
      };
      await owner.binLocation.update({
        where: { id: f.bin.id },
        data: { maxWeightG: 700n },
      });
      await expect(
        physical.confirm(r.id, input, platform('inventory.update')),
      ).rejects.toMatchObject({ code: 'INVENTORY.BIN_CAPACITY_EXCEEDED' });
      const tenant = await owner.tenant.findUniqueOrThrow({
        where: { id: tenantId },
      });
      await owner.tenant.update({
        where: { id: tenantId },
        data: { currentContractId: null },
      });
      try {
        await expect(
          physical.confirm(r.id, input, platform('inventory.update')),
        ).rejects.toMatchObject({ code: 'INVENTORY.RETURN_TARIFF_REQUIRED' });
      } finally {
        await owner.tenant.update({
          where: { id: tenantId },
          data: { currentContractId: tenant.currentContractId },
        });
      }
      expect(
        await owner.inventoryTransaction.count({
          where: { type: 'RETURN', refId: r.lineId },
        }),
      ).toBe(0);
      expect(
        await owner.outboxEvent.count({
          where: { aggregateId: r.id, type: 'billing.service_requested' },
        }),
      ).toBe(0);
      expect(
        await owner.inventoryStock.findUnique({ where: { id: f.stock.id } }),
      ).toMatchObject({ onHandQty: 6 });
    });
    it('rechecks a revoked warehouse before returning a committed replay result', async () => {
      const f = await fixture(),
        input = request(f),
        r = await service.request(input, seller('returns.create'));
      const command = {
        operationId: randomUUID(),
        expectedVersion: 1,
        parcel: { weightG: 500, lengthCm: 10, widthCm: 10, heightCm: 10 },
      };
      await service.authorize(r.id, command, platform('returns.update', 'ops'));
      await owner.platformUserWarehouse.updateMany({
        where: { platformUserId: opsId, warehouseId },
        data: { revokedAt: new Date() },
      });
      try {
        await expect(
          service.authorize(r.id, command, platform('returns.update', 'ops')),
        ).rejects.toMatchObject({ code: 'INVENTORY.FORBIDDEN' });
      } finally {
        await owner.platformUserWarehouse.updateMany({
          where: { platformUserId: opsId, warehouseId },
          data: { revokedAt: null },
        });
      }
      expect(
        await owner.outboxEvent.count({
          where: { aggregateId: r.id, type: 'return.reverse_requested' },
        }),
      ).toBe(1);
    });
    it('releases multiple holds on one physical position before blocking it and opens one shortage review', async () => {
      const f = await fixture(0);
      await owner.inventoryStock.update({
        where: { id: f.stock.id },
        data: { reservedQty: 4 },
      });
      for (let i = 0; i < 2; i++)
        await owner.inventoryReservation.create({
          data: {
            id: randomUUID(),
            tenantId,
            warehouseId,
            productId: f.product.id,
            fulfillmentOrderId: f.parcel.id,
            stockId: f.stock.id,
            fulfillmentItemLotId: f.source.id,
            qty: 2,
            status: 'ACTIVE',
            expiresAt: new Date(Date.now() + 1800000),
            operationKey: randomUUID(),
          },
        });
      const result = await recall.recall(
        f.lot.id,
        {
          operationId: randomUUID(),
          expectedVersion: 1,
          reason: 'Synthetic shortage recall',
        },
        platform('recall.update', 'ops'),
      );
      expect(result).toMatchObject({
        releasedQty: 4,
        reallocatedQty: 0,
        recoveryCount: 1,
      });
      expect(
        await owner.inventoryStock.findUnique({ where: { id: f.stock.id } }),
      ).toMatchObject({ onHandQty: 10, reservedQty: 0 });
      expect(
        await owner.inventoryReservation.count({
          where: { fulfillmentOrderId: f.parcel.id, status: 'RELEASED' },
        }),
      ).toBe(2);
      expect(
        await owner.operationalException.count({
          where: {
            aggregateId: f.parcel.id,
            reasonCode: 'RECALL_STOCK_SHORTAGE',
          },
        }),
      ).toBe(1);
    });
    it('rejects a seller-forged failed-return event at the database boundary', async () => {
      const f = await fixture();
      await expect(
        app.withOrcaContext(seller('returns.create'), (tx) =>
          tx.outboxEvent.createMany({
            data: [
              {
                id: randomUUID(),
                tenantId,
                warehouseId,
                ownerScope: 'TENANT',
                aggregateType: 'shipment',
                aggregateId: f.shipment?.id ?? f.parcel.id,
                type: 'shipment.returned',
                payload: { status: 'RETURNING' },
              },
            ],
          }),
        ),
      ).rejects.toThrow();
    });
    it('creates one overdue QC exception and one weekly disposition reminder without disposing stock', async () => {
      const f = await fixture(),
        r = await inspected(f, 'DAMAGED');
      await service.review(
        r.id,
        {
          operationId: randomUUID(),
          expectedVersion: 4,
          lineId: r.lineId,
          decision: 'APPROVE',
          reason: 'Manager keeps damaged goods quarantined',
        },
        platform('return_review.update', 'manager'),
      );
      const zone = await owner.warehouseZone.create({
          data: {
            id: randomUUID(),
            warehouseId,
            code: randomUUID(),
            zoneType: 'QUARANTINE',
            isActive: true,
          },
        }),
        bin = await owner.binLocation.create({
          data: {
            id: randomUUID(),
            warehouseId,
            zoneId: zone.id,
            code: randomUUID(),
            barcode: randomUUID(),
            isActive: true,
            maxWeightG: 100000n,
            maxVolumeM3: '10',
          },
        });
      await physical.confirm(
        r.id,
        {
          operationId: randomUUID(),
          expectedVersion: 5,
          lineId: r.lineId,
          toBinId: bin.id,
          destination: 'QUARANTINE',
          binScan: bin.code,
          skuScan: f.product.sku,
          lotScan: f.lot.lotCode,
        },
        platform('inventory.update'),
      );
      await owner.returnLine.update({
        where: { id: r.lineId },
        data: { reviewedAt: new Date(Date.now() - 8 * 86400000) },
      });
      const overdue = await fixture(),
        open = await service.request(
          request(overdue),
          seller('returns.create'),
        );
      await service.authorize(
        open.id,
        {
          operationId: randomUUID(),
          expectedVersion: 1,
          parcel: { weightG: 500, lengthCm: 10, widthCm: 10, heightCm: 10 },
        },
        platform('returns.update', 'ops'),
      );
      await service.arrive(
        open.id,
        { operationId: randomUUID(), expectedVersion: 2, parcelScan: open.id },
        platform('return_receipt.update'),
      );
      await owner.returnOrder.update({
        where: { id: open.id },
        data: {
          arrivedAt: new Date(Date.now() - 3 * 86400000),
          inspectionDueAt: new Date(Date.now() - 86400000),
        },
      });
      const ingest = new ReturnsIngestService(worker);
      expect(await ingest.sweep()).toBeGreaterThanOrEqual(2);
      await ingest.sweep();
      expect(
        await owner.operationalException.count({
          where: { returnOrderId: open.id, reasonCode: 'RETURN_QC_OVERDUE' },
        }),
      ).toBe(1);
      expect(
        await owner.outboxEvent.count({
          where: { aggregateId: r.id, type: 'return.disposition_reminded' },
        }),
      ).toBe(1);
      expect(
        await owner.inventoryStock.findFirst({
          where: { lotId: f.lot.id, binId: bin.id },
        }),
      ).toMatchObject({ onHandQty: 2, stockState: 'QUARANTINE' });
    });
    it('defers invalid carrier source separately and stops automatic retries after five failures', async () => {
      const f = await fixture();
      const e = await owner.outboxEvent.create({
        data: {
          id: randomUUID(),
          tenantId,
          warehouseId,
          ownerScope: 'TENANT',
          aggregateType: 'shipment',
          aggregateId: f.shipment?.id ?? f.parcel.id,
          type: 'shipment.returned',
          payload: {
            status: 'RETURNING',
            shipmentId: f.shipment?.id,
            fulfillmentOrderId: f.parcel.id,
            orderId: f.parent.id,
          },
        },
      });
      const ingest = new ReturnsIngestService(worker);
      for (let n = 0; n < 5; n++) {
        await expect(ingest.processOne()).rejects.toMatchObject({
          code: 'INVENTORY.RETURN_INGEST_FAILED',
        });
        await owner.$executeRaw`UPDATE return_event_failures SET available_at=transaction_timestamp()-interval '1 second' WHERE event_id=${e.id}::uuid`;
      }
      expect(await ingest.processOne()).toBeNull();
      const [failure] = await owner.$queryRaw<
        { attempts: number }[]
      >`SELECT attempts FROM return_event_failures WHERE event_id=${e.id}::uuid`;
      expect(failure?.attempts).toBe(5);
      expect(
        await owner.returnOrder.count({
          where: { fulfillmentOrderId: f.parcel.id },
        }),
      ).toBe(0);
    });
  },
);
