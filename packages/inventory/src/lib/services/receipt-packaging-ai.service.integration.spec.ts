import 'reflect-metadata';
import { createHash, randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';

import { type PrismaService, type OrcaRlsContext } from '@orca/db';
import { type EvidenceStorage, type PackagingAi } from '@orca/shared';

import { InventoryClock } from '../adapters/inventory-clock';
import { createInventoryIntegrationPrisma } from '../repositories/integration-prisma.fixture';
import { IntegrationPrincipals } from '../repositories/integration-principals.fixture';
import { AsnArrivalService } from './asn-arrival.service';
import { ReceiptCountService } from './receipt-count.service';
import { ReceiptEvidenceService } from './receipt-evidence.service';
import { ReceiptPackagingAiService } from './receipt-packaging-ai.service';

const enabled =
  process.env['ORCA_DISPOSABLE_DB'] === '1' &&
  Boolean(
    process.env['INVENTORY_TEST_OWNER_URL'] &&
      process.env['INVENTORY_TEST_APP_URL'] &&
      process.env['INVENTORY_TEST_WORKER_URL'],
  );
function url(name: string): string {
  const value = process.env[name];
  if (
    !value ||
    !['127.0.0.1', 'localhost'].includes(new URL(value).hostname) ||
    !new URL(value).pathname.endsWith('_test')
  )
    throw new Error('Dedicated loopback test DB required.');
  return value;
}
(enabled ? describe : describe.skip)(
  'UC-158 real restricted PostgreSQL receiving assistance',
  () => {
    let owner: PrismaClient,
      db: PrismaService,
      worker: PrismaService,
      service: ReceiptPackagingAiService,
      evidence: ReceiptEvidenceService,
      arrival: AsnArrivalService,
      counts: ReceiptCountService;
    let staff: string,
      peer: string,
      manager: string,
      admin: string,
      seller: string;
    const tenantId = randomUUID(),
      warehouseId = randomUUID(),
      otherWarehouse = randomUUID(),
      productId = randomUUID();
    const now = new Date('2026-10-20T08:00:00.000Z');
    const clock: InventoryClock = { now: () => now };
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
      'base64',
    );
    const readImage = jest.fn(async () => png);
    const storage: EvidenceStorage = {
      signUpload: jest.fn(async () => ({
        method: 'PUT' as const,
        uploadUrl: 'https://storage.example.test/synthetic',
        expiresInSeconds: 900,
        headers: {},
      })),
      verify: jest.fn(async () => undefined),
      signDownload: jest.fn(async () => ({
        downloadUrl: 'https://storage.example.test/synthetic',
        expiresInSeconds: 300,
      })),
      readVerifiedImage: readImage,
    };
    const ai: PackagingAi = {
      isEnabled: jest.fn(() => true),
      readPackaging: jest.fn(async () => ({
        status: 'PENDING' as const,
        inferenceId: randomUUID(),
        model: 'claude-test-pinned',
        requiresHumanReview: true as const,
        suggestion: {
          lotText: 'TEST-LOT',
          expiryText: '02/03/27',
          confidence: 0.8,
        },
      })),
    };
    const ctx = (
      action: OrcaRlsContext['action'] = 'receipt_ai.create',
      actor = staff,
      warehouse = warehouseId,
    ): OrcaRlsContext => ({
      actorScope: 'PLATFORM',
      platformUserId: actor,
      warehouseId: warehouse,
      action,
    });
    async function fixture() {
      const asn = await owner.inboundShipment.create({
        data: {
          tenantId,
          warehouseId,
          asnCode: `AI-${randomUUID()}`,
          status: 'SUBMITTED',
          submittedAt: now,
          cartonLabelRefs: [],
          createdByUserId: seller,
        },
      });
      const line = await owner.inboundLine.create({
        data: {
          tenantId,
          warehouseId,
          inboundShipmentId: asn.id,
          productId,
          lineNo: 1,
          declaredQty: 10,
        },
      });
      const receipt = await arrival.checkIn(
        asn.id,
        1,
        ctx('asn_arrival.create'),
      );
      const photo = await evidence.presign(
        asn.id,
        null,
        {
          operationKey: randomUUID(),
          expectedRound: 1,
          contentType: 'image/png',
          fileSizeBytes: png.length,
          sha256: createHash('sha256').update(png).digest('hex'),
        },
        ctx('asn_evidence.create'),
      );
      await evidence.confirm(
        asn.id,
        null,
        photo.evidence.id,
        ctx('asn_evidence.update'),
      );
      return {
        asn: asn.id,
        line: line.id,
        receipt: receipt.receiptId,
        evidence: photo.evidence.id,
        input: {
          operationKey: randomUUID(),
          expectedVersion: 1,
          inboundLineId: line.id,
          evidenceId: photo.evidence.id,
        },
      };
    }
    beforeAll(async () => {
      owner = new PrismaClient({
        datasources: { db: { url: url('INVENTORY_TEST_OWNER_URL') } },
      });
      db = createInventoryIntegrationPrisma({
        datasources: { db: { url: url('INVENTORY_TEST_APP_URL') } },
      });
      worker = createInventoryIntegrationPrisma({
        datasources: { db: { url: url('INVENTORY_TEST_WORKER_URL') } },
      });
      await owner.$connect();
      await db.$connect();
      expect(
        await db.$queryRaw`SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user`,
      ).toEqual([{ rolsuper: false, rolbypassrls: false }]);
      await owner.tenant.create({
        data: {
          id: tenantId,
          name: 'Synthetic AI test seller',
          slug: `ai-${tenantId}`,
        },
      });
      for (const id of [warehouseId, otherWarehouse])
        await owner.warehouse.create({
          data: {
            id,
            code: `AI-${id.slice(0, 8)}`,
            name: 'Synthetic AI warehouse',
            provinceCode: '01',
            wardCode: '001',
            address: 'Synthetic test address',
            latitude: 21,
            longitude: 105,
            ownershipScope: 'PLATFORM',
            status: 'ACTIVE',
            dailyCapacity: 1000,
            timeZone: 'Asia/Ho_Chi_Minh',
          },
        });
      const principals = new IntegrationPrincipals(owner);
      staff = await principals.platformUser('WAREHOUSE_STAFF');
      peer = await principals.platformUser('WAREHOUSE_STAFF');
      manager = await principals.platformUser('WAREHOUSE_MANAGER');
      admin = await principals.platformUser('ORCA_ADMIN');
      seller = await principals.sellerUser(tenantId, 'SELLER_OWNER');
      for (const actor of [staff, peer, manager, admin])
        await principals.assignWarehouse(actor, warehouseId);
      await owner.product.create({
        data: {
          id: productId,
          tenantId,
          sku: `AI-${productId}`,
          name: 'Synthetic packaging SKU',
          weightG: 100,
          lengthCm: '10',
          widthCm: '10',
          heightCm: '10',
          declaredValue: '10000',
          trackLot: true,
          trackExpiry: true,
          manufactureRequired: true,
          shelfLifeDays: 100,
          minInboundShelfLifePct: 50,
        },
      });
      arrival = new AsnArrivalService(db, clock);
      counts = new ReceiptCountService(db, clock);
      evidence = new ReceiptEvidenceService(
        db,
        storage,
        { consume: async () => ({ isAllowed: true, retryAfterSeconds: 0 }) },
        clock,
      );
      service = new ReceiptPackagingAiService(db, storage, ai, clock);
    });
    beforeEach(() => {
      jest.clearAllMocks();
      jest.mocked(ai.isEnabled).mockReturnValue(true);
      readImage.mockResolvedValue(png);
    });
    afterAll(async () => {
      await worker?.$disconnect();
      await db?.$disconnect();
      await owner?.$disconnect();
    }); // Container teardown retains immutable evidence until the DB is removed.

    it('denies AI helpers before protected lookups for an unrelated restricted worker', async () => {
      expect(
        await worker.$queryRaw`SELECT rolsuper,rolbypassrls,
          has_table_privilege(current_user,'platform_user_warehouses','SELECT') AS assignments
          FROM pg_roles WHERE rolname=current_user`,
      ).toEqual([{ rolsuper: false, rolbypassrls: false, assignments: false }]);
      const denied = [{ allowed: false, context: false, product: false }];
      const check = (tx: Pick<PrismaClient, '$queryRaw'>) =>
        tx.$queryRaw`SELECT
          public.orca_receipt_ai_allowed(${warehouseId}::uuid,'read') AS allowed,
          public.orca_receipt_ai_context(${warehouseId}::uuid) AS context,
          public.orca_receipt_ai_product(${tenantId}::uuid,${productId}::uuid) AS product`;
      expect(await check(worker)).toEqual(denied);
      expect(
        await worker.withSystemJobContext(
          'inbound_putaway',
          'execution.create',
          check,
          { jobId: randomUUID(), tenantId },
        ),
      ).toEqual(denied);
      // The fix must not broaden the worker's assignment privileges.
      await expect(
        worker.$queryRaw`SELECT * FROM platform_user_warehouses LIMIT 1`,
      ).rejects.toThrow(/42501|permission denied/);
    });
    it('claims, returns only a pending projection, explicitly accepts and leaves counts/stock/QC unchanged', async () => {
      const f = await fixture();
      const first = await service.request(f.asn, f.input, ctx());
      expect(first.outcome).toBe('SUGGESTION');
      if (first.outcome !== 'SUGGESTION')
        throw new Error('Expected suggestion.');
      expect(first.suggestion).toMatchObject({
        id: f.input.operationKey,
        receiptId: f.receipt,
        state: 'READY',
        lotText: 'TEST-LOT',
        expiryText: '02/03/27',
        accepted: null,
      });
      expect(JSON.stringify(first)).not.toContain('objectKey');
      expect(JSON.stringify(first)).not.toContain(tenantId);
      expect(JSON.stringify(first)).not.toContain('declaredValue');
      const accepted = await service.accept(
        f.asn,
        f.input.operationKey,
        {
          confirmed: true,
          lotCode: 'TEST-LOT',
          manufacturedOn: '2026-10-01',
          expiresOn: '2027-01-09',
        },
        ctx('receipt_ai.update'),
      );
      expect(accepted).toMatchObject({
        state: 'ACCEPTED',
        expiryText: '02/03/27',
        accepted: {
          lotCode: 'TEST-LOT',
          manufacturedOn: '2026-10-01',
          expiresOn: '2027-01-09',
          requiresQuarantine: false,
        },
      });
      expect(
        await owner.receiptCount.count({ where: { receiptId: f.receipt } }),
      ).toBe(0);
      expect(
        await owner.inventoryTransaction.count({ where: { tenantId } }),
      ).toBe(0);
      const row = await owner.aISuggestion.findUniqueOrThrow({
        where: { id: f.input.operationKey },
      });
      expect(row.appliedBusinessOperationRef).toBeNull();
      expect(row.reviewedByOwnerRef).toBe(`platform:${staff}`);
    });
    it('replays request and acceptance without a second inference; changed payload conflicts', async () => {
      const f = await fixture();
      await service.request(f.asn, f.input, ctx());
      await service.request(f.asn, f.input, ctx());
      expect(ai.readPackaging).toHaveBeenCalledTimes(1);
      await expect(
        service.request(f.asn, { ...f.input, expectedVersion: 2 }, ctx()),
      ).rejects.toMatchObject({ code: 'INBOUND.PACKAGING_CONFLICT' });
      const input = {
        confirmed: true as const,
        lotCode: 'TEST-LOT',
        manufacturedOn: '2026-10-01',
        expiresOn: '2027-01-09',
      };
      const a = await service.accept(
        f.asn,
        f.input.operationKey,
        input,
        ctx('receipt_ai.update'),
      );
      expect(
        await service.accept(
          f.asn,
          f.input.operationKey,
          input,
          ctx('receipt_ai.update'),
        ),
      ).toEqual(a);
      await expect(
        service.accept(
          f.asn,
          f.input.operationKey,
          { ...input, lotCode: 'CHANGED' },
          ctx('receipt_ai.update'),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.PACKAGING_CONFLICT' });
    });
    it('serializes concurrent duplicate requests before external I/O', async () => {
      const f = await fixture();
      const rows = await Promise.all([
        service.request(f.asn, f.input, ctx()),
        service.request(f.asn, f.input, ctx()),
      ]);
      expect(ai.readPackaging).toHaveBeenCalledTimes(1);
      expect(rows.every((r) => r.outcome === 'SUGGESTION')).toBe(true);
      expect(
        await owner.aISuggestion.count({ where: { id: f.input.operationKey } }),
      ).toBe(1);
    });
    it('keeps disabled AI manual and creates no inference row', async () => {
      const f = await fixture();
      jest.mocked(ai.isEnabled).mockReturnValue(false);
      expect(await service.request(f.asn, f.input, ctx())).toEqual({
        outcome: 'DISABLED',
        manualEntryAvailable: true,
      });
      expect(ai.readPackaging).not.toHaveBeenCalled();
      expect(storage.readVerifiedImage).not.toHaveBeenCalled();
      expect(
        await owner.aISuggestion.count({ where: { id: f.input.operationKey } }),
      ).toBe(0);
    });
    it.each(['QUOTA_EXCEEDED', 'UNAVAILABLE'] as const)(
      'retains manual entry and terminal failure after %s',
      async (status) => {
        const f = await fixture();
        jest
          .mocked(ai.readPackaging)
          .mockResolvedValueOnce({ status, manualEntryAvailable: true });
        const result = await service.request(f.asn, f.input, ctx());
        expect(result).toMatchObject({
          outcome: 'SUGGESTION',
          suggestion: { state: 'FALLBACK', reason: status },
        });
        await expect(
          service.accept(
            f.asn,
            f.input.operationKey,
            { confirmed: true, lotCode: 'LOT' },
            ctx('receipt_ai.update'),
          ),
        ).rejects.toMatchObject({ code: 'INBOUND.PACKAGING_CONFLICT' });
      },
    );
    it('does not send bytes to AI when verified storage retrieval fails', async () => {
      const f = await fixture();
      readImage.mockRejectedValueOnce(new Error('private storage URL'));
      expect(await service.request(f.asn, f.input, ctx())).toMatchObject({
        suggestion: { state: 'FALLBACK', reason: 'UNAVAILABLE' },
      });
      expect(ai.readPackaging).not.toHaveBeenCalled();
    });
    it('rejects a foreign receipt image and another Staff uploader', async () => {
      const a = await fixture(),
        b = await fixture();
      await expect(
        service.request(a.asn, { ...a.input, evidenceId: b.evidence }, ctx()),
      ).rejects.toMatchObject({ code: 'INBOUND.PACKAGING_NOT_FOUND' });
      await expect(
        service.request(a.asn, a.input, ctx('receipt_ai.create', peer)),
      ).rejects.toMatchObject({ code: 'INBOUND.PACKAGING_NOT_FOUND' });
      expect(ai.readPackaging).not.toHaveBeenCalled();
    });
    it.each(['manager', 'admin', 'otherWarehouse'] as const)(
      'denies raw database-context access for %s',
      async (name) => {
        const f = await fixture();
        const context =
          name === 'otherWarehouse'
            ? ctx('receipt_ai.create', staff, otherWarehouse)
            : ctx('receipt_ai.create', name === 'manager' ? manager : admin);
        await expect(
          service.request(f.asn, f.input, context),
        ).rejects.toBeDefined();
        expect(ai.readPackaging).not.toHaveBeenCalled();
      },
    );
    it('denies another actor reading or accepting an existing suggestion', async () => {
      const f = await fixture();
      await service.request(f.asn, f.input, ctx());
      await expect(
        service.get(f.asn, f.input.operationKey, ctx('receipt_ai.read', peer)),
      ).rejects.toMatchObject({ code: 'INBOUND.PACKAGING_NOT_FOUND' });
      await expect(
        service.accept(
          f.asn,
          f.input.operationKey,
          { confirmed: true, lotCode: 'LOT' },
          ctx('receipt_ai.update', peer),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.PACKAGING_NOT_FOUND' });
    });
    it('rechecks assignment before provider egress and hides data after revoke', async () => {
      const f = await fixture();
      readImage.mockImplementationOnce(async () => {
        await owner.platformUserWarehouse.updateMany({
          where: { platformUserId: staff, warehouseId },
          data: { revokedAt: now },
        });
        return png;
      });
      try {
        await expect(
          service.request(f.asn, f.input, ctx()),
        ).rejects.toMatchObject({ code: 'INBOUND.PACKAGING_NOT_FOUND' });
        expect(ai.readPackaging).not.toHaveBeenCalled();
      } finally {
        await owner.platformUserWarehouse.updateMany({
          where: { platformUserId: staff, warehouseId },
          data: { revokedAt: null },
        });
      }
    });
    it('discards inference when the physical count wins the race', async () => {
      const f = await fixture();
      jest.mocked(ai.readPackaging).mockImplementationOnce(async () => {
        await counts.record(
          f.asn,
          {
            operationKey: randomUUID(),
            expectedVersion: 1,
            inboundLineId: f.line,
            receivedQty: 0,
            lots: [],
          },
          ctx('asn_count.create'),
        );
        return {
          status: 'PENDING',
          inferenceId: randomUUID(),
          model: 'claude-test-pinned',
          requiresHumanReview: true,
          suggestion: { lotText: 'LATE', expiryText: null, confidence: 0.8 },
        };
      });
      await expect(
        service.request(f.asn, f.input, ctx()),
      ).rejects.toMatchObject({ code: 'INBOUND.PACKAGING_STALE' });
      expect(
        await owner.aISuggestion.findUniqueOrThrow({
          where: { id: f.input.operationKey },
        }),
      ).toMatchObject({ status: 'PENDING', modelVersion: 'NOT_INFERRED' });
    });
    it('does not accept invalid dates or bypass normal shelf-life quarantine', async () => {
      const f = await fixture();
      await service.request(f.asn, f.input, ctx());
      await expect(
        service.accept(
          f.asn,
          f.input.operationKey,
          {
            confirmed: true,
            lotCode: 'LOT',
            manufacturedOn: '2026-10-01',
            expiresOn: '2026-02-30',
          },
          ctx('receipt_ai.update'),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.COUNT_INVALID_LOT' });
      expect(
        await service.accept(
          f.asn,
          f.input.operationKey,
          {
            confirmed: true,
            lotCode: 'LOT',
            manufacturedOn: '2026-07-01',
            expiresOn: '2026-10-01',
          },
          ctx('receipt_ai.update'),
        ),
      ).toMatchObject({ accepted: { requiresQuarantine: true } });
    });
    it('does not grant generic AI, parent metadata writes, or deleting suggestion evidence', async () => {
      const f = await fixture();
      await service.request(f.asn, f.input, ctx());
      expect(
        await db.withOrcaContext({ ...ctx(), action: 'ai.read' }, (tx) =>
          tx.aISuggestion.findMany({ where: { id: f.input.operationKey } }),
        ),
      ).toEqual([]);
      await expect(
        db.withOrcaContext(ctx(), (tx) =>
          tx.inboundReceipt.update({
            where: { id: f.receipt },
            data: { version: 999 },
          }),
        ),
      ).rejects.toBeDefined();
      await expect(
        db.withOrcaContext(ctx('receipt_ai.update'), (tx) =>
          tx.aISuggestion.delete({ where: { id: f.input.operationKey } }),
        ),
      ).rejects.toBeDefined();
    });
  },
);
