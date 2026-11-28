import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { type PrismaService, type OrcaRlsContext } from '@orca/db';
import { PrismaAsnRepository } from './prisma-asn.repository';
import { createInventoryIntegrationPrisma } from './integration-prisma.fixture';
import { IntegrationPrincipals } from './integration-principals.fixture';

function testUrl(name: string) {
  const value = process.env[name];
  if (
    process.env['ORCA_DISPOSABLE_DB'] !== '1' ||
    !value ||
    !new URL(value).pathname.endsWith('_test')
  )
    throw new Error(
      'ASN integration requires an explicit disposable *_test database.',
    );
  return value;
}
const enabled = Boolean(
  process.env['INVENTORY_TEST_OWNER_URL'] &&
    process.env['INVENTORY_TEST_APP_URL'],
);
(enabled ? describe : describe.skip)(
  'ASN lifecycle on restricted PostgreSQL with live grants',
  () => {
    let owner: PrismaClient;
    let app: PrismaService;
    let repo: PrismaAsnRepository;
    let principals: IntegrationPrincipals;
    let ownerId: string;
    let staffId: string;
    let foreignId: string;
    let managerId: string;
    let warehouseStaffId: string;
    const tenantId = randomUUID(),
      otherTenant = randomUUID();
    const warehouseId = randomUUID(),
      otherWarehouse = randomUUID(),
      inactiveWarehouse = randomUUID();
    const planId = randomUUID();
    const standardVersionId = randomUUID();
    const basicVersionId = randomUUID();
    const standardContractId = randomUUID();
    const basicContractId = randomUUID();
    const productId = randomUUID(),
      foreignProductId = randomUUID(),
      inactiveProduct = randomUUID();
    const ctx = (
      action: OrcaRlsContext['action'],
      userId = ownerId,
    ): OrcaRlsContext => ({
      actorScope: 'TENANT',
      tenantId,
      sellerUserId: userId,
      action,
    });
    const platform = (
      userId = managerId,
      id = warehouseId,
    ): OrcaRlsContext => ({
      actorScope: 'PLATFORM',
      platformUserId: userId,
      warehouseId: id,
      action: 'asn.read',
    });
    const input = () => ({
      operationKey: randomUUID(),
      warehouseId,
      cartonCount: 3,
      lines: [{ productId, declaredQty: 10 }],
    });
    beforeAll(async () => {
      owner = new PrismaClient({
        datasources: { db: { url: testUrl('INVENTORY_TEST_OWNER_URL') } },
      });
      app = createInventoryIntegrationPrisma({
        datasources: { db: { url: testUrl('INVENTORY_TEST_APP_URL') } },
      });
      const [role] = await app.$queryRaw<
        { rolsuper: boolean; rolbypassrls: boolean }[]
      >`SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user`;
      expect(role).toEqual({ rolsuper: false, rolbypassrls: false });
      repo = new PrismaAsnRepository(app);
      principals = new IntegrationPrincipals(owner);
      // Pre-activated fixtures only; contract/payment activation is verified by billing suites.
      // Application assertions below retain all triggers and restricted-role RLS.
      await owner.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
        await tx.tenant.createMany({
          data: [tenantId, otherTenant].map((id) => ({
            id,
            name: 'ASN test seller',
            slug: `asn-${id}`,
            status: 'ACTIVE',
            serviceStatus: 'ACTIVE',
          })),
        });
      });
      ownerId = await principals.sellerUser(tenantId, 'SELLER_OWNER');
      staffId = await principals.sellerUser(tenantId, 'SELLER_STAFF');
      foreignId = await principals.sellerUser(otherTenant, 'SELLER_OWNER');
      managerId = await principals.platformUser('WAREHOUSE_MANAGER');
      warehouseStaffId = await principals.platformUser('WAREHOUSE_STAFF');
      await owner.warehouse.createMany({
        data: [warehouseId, otherWarehouse, inactiveWarehouse].map((id) => ({
          id,
          code: `ASN-${id}`,
          name: 'Test warehouse',
          address: 'Test Street',
          provinceCode: '01',
          wardCode: '001',
          latitude: 21,
          longitude: 105,
          dailyCapacity: 1000,
          ownershipScope: 'PLATFORM',
          status: id === inactiveWarehouse ? 'INACTIVE' : 'ACTIVE',
        })),
      });
      await owner.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
        await tx.subscriptionPlan.create({
          data: {
            id: planId,
            code: `ASN-${planId}`,
            name: 'ASN tests',
            orderQuota: 10,
            apiCallQuota: 100,
          },
        });
        const effective = new Date('2026-01-01T00:00:00.000Z');
        await tx.servicePlanVersion.createMany({
          data: [
            { id: standardVersionId, versionNo: 1, warehouseAllowance: 3 },
            { id: basicVersionId, versionNo: 2, warehouseAllowance: 1 },
          ].map((version) => ({
            ...version,
            planId,
            monthlyFeeVnd: 0,
            salesOrderAllowance: 10,
            storageAllowanceM3: 10,
            includedServices: {},
            effectiveFrom: effective,
            publishedByPlatformUserId: managerId,
          })),
        });
        for (const contract of [
          {
            id: standardContractId,
            tenantId,
            planVersionId: standardVersionId,
            acceptedByUserId: ownerId,
          },
          {
            id: basicContractId,
            tenantId: otherTenant,
            planVersionId: basicVersionId,
            acceptedByUserId: foreignId,
          },
        ]) {
          await tx.sellerContract.create({
            data: {
              ...contract,
              contractKind: 'STANDARD',
              agreementVersionRef: 'synthetic ASN testing',
              serviceTariffVersionId: randomUUID(),
              freightTariffVersionId: randomUUID(),
              status: 'ACCEPTED',
              effectiveFrom: effective,
              acceptedAt: effective,
              depositRequiredVnd: 0,
              creditLimitVnd: 0,
              claimCapVnd: 0,
            },
          });
          await tx.tenant.update({
            where: { id: contract.tenantId },
            data: { currentContractId: contract.id },
          });
        }
      });
      await principals.assignWarehouse(managerId, warehouseId);
      await principals.assignWarehouse(warehouseStaffId, warehouseId);
      await owner.product.createMany({
        data: [productId, foreignProductId, inactiveProduct].map((id) => ({
          id,
          tenantId: id === foreignProductId ? otherTenant : tenantId,
          sku: `SKU-${id}`,
          name: 'ASN product',
          weightG: 100,
          lengthCm: '10',
          widthCm: '10',
          heightCm: '10',
          declaredValue: '100000',
          isActive: id !== inactiveProduct,
        })),
      });
    });
    afterAll(async () => {
      if (owner) {
        await owner.outboxEvent.deleteMany({
          where: { tenantId: { in: [tenantId, otherTenant] } },
        });
        await owner.inboundDiscrepancy.deleteMany({ where: { tenantId } });
        await owner.receivingRecord.deleteMany({ where: { tenantId } });
        await owner.inboundReceipt.deleteMany({ where: { tenantId } });
        await owner.productLot.deleteMany({ where: { tenantId } });
        await owner.inboundLine.deleteMany({
          where: { tenantId: { in: [tenantId, otherTenant] } },
        });
        await owner.inboundShipment.deleteMany({
          where: { tenantId: { in: [tenantId, otherTenant] } },
        });
        await owner.product.deleteMany({
          where: { tenantId: { in: [tenantId, otherTenant] } },
        });
        await owner.$transaction(async (tx) => {
          await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
          await tx.sellerPlanChange.deleteMany({
            where: { tenantId: { in: [tenantId, otherTenant] } },
          });
          await tx.tenant.updateMany({
            where: { id: { in: [tenantId, otherTenant] } },
            data: { currentContractId: null },
          });
          await tx.sellerContract.deleteMany({
            where: { tenantId: { in: [tenantId, otherTenant] } },
          });
          await tx.servicePlanVersion.deleteMany({ where: { planId } });
          await tx.subscriptionPlan.deleteMany({ where: { id: planId } });
        });
        await principals?.cleanup();
        await owner.warehouse.deleteMany({
          where: {
            id: { in: [warehouseId, otherWarehouse, inactiveWarehouse] },
          },
        });
        await owner.tenant.deleteMany({
          where: { id: { in: [tenantId, otherTenant] } },
        });
        await owner.$disconnect();
      }
      await app?.$disconnect();
    });
    it('aggregates storage volume across sellers with remaining holds and live seller scope', async () => {
      const wh = otherWarehouse;
      const ownLot = randomUUID();
      const otherLot = randomUUID();
      const source = randomUUID();
      const storage = randomUUID();
      const receiving = randomUUID();
      const disabledZone = randomUUID();
      const destination = randomUUID();
      const overfilled = randomUUID();
      const recordId = randomUUID();
      const hold = {
        tenantId: otherTenant,
        warehouseId: wh,
        taskKind: 'INBOUND' as const,
        sourceRefType: 'receiving_record',
        sourceRefId: recordId,
        receivingRecordId: recordId,
        lotId: otherLot,
        fromBinId: source,
        toBinId: destination,
        qty: 3,
        confirmedQty: 1,
        assignedToPlatformUserId: warehouseStaffId,
        status: 'ASSIGNED' as const,
        operationKey: randomUUID(),
      };
      try {
        // Isolated state for the read model. Requests below use the restricted app role.
        await owner.$transaction(async (tx) => {
          await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
          await tx.warehouseZone.createMany({
            data: [
              {
                id: storage,
                warehouseId: wh,
                code: 'S',
                zoneType: 'STORAGE',
                isActive: true,
              },
              {
                id: receiving,
                warehouseId: wh,
                code: 'R',
                zoneType: 'RECEIVING',
                isActive: true,
              },
              {
                id: disabledZone,
                warehouseId: wh,
                code: 'D',
                zoneType: 'STORAGE',
                isActive: false,
              },
            ],
          });
          const bin = (
            id: string,
            zoneId: string,
            maxVolumeM3: string,
            isActive = true,
          ) => ({
            id,
            warehouseId: wh,
            zoneId,
            maxVolumeM3,
            code: id,
            barcode: id,
            maxWeightG: 1000000n,
            isActive,
          });
          await tx.binLocation.createMany({
            data: [
              bin(destination, storage, '1'),
              bin(randomUUID(), storage, '0.6'),
              bin(overfilled, storage, '0.1'),
              bin(source, receiving, '20'),
              bin(randomUUID(), storage, '1', false),
              bin(randomUUID(), disabledZone, '1'),
            ],
          });
          await tx.productLot.createMany({
            data: [
              {
                id: ownLot,
                tenantId,
                productId,
                lotCode: ownLot,
                firstReceivedAt: new Date(),
                status: 'SELLABLE',
              },
              {
                id: otherLot,
                tenantId: otherTenant,
                productId: foreignProductId,
                lotCode: otherLot,
                firstReceivedAt: new Date(),
                status: 'SELLABLE',
              },
            ],
          });
          const ownStock = {
            tenantId,
            warehouseId: wh,
            productId,
            lotId: ownLot,
            binId: destination,
            onHandQty: 5,
            unitVolumeM3: '0.1',
            unitWeightG: 100,
            stockState: 'SELLABLE' as const,
          };
          const foreignStock = {
            ...ownStock,
            tenantId: otherTenant,
            productId: foreignProductId,
            lotId: otherLot,
          };
          await tx.inventoryStock.createMany({
            data: [
              ownStock,
              { ...foreignStock, binId: source, stockState: 'RECEIVING' },
              { ...foreignStock, binId: overfilled, onHandQty: 2 },
            ],
          });
          await tx.putawayTask.createMany({
            data: [
              hold,
              { ...hold, status: 'CANCELLED', operationKey: randomUUID() },
            ],
          });
        });

        const newDraft = await repo.create(input(), ctx('asn.create'));
        await expect(
          repo.submitCheck(newDraft.id, ctx('asn.create', staffId)),
        ).resolves.toMatchObject({
          warehouseAllowance: 3,
          occupiedWarehouseCount: 1,
          projectedWarehouseCount: 2,
          volumeFits: false,
        });

        for (const userId of [ownerId, staffId]) {
          const capacity = await repo.warehouseStorageCapacity(
            wh,
            ctx('asn.create', userId),
          );
          expect(capacity).toEqual({
            warehouseId: wh,
            availableVolumeM3: '0.900000',
          });
        }
        expect(
          await repo.warehouseStorageCapacity(warehouseId, ctx('asn.create')),
        ).toEqual({
          warehouseId,
          availableVolumeM3: '0',
        });
        expect(
          await repo.warehouseStorageCapacity(
            inactiveWarehouse,
            ctx('asn.create'),
          ),
        ).toBeNull();
        const deniedContexts: OrcaRlsContext[] = [
          ctx('asn.read'),
          platform(),
          { ...platform(), action: 'asn.create' },
        ];
        for (const context of deniedContexts) {
          const targetWarehouseId = context.warehouseId ?? wh;
          expect(
            await repo.warehouseStorageCapacity(targetWarehouseId, context),
          ).toBeNull();
          expect(
            await app.withOrcaContext(
              context,
              (tx) => tx.$queryRaw<unknown[]>`
                SELECT * FROM public.orca_asn_warehouse_storage_capacity(${targetWarehouseId}::uuid)
              `,
            ),
          ).toEqual([]);
        }
        await owner.$transaction(async (tx) => {
          await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
          await tx.putawayTask.create({
            data: { ...hold, operationKey: randomUUID(), fromBinId: null },
          });
        });
        expect(
          await repo.warehouseStorageCapacity(wh, ctx('asn.create')),
        ).toEqual({
          warehouseId: wh,
          availableVolumeM3: null,
        });
      } finally {
        await owner.$transaction(async (tx) => {
          await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
          await tx.putawayTask.deleteMany({ where: { warehouseId: wh } });
          await tx.inventoryStock.deleteMany({ where: { warehouseId: wh } });
          await tx.productLot.deleteMany({
            where: { id: { in: [ownLot, otherLot] } },
          });
          await tx.binLocation.deleteMany({ where: { warehouseId: wh } });
          await tx.warehouseZone.deleteMany({ where: { warehouseId: wh } });
        });
      }
    });
    it('limits parallel Basic submissions across different warehouses without blocking another ASN to the same warehouse', async () => {
      const context = (action: OrcaRlsContext['action']): OrcaRlsContext => ({
        actorScope: 'TENANT',
        tenantId: otherTenant,
        sellerUserId: foreignId,
        action,
      });
      const draft = (warehouseId: string) =>
        repo.create(
          {
            ...input(),
            warehouseId,
            lines: [{ productId: foreignProductId, declaredQty: 10 }],
          },
          context('asn.create'),
        );
      const [north, south] = await Promise.all([
        draft(warehouseId),
        draft(otherWarehouse),
      ]);
      await expect(
        repo.submitCheck(north.id, context('asn.create')),
      ).resolves.toMatchObject({
        warehouseAllowance: 1,
        occupiedWarehouseCount: 0,
        projectedWarehouseCount: 1,
        declaredVolumeM3: '0.010000',
      });
      const attempts = await Promise.allSettled(
        [north, south].map((asn) =>
          repo.submit(asn.id, asn.version, context('asn.update')),
        ),
      );
      const committed = attempts.find(
        (attempt) => attempt.status === 'fulfilled',
      );
      const rejected = attempts.find(
        (attempt) => attempt.status === 'rejected',
      );
      expect(committed?.status).toBe('fulfilled');
      expect(rejected?.reason).toMatchObject({
        code: 'INBOUND.ASN_WAREHOUSE_LIMIT_EXCEEDED',
        details: {
          warehouseAllowance: 1,
          occupiedWarehouseCount: 1,
          projectedWarehouseCount: 2,
        },
      });
      if (!committed) throw new Error('Expected one committed ASN');
      const loser = committed.value.id === north.id ? south : north;
      expect(await repo.get(loser.id, context('asn.read'))).toMatchObject({
        status: 'DRAFT',
        cartonLabelRefs: [],
      });
      await expect(
        repo.submitCheck(loser.id, context('asn.create')),
      ).resolves.toMatchObject({
        occupiedWarehouseCount: 1,
        projectedWarehouseCount: 2,
      });
      const same = await draft(committed.value.warehouseId);
      await expect(
        repo.submit(same.id, same.version, context('asn.update')),
      ).resolves.toMatchObject({ status: 'SUBMITTED' });
      for (const asn of [committed.value, same]) {
        await repo.cancel(
          asn.id,
          { version: 2, reason: 'Release warehouse slot' },
          context('asn.update'),
        );
      }
      await expect(
        repo.submit(loser.id, loser.version, context('asn.update')),
      ).resolves.toMatchObject({ status: 'SUBMITTED' });
    });

    it('uses the latest effective applied plan and fails closed without a current contract', async () => {
      const draft = await repo.create(input(), ctx('asn.create', staffId));
      const appliedId = randomUUID();
      const scheduledId = randomUUID();
      try {
        await owner.$transaction(async (tx) => {
          await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
          for (const change of [
            {
              id: appliedId,
              planVersionId: basicVersionId,
              status: 'APPLIED',
              effectiveOn: new Date('2026-01-02T00:00:00Z'),
            },
            {
              id: scheduledId,
              planVersionId: standardVersionId,
              status: 'SCHEDULED',
              effectiveOn: new Date('2099-01-01T00:00:00Z'),
            },
          ]) {
            await tx.sellerPlanChange.create({
              data: {
                ...change,
                tenantId,
                contractId: standardContractId,
                requestedByUserId: ownerId,
                operationKey: change.id,
              },
            });
          }
        });
        await expect(
          repo.submitCheck(draft.id, ctx('asn.create', staffId)),
        ).resolves.toMatchObject({
          warehouseAllowance: 1,
        });
        await owner.$transaction(async (tx) => {
          await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
          await tx.tenant.update({
            where: { id: tenantId },
            data: { currentContractId: null },
          });
        });
        await expect(
          repo.submit(draft.id, draft.version, ctx('asn.update', staffId)),
        ).rejects.toMatchObject({
          code: 'INBOUND.ASN_WAREHOUSE_QUOTA_UNAVAILABLE',
        });
        await expect(
          repo.get(draft.id, ctx('asn.read')),
        ).resolves.toMatchObject({ status: 'DRAFT' });
      } finally {
        await owner.$transaction(async (tx) => {
          await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
          await tx.tenant.update({
            where: { id: tenantId },
            data: { currentContractId: standardContractId },
          });
          await tx.sellerPlanChange.deleteMany({
            where: { id: { in: [appliedId, scheduledId] } },
          });
        });
      }
    });

    it('Owner creates a draft, complete operational projection, one audit, no stock or ledger', async () => {
      const draft = await repo.create(input(), ctx('asn.create'));
      expect(draft).toMatchObject({
        tenantId,
        warehouseId,
        status: 'DRAFT',
        version: 1,
        cartonCount: 3,
        cartonLabelRefs: [],
        receiptIds: [],
        lines: [
          { receivedQty: 0, acceptedQty: 0, quarantinedQty: 0, rejectedQty: 0 },
        ],
      });
      expect(JSON.stringify(draft)).not.toMatch(
        /declaredValue|passwordHash|costPrice/,
      );
      expect(
        await owner.outboxEvent.count({
          where: { aggregateId: draft.id, type: 'asn.created' },
        }),
      ).toBe(1);
      expect(await owner.inventoryStock.count({ where: { tenantId } })).toBe(0);
      expect(
        await owner.inventoryTransaction.count({ where: { tenantId } }),
      ).toBe(0);
    });
    it('Staff creates with existing own SKU and receives SKU options without financial fields', async () => {
      const options = await repo.skuOptions(
        { limit: 100 },
        ctx('asn.create', staffId),
      );
      expect(options.items.map((p) => p.id)).toEqual([productId]);
      expect(Object.keys(options.items[0] ?? {}).sort()).toEqual([
        'id',
        'name',
        'sku',
        'trackExpiry',
        'trackLot',
      ]);
      expect(
        (await repo.create(input(), ctx('asn.create', staffId)))
          .createdByUserId,
      ).toBe(staffId);
    });
    it('concurrent creation retries share one ASN and one creation audit', async () => {
      const request = input();
      const results = await Promise.all([
        repo.create(request, ctx('asn.create')),
        repo.create(request, ctx('asn.create', staffId)),
        repo.create(
          { ...request, operationKey: request.operationKey.toUpperCase() },
          ctx('asn.create'),
        ),
      ]);
      expect(new Set(results.map((asn) => asn.id)).size).toBe(1);
      expect(
        await owner.inboundShipment.count({
          where: { tenantId, creationOperationKey: request.operationKey },
        }),
      ).toBe(1);
      expect(
        await owner.outboxEvent.count({
          where: { aggregateId: results[0].id, type: 'asn.created' },
        }),
      ).toBe(1);
      await expect(
        repo.create({ ...request, cartonCount: 4 }, ctx('asn.create')),
      ).rejects.toMatchObject({ code: 'INBOUND.ASN_DUPLICATE' });
      const updated = await repo.update(
        results[0].id,
        { version: 1, cartonCount: 2 },
        ctx('asn.update'),
      );
      expect(await repo.create(request, ctx('asn.create'))).toMatchObject({
        id: updated.id,
        version: 2,
        cartonCount: 2,
      });
    });
    it('reads persisted receipt quantities for seller and assigned warehouse without cross-scope access', async () => {
      const draft = await repo.create(input(), ctx('asn.create'));
      await repo.submit(draft.id, 1, ctx('asn.update'));
      const line = draft.lines[0];
      if (!line) throw new Error('Expected the created ASN line.');
      await owner.inboundShipment.update({
        where: { id: draft.id },
        data: { status: 'RECEIVING', arrivedAt: new Date() },
      });
      const lot = await owner.productLot.create({
        data: {
          tenantId,
          productId,
          lotCode: randomUUID(),
          firstReceivedAt: new Date(),
          status: 'SELLABLE',
        },
      });
      const receipt = await owner.inboundReceipt.create({
        data: {
          tenantId,
          warehouseId,
          inboundShipmentId: draft.id,
          receivedByPlatformUserId: warehouseStaffId,
          operationKey: randomUUID(),
        },
      });
      const record = await owner.receivingRecord.create({
        data: {
          tenantId,
          warehouseId,
          receiptId: receipt.id,
          inboundLineId: line.id,
          lotId: lot.id,
          receivedQty: 10,
          acceptedQty: 6,
          quarantinedQty: 3,
          rejectedQty: 1,
          qcState: 'APPROVED',
          receivedByPlatformUserId: warehouseStaffId,
          receivedAt: new Date(),
          operationKey: randomUUID(),
        },
      });
      const discrepancy = await owner.inboundDiscrepancy.create({
        data: {
          tenantId,
          warehouseId,
          receiptId: receipt.id,
          receivingRecordId: record.id,
          discrepancyType: 'DAMAGED',
          qty: 1,
          reason: 'Damaged carton',
          operationKey: randomUUID(),
        },
      });
      for (const context of [
        ctx('asn.read'),
        ctx('asn.read', staffId),
        platform(warehouseStaffId),
      ]) {
        const result = await repo.get(draft.id, context);
        expect(result?.receiptIds).toEqual([receipt.id]);
        expect(result?.discrepancyIds).toEqual([discrepancy.id]);
        expect(result?.lines[0]).toMatchObject({
          receivedQty: 10,
          acceptedQty: 6,
          quarantinedQty: 3,
          rejectedQty: 1,
        });
      }
      for (const context of [
        {
          actorScope: 'TENANT' as const,
          tenantId: otherTenant,
          sellerUserId: foreignId,
          action: 'asn.read' as const,
        },
        platform(managerId, otherWarehouse),
      ]) {
        expect(
          await app.withOrcaContext(context, (tx) =>
            tx.receivingRecord.findMany({ where: { id: record.id } }),
          ),
        ).toEqual([]);
        expect(
          await app.withOrcaContext(context, (tx) =>
            tx.inboundReceipt.findMany({ where: { id: receipt.id } }),
          ),
        ).toEqual([]);
      }
      await expect(
        app.withOrcaContext(ctx('asn.update'), (tx) =>
          tx.receivingRecord.update({
            where: { id: record.id },
            data: { evidenceKey: 'forbidden' },
          }),
        ),
      ).rejects.toThrow();
    });
    it.each([foreignProductId, inactiveProduct])(
      'rejects foreign or inactive SKU %s atomically',
      async (id) => {
        const before = await owner.inboundShipment.count({
          where: { tenantId },
        });
        await expect(
          repo.create(
            { ...input(), lines: [{ productId: id, declaredQty: 1 }] },
            ctx('asn.create'),
          ),
        ).rejects.toMatchObject({ code: 'INBOUND.ASN_INVALID_LINE' });
        expect(await owner.inboundShipment.count({ where: { tenantId } })).toBe(
          before,
        );
      },
    );
    it('calendar blocks holiday/out-of-hours arrivals and checks submission again', async () => {
      const expectedArrivalAt = new Date('2026-10-20T03:00:00Z');
      const draft = await repo.create(
        { ...input(), expectedArrivalAt },
        ctx('asn.create'),
      );
      try {
        await owner.warehouse.update({
          where: { id: warehouseId },
          data: { closedDates: ['2026-10-20'] },
        });
        await expect(
          repo.create({ ...input(), expectedArrivalAt }, ctx('asn.create')),
        ).rejects.toMatchObject({ code: 'INBOUND.ASN_WAREHOUSE_UNAVAILABLE' });
        await expect(
          repo.submit(draft.id, 1, ctx('asn.update')),
        ).rejects.toMatchObject({ code: 'INBOUND.ASN_WAREHOUSE_UNAVAILABLE' });
        expect((await repo.get(draft.id, ctx('asn.read')))?.status).toBe(
          'DRAFT',
        );
      } finally {
        await owner.warehouse.update({
          where: { id: warehouseId },
          data: { closedDates: [] },
        });
      }
      await expect(
        repo.create(
          { ...input(), expectedArrivalAt: new Date('2026-10-20T00:00:00Z') },
          ctx('asn.create'),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.ASN_WAREHOUSE_UNAVAILABLE' });
      await expect(
        repo.update(
          draft.id,
          { version: 1, expectedArrivalAt: new Date('2026-10-20T00:00:00Z') },
          ctx('asn.update'),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.ASN_WAREHOUSE_UNAVAILABLE' });
    });
    it('downtime blocks new ASN but preserves committed retry and allows cancellation', async () => {
      const payload = input();
      const draft = await repo.create(payload, ctx('asn.create'));
      const downtime = await owner.warehouseBlackout.create({
        data: {
          warehouseId,
          startAt: new Date(Date.now() - 60000),
          endAt: new Date(Date.now() + 3600000),
          reason: 'ASN calendar test',
          operationKey: randomUUID(),
        },
      });
      try {
        await expect(
          repo.create(input(), ctx('asn.create')),
        ).rejects.toMatchObject({ code: 'INBOUND.ASN_WAREHOUSE_UNAVAILABLE' });
        expect((await repo.create(payload, ctx('asn.create'))).id).toBe(
          draft.id,
        );
        await expect(
          repo.submit(draft.id, 1, ctx('asn.update')),
        ).rejects.toMatchObject({ code: 'INBOUND.ASN_WAREHOUSE_UNAVAILABLE' });
        expect(
          (
            await repo.cancel(
              draft.id,
              { version: 1, reason: 'Reschedule after downtime' },
              ctx('asn.update'),
            )
          ).status,
        ).toBe('CANCELLED');
      } finally {
        await owner.warehouseBlackout.delete({ where: { id: downtime.id } });
      }
    });
    it('rejects an inactive warehouse', async () => {
      await expect(
        repo.create(
          { ...input(), warehouseId: inactiveWarehouse },
          ctx('asn.create'),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.ASN_INVALID_LINE' });
    });
    it.each([0, -1, 1.5, 1000001])(
      'rejects quantity %s before persistence',
      async (declaredQty) => {
        await expect(
          repo.create(
            { ...input(), lines: [{ productId, declaredQty }] },
            ctx('asn.create'),
          ),
        ).rejects.toMatchObject({ code: 'INBOUND.ASN_INVALID_LINE' });
      },
    );
    it('rejects duplicate line numbers', async () => {
      await expect(
        repo.create(
          {
            ...input(),
            lines: [
              { productId, declaredQty: 1, lineNo: 1 },
              { productId, declaredQty: 2, lineNo: 1 },
            ],
          },
          ctx('asn.create'),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.ASN_INVALID_LINE' });
    });
    it('preserves date-only expiry, updates multiple draft lines and rejects a stale edit', async () => {
      const draft = await repo.create(input(), ctx('asn.create'));
      const updated = await repo.update(
        draft.id,
        {
          version: 1,
          cartonCount: 2,
          expectedArrivalAt: new Date('2026-10-20T03:00:00Z'),
          lines: [
            {
              productId,
              declaredQty: 5,
              declaredLotCode: 'LOT-A',
              declaredExpiryOn: '2027-01-01',
            },
            { productId, declaredQty: 6 },
          ],
        },
        ctx('asn.update', staffId),
      );
      expect(updated.lines.map((l) => l.declaredQty)).toEqual([5, 6]);
      expect(updated.lines[0]?.declaredExpiryOn?.toISOString()).toBe(
        '2027-01-01T00:00:00.000Z',
      );
      await expect(
        repo.update(
          draft.id,
          { version: 1, externalReference: 'stale' },
          ctx('asn.update'),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.ASN_VERSION_CONFLICT' });
      expect((await repo.get(draft.id, ctx('asn.read')))?.version).toBe(2);
    });
    it('preserves an omitted arrival date and clears it only for explicit null', async () => {
      const expectedArrivalAt = new Date('2026-10-20T03:00:00Z');
      const draft = await repo.create(
        { ...input(), expectedArrivalAt },
        ctx('asn.create'),
      );
      const preserved = await repo.update(
        draft.id,
        { version: 1, externalReference: 'ETA unchanged' },
        ctx('asn.update'),
      );
      expect(preserved.expectedArrivalAt).toEqual(expectedArrivalAt);
      const cleared = await repo.update(
        draft.id,
        { version: 2, expectedArrivalAt: null },
        ctx('asn.update', staffId),
      );
      expect(cleared.expectedArrivalAt).toBeNull();
      expect(
        (await repo.get(draft.id, ctx('asn.read')))?.expectedArrivalAt,
      ).toBeNull();
      expect(cleared.version).toBe(3);
    });
    it('concurrent submits return the same carton references and commit once', async () => {
      const draft = await repo.create(input(), ctx('asn.create'));
      const results = await Promise.all([
        repo.submit(draft.id, 1, ctx('asn.update')),
        repo.submit(draft.id, 1, ctx('asn.update', staffId)),
      ]);
      expect(results[0].cartonLabelRefs).toEqual(results[1].cartonLabelRefs);
      expect(new Set(results[0].cartonLabelRefs).size).toBe(3);
      expect(results.map((r) => r.version)).toEqual([2, 2]);
      expect(
        await owner.outboxEvent.count({
          where: { aggregateId: draft.id, type: 'asn.submitted' },
        }),
      ).toBe(1);
      await expect(
        repo.update(
          draft.id,
          { version: 2, externalReference: 'late' },
          ctx('asn.update'),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.ASN_INVALID_STATE' });
      expect(await owner.inventoryStock.count({ where: { tenantId } })).toBe(0);
    });
    it('freezes all seven SKU fields on Submit and reuses the snapshot on retries', async () => {
      const original = await owner.product.findUniqueOrThrow({
        where: { id: productId },
      });
      const policy = {
        trackLot: true,
        manufactureRequired: true,
        trackExpiry: true,
        shelfLifeDays: 180,
        minInboundShelfLifePct: 35.25,
        minOutboundDays: 28,
        nearExpiryDays: 15,
      };
      try {
        await owner.product.update({ where: { id: productId }, data: policy });
        const first = await repo.create(input(), ctx('asn.create'));
        await repo.submit(first.id, first.version, ctx('asn.update'));
        await owner.product.update({
          where: { id: productId },
          data: { shelfLifeDays: 18, minInboundShelfLifePct: 25 },
        });
        await repo.submit(first.id, first.version, ctx('asn.update'));
        const second = await repo.create(input(), ctx('asn.create'));
        await repo.submit(second.id, second.version, ctx('asn.update'));
        const [left, right] = await Promise.all(
          [first, second].map((asn) =>
            owner.inboundShipment.findUniqueOrThrow({
              where: { id: asn.id },
              select: { lotExpiryPolicySnapshot: true },
            }),
          ),
        );
        expect(left?.lotExpiryPolicySnapshot).toEqual({
          schemaVersion: 1,
          byProductId: { [productId]: policy },
        });
        expect(right?.lotExpiryPolicySnapshot).toEqual({
          schemaVersion: 1,
          byProductId: {
            [productId]: {
              ...policy,
              shelfLifeDays: 18,
              minInboundShelfLifePct: 25,
            },
          },
        });
      } finally {
        await owner.product.update({
          where: { id: productId },
          data: {
            trackLot: original.trackLot,
            trackExpiry: original.trackExpiry,
            manufactureRequired: original.manufactureRequired,
            shelfLifeDays: original.shelfLifeDays,
            minInboundShelfLifePct: original.minInboundShelfLifePct,
            minOutboundDays: original.minOutboundDays,
            nearExpiryDays: original.nearExpiryDays,
          },
        });
      }
    });

    it('concurrent edits accept exactly one revision', async () => {
      const draft = await repo.create(input(), ctx('asn.create'));
      const results = await Promise.allSettled(
        ['a', 'b'].map((externalReference) =>
          repo.update(
            draft.id,
            { version: 1, externalReference },
            ctx('asn.update'),
          ),
        ),
      );
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const failure = results.find((r) => r.status === 'rejected');
      expect(
        failure?.status === 'rejected' ? failure.reason : null,
      ).toMatchObject({ code: 'INBOUND.ASN_VERSION_CONFLICT' });
    });
    it('cancel preserves the lines, reason, labels and audit; replay commits once', async () => {
      const draft = await repo.create(input(), ctx('asn.create'));
      const submitted = await repo.submit(draft.id, 1, ctx('asn.update'));
      const cancelled = await repo.cancel(
        draft.id,
        { version: 2, reason: ' Cancelled by seller ' },
        ctx('asn.update', staffId),
      );
      expect(cancelled).toMatchObject({
        status: 'CANCELLED',
        cancellationReason: 'Cancelled by seller',
        version: 3,
      });
      expect(cancelled.cartonLabelRefs).toEqual(submitted.cartonLabelRefs);
      expect(cancelled.lines).toHaveLength(1);
      expect(
        (
          await repo.cancel(
            draft.id,
            { version: 2, reason: 'Cancelled by seller' },
            ctx('asn.update'),
          )
        ).version,
      ).toBe(3);
      expect(
        await owner.outboxEvent.count({
          where: { aggregateId: draft.id, type: 'asn.cancelled' },
        }),
      ).toBe(1);
    });
    it('rejects cancellation after arrival', async () => {
      const draft = await repo.create(input(), ctx('asn.create'));
      await repo.submit(draft.id, 1, ctx('asn.update'));
      await owner.inboundShipment.update({
        where: { id: draft.id },
        data: {
          status: 'ARRIVED',
          arrivedAt: new Date(),
          version: { increment: 1 },
        },
      });
      await expect(
        repo.cancel(
          draft.id,
          { version: 3, reason: 'late' },
          ctx('asn.update'),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.ASN_INVALID_STATE' });
    });
    it('another seller cannot read, edit, submit or cancel this ASN', async () => {
      const draft = await repo.create(input(), ctx('asn.create'));
      const other = {
        actorScope: 'TENANT' as const,
        tenantId: otherTenant,
        sellerUserId: foreignId,
      };
      expect(
        await repo.get(draft.id, { ...other, action: 'asn.read' }),
      ).toBeNull();
      await expect(
        repo.update(
          draft.id,
          { version: 1 },
          { ...other, action: 'asn.update' },
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.ASN_NOT_FOUND' });
      await expect(
        repo.submit(draft.id, 1, { ...other, action: 'asn.update' }),
      ).rejects.toMatchObject({ code: 'INBOUND.ASN_NOT_FOUND' });
      await expect(
        repo.cancel(
          draft.id,
          { version: 1, reason: 'foreign' },
          { ...other, action: 'asn.update' },
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.ASN_NOT_FOUND' });
    });
    it('warehouse Staff/Manager see submitted operational lines only in the assigned warehouse', async () => {
      const draft = await repo.create(input(), ctx('asn.create'));
      expect(await repo.get(draft.id, platform())).toBeNull();
      const submitted = await repo.submit(draft.id, 1, ctx('asn.update'));
      const read = await repo.get(draft.id, platform(warehouseStaffId));
      expect(read?.lines[0]?.sku).toBe(submitted.lines[0]?.sku);
      expect(JSON.stringify(read)).not.toMatch(/declaredValue|passwordHash/);
      expect(
        await repo.get(draft.id, platform(managerId, otherWarehouse)),
      ).toBeNull();
      expect(
        (await repo.list({ limit: 100, status: 'DRAFT' }, platform())).items,
      ).toEqual([]);
    });
    it('only resolves the complete, issued carton label in the assigned warehouse', async () => {
      const draft = await repo.create(input(), ctx('asn.create'));
      const submitted = await repo.submit(draft.id, 1, ctx('asn.update'));
      const label = submitted.cartonLabelRefs[0];
      if (!label) throw new Error('Expected an issued carton label');
      const scoped = platform(warehouseStaffId);
      expect(
        (await repo.list({ limit: 20, search: label }, scoped)).items.map(
          (item) => item.id,
        ),
      ).toEqual([draft.id]);
      expect(
        (
          await repo.list(
            { limit: 20, search: `${draft.asnCode}-C9999` },
            scoped,
          )
        ).items,
      ).toEqual([]);
      expect(
        (
          await repo.list(
            { limit: 20, search: label },
            platform(managerId, otherWarehouse),
          )
        ).items,
      ).toEqual([]);
      expect(
        (
          await repo.list({ limit: 20, search: draft.asnCode }, scoped)
        ).items.map((item) => item.id),
      ).toContain(draft.id);
    });
    it('revoking a warehouse assignment blocks reads even with an old actor context', async () => {
      const userId = await principals.platformUser('WAREHOUSE_MANAGER');
      await principals.assignWarehouse(userId, warehouseId);
      const draft = await repo.create(input(), ctx('asn.create'));
      await repo.submit(draft.id, 1, ctx('asn.update'));
      expect(await repo.get(draft.id, platform(userId))).not.toBeNull();
      await owner.platformUserWarehouse.updateMany({
        where: { platformUserId: userId },
        data: { revokedAt: new Date() },
      });
      expect(await repo.get(draft.id, platform(userId))).toBeNull();
    });
    it('revoking Seller Staff prevents options lookup and mutation', async () => {
      const userId = await principals.sellerUser(tenantId, 'SELLER_STAFF');
      const draft = await repo.create(input(), ctx('asn.create', userId));
      await owner.userRole.deleteMany({ where: { userId } });
      expect(
        (await repo.skuOptions({ limit: 20 }, ctx('asn.create', userId))).items,
      ).toEqual([]);
      await expect(
        repo.submit(draft.id, 1, ctx('asn.update', userId)),
      ).rejects.toMatchObject({ code: 'INBOUND.ASN_NOT_FOUND' });
    });
    it('pagination uses a stable cursor without duplicate rows and escapes literal search', async () => {
      await repo.create(
        { ...input(), externalReference: 'literal%_unique' },
        ctx('asn.create'),
      );
      const found = await repo.list(
        { limit: 20, search: 'literal%_' },
        ctx('asn.read'),
      );
      expect(found.items).toHaveLength(1);
      const first = await repo.list({ limit: 2 }, ctx('asn.read'));
      expect(first.pagination.hasNext).toBe(true);
      const second = await repo.list(
        { limit: 2, cursor: first.pagination.nextCursor ?? undefined },
        ctx('asn.read'),
      );
      expect(
        second.items.some((r) => first.items.some((p) => p.id === r.id)),
      ).toBe(false);
    });
    it('suspending the seller blocks new draft and submission, but cancellation remains available', async () => {
      const draft = await repo.create(input(), ctx('asn.create'));
      await owner.tenant.update({
        where: { id: tenantId },
        data: { status: 'SUSPENDED' },
      });
      try {
        await expect(
          repo.create(input(), ctx('asn.create')),
        ).rejects.toMatchObject({ code: 'INBOUND.ASN_INVALID_STATE' });
        await expect(
          repo.submit(draft.id, 1, ctx('asn.update')),
        ).rejects.toMatchObject({ code: 'INBOUND.ASN_INVALID_STATE' });
        expect(
          (
            await repo.cancel(
              draft.id,
              { version: 1, reason: 'intake stopped' },
              ctx('asn.update'),
            )
          ).status,
        ).toBe('CANCELLED');
      } finally {
        await owner.tenant.update({
          where: { id: tenantId },
          data: { status: 'ACTIVE' },
        });
      }
    });
    it.each(['PENDING_ACTIVATION', 'SUSPENDED', 'CLOSED'] as const)(
      'blocks new intake for service %s even while the seller account remains ACTIVE',
      async (serviceStatus) => {
        const draft = await repo.create(input(), ctx('asn.create'));
        await owner.tenant.update({
          where: { id: tenantId },
          data: { serviceStatus },
        });
        try {
          await expect(
            repo.create(input(), ctx('asn.create', staffId)),
          ).rejects.toMatchObject({ code: 'INBOUND.ASN_SERVICE_NOT_ACTIVE' });
          await expect(
            repo.submit(draft.id, 1, ctx('asn.update')),
          ).rejects.toMatchObject({ code: 'INBOUND.ASN_SERVICE_NOT_ACTIVE' });
          expect((await repo.get(draft.id, ctx('asn.read')))?.status).toBe(
            'DRAFT',
          );
          expect(
            (
              await repo.cancel(
                draft.id,
                { version: 1, reason: 'Service unavailable' },
                ctx('asn.update'),
              )
            ).status,
          ).toBe('CANCELLED');
        } finally {
          // Restore the synthetic activation fixture; request assertions never bypass triggers/RLS.
          await owner.$transaction(async (tx) => {
            await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
            await tx.tenant.update({
              where: { id: tenantId },
              data: { serviceStatus: 'ACTIVE' },
            });
          });
        }
      },
    );

    it('enforces selected warehouses per contract and APPLIED plan changes for Owner and Staff', async () => {
      const thirdWarehouse = randomUUID();
      await owner.warehouse.create({
        data: {
          id: thirdWarehouse,
          code: `ASN-${thirdWarehouse}`,
          name: 'Third Warehouse',
          address: 'Test Street',
          provinceCode: '01',
          wardCode: '001',
          latitude: 21,
          longitude: 105,
          dailyCapacity: 1000,
          ownershipScope: 'PLATFORM',
          status: 'ACTIVE',
        },
      });
      const selectedContractId = randomUUID();
      await owner.$transaction(async (tx) => {
        await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
        await tx.sellerContract.create({
          data: {
            id: selectedContractId,
            tenantId,
            contractKind: 'STANDARD',
            agreementVersionRef: 'selected-wh-test',
            planVersionId: standardVersionId,
            serviceTariffVersionId: randomUUID(),
            freightTariffVersionId: randomUUID(),
            status: 'ACCEPTED',
            effectiveFrom: new Date('2026-01-01T00:00:00.000Z'),
            acceptedByUserId: ownerId,
            acceptedAt: new Date('2026-01-01T00:00:00.000Z'),
            depositRequiredVnd: 0,
            creditLimitVnd: 0,
            claimCapVnd: 0,
            asnWarehouseSelection: {
              version: 1,
              warehouseIds: [warehouseId, thirdWarehouse].sort(),
            },
          },
        });
        await tx.tenant.update({
          where: { id: tenantId },
          data: { currentContractId: selectedContractId },
        });
      });

      try {
        const ownerOpts = await repo.warehouseOptions(
          { limit: 20 },
          ctx('asn.create', ownerId),
        );
        const staffOpts = await repo.warehouseOptions(
          { limit: 20 },
          ctx('asn.create', staffId),
        );
        expect(ownerOpts.items.map((w) => w.id)).toEqual(
          [warehouseId, thirdWarehouse].sort(),
        );
        expect(staffOpts.items.map((w) => w.id)).toEqual(
          [warehouseId, thirdWarehouse].sort(),
        );

        await expect(
          repo.create(
            { ...input(), warehouseId: otherWarehouse },
            ctx('asn.create'),
          ),
        ).rejects.toMatchObject({ code: 'INBOUND.ASN_WAREHOUSE_NOT_SELECTED' });

        await expect(
          repo.warehouseStorageCapacity(otherWarehouse, ctx('asn.create')),
        ).rejects.toMatchObject({ code: 'INBOUND.ASN_WAREHOUSE_NOT_SELECTED' });
      } finally {
        await owner.$transaction(async (tx) => {
          await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
          await tx.tenant.update({
            where: { id: tenantId },
            data: { currentContractId: standardContractId },
          });
        });
      }
    });
  },
);
