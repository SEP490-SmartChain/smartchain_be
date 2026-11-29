import 'reflect-metadata';
import { randomUUID } from 'node:crypto';

import { PrismaClient } from '@prisma/client';

import { type PrismaService, type OrcaRlsContext } from '@orca/db';
import { EvidenceStorage, type EvidenceObject } from '@orca/shared';

import { InventoryClock } from '../adapters/inventory-clock';
import type { WorkflowEvidenceDto } from '../dto/inventory-workflow.dto';
import type {
  ReturnRequestDto,
  ReturnReviewDto,
  ReturnStockDto,
} from '../dto/return-workflow.dto';
import { createInventoryIntegrationPrisma } from '../repositories/integration-prisma.fixture';
import { IntegrationPrincipals } from '../repositories/integration-principals.fixture';
import { ReturnStockService } from './return-stock.service';
import { ReturnWorkflowService } from './return-workflow.service';

const enabled =
  process.env['ORCA_DISPOSABLE_DB'] === '1' &&
  !!process.env['BILLING_TEST_APP_URL'];

interface ReturnResult {
  readonly id: string;
  readonly version: number;
  readonly status: string;
}

interface SeededLine {
  readonly productId: string;
  readonly sku: string;
  readonly lotId: string;
  readonly lotCode: string;
  readonly binId: string;
  readonly binCode: string;
  readonly binBarcode: string;
  readonly stockId: string;
  readonly sourceId: string;
}

interface SeededParcel {
  readonly parentOrderId: string;
  readonly fulfillmentOrderId: string;
  readonly shipmentId: string;
  readonly lines: readonly SeededLine[];
}

interface BinRef {
  readonly id: string;
  readonly code: string;
  readonly barcode: string;
}

type ReturnClassification = 'ACCEPTED' | 'DAMAGED' | 'UNKNOWN';
type ReturnDestination = 'SELLABLE' | 'QUARANTINE';
type ReviewDecision = 'APPROVE' | 'CORRECT';

/** Deterministic clock for the seller return-window boundary; provenance still uses the real DB. */
class FixedClock extends InventoryClock {
  constructor(private readonly fixed: Date) {
    super();
  }

  override now(): Date {
    return this.fixed;
  }
}

/** Only object-storage I/O is faked; checksums/keys, scope checks and DB evidence stay real. */
class PrivateEvidence extends EvidenceStorage {
  readonly uploads: string[] = [];
  readonly verified: string[] = [];
  readonly downloads: string[] = [];

  async signUpload(object: EvidenceObject) {
    this.uploads.push(object.objectKey);
    return {
      method: 'PUT' as const,
      uploadUrl: 'https://private.example.test/upload',
      headers: {},
      expiresInSeconds: 60,
    };
  }

  async verify(object: EvidenceObject): Promise<void> {
    if (!this.uploads.includes(object.objectKey))
      throw new Error('No verified upload');
    this.verified.push(object.objectKey);
  }

  async signDownload(objectKey: string) {
    this.downloads.push(objectKey);
    return {
      downloadUrl: 'https://private.example.test/download',
      expiresInSeconds: 60,
    };
  }
}

