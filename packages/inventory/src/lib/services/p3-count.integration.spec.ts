import 'reflect-metadata';
import { randomUUID } from 'node:crypto';

import { PrismaClient } from '@prisma/client';

import { type PrismaService, type OrcaRlsContext } from '@orca/db';
import { EvidenceStorage, type EvidenceObject } from '@orca/shared';

import { InventoryClock } from '../adapters/inventory-clock';
import type { WorkflowEvidenceDto } from '../dto/inventory-workflow.dto';
import { createInventoryIntegrationPrisma } from '../repositories/integration-prisma.fixture';
import { IntegrationPrincipals } from '../repositories/integration-principals.fixture';
import { InventoryRestorationService } from './inventory-restoration.service';
import { InventoryWorkflowService } from './inventory-workflow.service';
import { PrismaInventoryFacade } from './prisma-inventory-facade';

const enabled =
  process.env['ORCA_DISPOSABLE_DB'] === '1' &&
  !!process.env['BILLING_TEST_APP_URL'];

const COUNT_WINDOW_START = '2026-11-01T08:00:00.000Z';
const COUNT_WINDOW_END = '2026-11-01T12:00:00.000Z';

type PlatformContext = Extract<OrcaRlsContext, { actorScope: 'PLATFORM' }>;

interface Seed {
  readonly binCode: string;
  readonly binId: string;
  readonly lotCode: string;
  readonly sku: string;
  readonly stockId: string;
}

interface ObservationOptions {
  readonly expectedVersion: number;
  readonly observedQty: number;
  readonly operationId?: string;
  readonly scans?: {
    readonly binScan?: string;
    readonly skuScan?: string;
    readonly lotScan?: string;
  };
  readonly upload?: boolean;
}

