import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { PrismaService, type OrcaRlsContext } from '@smartchain/db';
import { PrismaInventoryStockRepository } from './prisma-inventory-stock.repository';
const run = process.env['ORCA_DB_TEST_APP_URL'] ? describe : describe.skip;
run('Warehouse downtime in the existing grouped stock summary', () => {
  let app: PrismaService;
  let owner: PrismaService;
  let repo: PrismaInventoryStockRepository;
  const ids: string[] = [];
  const tenantId = '00000100-0000-0000-0000-000000000001';
  const context: OrcaRlsContext = {
    actorScope: 'TENANT',
    tenantId,
    sellerUserId: '00000200-0000-0000-0000-000000000001',
    action: 'inventory.read',
  };
  beforeAll(() => {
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
    app = new PrismaService({ datasources: { db: { url: url.toString() } } });
    owner = new PrismaService({
      datasources: { db: { url: other.toString() } },
    });
    repo = new PrismaInventoryStockRepository(app);
  });
  afterAll(async () => {
    await owner?.warehouseBlackout.deleteMany({ where: { id: { in: ids } } });
    await app?.$disconnect();
    await owner?.$disconnect();
  });
  it('preserves physical stock visibility while excluding current, but not future or ended, downtime', async () => {
    const before = await repo.summarize(tenantId, context);
    expect(before.availableUnits).toBeGreaterThan(0);
    const stock = await repo.list(tenantId, { limit: 100 }, context);
    const future = await owner.warehouseBlackout.create({
      data: {
        warehouseId: '00000400-0000-0000-0000-000000000001',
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
        warehouseId: '00000400-0000-0000-0000-000000000001',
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
