import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '@smartchain/db';
import { PrismaAuthRepository } from './prisma-auth.repository';
const run = process.env['ORCA_DB_TEST_APP_URL'] ? describe : describe.skip;
run('Live warehouse assignment in authenticated platform sessions', () => {
  let app: PrismaService;
  let owner: PrismaService;
  let repository: PrismaAuthRepository;
  let sessionId: string;
  let assignmentId: string;
  const managerId = '00000300-0000-4000-8000-000000000099';
  const warehouseId = '00000400-0000-4000-8000-000000000091';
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
      throw new Error('Only matching disposable loopback databases');
    app = new PrismaService({ datasources: { db: { url: url.toString() } } });
    owner = new PrismaService({
      datasources: { db: { url: other.toString() } },
    });
    repository = new PrismaAuthRepository(app);
    sessionId = randomUUID();
    await owner.refreshToken.create({
      data: {
        id: sessionId,
        platformUserId: managerId,
        tokenHash: `synthetic-${sessionId}`,
        expiresAt: new Date(Date.now() + 3600000),
      },
    });
    assignmentId = (
      await owner.platformUserWarehouse.create({
        data: { platformUserId: managerId, warehouseId },
      })
    ).id;
  });
  afterAll(async () => {
    if (sessionId)
      await owner.refreshToken.deleteMany({ where: { id: sessionId } });
    if (assignmentId)
      await owner.platformUserWarehouse.deleteMany({
        where: { id: assignmentId },
      });
    await app?.$disconnect();
    await owner?.$disconnect();
  });
  it('reads current assignments under restricted app_user and stops granting a revoked assignment', async () => {
    const principal = { userId: managerId, tenantId: null };
    const first = await repository.findSession(
      principal,
      sessionId,
      new Date(),
    );
    expect(first.user.roles).toContain('WAREHOUSE_MANAGER');
    expect(first.user.warehouseIds).toContain(warehouseId);
    await owner.platformUserWarehouse.update({
      where: { id: assignmentId },
      data: { revokedAt: new Date() },
    });
    const next = await repository.findSession(principal, sessionId, new Date());
    expect(next.user.warehouseIds).not.toContain(warehouseId);
    expect(next.user.warehouseIds).toContain(
      '00000400-0000-0000-0000-000000000001',
    );
  });
});