(enabled ? describe : describe.skip)(
  'P3 return request/QC/stock workflows on restricted PostgreSQL',
  () => {
    let owner: PrismaClient,
      app: PrismaService,
      principals: IntegrationPrincipals,
      service: ReturnWorkflowService,
      physical: ReturnStockService;
    let tenantId: string,
      warehouseId: string,
      sellerId: string,
      staffId: string,
      managerId: string,
      opsId: string,
      carrierId: string,
      carrierServiceId: string,
      carrierAccountId: string;

    const storage = new PrivateEvidence();
    const inspectionEvidence: WorkflowEvidenceDto = {
      contentType: 'image/png',
      fileSizeBytes: 32,
      sha256: 'a'.repeat(64),
    };

    function platformAs(
      platformUserId: string,
      action: OrcaRlsContext['action'],
      warehouse = warehouseId,
    ): OrcaRlsContext {
      return {
        actorScope: 'PLATFORM',
        platformUserId,
        warehouseId: warehouse,
        action,
      };
    }

    function staffContext(
      action: OrcaRlsContext['action'],
      actor = staffId,
    ): OrcaRlsContext {
      return platformAs(actor, action);
    }

    function managerContext(
      action: OrcaRlsContext['action'],
      actor = managerId,
    ): OrcaRlsContext {
      return platformAs(actor, action);
    }

    function opsContext(action: OrcaRlsContext['action']): OrcaRlsContext {
      return platformAs(opsId, action);
    }

    function sellerContext(
      action: OrcaRlsContext['action'],
      actor = sellerId,
    ): OrcaRlsContext {
      return {
        actorScope: 'TENANT',
        sellerUserId: actor,
        tenantId,
        warehouseId,
        action,
      };
    }

    async function foreignSellerContext(
      action: OrcaRlsContext['action'],
    ): Promise<OrcaRlsContext> {
      const tenant = await owner.tenant.create({
        data: {
          id: randomUUID(),
          name: 'Other synthetic seller',
          slug: randomUUID(),
        },
      });
      return {
        actorScope: 'TENANT',
        sellerUserId: await principals.sellerUser(tenant.id, 'SELLER_OWNER'),
        tenantId: tenant.id,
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
        const url = new URL(process.env[key] ?? '');
        if (url.hostname !== '127.0.0.1' || !url.pathname.endsWith('_test'))
          throw new Error('Disposable DB required');
      }
      owner = new PrismaClient({
        datasources: { db: { url: process.env['BILLING_TEST_OWNER_URL'] } },
      });
      app = createInventoryIntegrationPrisma({
        datasources: { db: { url: process.env['BILLING_TEST_APP_URL'] } },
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
      service = new ReturnWorkflowService(app, new InventoryClock(), storage);
      physical = new ReturnStockService(app, new InventoryClock());
      await contract();
    });

    afterAll(async () => {
      await app?.$disconnect();
      await owner?.$disconnect();
    });

    async function contract(): Promise<void> {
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
      const signed = await owner.sellerContract.create({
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
        data: { currentContractId: signed.id },
      });
    }

    function lineAt(parcel: SeededParcel, index: number): SeededLine {
      const line = parcel.lines[index];
      if (!line) throw new Error(`Seeded parcel has no line ${index}`);
      return line;
    }

    function originalBin(
      parcel: SeededParcel,
      index: number,
    ): Pick<BinRef, 'id' | 'code'> {
      const line = lineAt(parcel, index);
      return { id: line.binId, code: line.binCode };
    }

    async function createBin(
      zoneType: 'STORAGE' | 'QUARANTINE',
      warehouse = warehouseId,
    ): Promise<BinRef> {
      const zone = await owner.warehouseZone.create({
        data: {
          id: randomUUID(),
          warehouseId: warehouse,
          code: randomUUID(),
          zoneType,
          isActive: true,
        },
      });
      const bin = await owner.binLocation.create({
        data: {
          id: randomUUID(),
          warehouseId: warehouse,
          zoneId: zone.id,
          code: randomUUID(),
          barcode: randomUUID(),
          maxWeightG: 1000000n,
          maxVolumeM3: '10',
          isActive: true,
        },
      });
      return { id: bin.id, code: bin.code, barcode: bin.barcode };
    }

    async function createWarehouse(): Promise<string> {
      return (
        await owner.warehouse.create({
          data: {
            id: randomUUID(),
            code: randomUUID(),
            name: 'P3 synthetic secondary',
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
    }

    /** Delivered outbound parcel with committed picks; every return line needs that provenance. */
    async function seedParcel(
      picked: readonly number[],
      autoAuthorization = false,
    ): Promise<SeededParcel> {
      if (picked.length === 0 || picked.some((qty) => qty < 1))
        throw new Error('A seeded parcel needs positive picked quantities.');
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
          status: 'DELIVERED',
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
      const lines: SeededLine[] = [];
      for (const pickedQty of picked) {
        const product = await owner.product.create({
          data: {
            id: randomUUID(),
            tenantId,
            sku: randomUUID(),
            name: 'Synthetic SKU',
            weightG: 100,
            // Oversized sources retain coverage of the Ops measurement fallback.
            lengthCm: autoAuthorization ? 10 : 201,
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
            onHandQty: 10 - pickedQty,
            unitWeightG: 100,
            unitVolumeM3: '0.001',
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
            pickedQty,
            returnedQty: 0,
          },
        });
        const proof = await owner.pickConfirmation.create({
          data: {
            id: randomUUID(),
            tenantId,
            warehouseId,
            fulfillmentItemLotId: source.id,
            qty: pickedQty,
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
            onHandDelta: -pickedQty,
            reservedDelta: -pickedQty,
            onHandAfter: 10 - pickedQty,
            reservedAfter: 0,
            refType: 'pick_confirmation',
            refId: proof.id,
            operationKey: randomUUID(),
            actorScope: 'PLATFORM',
            actorPlatformUserId: staffId,
          },
        });
        lines.push({
          productId: product.id,
          sku: product.sku,
          lotId: lot.id,
          lotCode: lot.lotCode,
          binId: bin.id,
          binCode: bin.code,
          binBarcode: bin.barcode,
          stockId: stock.id,
          sourceId: source.id,
        });
      }
      await owner.packingRecord.create({
        data: {
          id: randomUUID(),
          tenantId,
          warehouseId,
          fulfillmentOrderId: parcel.id,
          contentVerifiedAt: new Date(),
          actualWeightG: autoAuthorization ? 450 : 400,
          actualLengthCm: autoAuthorization ? 12 : 201,
          actualWidthCm: 10,
          actualHeightCm: 10,
          packedByPlatformUserId: staffId,
          packedAt: new Date(),
        },
      });
      const shipment = await owner.shipment.create({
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
      });
      return {
        parentOrderId: parent.id,
        fulfillmentOrderId: parcel.id,
        shipmentId: shipment.id,
        lines,
      };
    }

    function requestInput(
      parcel: SeededParcel,
      lines: readonly { readonly index: number; readonly qty: number }[],
      overrides: Partial<
        Pick<ReturnRequestDto, 'operationId' | 'reason' | 'pickup'>
      > = {},
    ): ReturnRequestDto {
      return {
        operationId: overrides.operationId ?? randomUUID(),
        fulfillmentOrderId: parcel.fulfillmentOrderId,
        reason: overrides.reason ?? 'Synthetic customer return',
        lines: lines.map(({ index, qty }) => ({
          fulfillmentItemLotId: lineAt(parcel, index).sourceId,
          qty,
        })),
        pickup: overrides.pickup ?? {
          name: 'Synthetic Pickup',
          phone: '0000000000',
          address: 'Synthetic pickup address',
          provinceCode: '01',
          wardCode: '00001',
        },
      };
    }

    function requestReturn(
      parcel: SeededParcel,
      lines: readonly { readonly index: number; readonly qty: number }[],
      overrides: Partial<
        Pick<ReturnRequestDto, 'operationId' | 'reason' | 'pickup'>
      > = {},
    ): Promise<ReturnResult> {
      return service.request(
        requestInput(parcel, lines, overrides),
        sellerContext('returns.create'),
      );
    }

    function authorizeReturn(
      returnId: string,
      expectedVersion = 1,
    ): Promise<ReturnResult> {
      return service.authorize(
        returnId,
        {
          operationId: randomUUID(),
          expectedVersion,
          parcel: { weightG: 500, lengthCm: 10, widthCm: 10, heightCm: 10 },
        },
        opsContext('returns.update'),
      );
    }

    function arriveReturn(
      returnId: string,
      expectedVersion = 2,
    ): Promise<ReturnResult> {
      return service.arrive(
        returnId,
        { operationId: randomUUID(), expectedVersion, parcelScan: returnId },
        staffContext('return_receipt.update'),
      );
    }

    async function currentVersion(returnId: string): Promise<number> {
      return (
        await owner.returnOrder.findUniqueOrThrow({
          where: { id: returnId },
          select: { version: true },
        })
      ).version;
    }

    async function returnLineFor(returnId: string, sourceId: string) {
      return owner.returnLine.findFirstOrThrow({
        where: { returnOrderId: returnId, fulfillmentItemLotId: sourceId },
        select: { id: true },
      });
    }

    async function uploadEvidence(
      returnId: string,
      lineId: string,
      context = staffContext('return_qc.update'),
    ) {
      return service.evidence(returnId, lineId, inspectionEvidence, context);
    }

    async function inspectLine(
      returnId: string,
      lineId: string,
      classification: ReturnClassification,
      options: { receivedQty?: number; context?: OrcaRlsContext } = {},
    ): Promise<ReturnResult> {
      return service.inspect(
        returnId,
        {
          operationId: randomUUID(),
          expectedVersion: await currentVersion(returnId),
          lineId,
          receivedQty: options.receivedQty ?? 2,
          classification,
          evidence: inspectionEvidence,
        },
        options.context ?? staffContext('return_qc.update'),
      );
    }

    function reviewInput(
      lineId: string,
      decision: ReviewDecision,
      reason: string,
    ): Omit<ReturnReviewDto, 'expectedVersion'> {
      return { operationId: randomUUID(), lineId, decision, reason };
    }

    async function reviewLine(
      returnId: string,
      lineId: string,
      decision: ReviewDecision,
      options: { context?: OrcaRlsContext; reason?: string } = {},
    ): Promise<ReturnResult> {
      return service.review(
        returnId,
        {
          ...reviewInput(
            lineId,
            decision,
            options.reason ?? 'Synthetic review',
          ),
          expectedVersion: await currentVersion(returnId),
        },
        options.context ?? managerContext('return_review.update'),
      );
    }

    /** Request → authorize → arrive → evidence → inspect → independent Manager approval. */
    async function preparedReturn(
      classification: ReturnClassification = 'ACCEPTED',
      qty = 2,
    ): Promise<{
      parcel: SeededParcel;
      returnId: string;
      lineId: string;
    }> {
      const parcel = await seedParcel([4]);
      const requested = await requestReturn(parcel, [{ index: 0, qty }]);
      await authorizeReturn(requested.id);
      await arriveReturn(requested.id);
      const line = await returnLineFor(
        requested.id,
        lineAt(parcel, 0).sourceId,
      );
      await uploadEvidence(requested.id, line.id);
      await inspectLine(requested.id, line.id, classification, {
        receivedQty: qty,
      });
      await reviewLine(requested.id, line.id, 'APPROVE');
      return { parcel, returnId: requested.id, lineId: line.id };
    }

    function stockInput(
      parcel: SeededParcel,
      lineIndex: number,
      lineId: string,
      expectedVersion: number,
      destination: ReturnDestination,
      target: Pick<BinRef, 'id' | 'code'> = originalBin(parcel, lineIndex),
      overrides: Partial<ReturnStockDto> = {},
    ): ReturnStockDto {
      const line = lineAt(parcel, lineIndex);
      return {
        operationId: randomUUID(),
        expectedVersion,
        lineId,
        toBinId: target.id,
        destination,
        binScan: target.code,
        skuScan: line.sku,
        lotScan: line.lotCode,
        ...overrides,
      };
    }

    it.each([1, 4])(
      'automatically authorizes %i measured units and queues reverse booking once on concurrent replay',
      async (qty) => {
        const parcel = await seedParcel([4], true);
        const input = requestInput(parcel, [{ index: 0, qty }]);
        const stockBefore = await owner.inventoryStock.findUniqueOrThrow({
          where: { id: lineAt(parcel, 0).stockId },
        });

        const [created, replay] = await Promise.all([
          service.request(input, sellerContext('returns.create')),
          service.request(input, sellerContext('returns.create')),
        ]);

        expect(created).toEqual(replay);
        expect(created).toMatchObject({ status: 'AUTHORIZED', version: 1 });
        expect(
          await owner.returnOrder.findUniqueOrThrow({
            where: { id: created.id },
          }),
        ).toMatchObject({
          autoAuthorizedAt: expect.any(Date),
          authorizedByPlatformUserId: null,
          reverseParcel: {
            weightG: qty === 4 ? 450 : 100,
            lengthCm: qty === 4 ? 12 : 10,
            widthCm: 10,
            heightCm: 10,
          },
        });
        expect(
          await owner.returnLine.count({
            where: { returnOrderId: created.id },
          }),
        ).toBe(1);
        for (const type of ['return.requested', 'return.reverse_requested'])
          expect(
            await owner.outboxEvent.count({
              where: { aggregateId: created.id, type },
            }),
          ).toBe(1);
        expect(
          await owner.shipment.count({ where: { returnOrderId: created.id } }),
        ).toBe(0);
        expect(
          await owner.inventoryStock.findUniqueOrThrow({
            where: { id: stockBefore.id },
          }),
        ).toEqual(stockBefore);
        await expect(
          service.authorize(
            created.id,
            {
              operationId: randomUUID(),
              expectedVersion: 1,
              parcel: { weightG: 500, lengthCm: 10, widthCm: 10, heightCm: 10 },
            },
            opsContext('returns.update'),
          ),
        ).rejects.toMatchObject({ code: 'INVENTORY.INVALID_STATE' });
        await expect(
          service.request(
            { ...input, reason: 'Changed auto-authorized content' },
            sellerContext('returns.create'),
          ),
        ).rejects.toMatchObject({ code: 'INVENTORY.IDEMPOTENCY_CONFLICT' });
        const arrived = await service.arrive(
          created.id,
          {
            operationId: randomUUID(),
            expectedVersion: 1,
            parcelScan: created.id,
          },
          staffContext('return_receipt.update'),
        );
        expect(arrived).toMatchObject({ status: 'ARRIVED', version: 2 });
      },
    );

    it('serializes measured requests competing for the last returnable units', async () => {
      const parcel = await seedParcel([4], true);

      const results = await Promise.allSettled([
        requestReturn(parcel, [{ index: 0, qty: 3 }]),
        requestReturn(parcel, [{ index: 0, qty: 3 }]),
      ]);

      expect(
        results.filter((result) => result.status === 'fulfilled'),
      ).toHaveLength(1);
      expect(
        results.find((result) => result.status === 'rejected'),
      ).toMatchObject({
        reason: { code: 'INVENTORY.RETURN_QUANTITY_EXCEEDED' },
      });
      expect(
        await owner.returnLine.aggregate({
          where: { fulfillmentItemLotId: lineAt(parcel, 0).sourceId },
          _sum: { requestedQty: true },
        }),
      ).toMatchObject({ _sum: { requestedQty: 3 } });
      expect(
        await owner.returnOrder.count({
          where: {
            fulfillmentOrderId: parcel.fulfillmentOrderId,
            status: 'AUTHORIZED',
          },
        }),
      ).toBe(1);
    });

    it('accepts a return exactly at the seven day boundary and rejects it one millisecond outside', async () => {
      const parcel = await seedParcel([4]);
      const deliveredAt = new Date(Date.now() - 7 * 86400000 + 60000);
      await owner.shipment.update({
        where: { id: parcel.shipmentId },
        data: { deliveredAt },
      });
      const boundary = new ReturnWorkflowService(
        app,
        new FixedClock(new Date(deliveredAt.getTime() + 7 * 86400000)),
        storage,
      );

      const accepted = await boundary.request(
        requestInput(parcel, [{ index: 0, qty: 2 }]),
        sellerContext('returns.create'),
      );

      expect(accepted).toMatchObject({ version: 1, status: 'REQUESTED' });
      expect(
        await owner.returnOrder.count({
          where: { fulfillmentOrderId: parcel.fulfillmentOrderId },
        }),
      ).toBe(1);

      const outside = new ReturnWorkflowService(
        app,
        new FixedClock(new Date(deliveredAt.getTime() + 7 * 86400000 + 1)),
        storage,
      );
      await expect(
        outside.request(
          requestInput(parcel, [{ index: 0, qty: 1 }]),
          sellerContext('returns.create'),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.RETURN_WINDOW_CLOSED' });

      const stale = await seedParcel([4]);
      await owner.shipment.update({
        where: { id: stale.shipmentId },
        data: { deliveredAt: new Date(Date.now() - 8 * 86400000) },
      });
      await expect(
        requestReturn(stale, [{ index: 0, qty: 1 }]),
      ).rejects.toMatchObject({ code: 'INVENTORY.RETURN_WINDOW_CLOSED' });
      expect(
        await owner.returnOrder.count({
          where: { fulfillmentOrderId: stale.fulfillmentOrderId },
        }),
      ).toBe(0);
    });

    it('serializes concurrent partial requests and never overshoots the committed pick quantity', async () => {
      const parcel = await seedParcel([4]);
      const results = await Promise.all(
        ['First partial', 'Second partial'].map((reason) =>
          requestReturn(parcel, [{ index: 0, qty: 3 }], { reason }).then(
            (value) => ({ ok: true as const, value }),
            (error: unknown) => ({ ok: false as const, error }),
          ),
        ),
      );

      const fulfilled = results.filter(
        (result): result is { ok: true; value: ReturnResult } => result.ok,
      );
      const rejected = results.filter(
        (result): result is { ok: false; error: unknown } => !result.ok,
      );
      expect(fulfilled).toHaveLength(1);
      const [failure] = rejected;
      if (!failure) throw new Error('One concurrent request must be rejected');
      expect(failure.error).toMatchObject({
        code: 'INVENTORY.RETURN_QUANTITY_EXCEEDED',
      });
      expect(
        await owner.returnLine.aggregate({
          where: { fulfillmentItemLotId: lineAt(parcel, 0).sourceId },
          _sum: { requestedQty: true },
        }),
      ).toMatchObject({ _sum: { requestedQty: 3 } });

      await requestReturn(parcel, [{ index: 0, qty: 1 }], {
        reason: 'Remaining partial',
      });
      await expect(
        requestReturn(parcel, [{ index: 0, qty: 1 }], {
          reason: 'Over remaining cap',
        }),
      ).rejects.toMatchObject({
        code: 'INVENTORY.RETURN_QUANTITY_EXCEEDED',
      });
      await expect(
        service.request(
          {
            ...requestInput(parcel, []),
            lines: [
              {
                fulfillmentItemLotId: lineAt(parcel, 0).sourceId,
                qty: 1,
              },
              {
                fulfillmentItemLotId: lineAt(parcel, 0).sourceId,
                qty: 1,
              },
            ],
          },
          sellerContext('returns.create'),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.INVALID_SOURCE' });
      expect(
        await owner.returnLine.aggregate({
          where: { fulfillmentItemLotId: lineAt(parcel, 0).sourceId },
          _sum: { requestedQty: true },
        }),
      ).toMatchObject({ _sum: { requestedQty: 4 } });
    });

    it('returns one return on a same-key unknown-outcome retry and conflicts on changed content', async () => {
      const parcel = await seedParcel([4]);
      const input = requestInput(parcel, [{ index: 0, qty: 2 }]);

      const [a, b] = await Promise.all([
        service.request(input, sellerContext('returns.create')),
        service.request(input, sellerContext('returns.create')),
      ]);

      expect(a).toEqual(b);
      expect(
        await service.request(input, sellerContext('returns.create')),
      ).toEqual(a);
      expect(
        await owner.returnOrder.count({
          where: { fulfillmentOrderId: parcel.fulfillmentOrderId },
        }),
      ).toBe(1);
      expect(
        await owner.returnLine.aggregate({
          where: { fulfillmentItemLotId: lineAt(parcel, 0).sourceId },
          _sum: { requestedQty: true },
        }),
      ).toMatchObject({ _sum: { requestedQty: 2 } });
      expect(
        await owner.outboxEvent.count({
          where: { aggregateId: a.id, type: 'return.requested' },
        }),
      ).toBe(1);

      await expect(
        service.request(
          { ...input, reason: 'Different immutable content' },
          sellerContext('returns.create'),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.IDEMPOTENCY_CONFLICT' });
      expect(
        await owner.returnLine.aggregate({
          where: { fulfillmentItemLotId: lineAt(parcel, 0).sourceId },
          _sum: { requestedQty: true },
        }),
      ).toMatchObject({ _sum: { requestedQty: 2 } });
    });

    it('rejects original provenance outside the parcel and quantities above the eligible delivered', async () => {
      const parcel = await seedParcel([4]);
      const other = await seedParcel([4]);

      await expect(
        service.request(
          {
            ...requestInput(parcel, []),
            lines: [
              {
                fulfillmentItemLotId: lineAt(other, 0).sourceId,
                qty: 1,
              },
            ],
          },
          sellerContext('returns.create'),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.INVALID_SOURCE' });
      await expect(
        service.request(
          {
            ...requestInput(parcel, []),
            lines: [{ fulfillmentItemLotId: randomUUID(), qty: 1 }],
          },
          sellerContext('returns.create'),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.INVALID_SOURCE' });
      await expect(
        requestReturn(parcel, [{ index: 0, qty: 5 }]),
      ).rejects.toMatchObject({
        code: 'INVENTORY.RETURN_QUANTITY_EXCEEDED',
      });
      await expect(
        requestReturn(parcel, [{ index: 0, qty: 0 }]),
      ).rejects.toMatchObject({
        code: 'INVENTORY.RETURN_QUANTITY_EXCEEDED',
      });
      expect(
        await owner.returnOrder.count({
          where: {
            fulfillmentOrderId: {
              in: [parcel.fulfillmentOrderId, other.fulfillmentOrderId],
            },
          },
        }),
      ).toBe(0);
    });

    it('stores pickup provenance privately and exposes only the scoped eligible remainder', async () => {
      const parcel = await seedParcel([4]);
      const pickup = {
        name: 'Synthetic Pickup Person',
        phone: '0000000001',
        address: 'Synthetic pickup address',
        provinceCode: '01',
        wardCode: '00001',
      };
      const requested = await requestReturn(parcel, [{ index: 0, qty: 3 }], {
        pickup,
      });

      const header = await owner.returnOrder.findUniqueOrThrow({
        where: { id: requested.id },
      });
      expect(header.pickupAddress).toEqual(pickup);
      expect(
        await owner.returnLine.findFirstOrThrow({
          where: { returnOrderId: requested.id },
        }),
      ).toMatchObject({
        fulfillmentItemLotId: lineAt(parcel, 0).sourceId,
        requestedQty: 3,
      });

      const eligible = await service.eligible(opsContext('returns.create'));
      expect(
        eligible.items.find((item) => item.id === lineAt(parcel, 0).sourceId),
      ).toMatchObject({
        fulfillmentOrderId: parcel.fulfillmentOrderId,
        orderCode: expect.any(String),
        parcelSequenceNo: expect.any(Number),
        deliveredAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
        productName: expect.any(String),
        lotCode: lineAt(parcel, 0).lotCode,
        remainingQty: 1,
      });

      const payload = JSON.stringify(
        await service.list(managerContext('returns.read')),
      );
      expect(payload).not.toContain(pickup.address);
      expect(payload).not.toContain(pickup.phone);
      expect(payload).not.toContain('pickupAddress');

      const foreign = await foreignSellerContext('returns.create');
      await expect(
        service.request(requestInput(parcel, [{ index: 0, qty: 1 }]), foreign),
      ).rejects.toMatchObject({ code: 'INVENTORY.NOT_FOUND' });
      const foreignEligible = await service.eligible(foreign);
      expect(foreignEligible.items).toHaveLength(0);
    });

    it('returns the original recipient as pickup default only for a scoped parcel inside the window', async () => {
      const parcel = await seedParcel([4]);

      const pickup = await service.pickupDefault(
        sellerContext('returns.create'),
        parcel.fulfillmentOrderId,
      );

      expect(pickup).toEqual({
        name: 'Synthetic Person',
        phone: '0000000123',
        address: 'Synthetic private address',
        provinceCode: '01',
        wardCode: '00001',
      });
      await expect(
        service.pickupDefault(
          await foreignSellerContext('returns.create'),
          parcel.fulfillmentOrderId,
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.NOT_FOUND' });
      await expect(
        service.pickupDefault(
          sellerContext('returns.read'),
          parcel.fulfillmentOrderId,
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.FORBIDDEN' });

      const stale = await seedParcel([4]);
      await owner.shipment.update({
        where: { id: stale.shipmentId },
        data: { deliveredAt: new Date(Date.now() - 8 * 86400000) },
      });
      await expect(
        service.pickupDefault(
          sellerContext('returns.create'),
          stale.fulfillmentOrderId,
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.RETURN_WINDOW_CLOSED' });
    });

    it('records only the reverse booking intent, rejects stale versions and foreign scope', async () => {
      const parcel = await seedParcel([4]);
      const requested = await requestReturn(parcel, [{ index: 0, qty: 2 }]);
      const parcelParcel = {
        weightG: 500,
        lengthCm: 10,
        widthCm: 10,
        heightCm: 10,
      };

      await expect(
        service.authorize(
          requested.id,
          {
            operationId: randomUUID(),
            expectedVersion: 2,
            parcel: parcelParcel,
          },
          opsContext('returns.update'),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.STALE_VERSION' });

      const command = {
        operationId: randomUUID(),
        expectedVersion: 1,
        parcel: parcelParcel,
      };
      const authorized = await service.authorize(
        requested.id,
        command,
        opsContext('returns.update'),
      );
      expect(authorized).toMatchObject({ version: 2, status: 'AUTHORIZED' });
      expect(
        await service.authorize(
          requested.id,
          command,
          opsContext('returns.update'),
        ),
      ).toEqual(authorized);

      const header = await owner.returnOrder.findUniqueOrThrow({
        where: { id: requested.id },
      });
      expect(header).toMatchObject({
        status: 'AUTHORIZED',
        reverseParcel: parcelParcel,
        authorizedByPlatformUserId: opsId,
      });
      const intents = await owner.outboxEvent.findMany({
        where: { aggregateId: requested.id, type: 'return.reverse_requested' },
      });
      expect(intents).toHaveLength(1);
      expect(intents[0]?.payload).toEqual({
        version: 1,
        returnOrderId: requested.id,
      });
      expect(
        await owner.shipment.count({
          where: { returnOrderId: requested.id },
        }),
      ).toBe(0);

      await expect(
        service.authorize(
          requested.id,
          { ...command, operationId: randomUUID() },
          staffContext('returns.update'),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.FORBIDDEN' });

      const otherWarehouse = await createWarehouse();
      await principals.assignWarehouse(staffId, otherWarehouse);
      await expect(
        service.arrive(
          requested.id,
          {
            operationId: randomUUID(),
            expectedVersion: 2,
            parcelScan: requested.id,
          },
          platformAs(staffId, 'return_receipt.update', otherWarehouse),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.NOT_FOUND' });
      const unassigned = await createWarehouse();
      await expect(
        service.arrive(
          requested.id,
          {
            operationId: randomUUID(),
            expectedVersion: 2,
            parcelScan: requested.id,
          },
          platformAs(staffId, 'return_receipt.update', unassigned),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.FORBIDDEN' });
      expect(
        (
          await owner.returnOrder.findUniqueOrThrow({
            where: { id: requested.id },
          })
        ).status,
      ).toBe('AUTHORIZED');
    });

    it('starts the QC deadline at physical arrival and rejects a wrong parcel scan', async () => {
      const parcel = await seedParcel([4]);
      const requested = await requestReturn(parcel, [{ index: 0, qty: 2 }]);
      await authorizeReturn(requested.id);

      await expect(
        service.arrive(
          requested.id,
          {
            operationId: randomUUID(),
            expectedVersion: 2,
            parcelScan: 'SYNTHETIC-WRONG',
          },
          staffContext('return_receipt.update'),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.SCAN_MISMATCH' });

      const arrivalCommand = {
        operationId: randomUUID(),
        expectedVersion: 2,
        parcelScan: requested.id,
      };
      const arrived = await service.arrive(
        requested.id,
        arrivalCommand,
        staffContext('return_receipt.update'),
      );
      expect(arrived).toMatchObject({ version: 3, status: 'ARRIVED' });
      const header = await owner.returnOrder.findUniqueOrThrow({
        where: { id: requested.id },
      });
      expect(header.arrivedAt).not.toBeNull();
      expect(
        (header.inspectionDueAt?.getTime() ?? 0) -
          (header.arrivedAt?.getTime() ?? 0),
      ).toBe(48 * 3600000);
      expect(
        await service.arrive(
          requested.id,
          arrivalCommand,
          staffContext('return_receipt.update'),
        ),
      ).toEqual(arrived);
      await expect(
        service.arrive(
          requested.id,
          {
            operationId: randomUUID(),
            expectedVersion: 2,
            parcelScan: requested.id,
          },
          staffContext('return_receipt.update'),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.STALE_VERSION' });
      expect(await currentVersion(requested.id)).toBe(3);
    });

    it.each(['ACCEPTED', 'DAMAGED', 'UNKNOWN'] as const)(
      'records an inspection classified %s only after verified private evidence',
      async (classification) => {
        const parcel = await seedParcel([4]);
        const requested = await requestReturn(parcel, [{ index: 0, qty: 2 }]);
        await authorizeReturn(requested.id);
        await arriveReturn(requested.id);
        const line = await returnLineFor(
          requested.id,
          lineAt(parcel, 0).sourceId,
        );
        const command = {
          operationId: randomUUID(),
          expectedVersion: 3,
          lineId: line.id,
          receivedQty: 2,
          classification,
          evidence: inspectionEvidence,
        };

        await expect(
          service.inspect(
            requested.id,
            command,
            staffContext('return_qc.update'),
          ),
        ).rejects.toThrow('No verified upload');

        const upload = await uploadEvidence(requested.id, line.id);
        expect(upload).toMatchObject({
          method: 'PUT',
          uploadUrl: 'https://private.example.test/upload',
          expiresInSeconds: 60,
        });
        const inspected = await service.inspect(
          requested.id,
          { ...command, operationId: randomUUID() },
          staffContext('return_qc.update'),
        );
        expect(inspected).toMatchObject({
          version: 4,
          status: 'REVIEW_PENDING',
        });
        const stored = await owner.returnLine.findUniqueOrThrow({
          where: { id: line.id },
        });
        expect(stored).toMatchObject({
          classification,
          requestedQty: 2,
          receivedQty: 2,
        });
        expect(stored.evidenceKey).toBe(
          `inventory-workflows/${warehouseId}/${line.id}/${staffId}/${'a'.repeat(64)}.png`,
        );
        expect(stored.evidenceMetadata).toMatchObject(inspectionEvidence);
      },
    );

    it('serves private inspection evidence only inside the live warehouse scope', async () => {
      const parcel = await seedParcel([4]);
      const requested = await requestReturn(parcel, [{ index: 0, qty: 2 }]);
      await authorizeReturn(requested.id);
      await arriveReturn(requested.id);
      const line = await returnLineFor(
        requested.id,
        lineAt(parcel, 0).sourceId,
      );

      await expect(
        service.download(requested.id, line.id, managerContext('returns.read')),
      ).rejects.toMatchObject({ code: 'INVENTORY.NOT_FOUND' });
      await uploadEvidence(requested.id, line.id);
      await inspectLine(requested.id, line.id, 'ACCEPTED');

      const download = await service.download(
        requested.id,
        line.id,
        managerContext('returns.read'),
      );
      expect(download).toEqual({
        downloadUrl: 'https://private.example.test/download',
        expiresInSeconds: 60,
      });
      expect(storage.downloads.at(-1)).toBe(
        `inventory-workflows/${warehouseId}/${line.id}/${staffId}/${'a'.repeat(64)}.png`,
      );

      const otherWarehouse = await createWarehouse();
      await principals.assignWarehouse(managerId, otherWarehouse);
      await expect(
        service.download(
          requested.id,
          line.id,
          platformAs(managerId, 'returns.read', otherWarehouse),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.NOT_FOUND' });
      const unassigned = await createWarehouse();
      await expect(
        service.download(
          requested.id,
          line.id,
          platformAs(managerId, 'returns.read', unassigned),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.FORBIDDEN' });
      await expect(
        service.download(
          requested.id,
          line.id,
          await foreignSellerContext('returns.read'),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.NOT_FOUND' });
      await expect(
        service.download(requested.id, line.id, staffContext('returns.read')),
      ).resolves.toMatchObject({
        downloadUrl: 'https://private.example.test/download',
      });
    });

    it('requires an independent Manager review instead of Staff or self-approval', async () => {
      const parcel = await seedParcel([4]);
      const requested = await requestReturn(parcel, [{ index: 0, qty: 2 }]);
      await authorizeReturn(requested.id);
      await arriveReturn(requested.id);
      const line = await returnLineFor(
        requested.id,
        lineAt(parcel, 0).sourceId,
      );
      await uploadEvidence(requested.id, line.id);
      await inspectLine(requested.id, line.id, 'ACCEPTED');

      await expect(
        service.review(
          requested.id,
          {
            operationId: randomUUID(),
            expectedVersion: await currentVersion(requested.id),
            lineId: line.id,
            decision: 'APPROVE',
            reason: 'Staff cannot approve',
          },
          staffContext('return_review.update'),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.FORBIDDEN' });

      const dualRoleId = await principals.platformUser('WAREHOUSE_MANAGER');
      const staffRole = await owner.role.findUniqueOrThrow({
        where: { code: 'WAREHOUSE_STAFF' },
      });
      await owner.platformUserRole.create({
        data: { platformUserId: dualRoleId, roleId: staffRole.id },
      });
      await principals.assignWarehouse(dualRoleId, warehouseId);

      const selfParcel = await seedParcel([4]);
      const selfRequested = await requestReturn(selfParcel, [
        { index: 0, qty: 2 },
      ]);
      await authorizeReturn(selfRequested.id);
      await arriveReturn(selfRequested.id);
      const selfLine = await returnLineFor(
        selfRequested.id,
        lineAt(selfParcel, 0).sourceId,
      );
      await uploadEvidence(
        selfRequested.id,
        selfLine.id,
        platformAs(dualRoleId, 'return_qc.update'),
      );
      await inspectLine(selfRequested.id, selfLine.id, 'ACCEPTED', {
        context: platformAs(dualRoleId, 'return_qc.update'),
      });
      await expect(
        service.review(
          selfRequested.id,
          {
            operationId: randomUUID(),
            expectedVersion: await currentVersion(selfRequested.id),
            lineId: selfLine.id,
            decision: 'APPROVE',
            reason: 'Self approval is forbidden',
          },
          platformAs(dualRoleId, 'return_review.update'),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.APPROVAL_REQUIRED' });
    });

    it('lets an independent Manager approve or send the inspection back for correction before any stock effect', async () => {
      const approvedParcel = await seedParcel([4]);
      const approvedRequest = await requestReturn(approvedParcel, [
        { index: 0, qty: 2 },
      ]);
      await authorizeReturn(approvedRequest.id);
      await arriveReturn(approvedRequest.id);
      const approvedLine = await returnLineFor(
        approvedRequest.id,
        lineAt(approvedParcel, 0).sourceId,
      );
      await uploadEvidence(approvedRequest.id, approvedLine.id);
      await inspectLine(approvedRequest.id, approvedLine.id, 'ACCEPTED');

      const approved = await reviewLine(
        approvedRequest.id,
        approvedLine.id,
        'APPROVE',
        { reason: 'Independent Manager approval' },
      );
      expect(approved.status).toBe('REVIEW_PENDING');
      const stored = await owner.returnLine.findUniqueOrThrow({
        where: { id: approvedLine.id },
      });
      expect(stored.reviewedAt).not.toBeNull();
      expect(stored.reviewedByPlatformUserId).toBe(managerId);
      expect(stored.reviewReason).toBe('Independent Manager approval');
      expect(
        await owner.inventoryTransaction.count({
          where: { type: 'RETURN', refId: approvedLine.id },
        }),
      ).toBe(0);

      const correctedParcel = await seedParcel([4]);
      const correctedRequest = await requestReturn(correctedParcel, [
        { index: 0, qty: 2 },
      ]);
      await authorizeReturn(correctedRequest.id);
      await arriveReturn(correctedRequest.id);
      const correctedLine = await returnLineFor(
        correctedRequest.id,
        lineAt(correctedParcel, 0).sourceId,
      );
      await uploadEvidence(correctedRequest.id, correctedLine.id);
      await inspectLine(correctedRequest.id, correctedLine.id, 'DAMAGED');
      const corrected = await reviewLine(
        correctedRequest.id,
        correctedLine.id,
        'CORRECT',
        { reason: 'Re-inspect the actual condition' },
      );
      expect(corrected.status).toBe('REVIEW_PENDING');
      expect(
        await owner.returnLine.findUniqueOrThrow({
          where: { id: correctedLine.id },
        }),
      ).toMatchObject({
        classification: 'PENDING',
        inspectedAt: null,
        reviewReason: 'Re-inspect the actual condition',
      });
      await expect(
        physical.confirm(
          correctedRequest.id,
          stockInput(
            correctedParcel,
            0,
            correctedLine.id,
            await currentVersion(correctedRequest.id),
            'SELLABLE',
          ),
          staffContext('inventory.update'),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.APPROVAL_REQUIRED' });

      await uploadEvidence(correctedRequest.id, correctedLine.id);
      await inspectLine(correctedRequest.id, correctedLine.id, 'ACCEPTED');
      await reviewLine(correctedRequest.id, correctedLine.id, 'APPROVE');
      expect(
        (
          await owner.returnLine.findUniqueOrThrow({
            where: { id: correctedLine.id },
          })
        ).reviewedAt,
      ).not.toBeNull();
    });

    it('posts ACCEPTED goods to the original lot position only with matching scans, once', async () => {
      const { parcel, returnId, lineId } = await preparedReturn('ACCEPTED', 2);
      const line = lineAt(parcel, 0);
      expect(
        (
          await owner.inventoryStock.findUniqueOrThrow({
            where: { id: line.stockId },
          })
        ).onHandQty,
      ).toBe(6);
      expect(
        await owner.inventoryTransaction.count({
          where: { type: 'RETURN', refId: lineId },
        }),
      ).toBe(0);
      expect(
        await owner.outboxEvent.count({
          where: { aggregateId: returnId, type: 'billing.service_requested' },
        }),
      ).toBe(0);
      expect(
        (
          await owner.returnOrder.findUniqueOrThrow({
            where: { id: returnId },
          })
        ).status,
      ).toBe('REVIEW_PENDING');

      const version = await currentVersion(returnId);
      const command = stockInput(parcel, 0, lineId, version, 'SELLABLE');
      await expect(
        physical.confirm(
          returnId,
          { ...command, binScan: 'SYNTHETIC-WRONG' },
          staffContext('inventory.update'),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.SCAN_MISMATCH' });
      await expect(
        physical.confirm(
          returnId,
          { ...command, lotScan: 'SYNTHETIC-WRONG' },
          staffContext('inventory.update'),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.SCAN_MISMATCH' });
      await expect(
        physical.confirm(
          returnId,
          { ...command, skuScan: 'SYNTHETIC-WRONG' },
          staffContext('inventory.update'),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.SCAN_MISMATCH' });
      const quarantine = await createBin('QUARANTINE');
      await expect(
        physical.confirm(
          returnId,
          stockInput(parcel, 0, lineId, version, 'SELLABLE', quarantine),
          staffContext('inventory.update'),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.INVALID_DESTINATION' });
      expect(
        (
          await owner.inventoryStock.findUniqueOrThrow({
            where: { id: line.stockId },
          })
        ).onHandQty,
      ).toBe(6);

      const [first, second] = await Promise.all([
        physical.confirm(returnId, command, staffContext('inventory.update')),
        physical.confirm(returnId, command, staffContext('inventory.update')),
      ]);
      expect(first).toEqual(second);
      expect(first).toMatchObject({ status: 'COMPLETED' });
      expect(
        (
          await owner.inventoryStock.findUniqueOrThrow({
            where: { id: line.stockId },
          })
        ).onHandQty,
      ).toBe(8);
      expect(
        await owner.inventoryStock.findFirstOrThrow({
          where: { tenantId, lotId: line.lotId, binId: line.binId },
        }),
      ).toMatchObject({
        stockState: 'SELLABLE',
        onHandQty: 8,
        availableQty: 8,
      });
      const returns = await owner.inventoryTransaction.findMany({
        where: { type: 'RETURN', refId: lineId },
      });
      expect(returns).toHaveLength(1);
      expect(returns[0]).toMatchObject({
        lotId: line.lotId,
        binId: line.binId,
        onHandDelta: 2,
        reservedDelta: 0,
        refType: 'return_line',
        actorPlatformUserId: staffId,
      });
      expect(
        (
          await owner.fulfillmentItemLot.findUniqueOrThrow({
            where: { id: line.sourceId },
          })
        ).returnedQty,
      ).toBe(2);
      expect(
        await owner.outboxEvent.count({
          where: { aggregateId: returnId, type: 'billing.service_requested' },
        }),
      ).toBe(1);
      expect(
        await physical.confirm(
          returnId,
          command,
          staffContext('inventory.update'),
        ),
      ).toEqual(first);
      expect(
        await owner.inventoryTransaction.count({
          where: { type: 'RETURN', refId: lineId },
        }),
      ).toBe(1);
      await expect(
        physical.confirm(
          returnId,
          {
            ...command,
            operationId: randomUUID(),
            expectedVersion: await currentVersion(returnId),
          },
          staffContext('inventory.update'),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.APPROVAL_REQUIRED' });
    });

    it.each(['DAMAGED', 'UNKNOWN'] as const)(
      'quarantines %s goods to the original lot without auto-disposal',
      async (classification) => {
        const { parcel, returnId, lineId } = await preparedReturn(
          classification,
          2,
        );
        const line = lineAt(parcel, 0);
        const quarantine = await createBin('QUARANTINE');
        const version = await currentVersion(returnId);

        await expect(
          physical.confirm(
            returnId,
            stockInput(parcel, 0, lineId, version, 'SELLABLE'),
            staffContext('inventory.update'),
          ),
        ).rejects.toMatchObject({ code: 'INVENTORY.LOT_NOT_ELIGIBLE' });

        const posted = await physical.confirm(
          returnId,
          stockInput(parcel, 0, lineId, version, 'QUARANTINE', quarantine),
          staffContext('inventory.update'),
        );
        expect(posted.status).toBe('COMPLETED');
        const position = await owner.inventoryStock.findFirstOrThrow({
          where: { tenantId, lotId: line.lotId, binId: quarantine.id },
        });
        expect(position).toMatchObject({
          stockState: 'QUARANTINE',
          onHandQty: 2,
        });
        expect(position.lotId).toBe(line.lotId);
        expect(
          await owner.returnLine.findUniqueOrThrow({ where: { id: lineId } }),
        ).toMatchObject({
          classification,
          quarantinedQty: 2,
          restockedQty: 0,
          disposedQty: 0,
        });
        expect(
          await owner.stockDispositionRequest.count({ where: { tenantId } }),
        ).toBe(0);
        expect(
          await owner.inventoryTransaction.count({
            where: { type: 'DISPOSE' },
          }),
        ).toBe(0);
        expect(
          await owner.outboxEvent.count({
            where: {
              aggregateId: returnId,
              type: 'billing.service_requested',
            },
          }),
        ).toBe(1);
      },
    );

    it('records a partial received quantity within the requested cap and rejects a greater one', async () => {
      const parcel = await seedParcel([4]);
      const requested = await requestReturn(parcel, [{ index: 0, qty: 3 }]);
      await authorizeReturn(requested.id);
      await arriveReturn(requested.id);
      const line = await returnLineFor(
        requested.id,
        lineAt(parcel, 0).sourceId,
      );
      await uploadEvidence(requested.id, line.id);

      const over = {
        operationId: randomUUID(),
        expectedVersion: await currentVersion(requested.id),
        lineId: line.id,
        receivedQty: 4,
        classification: 'ACCEPTED' as const,
        evidence: inspectionEvidence,
      };
      await expect(
        service.inspect(requested.id, over, staffContext('return_qc.update')),
      ).rejects.toMatchObject({
        code: 'INVENTORY.RETURN_QUANTITY_EXCEEDED',
      });
      expect(
        await owner.returnLine.findUniqueOrThrow({ where: { id: line.id } }),
      ).toMatchObject({ requestedQty: 3, receivedQty: 0 });

      await expect(
        service.inspect(
          requested.id,
          { ...over, operationId: randomUUID(), receivedQty: 1 },
          staffContext('return_qc.update'),
        ),
      ).resolves.toMatchObject({ version: 4, status: 'REVIEW_PENDING' });
      expect(
        await owner.returnLine.findUniqueOrThrow({ where: { id: line.id } }),
      ).toMatchObject({ requestedQty: 3, receivedQty: 1, restockedQty: 0 });

      await reviewLine(requested.id, line.id, 'APPROVE');
      const posted = await physical.confirm(
        requested.id,
        stockInput(
          parcel,
          0,
          line.id,
          await currentVersion(requested.id),
          'SELLABLE',
        ),
        staffContext('inventory.update'),
      );
      expect(posted.status).toBe('COMPLETED');
      expect(
        (
          await owner.inventoryStock.findUniqueOrThrow({
            where: { id: lineAt(parcel, 0).stockId },
          })
        ).onHandQty,
      ).toBe(7);
      expect(
        await owner.inventoryTransaction.count({
          where: { type: 'RETURN', refId: line.id },
        }),
      ).toBe(1);
    });

    it('posts each received line exactly once and emits one handling intent after the last line', async () => {
      const parcel = await seedParcel([3, 2]);
      const requested = await requestReturn(parcel, [
        { index: 0, qty: 2 },
        { index: 1, qty: 1 },
      ]);
      await authorizeReturn(requested.id);
      await arriveReturn(requested.id);
      const firstLine = await returnLineFor(
        requested.id,
        lineAt(parcel, 0).sourceId,
      );
      const secondLine = await returnLineFor(
        requested.id,
        lineAt(parcel, 1).sourceId,
      );
      await uploadEvidence(requested.id, firstLine.id);
      await inspectLine(requested.id, firstLine.id, 'ACCEPTED');
      await uploadEvidence(requested.id, secondLine.id);
      await inspectLine(requested.id, secondLine.id, 'ACCEPTED', {
        receivedQty: 1,
      });
      await reviewLine(requested.id, firstLine.id, 'APPROVE');
      await reviewLine(requested.id, secondLine.id, 'APPROVE');
      expect(
        await owner.outboxEvent.count({
          where: {
            aggregateId: requested.id,
            type: 'billing.service_requested',
          },
        }),
      ).toBe(0);

      const firstPost = await physical.confirm(
        requested.id,
        stockInput(
          parcel,
          0,
          firstLine.id,
          await currentVersion(requested.id),
          'SELLABLE',
        ),
        staffContext('inventory.update'),
      );
      expect(firstPost.status).toBe('REVIEW_PENDING');
      expect(
        await owner.outboxEvent.count({
          where: {
            aggregateId: requested.id,
            type: 'billing.service_requested',
          },
        }),
      ).toBe(0);

      const secondCommand = stockInput(
        parcel,
        1,
        secondLine.id,
        await currentVersion(requested.id),
        'SELLABLE',
      );
      const secondPost = await physical.confirm(
        requested.id,
        secondCommand,
        staffContext('inventory.update'),
      );
      expect(secondPost.status).toBe('COMPLETED');
      expect(
        await owner.inventoryTransaction.count({
          where: {
            type: 'RETURN',
            refId: { in: [firstLine.id, secondLine.id] },
          },
        }),
      ).toBe(2);
      expect(
        await owner.outboxEvent.count({
          where: {
            aggregateId: requested.id,
            type: 'billing.service_requested',
          },
        }),
      ).toBe(1);
      expect(
        (
          await owner.returnLine.findMany({
            where: { returnOrderId: requested.id },
          })
        )
          .map((returned) => returned.restockedQty)
          .sort(),
      ).toEqual([1, 2]);
      expect(
        await physical.confirm(
          requested.id,
          secondCommand,
          staffContext('inventory.update'),
        ),
      ).toEqual(secondPost);
    });
  },
);
