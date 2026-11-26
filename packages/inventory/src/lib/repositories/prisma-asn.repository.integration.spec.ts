import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { PrismaService, type OrcaRlsContext } from '@orca/db';
import { PrismaAsnRepository } from './prisma-asn.repository';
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
      app = new PrismaService({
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
  },
);