/** Only object-storage I/O is faked; evidence keys, scopes, checksums and DB rows stay real. */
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

  async verify(input: EvidenceObject): Promise<void> {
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
  'P3 cycle count workflows on restricted PostgreSQL',
  () => {
    let owner: PrismaClient;
    let app: PrismaService;
    let service: InventoryWorkflowService;
    let principals: IntegrationPrincipals;
    let storage: PrivateEvidence;
    let tenantId: string;
    let warehouseId: string;
    let otherWarehouseId: string;
    let staffId: string;
    let secondStaffId: string;
    let managerId: string;
    let secondManagerId: string;
    let foreignManagerId: string;
    let sellerId: string;

    const evidence: WorkflowEvidenceDto = {
      contentType: 'image/png',
      fileSizeBytes: 32,
      sha256: 'a'.repeat(64),
    };

    function warehouseData(name: string) {
      return {
        id: randomUUID(),
        code: randomUUID(),
        name,
        address: 'Synthetic address',
        provinceCode: '01',
        wardCode: '00001',
        latitude: 21,
        longitude: 105,
        dailyCapacity: 1000,
        operatingStartMinute: 0,
        operatingEndMinute: 1440,
      };
    }

    function asStaff(
      action: OrcaRlsContext['action'],
      platformUserId = staffId,
      warehouse = warehouseId,
    ): PlatformContext {
      return {
        actorScope: 'PLATFORM',
        platformUserId,
        warehouseId: warehouse,
        action,
      };
    }

    function asManager(
      action: OrcaRlsContext['action'],
      platformUserId = managerId,
      warehouse = warehouseId,
    ): PlatformContext {
      return {
        actorScope: 'PLATFORM',
        platformUserId,
        warehouseId: warehouse,
        action,
      };
    }

    function asSeller(action: OrcaRlsContext['action']): OrcaRlsContext {
      return {
        actorScope: 'TENANT',
        sellerUserId: sellerId,
        tenantId,
        warehouseId,
        action,
      };
    }

    function first<T>(items: readonly T[]): T {
      const [head] = items;
      if (!head) throw new Error('Expected at least one row');
      return head;
    }

    function fulfilled<T>(
      results: readonly PromiseSettledResult<T>[],
    ): readonly T[] {
      return results.flatMap((result) =>
        result.status === 'fulfilled' ? [result.value] : [],
      );
    }

    function singleRejection(
      results: readonly PromiseSettledResult<unknown>[],
    ): unknown {
      const rejected = results.filter(
        (result): result is PromiseRejectedResult =>
          result.status === 'rejected',
      );
      expect(rejected).toHaveLength(1);
      return rejected[0]?.reason;
    }

    type CountsProjection = Awaited<
      ReturnType<InventoryWorkflowService['counts']>
    >;

    function countRow(projection: CountsProjection, id: string) {
      const row = projection.items.find((candidate) => candidate.id === id);
      if (!row) throw new Error(`Count ${id} is not projected`);
      return row;
    }

    function claimCount(stockId: string): Promise<number> {
      return owner.cycleCountStockClaim.count({ where: { stockId } });
    }

    function countAdjustments(lineIds: readonly string[]): Promise<number> {
      return owner.inventoryTransaction.count({
        where: {
          type: 'COUNT_ADJUST',
          refType: 'cycle_count_line',
          refId: { in: [...lineIds] },
        },
      });
    }

    beforeAll(async () => {
      for (const key of ['BILLING_TEST_APP_URL', 'BILLING_TEST_OWNER_URL']) {
        const url = new URL(process.env[key] ?? '');
        if (url.hostname !== '127.0.0.1' || !url.pathname.endsWith('_test'))
          throw new Error('Disposable database required.');
      }
      owner = new PrismaClient({
        datasources: { db: { url: process.env['BILLING_TEST_OWNER_URL'] } },
      });
      app = createInventoryIntegrationPrisma({
        datasources: { db: { url: process.env['BILLING_TEST_APP_URL'] } },
      });
      principals = new IntegrationPrincipals(owner);
      const tenant = await owner.tenant.create({
        data: { id: randomUUID(), name: 'Synthetic C06', slug: randomUUID() },
      });
      tenantId = tenant.id;
      const warehouse = await owner.warehouse.create({
        data: warehouseData('Synthetic count warehouse'),
      });
      warehouseId = warehouse.id;
      const other = await owner.warehouse.create({
        data: warehouseData('Synthetic foreign count warehouse'),
      });
      otherWarehouseId = other.id;
      staffId = await principals.platformUser('WAREHOUSE_STAFF');
      secondStaffId = await principals.platformUser('WAREHOUSE_STAFF');
      managerId = await principals.platformUser('WAREHOUSE_MANAGER');
      secondManagerId = await principals.platformUser('WAREHOUSE_MANAGER');
      foreignManagerId = await principals.platformUser('WAREHOUSE_MANAGER');
      sellerId = await principals.sellerUser(tenantId, 'SELLER_OWNER');
      await principals.assignWarehouse(staffId, warehouseId);
      await principals.assignWarehouse(secondStaffId, warehouseId);
      await principals.assignWarehouse(managerId, warehouseId);
      await principals.assignWarehouse(secondManagerId, warehouseId);
      await principals.assignWarehouse(foreignManagerId, otherWarehouseId);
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

    async function seed(onHandQty = 10): Promise<Seed> {
      const tenant = await owner.tenant.create({
        data: {
          id: randomUUID(),
          name: 'Synthetic unplanned count tenant',
          slug: randomUUID(),
        },
      });
      const product = await owner.product.create({
        data: {
          id: randomUUID(),
          tenantId: tenant.id,
          sku: randomUUID(),
          name: 'Synthetic counted product',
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
          tenantId: tenant.id,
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
          tenantId: tenant.id,
          warehouseId,
          productId: product.id,
          lotId: lot.id,
          binId: bin.id,
          stockState: 'SELLABLE',
          onHandQty,
          unitWeightG: 100,
          unitVolumeM3: '0.001',
        },
      });
      return {
        binCode: bin.code,
        binId: bin.id,
        lotCode: lot.lotCode,
        sku: product.sku,
        stockId: stock.id,
      };
    }

    function planLines(planId: string) {
      return owner.cycleCountLine.findMany({
        where: { cycleCountId: planId },
        orderBy: { createdAt: 'asc' },
      });
    }

    function lineFor<L extends { readonly stockId: string }>(
      lines: readonly L[],
      seedRow: Seed,
    ): L {
      const line = lines.find(
        (candidate) => candidate.stockId === seedRow.stockId,
      );
      if (!line) throw new Error('Count line missing for seeded stock');
      return line;
    }

    function createPlan(
      binIds: readonly string[],
      assigneeId = staffId,
      reason = 'Scheduled periodic count',
    ) {
      return service.createCount(
        {
          operationId: randomUUID(),
          binIds: [...binIds],
          assigneeId,
          countWindowStart: COUNT_WINDOW_START,
          countWindowEnd: COUNT_WINDOW_END,
          reason,
        },
        asManager('count_internal.create'),
      );
    }

    async function recordObservation(
      planId: string,
      line: { readonly id: string; readonly stockId: string },
      seedRow: Seed,
      options: ObservationOptions,
      context: PlatformContext = asStaff('count_internal.update'),
    ) {
      if (options.upload !== false)
        await service.countEvidence(planId, line.id, evidence, context);
      return service.observe(
        planId,
        {
          operationId: options.operationId ?? randomUUID(),
          expectedVersion: options.expectedVersion,
          lineId: line.id,
          observedQty: options.observedQty,
          evidence,
          binScan: options.scans?.binScan ?? seedRow.binCode,
          skuScan: options.scans?.skuScan ?? seedRow.sku,
          lotScan: options.scans?.lotScan ?? seedRow.lotCode,
        },
        context,
      );
    }

    async function drivePlanToApproval(
      items: readonly { readonly seed: Seed; readonly observedQty: number }[],
    ) {
      const plan = await createPlan(items.map((item) => item.seed.binId));
      const lines = await planLines(plan.id);
      let version = plan.version;
      for (const item of items) {
        const observed = await recordObservation(
          plan.id,
          lineFor(lines, item.seed),
          item.seed,
          { expectedVersion: version, observedQty: item.observedQty },
        );
        version = observed.version;
      }
      const reviewed = await service.reviewCount(
        plan.id,
        {
          operationId: randomUUID(),
          expectedVersion: version,
          decision: 'APPROVE',
          reason: 'Reviewed physical count',
        },
        asManager('count_internal.update'),
      );
      return { plan, lines, version: reviewed.version };
    }

    it('opens a valid planned window and serialises overlapping plans into one active claim', async () => {
      const planned = await seed();
      const overlapped = await seed();
      const skuSelected = await seed();

      const plan = await createPlan([planned.binId]);
      expect(plan).toMatchObject({
        status: 'PLANNED',
        lineCount: 1,
        version: 1,
      });
      const header = await owner.cycleCount.findUniqueOrThrow({
        where: { id: plan.id },
      });
      expect(header).toMatchObject({
        assignedToPlatformUserId: staffId,
        createReason: 'Scheduled periodic count',
        round: 1,
      });
      expect(header.countWindowStart?.toISOString()).toBe(COUNT_WINDOW_START);
      expect(header.countWindowEnd?.toISOString()).toBe(COUNT_WINDOW_END);
      const line = first(await planLines(plan.id));
      expect(line).toMatchObject({
        stockId: planned.stockId,
        expectedQty: 10,
        reviewStatus: 'PENDING',
      });
      expect(await claimCount(planned.stockId)).toBe(1);

      const bySku = await service.createCount(
        {
          operationId: randomUUID(),
          skuCodes: [skuSelected.sku],
          assigneeId: staffId,
          reason: 'SKU-selected count plan',
        },
        asManager('count_internal.create'),
      );
      expect(bySku.lineCount).toBe(1);
      expect(first(await planLines(bySku.id)).stockId).toBe(
        skuSelected.stockId,
      );

      await expect(
        createPlan([planned.binId], staffId, 'Overlapping second count'),
      ).rejects.toMatchObject({ code: 'INVENTORY.COUNT_OVERLAP' });

      const attempt = () =>
        createPlan([overlapped.binId], staffId, 'Concurrent overlap attempt');
      const results = await Promise.allSettled([attempt(), attempt()]);
      expect(fulfilled(results)).toHaveLength(1);
      expect(singleRejection(results)).toMatchObject({
        code: 'INVENTORY.COUNT_OVERLAP',
      });

      expect(await claimCount(overlapped.stockId)).toBe(1);
      expect(
        await owner.cycleCountLine.count({
          where: { stockId: overlapped.stockId },
        }),
      ).toBe(1);
      expect(
        await owner.cycleCountLine.count({
          where: { stockId: planned.stockId },
        }),
      ).toBe(1);
    });

    it('keeps reassignment live for the Manager until an observation is captured', async () => {
      const counted = await seed();
      const plan = await createPlan([counted.binId]);
      const line = first(await planLines(plan.id));

      const staffProjection = await service.counts(
        asStaff('count_internal.read'),
      );
      expect(countRow(staffProjection, plan.id).assignedToPlatformUserId).toBe(
        staffId,
      );
      const secondStaffBefore = await service.counts(
        asStaff('count_internal.read', secondStaffId),
      );
      expect(
        secondStaffBefore.items.some((candidate) => candidate.id === plan.id),
      ).toBe(false);

      const assigned = await service.assignCount(
        plan.id,
        {
          operationId: randomUUID(),
          expectedVersion: plan.version,
          assigneeId: secondStaffId,
          reason: 'Hand over to the second counter',
        },
        asManager('count_internal.update'),
      );
      expect(assigned).toMatchObject({ version: 2, status: 'PLANNED' });
      expect(
        (
          await owner.cycleCount.findUniqueOrThrow({
            where: { id: plan.id },
          })
        ).assignedToPlatformUserId,
      ).toBe(secondStaffId);
      const secondStaffAfter = await service.counts(
        asStaff('count_internal.read', secondStaffId),
      );
      expect(countRow(secondStaffAfter, plan.id).assignedToPlatformUserId).toBe(
        secondStaffId,
      );
      const firstStaffAfter = await service.counts(
        asStaff('count_internal.read'),
      );
      expect(
        firstStaffAfter.items.some((candidate) => candidate.id === plan.id),
      ).toBe(false);

      await expect(
        service.countEvidence(
          plan.id,
          line.id,
          evidence,
          asStaff('count_internal.update'),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.NOT_FOUND' });

      const observed = await recordObservation(
        plan.id,
        line,
        counted,
        { expectedVersion: assigned.version, observedQty: 10 },
        asStaff('count_internal.update', secondStaffId),
      );
      expect(observed).toMatchObject({ version: 3, status: 'REVIEW' });

      await expect(
        service.assignCount(
          plan.id,
          {
            operationId: randomUUID(),
            expectedVersion: observed.version,
            assigneeId: staffId,
            reason: 'Captured observations cannot change hands',
          },
          asManager('count_internal.update'),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.INVALID_STATE' });
      expect(
        (
          await owner.cycleCount.findUniqueOrThrow({
            where: { id: plan.id },
          })
        ).assignedToPlatformUserId,
      ).toBe(secondStaffId);
    });

    it('blinds Staff projections while the Manager sees the snapshot and warehouse scope', async () => {
      const counted = await seed();
      const plan = await createPlan([counted.binId]);
      const line = first(await planLines(plan.id));

      const staffLine = countRow(
        await service.counts(asStaff('count_internal.read')),
        plan.id,
      ).lines[0];
      expect(staffLine).not.toHaveProperty('expectedQty');
      expect(staffLine).not.toHaveProperty('varianceQty');
      expect(staffLine).not.toHaveProperty('variancePercent');
      expect(staffLine).toMatchObject({
        observedQty: null,
        hasEvidence: false,
      });

      const managerLine = countRow(
        await service.counts(asManager('count_internal.read')),
        plan.id,
      ).lines[0];
      expect(managerLine).toMatchObject({
        expectedQty: 10,
        varianceQty: null,
        variancePercent: null,
      });

      const observed = await recordObservation(plan.id, line, counted, {
        expectedVersion: plan.version,
        observedQty: 8,
      });
      expect(observed.status).toBe('REVIEW');
      const managerObservedLine = countRow(
        await service.counts(asManager('count_internal.read')),
        plan.id,
      ).lines[0];
      expect(managerObservedLine).toMatchObject({
        observedQty: 8,
        expectedQty: 10,
        varianceQty: -2,
        variancePercent: -20,
        hasEvidence: true,
      });
      const staffObservedLine = countRow(
        await service.counts(asStaff('count_internal.read')),
        plan.id,
      ).lines[0];
      expect(staffObservedLine).toMatchObject({
        observedQty: 8,
        hasEvidence: true,
      });
      expect(staffObservedLine).not.toHaveProperty('expectedQty');
      expect(staffObservedLine).not.toHaveProperty('variancePercent');

      const foreignManager = await service.counts(
        asManager('count_internal.read', foreignManagerId, otherWarehouseId),
      );
      expect(
        foreignManager.items.some((candidate) => candidate.id === plan.id),
      ).toBe(false);
      await expect(
        service.counts(asStaff('count_internal.read', staffId, randomUUID())),
      ).rejects.toMatchObject({ code: 'INVENTORY.FORBIDDEN' });
      await expect(
        service.counts(asSeller('count_internal.read')),
      ).rejects.toMatchObject({ code: 'INVENTORY.FORBIDDEN' });

      // The plan form resolves its options under the create authority (controller contract).
      const options = await service.countOptions(
        asManager('count_internal.create'),
      );
      expect(options.bins.map((bin) => bin.id)).toContain(counted.binId);
      expect(options.staff.map((member) => member.id)).toContain(secondStaffId);
      await expect(
        service.countOptions(asStaff('count_internal.read')),
      ).rejects.toMatchObject({ code: 'INVENTORY.FORBIDDEN' });
    });

    it('rejects mismatched scans, requires uploaded evidence and accepts a zero observation', async () => {
      const counted = await seed();
      const plan = await createPlan([counted.binId]);
      const line = first(await planLines(plan.id));
      const operationId = randomUUID();
      const observation = (observedQty: number) => ({
        operationId,
        expectedVersion: plan.version,
        lineId: line.id,
        observedQty,
        evidence,
        binScan: counted.binCode,
        skuScan: counted.sku,
        lotScan: counted.lotCode,
      });

      await expect(
        service.observe(
          plan.id,
          observation(4),
          asStaff('count_internal.update'),
        ),
      ).rejects.toThrow('Missing uploaded bytes');
      expect(singleObservationQty(await planLines(plan.id))).toBeNull();

      await service.countEvidence(
        plan.id,
        line.id,
        evidence,
        asStaff('count_internal.update'),
      );
      for (const scans of [
        {
          binScan: 'WRONG-BIN',
          skuScan: counted.sku,
          lotScan: counted.lotCode,
        },
        {
          binScan: counted.binCode,
          skuScan: 'WRONG-SKU',
          lotScan: counted.lotCode,
        },
        {
          binScan: counted.binCode,
          skuScan: counted.sku,
          lotScan: 'WRONG-LOT',
        },
      ]) {
        await expect(
          service.observe(
            plan.id,
            { ...observation(4), ...scans },
            asStaff('count_internal.update'),
          ),
        ).rejects.toMatchObject({ code: 'INVENTORY.SCAN_MISMATCH' });
      }
      expect(singleObservationQty(await planLines(plan.id))).toBeNull();
      expect(
        (
          await owner.cycleCount.findUniqueOrThrow({
            where: { id: plan.id },
          })
        ).version,
      ).toBe(1);
      expect(
        await owner.cycleCountOperation.count({
          where: { cycleCountId: plan.id, kind: 'OBSERVE' },
        }),
      ).toBe(0);

      const zero = await service.observe(
        plan.id,
        observation(0),
        asStaff('count_internal.update'),
      );
      expect(zero).toMatchObject({ version: 2, status: 'REVIEW' });
      const storedLine = await owner.cycleCountLine.findUniqueOrThrow({
        where: { id: line.id },
      });
      expect(storedLine).toMatchObject({ observedQty: 0, varianceQty: -10 });
      expect(storedLine.evidenceKey).toContain(line.id);
      expect(storedLine.evidenceMetadata).toMatchObject({
        contentType: 'image/png',
        fileSizeBytes: 32,
        sha256: evidence.sha256,
      });
      expect(
        (
          await owner.inventoryStock.findUniqueOrThrow({
            where: { id: counted.stockId },
          })
        ).onHandQty,
      ).toBe(10);

      const download = await service.evidenceDownload(
        'count',
        line.id,
        asStaff('count_internal.read'),
      );
      expect(download).toMatchObject({
        downloadUrl: 'https://private.example.test/download',
        expiresInSeconds: 60,
      });

      expect(
        await service.observe(
          plan.id,
          observation(0),
          asStaff('count_internal.update'),
        ),
      ).toEqual(zero);
      await expect(
        service.observe(
          plan.id,
          { ...observation(0), operationId: randomUUID(), expectedVersion: 2 },
          asStaff('count_internal.update'),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.INVALID_STATE' });
      expect(singleObservationQty(await planLines(plan.id))).toBe(0);
      expect(
        await owner.cycleCountOperation.count({
          where: { cycleCountId: plan.id, kind: 'OBSERVE' },
        }),
      ).toBe(1);
    });

    it('rejects a round, then resnapshots while keeping the previous observations in history', async () => {
      const firstSeed = await seed();
      const secondSeed = await seed();
      const plan = await createPlan([firstSeed.binId, secondSeed.binId]);
      const lines = await planLines(plan.id);
      expect(lines).toHaveLength(2);
      let version = plan.version;

      const firstObservation = await recordObservation(
        plan.id,
        lineFor(lines, firstSeed),
        firstSeed,
        { expectedVersion: version, observedQty: 9 },
      );
      version = firstObservation.version;
      const secondObservation = await recordObservation(
        plan.id,
        lineFor(lines, secondSeed),
        secondSeed,
        { expectedVersion: version, observedQty: 11 },
      );
      version = secondObservation.version;
      expect(secondObservation).toMatchObject({ version: 3, status: 'REVIEW' });

      const rejected = await service.reviewCount(
        plan.id,
        {
          operationId: randomUUID(),
          expectedVersion: version,
          decision: 'REJECT',
          reason: 'Evidence is unreadable',
        },
        asManager('count_internal.update'),
      );
      expect(rejected).toMatchObject({ version: 4, status: 'REVIEW' });
      expect(
        (await planLines(plan.id)).map((line) => line.reviewStatus),
      ).toEqual(['REJECTED', 'REJECTED']);
      expect(
        (
          await owner.cycleCount.findUniqueOrThrow({
            where: { id: plan.id },
          })
        ).approvedByPlatformUserId,
      ).toBeNull();

      const resnapshot = await service.resnapshot(
        plan.id,
        {
          operationId: randomUUID(),
          expectedVersion: rejected.version,
          decision: 'REJECT',
          reason: 'Recount requested',
        },
        asManager('count_internal.update'),
      );
      expect(resnapshot).toMatchObject({
        status: 'PLANNED',
        round: 2,
        version: 5,
      });
      const previousForFirst = resnapshot.previous.find(
        (row) => row.id === lineFor(lines, firstSeed).id,
      );
      expect(previousForFirst).toMatchObject({
        expectedQty: 10,
        observedQty: 9,
        reviewStatus: 'REJECTED',
      });
      const previousForSecond = resnapshot.previous.find(
        (row) => row.id === lineFor(lines, secondSeed).id,
      );
      expect(previousForSecond).toMatchObject({
        expectedQty: 10,
        observedQty: 11,
        reviewStatus: 'REJECTED',
      });

      for (const line of await planLines(plan.id))
        expect(line).toMatchObject({
          expectedQty: 10,
          observedQty: null,
          varianceQty: null,
          evidenceKey: null,
          reviewStatus: 'PENDING',
        });
      expect(
        (
          await owner.cycleCount.findUniqueOrThrow({
            where: { id: plan.id },
          })
        ).round,
      ).toBe(2);

      const journal = await owner.cycleCountOperation.findMany({
        where: { cycleCountId: plan.id },
      });
      expect(journal.map((row) => row.kind).sort()).toEqual([
        'CREATE',
        'OBSERVE',
        'OBSERVE',
        'RESNAPSHOT',
        'REVIEW',
      ]);
      const resnapshotJournal = journal.find(
        (row) => row.kind === 'RESNAPSHOT',
      );
      expect(resnapshotJournal?.result).toMatchObject({
        round: 2,
        status: 'PLANNED',
        previous: expect.arrayContaining([
          expect.objectContaining({ observedQty: 9, reviewStatus: 'REJECTED' }),
          expect.objectContaining({
            observedQty: 11,
            reviewStatus: 'REJECTED',
          }),
        ]),
      });

      version = resnapshot.version;
      const recountLines = await planLines(plan.id);
      const recountedFirst = await recordObservation(
        plan.id,
        lineFor(recountLines, firstSeed),
        firstSeed,
        { expectedVersion: version, observedQty: 10 },
      );
      version = recountedFirst.version;
      const recountedSecond = await recordObservation(
        plan.id,
        lineFor(recountLines, secondSeed),
        secondSeed,
        { expectedVersion: version, observedQty: 10 },
      );
      version = recountedSecond.version;
      const approved = await service.reviewCount(
        plan.id,
        {
          operationId: randomUUID(),
          expectedVersion: version,
          decision: 'APPROVE',
          reason: 'Recount matches the stored stock',
        },
        asManager('count_internal.update'),
      );
      expect(approved).toMatchObject({ version: 8, status: 'APPROVED' });
      expect(
        (
          await owner.cycleCount.findUniqueOrThrow({
            where: { id: plan.id },
          })
        ).approvedByPlatformUserId,
      ).toBe(managerId);
      for (const line of await planLines(plan.id))
        expect(line.reviewStatus).toBe('APPROVED');
    });

    it('posts exactly one COUNT_ADJUST per line, replays once and requires the approving Manager', async () => {
      const firstSeed = await seed();
      const secondSeed = await seed();
      const approved = await drivePlanToApproval([
        { seed: firstSeed, observedQty: 8 },
        { seed: secondSeed, observedQty: 12 },
      ]);
      const lines = approved.lines;
      const lineIds = lines.map((line) => line.id);
      const firstLine = lineFor(lines, firstSeed);
      const secondLine = lineFor(lines, secondSeed);
      const operationId = randomUUID();

      const staffPost = {
        operationId: randomUUID(),
        expectedVersion: approved.version,
      };
      await expect(
        service.postCount(
          approved.plan.id,
          staffPost,
          asStaff('inventory.update'),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.FORBIDDEN' });

      await expect(
        service.postCount(
          approved.plan.id,
          { operationId, expectedVersion: approved.version },
          asManager('count_adjustment.create', secondManagerId),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.APPROVAL_REQUIRED' });

      await expect(
        service.postCount(
          approved.plan.id,
          { operationId: randomUUID(), expectedVersion: approved.version - 1 },
          asManager('count_adjustment.create'),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.STALE_VERSION' });
      expect(await countAdjustments(lineIds)).toBe(0);
      expect(
        (
          await owner.cycleCount.findUniqueOrThrow({
            where: { id: approved.plan.id },
          })
        ).status,
      ).toBe('APPROVED');

      const posted = await service.postCount(
        approved.plan.id,
        { operationId, expectedVersion: approved.version },
        asManager('count_adjustment.create'),
      );
      expect(posted).toMatchObject({
        status: 'POSTED',
        version: approved.version + 1,
      });
      const ledger = await owner.inventoryTransaction.findMany({
        where: {
          type: 'COUNT_ADJUST',
          refType: 'cycle_count_line',
          refId: { in: lineIds },
        },
      });
      expect(ledger).toHaveLength(lines.length);
      const deltaByLine = new Map(
        ledger.map((row) => [row.refId, row.onHandDelta]),
      );
      expect(deltaByLine.get(firstLine.id)).toBe(-2);
      expect(deltaByLine.get(secondLine.id)).toBe(2);
      expect(
        (
          await owner.inventoryStock.findUniqueOrThrow({
            where: { id: firstSeed.stockId },
          })
        ).onHandQty,
      ).toBe(8);
      expect(
        (
          await owner.inventoryStock.findUniqueOrThrow({
            where: { id: secondSeed.stockId },
          })
        ).onHandQty,
      ).toBe(12);
      expect(await claimCount(firstSeed.stockId)).toBe(0);
      expect(await claimCount(secondSeed.stockId)).toBe(0);

      expect(
        await service.postCount(
          approved.plan.id,
          { operationId, expectedVersion: approved.version },
          asManager('count_adjustment.create'),
        ),
      ).toEqual(posted);
      expect(await countAdjustments(lineIds)).toBe(2);

      await expect(
        service.postCount(
          approved.plan.id,
          { operationId, expectedVersion: approved.version - 1 },
          asManager('count_adjustment.create'),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.IDEMPOTENCY_CONFLICT' });
      await expect(
        service.postCount(
          approved.plan.id,
          { operationId: randomUUID(), expectedVersion: posted.version },
          asManager('count_adjustment.create'),
        ),
      ).rejects.toMatchObject({ code: 'INVENTORY.APPROVAL_REQUIRED' });
      expect(await countAdjustments(lineIds)).toBe(2);
    });

    it('serialises concurrent posts and concurrent observations so only one transaction wins', async () => {
      const postedSeed = await seed();
      const approved = await drivePlanToApproval([
        { seed: postedSeed, observedQty: 9 },
      ]);
      const postLine = first(approved.lines);
      const postAttempt = () =>
        service.postCount(
          approved.plan.id,
          { operationId: randomUUID(), expectedVersion: approved.version },
          asManager('count_adjustment.create'),
        );
      const postResults = await Promise.allSettled([
        postAttempt(),
        postAttempt(),
      ]);
      expect(fulfilled(postResults)).toHaveLength(1);
      expect(singleRejection(postResults)).toMatchObject({
        code: expect.stringMatching(/^INVENTORY\./),
      });
      expect(
        await owner.inventoryTransaction.count({
          where: { type: 'COUNT_ADJUST', refId: postLine.id },
        }),
      ).toBe(1);
      expect(
        (
          await owner.inventoryStock.findUniqueOrThrow({
            where: { id: postedSeed.stockId },
          })
        ).onHandQty,
      ).toBe(9);
      expect(
        (
          await owner.cycleCount.findUniqueOrThrow({
            where: { id: approved.plan.id },
          })
        ).status,
      ).toBe('POSTED');
      expect(await claimCount(postedSeed.stockId)).toBe(0);

      const observedSeed = await seed();
      const openPlan = await createPlan([observedSeed.binId]);
      const openLine = first(await planLines(openPlan.id));
      await service.countEvidence(
        openPlan.id,
        openLine.id,
        evidence,
        asStaff('count_internal.update'),
      );
      const observeAttempt = () =>
        service.observe(
          openPlan.id,
          {
            operationId: randomUUID(),
            expectedVersion: openPlan.version,
            lineId: openLine.id,
            observedQty: 9,
            evidence,
            binScan: observedSeed.binCode,
            skuScan: observedSeed.sku,
            lotScan: observedSeed.lotCode,
          },
          asStaff('count_internal.update'),
        );
      const observeResults = await Promise.allSettled([
        observeAttempt(),
        observeAttempt(),
      ]);
      expect(fulfilled(observeResults)).toHaveLength(1);
      expect(singleRejection(observeResults)).toMatchObject({
        code: expect.stringMatching(/^INVENTORY\./),
      });
      expect(
        (
          await owner.cycleCountLine.findUniqueOrThrow({
            where: { id: openLine.id },
          })
        ).observedQty,
      ).toBe(9);
      expect(
        (
          await owner.cycleCount.findUniqueOrThrow({
            where: { id: openPlan.id },
          })
        ).version,
      ).toBe(2);
      expect(
        await owner.cycleCountOperation.count({
          where: { cycleCountId: openPlan.id, kind: 'OBSERVE' },
        }),
      ).toBe(1);
    });
  },
);

function singleObservationQty(
  lines: readonly { readonly observedQty: number | null }[],
): number | null {
  const line = lines[0];
  return line ? line.observedQty : null;
}
