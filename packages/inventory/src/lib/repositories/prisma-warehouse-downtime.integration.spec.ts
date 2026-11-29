import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { PrismaService, type OrcaRlsContext } from '@orca/db';
import { PrismaInventoryStockRepository } from './prisma-inventory-stock.repository';
import { createInventoryIntegrationPrisma } from './integration-prisma.fixture';
import { IntegrationPrincipals } from './integration-principals.fixture';
const run = process.env['ORCA_DB_TEST_APP_URL'] ? describe : describe.skip;
run('Warehouse downtime in the existing grouped stock summary', () => {
  let app: PrismaService;
  let owner: PrismaService;
  let repo: PrismaInventoryStockRepository;
  let principals: IntegrationPrincipals;
  const ids: string[] = [];
  const tenantId = randomUUID();
  const warehouseId = randomUUID();
  const productId = randomUUID();
  let context: OrcaRlsContext;
  beforeAll(async () => {
    const url = new URL(process.env['ORCA_DB_TEST_APP_URL'] ?? '');
    const other = new URL(process.env['ORCA_DB_TEST_OWNER_URL'] ?? '');
    if (
      !url.pathname.endsWith('_test') ||
      !['localhost', '127.0.0.1'].includes(url.hostname) ||
      url.host !== other.host ||
      url.pathname !== other.pathname ||
      other.username !== 'postgres'
    )
      throw new Error('Only disposable loopback tests');
    app = createInventoryIntegrationPrisma({
      datasources: { db: { url: url.toString() } },
    });
    owner = new PrismaService({
      datasources: { db: { url: other.toString() } },
    });
    const [role] = await app.$queryRaw<
      { rolsuper: boolean; rolbypassrls: boolean }[]
    >`SELECT rolsuper,rolbypassrls FROM pg_roles WHERE rolname=current_user`;
    expect(role).toEqual({ rolsuper: false, rolbypassrls: false });
    await owner.tenant.create({
      data: {
        id: tenantId,
        name: 'Synthetic downtime seller',
        slug: `downtime-${tenantId}`,
      },
    });
    principals = new IntegrationPrincipals(owner);
    context = {
      actorScope: 'TENANT',
      tenantId,
      sellerUserId: await principals.sellerUser(tenantId, 'SELLER_OWNER'),
      action: 'inventory.read',
    };
    await owner.warehouse.create({
      data: {
        id: warehouseId,
        code: `DT-${warehouseId}`,
        name: 'Synthetic downtime warehouse',
        address: 'Synthetic address',
        provinceCode: '01',
        wardCode: '00001',
        latitude: 21,
        longitude: 105,
        dailyCapacity: 100,
        ownershipScope: 'PLATFORM',
        status: 'ACTIVE',
        operatingStartMinute: 0,
        operatingEndMinute: 1440,
      },
    });
    await owner.product.create({
      data: {
        id: productId,
        tenantId,
        sku: `DT-${productId}`,
        name: 'Synthetic downtime SKU',
        weightG: 100,
        lengthCm: 10,
        widthCm: 10,
        heightCm: 10,
        declaredValue: '1000',
        trackExpiry: false,
      },
    });
    const zone = await owner.warehouseZone.create({
      data: {
        warehouseId,
        code: 'STORAGE',
        zoneType: 'STORAGE',
        isActive: true,
      },
    });
    const bin = await owner.binLocation.create({
      data: {
        warehouseId,
        zoneId: zone.id,
        code: 'DT-BIN',
        barcode: `DT-${warehouseId}`,
        maxWeightG: 100000n,
        maxVolumeM3: '1',
        isActive: true,
      },
    });
    const lot = await owner.productLot.create({
      data: {
        tenantId,
        productId,
        lotCode: 'DT-LOT',
        status: 'SELLABLE',
        firstReceivedAt: new Date(),
      },
    });
    await owner.inventoryStock.create({
      data: {
        tenantId,
        warehouseId,
        productId,
        lotId: lot.id,
        binId: bin.id,
        positionKind: 'LOT_BIN',
        stockState: 'SELLABLE',
        onHandQty: 10,
        reservedQty: 2,
        unitWeightG: 100,
        unitVolumeM3: '0.001',
      },
    });
    repo = new PrismaInventoryStockRepository(app);
  });
  afterAll(async () => {
    await owner?.warehouseBlackout.deleteMany({ where: { id: { in: ids } } });
    if (owner) {
      await owner.inventoryStock.deleteMany({ where: { tenantId } });
      await owner.binOccupancy.deleteMany({ where: { warehouseId } });
      await owner.binLocation.deleteMany({ where: { warehouseId } });
      await owner.warehouseZone.deleteMany({ where: { warehouseId } });
      await owner.productLot.deleteMany({ where: { tenantId } });
      await owner.product.deleteMany({ where: { tenantId } });
      await principals?.cleanup();
      await owner.warehouse.deleteMany({ where: { id: warehouseId } });
      await owner.tenant.deleteMany({ where: { id: tenantId } });
    }
    await app?.$disconnect();
    await owner?.$disconnect();
  });
  it('preserves physical stock visibility while excluding current, but not future or ended, downtime', async () => {
    const before = await repo.summarize(tenantId, context);
    expect(before).toMatchObject({ totalSkus: 1, availableUnits: 8 });
    const stock = await repo.list(tenantId, { limit: 100 }, context);
    const future = await owner.warehouseBlackout.create({
      data: {
        warehouseId,
        reason: 'Future maintenance',
        operationKey: randomUUID(),
        startAt: new Date(Date.now() + 3600000),
        endAt: new Date(Date.now() + 7200000),
      },
    });
    ids.push(future.id);
    expect(await repo.summarize(tenantId, context)).toEqual(before);
    const now = await owner.warehouseBlackout.create({
      data: {
        warehouseId,
        reason: 'Current maintenance',
        operationKey: randomUUID(),
        startAt: new Date(Date.now() - 60000),
        endAt: new Date(Date.now() + 60000),
      },
    });
    ids.push(now.id);
    const paused = await repo.summarize(tenantId, context);
    expect(paused.totalSkus).toBe(before.totalSkus);
    expect(paused.availableUnits).toBeLessThan(before.availableUnits);
    expect(await repo.list(tenantId, { limit: 100 }, context)).toEqual(stock);
    await owner.warehouseBlackout.update({
      where: { id: now.id },
      data: {
        startAt: new Date(Date.now() - 120000),
        endAt: new Date(Date.now() - 60000),
      },
    });
    expect(await repo.summarize(tenantId, context)).toEqual(before);
  });
});
