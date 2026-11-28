import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { type PrismaService, type OrcaRlsContext } from '@orca/db';
import { InventoryClock } from '../adapters/inventory-clock';
import { createInventoryIntegrationPrisma } from '../repositories/integration-prisma.fixture';
import { IntegrationPrincipals } from '../repositories/integration-principals.fixture';
import { AsnArrivalService } from './asn-arrival.service';
import { ReceiptCountService } from './receipt-count.service';
import type { ReceiptCountInput } from '../domain/receipt-count';

function testUrl(name: string) {
  const value = process.env[name];
  if (!value || process.env['ORCA_DISPOSABLE_DB'] !== '1')
    throw new Error('Explicit disposable database required');
  const url = new URL(value);
  if (
    !url.pathname.endsWith('_test') ||
    !['localhost', '127.0.0.1'].includes(url.hostname)
  )
    throw new Error('Only loopback *_test databases');
  return value;
}
function first<T>(rows: readonly T[]): T {
  const row = rows[0];
  if (row === undefined) throw new Error('Expected a test evidence row');
  return row;
}
const enabled = Boolean(
  process.env['INVENTORY_TEST_OWNER_URL'] &&
    process.env['INVENTORY_TEST_APP_URL'],
);
(enabled ? describe : describe.skip)(
  'UC-38 real PostgreSQL physical counts and live RLS',
  () => {
    let owner: PrismaClient,
      app: PrismaService,
      counts: ReceiptCountService,
      arrival: AsnArrivalService,
      principals: IntegrationPrincipals;
    let staff: string, manager: string, seller: string;
    const tenantId = randomUUID(),
      warehouseId = randomUUID(),
      otherWarehouse = randomUUID(),
      productId = randomUUID(),
      expiryProduct = randomUUID();
    const now = new Date('2026-10-11T08:00:00Z');
    const clock: InventoryClock = { now: () => now };
    const context = (
      actor = staff,
      warehouse = warehouseId,
      action: OrcaRlsContext['action'] = 'asn_count.create',
    ): OrcaRlsContext => ({
      actorScope: 'PLATFORM',
      platformUserId: actor,
      warehouseId: warehouse,
      action,
    });
    async function fixture(product: string = productId) {
      const asn = await owner.inboundShipment.create({
        data: {
          tenantId,
          warehouseId,
          asnCode: `COUNT-${randomUUID()}`,
          status: 'SUBMITTED',
          submittedAt: now,
          cartonLabelRefs: [],
          cartonCount: 20,
          createdByUserId: seller,
        },
      });
      const line = await owner.inboundLine.create({
        data: {
          tenantId,
          warehouseId,
          inboundShipmentId: asn.id,
          productId: product,
          lineNo: 1,
          declaredQty: 10,
        },
      });
      const checked = await arrival.checkIn(
        asn.id,
        1,
        context(staff, warehouseId, 'asn_arrival.create'),
      );
      const input: ReceiptCountInput = {
        operationKey: randomUUID(),
        expectedVersion: 1,
        inboundLineId: line.id,
        receivedQty: 7,
        lots: [{ lotCode: `L-${randomUUID()}`, receivedQty: 7 }],
      };
      return { asn, line, receiptId: checked.receiptId, input };
    }
    it('generates and replays a stable internal lot for untracked goods', async () => {
      const base = await owner.product.findUniqueOrThrow({
        where: { id: productId },
      });
      const untracked = await owner.product.create({
        data: { ...base, id: randomUUID(), sku: randomUUID(), trackLot: false },
      });
      const f = await fixture(untracked.id);
      const command = { ...f.input, lots: [] };
      const first = await counts.record(f.asn.id, command, context());
      expect(first.lots).toHaveLength(1);
      expect(first.lots[0]?.lotCode).toBe(`RCV-${command.operationKey}`);
      expect(first.lots[0]?.receivedQty).toBe(7);
      expect(first.lots[0]?.lotCodeSource).toBe('RECEIVING');
      expect(await counts.record(f.asn.id, command, context())).toEqual(first);
      const tracked = await fixture();
      await expect(
        counts.record(
          tracked.asn.id,
          { ...tracked.input, lots: [] },
          context(),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.COUNT_INVALID_LOT' });
    });
    it('rejects missing required manufacture without committing count evidence', async () => {
      const base = await owner.product.findUniqueOrThrow({
        where: { id: productId },
      });
      const controlled = await owner.product.create({
        data: {
          ...base,
          id: randomUUID(),
          sku: randomUUID(),
          manufactureRequired: true,
        },
      });
      const f = await fixture(controlled.id);
      await expect(
        counts.record(f.asn.id, f.input, context()),
      ).rejects.toMatchObject({ code: 'INBOUND.COUNT_INVALID_LOT' });
      expect(
        await owner.receiptCount.count({ where: { receiptId: f.receiptId } }),
      ).toBe(0);
      const result = await counts.record(
        f.asn.id,
        {
          ...f.input,
          lots: [
            {
              ...f.input.lots[0],
              lotCode: 'REQUIRED-MFG',
              receivedQty: 7,
              manufacturedOn: '2026-10-01',
            },
          ],
        },
        context(),
      );
      expect(result.lots[0]?.manufacturedOn).toBe('2026-10-01');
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
      principals = new IntegrationPrincipals(owner);
      await owner.tenant.create({
        data: {
          id: tenantId,
          name: 'Physical count fixture',
          slug: `count-${tenantId}`,
        },
      });
      seller = await principals.sellerUser(tenantId, 'SELLER_OWNER');
      staff = await principals.platformUser('WAREHOUSE_STAFF');
      manager = await principals.platformUser('WAREHOUSE_MANAGER');
      await owner.warehouse.createMany({
        data: [warehouseId, otherWarehouse].map((id) => ({
          id,
          code: `COUNT-${id}`,
          name: 'Physical count warehouse',
          address: 'Test street',
          provinceCode: '01',
          wardCode: '001',
          latitude: 21,
          longitude: 105,
          ownershipScope: 'PLATFORM',
          status: 'ACTIVE',
          dailyCapacity: 1000,
        })),
      });
      await principals.assignWarehouse(staff, warehouseId);
      await principals.assignWarehouse(manager, warehouseId);
      for (const id of [productId, expiryProduct])
        await owner.product.create({
          data: {
            id,
            tenantId,
            sku: `COUNT-${id}`,
            name: 'Count SKU',
            weightG: 100,
            lengthCm: '10',
            widthCm: '10',
            heightCm: '10',
            declaredValue: '10000',
            trackExpiry: id === expiryProduct,
            shelfLifeDays: id === expiryProduct ? 100 : null,
            minInboundShelfLifePct: 50,
          },
        });
      counts = new ReceiptCountService(app, clock);
      arrival = new AsnArrivalService(app, clock);
    });
    afterAll(async () => {
      if (owner) {
        await owner.$transaction([
          owner.outboxEvent.deleteMany({ where: { tenantId } }),
          owner.receivingRecord.deleteMany({ where: { tenantId } }),
          owner.receiptCount.deleteMany({ where: { tenantId } }),
          owner.inboundReceipt.deleteMany({ where: { tenantId } }),
          owner.inboundLine.deleteMany({ where: { tenantId } }),
          owner.inboundShipment.deleteMany({ where: { tenantId } }),
          owner.productLot.deleteMany({ where: { tenantId } }),
          owner.product.deleteMany({ where: { tenantId } }),
        ]);
        await principals?.cleanup();
        await owner.warehouse.deleteMany({
          where: { id: { in: [warehouseId, otherWarehouse] } },
        });
        await owner.tenant.delete({ where: { id: tenantId } });
        await owner.$disconnect();
      }
      await app?.$disconnect();
    });
    it('records actual shortage, physical lots and actor without copying declaration or posting stock', async () => {
      const f = await fixture();
      const result = await counts.record(f.asn.id, f.input, context());
      expect(result).toMatchObject({
        receivedQty: 7,
        receiptVersion: 2,
        lots: [{ receivedQty: 7, quarantinedQty: 0, qcState: 'PENDING' }],
      });
      expect(
        await owner.inboundShipment.findUnique({ where: { id: f.asn.id } }),
      ).toMatchObject({ status: 'RECEIVING', version: 3 });
      expect(
        await owner.inboundReceipt.findUnique({ where: { id: f.receiptId } }),
      ).toMatchObject({ status: 'RECEIVING', version: 2 });
      expect(
        await owner.receivingRecord.findFirst({
          where: { countId: result.id },
        }),
      ).toMatchObject({
        acceptedQty: 0,
        rejectedQty: 0,
        approvedByPlatformUserId: null,
        evidenceKey: null,
        receivedByPlatformUserId: staff,
        receivedAt: now,
      });
      expect(
        await owner.outboxEvent.findMany({ where: { aggregateId: result.id } }),
      ).toMatchObject([
        {
          type: 'receipt.counted',
          ownerScope: 'TENANT',
          tenantId,
          warehouseId,
        },
      ]);
      expect(await owner.inventoryStock.count({ where: { tenantId } })).toBe(0);
      expect(
        await owner.inventoryTransaction.count({ where: { tenantId } }),
      ).toBe(0);
      expect(
        await owner.inventoryReservation.count({ where: { tenantId } }),
      ).toBe(0);
    });
    it('records zero without creating a lot or receiving record', async () => {
      const f = await fixture();
      const before = await owner.productLot.count({ where: { tenantId } });
      const result = await counts.record(
        f.asn.id,
        { ...f.input, receivedQty: 0, lots: [] },
        context(),
      );
      expect(result.receivedQty).toBe(0);
      expect(result.lots).toEqual([]);
      expect(
        await owner.receivingRecord.count({ where: { countId: result.id } }),
      ).toBe(0);
      expect(await owner.productLot.count({ where: { tenantId } })).toBe(
        before,
      );
      const state = await counts.get(
        f.asn.id,
        context(manager, warehouseId, 'asn.read'),
      );
      expect(first(state.lines).count?.receivedQty).toBe(0);
    });
    it('supports over-receipt split across observed lots', async () => {
      const f = await fixture();
      const result = await counts.record(
        f.asn.id,
        {
          ...f.input,
          receivedQty: 12,
          lots: [
            { lotCode: randomUUID(), receivedQty: 5 },
            { lotCode: randomUUID(), receivedQty: 7 },
          ],
        },
        context(),
      );
      expect(result.receivedQty).toBe(12);
      expect(result.lots.map((l) => l.receivedQty).sort()).toEqual([5, 7]);
    });
    it('is durable under ten concurrent retries and changed revision', async () => {
      const f = await fixture();
      const results = await Promise.all(
        Array.from({ length: 10 }, () =>
          counts.record(f.asn.id, f.input, context()),
        ),
      );
      expect(new Set(results.map((r) => r.id)).size).toBe(1);
      expect(
        await counts.record(
          f.asn.id,
          { ...f.input, expectedVersion: 99 },
          context(),
        ),
      ).toEqual(first(results));
      expect(
        await owner.receiptCount.count({ where: { receiptId: f.receiptId } }),
      ).toBe(1);
      expect(
        await owner.outboxEvent.count({
          where: { aggregateId: first(results).id },
        }),
      ).toBe(1);
    });
    it('rejects changed replay data and a second initial count', async () => {
      const f = await fixture();
      await counts.record(f.asn.id, f.input, context());
      await expect(
        counts.record(
          f.asn.id,
          {
            ...f.input,
            receivedQty: 8,
            lots: [{ ...first(f.input.lots), receivedQty: 8 }],
          },
          context(),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.COUNT_KEY_CONFLICT' });
      await expect(
        counts.record(
          f.asn.id,
          { ...f.input, operationKey: randomUUID(), expectedVersion: 2 },
          context(),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.COUNT_ALREADY_COUNTED' });
    });
    it('serializes competing line revisions and preserves the unsuccessful line', async () => {
      const f = await fixture();
      const second = await owner.inboundLine.create({
        data: {
          tenantId,
          warehouseId,
          inboundShipmentId: f.asn.id,
          productId: expiryProduct,
          lineNo: 2,
          declaredQty: 10,
        },
      });
      const inputs = [
        f.input,
        {
          ...f.input,
          operationKey: randomUUID(),
          inboundLineId: second.id,
          lots: [
            { lotCode: randomUUID(), receivedQty: 7, expiresOn: '2027-01-01' },
          ],
        },
      ];
      const results = await Promise.allSettled(
        inputs.map((input) => counts.record(f.asn.id, input, context())),
      );
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(results.find((r) => r.status === 'rejected')).toMatchObject({
        reason: { code: 'INBOUND.COUNT_STALE' },
      });
      const retry = inputs[results.findIndex((r) => r.status === 'rejected')];
      if (!retry) throw new Error('Expected one stale line');
      await counts.record(
        f.asn.id,
        { ...retry, expectedVersion: 2 },
        context(),
      );
      expect(
        await owner.receiptCount.count({ where: { receiptId: f.receiptId } }),
      ).toBe(2);
    });
    it.each(['2026-11-29', '2026-10-11'])(
      'quarantines expiry %s using warehouse date and SKU duration',
      async (expiresOn) => {
        const f = await fixture(expiryProduct);
        const result = await counts.record(
          f.asn.id,
          { ...f.input, lots: [{ ...first(f.input.lots), expiresOn }] },
          context(),
        );
        expect(first(result.lots)).toMatchObject({
          expiresOn,
          quarantinedQty: 7,
          lotStatus: expiresOn === '2026-10-11' ? 'EXPIRED' : 'QUARANTINE',
          qcState: 'PENDING',
        });
      },
    );
    it('accepts the exact 50 percent expiry boundary without accepting stock', async () => {
      const f = await fixture(expiryProduct);
      const result = await counts.record(
        f.asn.id,
        {
          ...f.input,
          lots: [{ ...first(f.input.lots), expiresOn: '2026-11-30' }],
        },
        context(),
      );
      expect(first(result.lots)).toMatchObject({
        quarantinedQty: 0,
        lotStatus: 'SELLABLE',
        qcState: 'PENDING',
      });
      expect(await owner.inventoryStock.count({ where: { tenantId } })).toBe(0);
    });
    it('rejects missing expiry before creating any count evidence', async () => {
      const f = await fixture(expiryProduct);
      await expect(
        counts.record(f.asn.id, f.input, context()),
      ).rejects.toMatchObject({ code: 'INBOUND.COUNT_INVALID_LOT' });
      expect(
        await owner.receiptCount.count({ where: { receiptId: f.receiptId } }),
      ).toBe(0);
      expect(
        await owner.inboundReceipt.findUnique({ where: { id: f.receiptId } }),
      ).toMatchObject({ version: 1 });
    });
    it('keeps recalled lot blocked and refuses to edit its dates', async () => {
      const f = await fixture(expiryProduct);
      const lot = await owner.productLot.create({
        data: {
          tenantId,
          productId: expiryProduct,
          lotCode: first(f.input.lots).lotCode!,
          expiresOn: new Date('2027-01-01'),
          status: 'RECALLED',
          recallReason: 'Synthetic recall',
          recalledAt: now,
          firstReceivedAt: now,
        },
      });
      await expect(
        counts.record(
          f.asn.id,
          {
            ...f.input,
            lots: [{ ...first(f.input.lots), expiresOn: '2027-01-02' }],
          },
          context(),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.COUNT_LOT_CONFLICT' });
      const result = await counts.record(
        f.asn.id,
        {
          ...f.input,
          lots: [{ ...first(f.input.lots), expiresOn: '2027-01-01' }],
        },
        context(),
      );
      expect(first(result.lots)).toMatchObject({
        lotId: lot.id,
        lotStatus: 'RECALLED',
        quarantinedQty: 7,
      });
      expect(
        await owner.productLot.findUnique({ where: { id: lot.id } }),
      ).toMatchObject({
        status: 'RECALLED',
        version: 1,
        expiresOn: lot.expiresOn,
      });
    });
    it('rejects a line from another ASN and an unassigned warehouse', async () => {
      const f = await fixture(),
        other = await fixture();
      await expect(
        counts.record(
          f.asn.id,
          { ...f.input, inboundLineId: other.line.id },
          context(),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.COUNT_NOT_FOUND' });
      await expect(
        counts.record(f.asn.id, f.input, context(staff, otherWarehouse)),
      ).rejects.toMatchObject({ code: 'INBOUND.COUNT_NOT_FOUND' });
    });
    it('denies Manager writes but permits an allowlisted receipt read', async () => {
      const barcode = '0012345678905';
      const base = await owner.product.findUniqueOrThrow({
        where: { id: productId },
      });
      const scannedProduct = await owner.product.create({
        data: { ...base, id: randomUUID(), sku: randomUUID(), barcode },
      });
      const f = await fixture(scannedProduct.id);
      await expect(
        counts.record(f.asn.id, f.input, context(manager)),
      ).rejects.toMatchObject({ code: 'INBOUND.COUNT_NOT_FOUND' });
      const state = await counts.get(
        f.asn.id,
        context(manager, warehouseId, 'asn.read'),
      );
      expect(first(state.lines).count).toBeNull();
      expect(state.cartonCount).toBe(20);
      expect(first(state.lines).declaredQty).toBe(10);
      expect(first(state.lines).barcode).toBe(barcode);
      expect(Object.keys(first(state.lines)).sort()).toEqual([
        'barcode',
        'count',
        'declaredQty',
        'id',
        'lineNo',
        'manufactureRequired',
        'minInboundShelfLifePct',
        'productName',
        'shelfLifeDays',
        'sku',
        'trackExpiry',
        'trackLot',
      ]);
    });
    it('rechecks a revoked assignment before replaying a previously saved count', async () => {
      const f = await fixture();
      await counts.record(f.asn.id, f.input, context());
      await owner.platformUserWarehouse.updateMany({
        where: { platformUserId: staff, warehouseId },
        data: { revokedAt: now },
      });
      try {
        await expect(
          counts.record(f.asn.id, f.input, context()),
        ).rejects.toMatchObject({ code: 'INBOUND.COUNT_NOT_FOUND' });
      } finally {
        await owner.platformUserWarehouse.updateMany({
          where: { platformUserId: staff, warehouseId },
          data: { revokedAt: null },
        });
      }
    });
    it('prevents forged QC approval and changes to observed quantities through the count action', async () => {
      const f = await fixture();
      const result = await counts.record(f.asn.id, f.input, context());
      await expect(
        app.withOrcaContext(context(), (tx) =>
          tx.receivingRecord.update({
            where: { id: first(result.lots).recordId },
            data: {
              qcState: 'APPROVED',
              approvedByPlatformUserId: staff,
              acceptedQty: 7,
            },
          }),
        ),
      ).rejects.toBeDefined();
      await expect(
        app.withOrcaContext(context(), (tx) =>
          tx.receiptCount.update({
            where: { id: result.id },
            data: { receivedQty: 10 },
          }),
        ),
      ).rejects.toBeDefined();
      await expect(
        owner.receivingRecord.update({
          where: { id: first(result.lots).recordId },
          data: { receivedQty: 10 },
        }),
      ).rejects.toBeDefined();
      expect(
        await owner.receivingRecord.findUnique({
          where: { id: first(result.lots).recordId },
        }),
      ).toMatchObject({ receivedQty: 7, acceptedQty: 0, qcState: 'PENDING' });
    });
    it('rejects an incomplete direct count transaction at commit', async () => {
      const f = await fixture();
      await expect(
        app.withOrcaContext(context(), async (tx) => {
          await tx.receiptCount.create({
            data: {
              tenantId,
              warehouseId,
              receiptId: f.receiptId,
              inboundLineId: f.line.id,
              receivedQty: 7,
              operationKey: randomUUID(),
              payloadHash: 'a'.repeat(64),
              countedByPlatformUserId: staff,
              countedAt: now,
              receiptVersion: 2,
            },
          });
        }),
      ).rejects.toBeDefined();
      expect(
        await owner.receiptCount.count({ where: { receiptId: f.receiptId } }),
      ).toBe(0);
    });
    it('uses warehouse midnight rather than the server UTC date', async () => {
      const f = await fixture(expiryProduct);
      const late = new ReceiptCountService(app, {
        now: () => new Date('2026-10-11T18:00:00Z'),
      });
      const result = await late.record(
        f.asn.id,
        {
          ...f.input,
          lots: [{ ...first(f.input.lots), expiresOn: '2026-11-30' }],
        },
        context(),
      );
      expect(first(result.lots).quarantinedQty).toBe(7);
    });
    it('replays existing evidence after receipt completion but rejects a new count', async () => {
      const f = await fixture();
      const saved = await counts.record(f.asn.id, f.input, context());
      await owner.inboundReceipt.update({
        where: { id: f.receiptId },
        data: { status: 'COMPLETED', completedAt: now },
      });
      await owner.inboundShipment.update({
        where: { id: f.asn.id },
        data: { status: 'COMPLETED' },
      });
      expect(await counts.record(f.asn.id, f.input, context())).toEqual(saved);
      await expect(
        counts.record(
          f.asn.id,
          { ...f.input, operationKey: randomUUID(), expectedVersion: 2 },
          context(),
        ),
      ).rejects.toMatchObject({ code: 'INBOUND.COUNT_INVALID_STATE' });
    });
    it('rolls back count, new lot, ASN revision and receipt revision if audit insertion fails', async () => {
      const f = await fixture();
      const name = `count_fail_${tenantId.replaceAll('-', '')}`;
      // Test-only owner DDL is scoped to this synthetic tenant and removed in finally.
      await owner.$executeRawUnsafe(
        `CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.tenant_id='${tenantId}'::uuid AND NEW.type='receipt.counted' THEN RAISE EXCEPTION 'synthetic audit failure'; END IF; RETURN NEW; END $$`,
      );
      await owner.$executeRawUnsafe(
        `CREATE TRIGGER ${name} BEFORE INSERT ON outbox_events FOR EACH ROW EXECUTE FUNCTION ${name}()`,
      );
      try {
        await expect(
          counts.record(f.asn.id, f.input, context()),
        ).rejects.toBeDefined();
        expect(
          await owner.receiptCount.count({ where: { receiptId: f.receiptId } }),
        ).toBe(0);
        expect(
          await owner.productLot.count({
            where: { tenantId, lotCode: first(f.input.lots).lotCode },
          }),
        ).toBe(0);
        expect(
          await owner.inboundShipment.findUnique({ where: { id: f.asn.id } }),
        ).toMatchObject({ status: 'ARRIVED', version: 2 });
        expect(
          await owner.inboundReceipt.findUnique({ where: { id: f.receiptId } }),
        ).toMatchObject({ version: 1 });
      } finally {
        await owner.$executeRawUnsafe(`DROP TRIGGER ${name} ON outbox_events`);
        await owner.$executeRawUnsafe(`DROP FUNCTION ${name}()`);
      }
    });
  },
);
