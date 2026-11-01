import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { PrismaService, type OrcaRlsContext } from '@orca/db';
import { EvidenceStorage, type EvidenceObject } from '@orca/shared';
import { IntegrationPrincipals } from '../repositories/integration-principals.fixture';
import { InventoryClock } from '../adapters/inventory-clock';
import { PrismaInventoryFacade } from './prisma-inventory-facade';
import { InventoryRestorationService } from './inventory-restoration.service';
import { InventoryWorkflowService } from './inventory-workflow.service';
const enabled =
  process.env['ORCA_DISPOSABLE_DB'] === '1' &&
  !!process.env['BILLING_TEST_APP_URL'];
class PrivateEvidence extends EvidenceStorage {
  readonly verified = new Set<string>();
  async signUpload(input: EvidenceObject) {
    this.verified.add(input.objectKey);
    return {
      method: 'PUT' as const,
      uploadUrl: 'https://private.example.test/upload',
      expiresInSeconds: 60,
      headers: {},
    };
  }
  async verify(input: EvidenceObject) {
    if (!this.verified.has(input.objectKey))
      throw new Error('Missing uploaded bytes');
  }
  async signDownload() {
    return {
      downloadUrl: 'https://private.example.test/download',
      expiresInSeconds: 60,
    };
  }
}
(enabled ? describe : describe.skip)(
  'Sprint5 inventory workflows with actual restricted PostgreSQL',
  () => {
    let owner: PrismaClient,
      app: PrismaService,
      service: InventoryWorkflowService,
      principals: IntegrationPrincipals,
      storage: PrivateEvidence;
    let tenantId: string,
      warehouseId: string,
      staffId: string,
      managerId: string,
      sellerId: string;
    const evidence = {
      contentType: 'image/png' as const,
      fileSizeBytes: 32,
      sha256: 'a'.repeat(64),
    };
    function platform(
      action: OrcaRlsContext['action'],
      manager = false,
    ): Extract<OrcaRlsContext, { actorScope: 'PLATFORM' }> {
      return {
        actorScope: 'PLATFORM',
        platformUserId: manager ? managerId : staffId,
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
      for (const key of ['BILLING_TEST_APP_URL', 'BILLING_TEST_OWNER_URL']) {
        const u = new URL(process.env[key] ?? '');
        if (u.hostname !== '127.0.0.1' || !u.pathname.endsWith('_test'))
          throw new Error('Disposable database required.');
      }
      owner = new PrismaClient({
        datasources: { db: { url: process.env['BILLING_TEST_OWNER_URL'] } },
      });
      app = new PrismaService({
        datasources: { db: { url: process.env['BILLING_TEST_APP_URL'] } },
      });
      principals = new IntegrationPrincipals(owner);
      const tenant = await owner.tenant.create({
        data: {
          id: randomUUID(),
          name: 'Synthetic Sprint5',
          slug: randomUUID(),
        },
      });
      tenantId = tenant.id;
      const wh = await owner.warehouse.create({
        data: {
          id: randomUUID(),
          code: randomUUID(),
          name: 'Synthetic restoration',
          address: 'Synthetic address',
          provinceCode: '01',
          wardCode: '00001',
          latitude: 21,
          longitude: 105,
          dailyCapacity: 1000,
          operatingStartMinute: 0,
          operatingEndMinute: 1440,
        },
      });
      warehouseId = wh.id;
      staffId = await principals.platformUser('WAREHOUSE_STAFF');
      managerId = await principals.platformUser('WAREHOUSE_MANAGER');
      sellerId = await principals.sellerUser(tenantId, 'SELLER_OWNER');
      await principals.assignWarehouse(staffId, warehouseId);
      await principals.assignWarehouse(managerId, warehouseId);
      storage = new PrivateEvidence();
      const clock = new InventoryClock();
      service = new InventoryWorkflowService(
        app,
        new PrismaInventoryFacade(app, clock),
        new InventoryRestorationService(app, clock),
        storage,
      );
    });
    afterAll(async () => {
      await app?.$disconnect();
      await owner?.$disconnect();
    });
    async function fixture() {
      const product = await owner.product.create({
        data: {
          id: randomUUID(),
          tenantId,
          sku: randomUUID(),
          name: 'Synthetic product',
          weightG: 100,
          lengthCm: 10,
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
    async function count() {
      const f = await fixture();
      const c = await owner.cycleCount.create({
        data: {
          id: randomUUID(),
          warehouseId,
          status: 'PLANNED',
          snapshotAt: new Date(),
          movementCutoffRef: `pick-short:${randomUUID()}`,
          assignedToPlatformUserId: staffId,
        },
      });
      const l = await owner.cycleCountLine.create({
        data: {
          id: randomUUID(),
          cycleCountId: c.id,
          warehouseId,
          tenantId,
          stockId: f.stock.id,
          expectedQty: 10,
          reviewStatus: 'PENDING',
        },
      });
      return { ...f, c, l };
    }
    it('projects blind Staff counts while Manager receives the snapshot; rejects foreign warehouse and Owner', async () => {
      const f = await count();
      const staff = await service.counts(platform('count_internal.read'));
      const manager = await service.counts(
        platform('count_internal.read', true),
      );
      expect(
        staff.items.find((r) => r.id === f.c.id)?.lines[0],
      ).not.toHaveProperty('expectedQty');
      expect(
        manager.items.find((r) => r.id === f.c.id)?.lines[0],
      ).toHaveProperty('expectedQty', 10);
      await expect(
        service.counts({
          ...platform('count_internal.read'),
          warehouseId: randomUUID(),
        }),
      ).rejects.toMatchObject({ code: 'INVENTORY.FORBIDDEN' });
      await expect(
        service.counts(seller('count_internal.read')),
      ).rejects.toMatchObject({ code: 'INVENTORY.FORBIDDEN' });
    });
    it('requires uploaded evidence, Manager review, stable retries and posts one count adjustment', async () => {
      const f = await count();
      const input = {
        operationId: randomUUID(),
        expectedVersion: 1,
        lineId: f.l.id,
        observedQty: 8,
        evidence,
      };
      await expect(
        service.observe(f.c.id, input, platform('count_internal.update')),
      ).rejects.toThrow('Missing uploaded bytes');
      await service.countEvidence(
        f.c.id,
        f.l.id,
        evidence,
        platform('count_internal.update'),
      );
      const observed = await service.observe(
        f.c.id,
        input,
        platform('count_internal.update'),
      );
      expect(observed.status).toBe('REVIEW');
      expect(
        await service.observe(f.c.id, input, platform('count_internal.update')),
      ).toEqual(observed);
      await expect(
        service.postCount(
          f.c.id,
          { operationId: randomUUID(), expectedVersion: 2 },
          platform('inventory.update'),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.APPROVAL_REQUIRED' });
      await service.reviewCount(
        f.c.id,
        {
          operationId: randomUUID(),
          expectedVersion: 2,
          decision: 'APPROVE',
          reason: 'Verified physical count',
        },
        platform('count_internal.update', true),
      );
      const post = { operationId: randomUUID(), expectedVersion: 3 };
      expect(
        (await service.postCount(f.c.id, post, platform('inventory.update')))
          .status,
      ).toBe('POSTED');
      await service.postCount(f.c.id, post, platform('inventory.update'));
      expect(
        (
          await owner.inventoryStock.findUniqueOrThrow({
            where: { id: f.stock.id },
          })
        ).onHandQty,
      ).toBe(8);
      expect(
        await owner.inventoryTransaction.count({
          where: { refId: f.l.id, type: 'COUNT_ADJUST' },
        }),
      ).toBe(1);
    });
    it('rejects Staff signing its own approval at the database boundary', async () => {
      const f = await count();
      await expect(
        app.withOrcaContext(platform('count_internal.update'), (tx) =>
          tx.cycleCount.update({
            where: { id: f.c.id },
            data: {
              status: 'APPROVED',
              approvedByPlatformUserId: staffId,
              version: { increment: 1 },
            },
          }),
        ),
      ).rejects.toThrow();
    });
    it('archives rejected observations and takes a new blind snapshot', async () => {
      const f = await count();
      await service.countEvidence(
        f.c.id,
        f.l.id,
        evidence,
        platform('count_internal.update'),
      );
      await service.observe(
        f.c.id,
        {
          operationId: randomUUID(),
          expectedVersion: 1,
          lineId: f.l.id,
          observedQty: 7,
          evidence,
        },
        platform('count_internal.update'),
      );
      await service.reviewCount(
        f.c.id,
        {
          operationId: randomUUID(),
          expectedVersion: 2,
          decision: 'REJECT',
          reason: 'Recount required',
        },
        platform('count_internal.update', true),
      );
      const reset = await service.resnapshot(
        f.c.id,
        {
          operationId: randomUUID(),
          expectedVersion: 3,
          decision: 'REJECT',
          reason: 'Verified new snapshot',
        },
        platform('count_internal.update', true),
      );
      expect(reset.previous[0]?.observedQty).toBe(7);
      expect(
        (
          await owner.cycleCountLine.findUniqueOrThrow({
            where: { id: f.l.id },
          })
        ).observedQty,
      ).toBeNull();
    });
    it('Owner request does not change stock and revoke blocks Manager approval', async () => {
      const f = await fixture();
      const input = {
        operationId: randomUUID(),
        stockId: f.stock.id,
        qty: 3,
        reason: 'Near expiry disposal',
        authorizationMode: 'CONSENT' as const,
      };
      const d = await service.requestDisposal(
        input,
        seller('disposition.create'),
      );
      expect(
        await service.requestDisposal(input, seller('disposition.create')),
      ).toEqual(d);
      expect(
        (
          await owner.inventoryStock.findUniqueOrThrow({
            where: { id: f.stock.id },
          })
        ).onHandQty,
      ).toBe(10);
      await service.revokeDisposal(
        d.id,
        { operationId: randomUUID(), expectedVersion: 1 },
        seller('disposition.update'),
      );
      await expect(
        service.reviewDisposal(
          d.id,
          {
            operationId: randomUUID(),
            expectedVersion: 2,
            decision: 'APPROVE',
            reason: 'Manager reviewed',
          },
          platform('disposition.update', true),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.INVALID_STATE' });
    });
    it('rejects expired policy and Staff-forged disposal approval', async () => {
      const f = await fixture();
      await expect(
        service.requestDisposal(
          {
            operationId: randomUUID(),
            stockId: f.stock.id,
            qty: 3,
            reason: 'Expired policy',
            authorizationMode: 'POLICY',
            policyExceptionCode: 'EXPIRED',
            policyExpiresAt: '2000-01-01T00:00:00Z',
          },
          seller('disposition.create'),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.POLICY_EXPIRED' });
      const d = await service.requestDisposal(
        {
          operationId: randomUUID(),
          stockId: f.stock.id,
          qty: 2,
          reason: 'Owner authorized',
          authorizationMode: 'CONSENT',
        },
        seller('disposition.create'),
      );
      await expect(
        app.withOrcaContext(platform('inventory.update'), (tx) =>
          tx.stockDispositionRequest.update({
            where: { id: d.id },
            data: {
              status: 'APPROVED',
              approvedByPlatformUserId: staffId,
              version: { increment: 1 },
            },
          }),
        ),
      ).rejects.toThrow();
    });
    it('rolls back physical disposal if its contracted tariff is missing', async () => {
      const f = await fixture();
      const d = await service.requestDisposal(
        {
          operationId: randomUUID(),
          stockId: f.stock.id,
          qty: 2,
          reason: 'Owner authorized',
          authorizationMode: 'CONSENT',
        },
        seller('disposition.create'),
      );
      await service.reviewDisposal(
        d.id,
        {
          operationId: randomUUID(),
          expectedVersion: 1,
          decision: 'APPROVE',
          reason: 'Manager verified',
        },
        platform('disposition.update', true),
      );
      await service.disposalEvidence(
        d.id,
        evidence,
        platform('inventory.update'),
      );
      await expect(
        service.executeDisposal(
          d.id,
          {
            operationId: randomUUID(),
            expectedVersion: 2,
            binScan: f.bin.code,
            skuScan: f.product.sku,
            lotScan: f.lot.lotCode,
            evidence,
          },
          platform('inventory.update'),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.DISPOSAL_TARIFF_REQUIRED' });
      expect(
        (
          await owner.inventoryStock.findUniqueOrThrow({
            where: { id: f.stock.id },
          })
        ).onHandQty,
      ).toBe(10);
      expect(
        await owner.inventoryTransaction.count({
          where: { refId: d.id, type: 'DISPOSE' },
        }),
      ).toBe(0);
      expect(
        (
          await owner.stockDispositionRequest.findUniqueOrThrow({
            where: { id: d.id },
          })
        ).status,
      ).toBe('APPROVED');
    });
    async function contract() {
      const adminId = await principals.platformUser('ORCA_ADMIN');
      const code = randomUUID();
      const plan = await owner.subscriptionPlan.create({
        data: {
          id: randomUUID(),
          code,
          name: 'Synthetic plan',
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
          publishedByPlatformUserId: adminId,
        },
      });
      const tariff = await owner.serviceTariffVersion.create({
        data: {
          id: randomUUID(),
          code,
          versionNo: 1,
          effectiveFrom: new Date('2026-01-01'),
          status: 'DRAFT',
          publishedByPlatformUserId: adminId,
        },
      });
      await owner.serviceTariffLine.create({
        data: {
          id: randomUUID(),
          tariffVersionId: tariff.id,
          feeType: 'DISPOSAL',
          unit: 'UNIT',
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
          agreementVersionRef: 'Synthetic Sprint5',
          planVersionId: version.id,
          serviceTariffVersionId: tariff.id,
          freightTariffVersionId: freight.id,
          status: 'CONFIRMED',
          confirmedByPlatformUserId: adminId,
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
      return c;
    }
    it('commits approved disposal and one durable fee intent on concurrent retry', async () => {
      await contract();
      const f = await fixture();
      const d = await service.requestDisposal(
        {
          operationId: randomUUID(),
          stockId: f.stock.id,
          qty: 2,
          reason: 'Owner explicit destruction consent',
          authorizationMode: 'CONSENT',
        },
        seller('disposition.create'),
      );
      await service.reviewDisposal(
        d.id,
        {
          operationId: randomUUID(),
          expectedVersion: 1,
          decision: 'APPROVE',
          reason: 'Manager inspected lot',
        },
        platform('disposition.update', true),
      );
      await service.disposalEvidence(
        d.id,
        evidence,
        platform('inventory.update'),
      );
      const input = {
        operationId: randomUUID(),
        expectedVersion: 2,
        binScan: f.bin.code,
        skuScan: f.product.sku,
        lotScan: f.lot.lotCode,
        evidence,
      };
      const results = await Promise.all([
        service.executeDisposal(d.id, input, platform('inventory.update')),
        service.executeDisposal(d.id, input, platform('inventory.update')),
      ]);
      expect(results[0]).toEqual(results[1]);
      expect(results[0]?.status).toBe('EXECUTED');
      expect(
        (
          await owner.inventoryStock.findUniqueOrThrow({
            where: { id: f.stock.id },
          })
        ).onHandQty,
      ).toBe(8);
      expect(
        await owner.inventoryTransaction.count({
          where: { refId: d.id, type: 'DISPOSE' },
        }),
      ).toBe(1);
      const intents = await owner.outboxEvent.findMany({
        where: { aggregateId: d.id, type: 'billing.service_requested' },
      });
      expect(intents).toHaveLength(1);
      expect(intents[0]?.payload).toMatchObject({
        type: 'DISPOSAL',
        qty: '2',
        refType: 'STOCK_DISPOSITION',
        refId: d.id,
        tenantId,
      });
    });
    async function pickedSource() {
      const f = await fixture();
      const parent = await owner.order.create({
        data: {
          id: randomUUID(),
          tenantId,
          externalOrderCode: randomUUID(),
          sourceChannel: 'SYNTHETIC',
          recipientName: 'Synthetic',
          recipientPhone: '0000000000',
          recipientAddress: 'Synthetic',
          toProvinceCode: '01',
          toWardCode: '00001',
          declaredValue: 0,
          codAmount: 0,
          totalAmount: 0,
          shippingFeePayer: 'SENDER',
          customerShippingFee: 0,
          status: 'CANCELLED',
        },
      });
      const original = await owner.orderItem.create({
        data: {
          id: randomUUID(),
          tenantId,
          orderId: parent.id,
          productId: f.product.id,
          qty: 2,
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
          chargeableWeightG: 100,
          status: 'CANCELLED',
        },
      });
      const item = await owner.fulfillmentOrderItem.create({
        data: {
          id: randomUUID(),
          tenantId,
          fulfillmentOrderId: parcel.id,
          productId: f.product.id,
          qty: 2,
          warehouseId,
          parentOrderItemId: original.id,
        },
      });
      const line = await owner.fulfillmentItemLot.create({
        data: {
          id: randomUUID(),
          tenantId,
          warehouseId,
          fulfillmentItemId: item.id,
          productId: f.product.id,
          lotId: f.lot.id,
          binId: f.bin.id,
          stockId: f.stock.id,
          allocatedQty: 2,
          pickedQty: 2,
          returnedQty: 0,
        },
      });
      const proof = await owner.pickConfirmation.create({
        data: {
          id: randomUUID(),
          tenantId,
          warehouseId,
          fulfillmentItemLotId: line.id,
          qty: 2,
          pickedByPlatformUserId: staffId,
          pickedAt: new Date(),
          operationKey: randomUUID(),
        },
      });
      await owner.inventoryStock.update({
        where: { id: f.stock.id },
        data: { onHandQty: 8 },
      });
      await owner.inventoryTransaction.create({
        data: {
          id: randomUUID(),
          tenantId,
          warehouseId,
          productId: f.product.id,
          stockId: f.stock.id,
          lotId: f.lot.id,
          binId: f.bin.id,
          type: 'PICK',
          onHandDelta: -2,
          reservedDelta: -2,
          onHandAfter: 8,
          reservedAfter: 0,
          refType: 'pick_confirmation',
          refId: proof.id,
          operationKey: randomUUID(),
          actorScope: 'PLATFORM',
          actorPlatformUserId: staffId,
        },
      });
      return { ...f, proof, line, parcel };
    }
    it('restores partial cancelled picks once, preserving picked quantity and bounded cumulative tasks', async () => {
      const f = await pickedSource();
      const request = {
        operationId: randomUUID(),
        pickConfirmationId: f.proof.id,
        toBinId: f.bin.id,
        assigneeId: staffId,
        qty: 1,
        reason: 'Cancelled picked parcel',
      };
      const t = await service.requestPutback(
        request,
        platform('execution.create', true),
      );
      const input = {
        operationId: randomUUID(),
        expectedVersion: 1,
        binScan: f.bin.code,
        skuScan: f.product.sku,
        lotScan: f.lot.lotCode,
      };
      await Promise.all([
        service.confirmPutback(t.id, input, platform('inventory.update')),
        service.confirmPutback(t.id, input, platform('inventory.update')),
      ]);
      expect(
        (
          await owner.inventoryStock.findUniqueOrThrow({
            where: { id: f.stock.id },
          })
        ).onHandQty,
      ).toBe(9);
      expect(
        await owner.fulfillmentItemLot.findUniqueOrThrow({
          where: { id: f.line.id },
        }),
      ).toMatchObject({ pickedQty: 2, returnedQty: 1 });
      expect(
        await owner.inventoryTransaction.count({
          where: { refId: t.id, type: 'PUTBACK' },
        }),
      ).toBe(1);
      await expect(
        service.requestPutback(
          { ...request, operationId: randomUUID(), qty: 2 },
          platform('execution.create', true),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.INVALID_QUANTITY' });
    });
    it('blocks active parcel restoration and requires quarantine when the lot is recalled after planning', async () => {
      const f = await pickedSource();
      await owner.fulfillmentOrder.update({
        where: { id: f.parcel.id },
        data: { status: 'PICKED' },
      });
      const request = {
        operationId: randomUUID(),
        pickConfirmationId: f.proof.id,
        toBinId: f.bin.id,
        assigneeId: staffId,
        qty: 2,
        reason: 'Cancelled picked parcel',
      };
      await expect(
        service.requestPutback(request, platform('execution.create', true)),
      ).rejects.toMatchObject({ code: 'INVENTORY.INVALID_SOURCE' });
      await owner.fulfillmentOrder.update({
        where: { id: f.parcel.id },
        data: { status: 'CANCELLED' },
      });
      const t = await service.requestPutback(
        request,
        platform('execution.create', true),
      );
      await owner.productLot.update({
        where: { id: f.lot.id },
        data: { status: 'RECALLED' },
      });
      const input = {
        operationId: randomUUID(),
        expectedVersion: 1,
        binScan: f.bin.code,
        skuScan: f.product.sku,
        lotScan: f.lot.lotCode,
      };
      await expect(
        service.confirmPutback(t.id, input, platform('inventory.update')),
      ).rejects.toMatchObject({ code: 'INVENTORY.INVALID_DESTINATION' });
      const zone = await owner.warehouseZone.create({
        data: {
          id: randomUUID(),
          warehouseId,
          code: randomUUID(),
          zoneType: 'QUARANTINE',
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
      await service.retargetPutback(
        t.id,
        {
          operationId: randomUUID(),
          expectedVersion: 1,
          toBinId: bin.id,
          assigneeId: staffId,
          reason: 'Recall requires quarantine',
        },
        platform('execution.update', true),
      );
      await service.confirmPutback(
        t.id,
        {
          ...input,
          operationId: randomUUID(),
          expectedVersion: 2,
          binScan: bin.code,
        },
        platform('inventory.update'),
      );
      expect(
        await owner.inventoryStock.findFirstOrThrow({
          where: { binId: bin.id, lotId: f.lot.id },
        }),
      ).toMatchObject({ stockState: 'QUARANTINE', onHandQty: 2 });
    });
  },
);
