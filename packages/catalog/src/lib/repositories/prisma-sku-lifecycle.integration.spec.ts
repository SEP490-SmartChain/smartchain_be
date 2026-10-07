import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { PrismaService, type OrcaDatabaseContext } from '@smartchain/db';
import { PrismaProductRepository } from './prisma-product.repository';

const runPostgres = process.env['ORCA_DB_TEST_APP_URL']
  ? describe
  : describe.skip;
const tenantId = '00000100-0000-0000-0000-000000000001';
const warehouseId = '00000400-0000-0000-0000-000000000001';
const actor: OrcaDatabaseContext = {
  actorScope: 'TENANT',
  tenantId,
  sellerUserId: '00000200-0000-0000-0000-000000000001',
  action: 'catalog.update',
};
const admin: OrcaDatabaseContext = {
  actorScope: 'PLATFORM',
  platformUserId: '00000300-0000-0000-0000-000000000001',
  action: 'outbox.read',
};

runPostgres('SKU lifecycle with restricted PostgreSQL', () => {
  let db: PrismaService;
  let products: PrismaProductRepository;
  const createdIds: string[] = [];
  beforeAll(() => {
    const url = new URL(process.env['ORCA_DB_TEST_APP_URL'] ?? '');
    if (
      !url.pathname.endsWith('_test') ||
      !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    )
      throw new Error('Only disposable loopback test databases are allowed');
    db = new PrismaService({ datasources: { db: { url: url.toString() } } });
    products = new PrismaProductRepository(db);
  });
  afterAll(async () => {
    for (const id of createdIds) {
      const current = await db.withTenant(tenantId, (tx) =>
        tx.product.findUniqueOrThrow({ where: { id } }),
      );
      await products.deactivate(actor, id, {
        reason: 'Synthetic test cleanup',
        expectedUpdatedAt: current.updatedAt,
      });
    }
    await db?.$disconnect();
  });
  async function create() {
    const result = await products.create(tenantId, {
      sku: `LC-${randomUUID()}`,
      name: 'Synthetic lifecycle SKU',
      weightG: 100,
      lengthCm: 1,
      widthCm: 2,
      heightCm: 3,
      declaredValue: 0,
      barcode: '001234',
      declaredCostVnd: '99999999999999999999',
      trackLot: true,
      trackExpiry: false,
      shelfLifeDays: null,
      minInboundShelfLifePct: 50,
      minOutboundDays: 30,
      nearExpiryDays: 30,
    });
    createdIds.push(result.product.id);
    return result.product;
  }
  const events = (id: string) =>
    db.withOrcaActor(admin, (tx) =>
      tx.outboxEvent.findMany({
        where: { aggregateId: id, type: 'product.deactivated' },
      }),
    );
  it('returns only own seller aggregates and denies direct Seller Staff access', async () => {
    expect(
      await products.outstanding(
        { ...actor, action: 'catalog.read' },
        '00000500-0000-0000-0000-000000000001',
      ),
    ).toEqual({ stockUnits: 15, openOrders: 0 });
    expect(
      await products.outstanding(
        { ...actor, action: 'catalog.read' },
        '00000500-0000-0000-0000-000000000002',
      ),
    ).toBeNull();
    await expect(
      db.withOrcaActor(
        {
          ...actor,
          sellerUserId: '00000200-0000-0000-0000-000000000002',
          action: 'catalog.read',
        },
        (tx) =>
          tx.$queryRaw`SELECT * FROM orca_product_outstanding('00000500-0000-0000-0000-000000000001'::uuid)`,
      ),
    ).rejects.toBeDefined();
  });
  it('rejects stale deactivation, retains ASN history, blocks new intake and audits one retry-safe transition', async () => {
    const product = await create();
    expect(product.barcode).toBe('001234');
    expect(product.declaredCostVnd).toBe('99999999999999999999');
    const asn = await db.withOrcaActor(
      { ...actor, action: 'asn.create' },
      (tx) =>
        tx.inboundShipment.create({
          data: {
            tenantId,
            warehouseId,
            asnCode: randomUUID(),
            status: 'DRAFT',
            cartonLabelRefs: [],
            createdByUserId: actor.sellerUserId,
          },
        }),
    );
    const line = await db.withOrcaActor(
      { ...actor, action: 'asn.create' },
      (tx) =>
        tx.inboundLine.create({
          data: {
            tenantId,
            warehouseId,
            inboundShipmentId: asn.id,
            productId: product.id,
            declaredQty: 1,
            lineNo: 1,
          },
        }),
    );
    await expect(
      products.deactivate(actor, product.id, {
        reason: 'Discontinued',
        expectedUpdatedAt: new Date('2000-01-01T00:00:00Z'),
      }),
    ).rejects.toMatchObject({ code: 'CATALOG.PRODUCT_MODIFIED_CONCURRENTLY' });
    expect(await events(product.id)).toHaveLength(0);
    const command = {
      reason: 'Discontinued',
      expectedUpdatedAt: product.updatedAt,
    };
    expect(
      (await products.deactivate(actor, product.id, command))?.product.isActive,
    ).toBe(false);
    expect(
      (await products.deactivate(actor, product.id, command))?.product.isActive,
    ).toBe(false);
    await expect(
      db.withOrcaActor({ ...actor, action: 'asn.update' }, (tx) =>
        tx.inboundShipment.update({
          where: { id: asn.id },
          data: { status: 'SUBMITTED', submittedAt: new Date() },
        }),
      ),
    ).rejects.toBeDefined();
    expect(await events(product.id)).toHaveLength(1);
    expect((await events(product.id))[0]?.payload).toMatchObject({
      actorUserId: actor.sellerUserId,
      reason: command.reason,
    });
    const retained = await db.withOrcaActor(
      { ...actor, action: 'asn.read' },
      (tx) => tx.inboundLine.findUnique({ where: { id: line.id } }),
    );
    expect(retained).toMatchObject({
      id: line.id,
      productId: product.id,
      declaredQty: 1,
    });
    await expect(
      db.withOrcaActor({ ...actor, action: 'asn.create' }, (tx) =>
        tx.inboundLine.create({
          data: {
            tenantId,
            warehouseId,
            inboundShipmentId: asn.id,
            productId: product.id,
            declaredQty: 2,
            lineNo: 2,
          },
        }),
      ),
    ).rejects.toBeDefined();
    expect(
      await db.withOrcaActor({ ...actor, action: 'asn.update' }, (tx) =>
        tx.inboundLine.update({
          where: { id: line.id },
          data: { declaredQty: 2 },
        }),
      ),
    ).toMatchObject({ declaredQty: 2 });
  });
  it('denies bypass through generic catalog update or a raw tenant-only update', async () => {
    const product = await create();
    await expect(
      products.update(tenantId, {
        id: product.id,
        expectedUpdatedAt: product.updatedAt,
        changes: {
          name: product.name,
          weightG: 100,
          lengthCm: 1,
          widthCm: 2,
          heightCm: 3,
          declaredValue: 0,
          isActive: false,
        },
      }),
    ).rejects.toMatchObject({ code: 'CATALOG.DEACTIVATION_REQUIRED' });
    await expect(
      db.withTenant(tenantId, (tx) =>
        tx.product.update({
          where: { id: product.id },
          data: { isActive: false },
        }),
      ),
    ).rejects.toBeDefined();
    expect(await events(product.id)).toHaveLength(0);
    expect(
      (await products.list(tenantId, { limit: 10, search: product.sku }))
        .items[0]?.isActive,
    ).toBe(true);
  });
});
