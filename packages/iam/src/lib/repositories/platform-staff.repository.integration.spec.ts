import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import * as argon2 from 'argon2';
import { PrismaService } from '@smartchain/db';
import type { AuthPrincipal } from '../domain/auth.types';
import { PlatformStaffRepository } from './platform-staff.repository';
import { PrismaAuthRepository } from './prisma-auth.repository';

function testUrl(name: string): string {
  const value = process.env[name];
  if (
    process.env['ORCA_DISPOSABLE_DB'] !== '1' ||
    !value ||
    !new URL(value).pathname.endsWith('_test')
  )
    throw new Error('Dedicated disposable *_test database is required');
  return value;
}
describe('PlatformStaffRepository integration with application RLS', () => {
  let owner: PrismaClient;
  let db: PrismaService;
  let repository: PlatformStaffRepository;
  let admin: AuthPrincipal;
  let managerId: string;
  let warehouseId: string;
  const now = new Date('2026-10-06T00:00:00Z');
  beforeAll(() => {
    owner = new PrismaClient({
      datasources: { db: { url: testUrl('AUTH_TEST_OWNER_URL') } },
    });
    db = new PrismaService({
      datasources: { db: { url: testUrl('AUTH_TEST_APP_URL') } },
    });
    repository = new PlatformStaffRepository(db);
  });
  afterAll(async () => {
    await db.$disconnect();
    await owner.$disconnect();
  });
  beforeEach(async () => {
    const adminId = randomUUID();
    managerId = randomUUID();
    warehouseId = `a${randomUUID().slice(1)}`;
    for (const [id, code] of [
      [adminId, 'ORCA_ADMIN'],
      [managerId, 'WAREHOUSE_MANAGER'],
    ] as const) {
      const role = await owner.role.findFirstOrThrow({
        where: { code, deletedAt: null },
      });
      await owner.platformUser.create({
        data: {
          id,
          email: `${id}@example.test`,
          fullName: code,
          passwordHash: 'synthetic-fixture-hash',
        },
      });
      await owner.platformUserRole.create({
        data: { platformUserId: id, roleId: role.id },
      });
    }
    await owner.warehouse.create({
      data: {
        id: warehouseId,
        ownershipScope: 'PLATFORM',
        tenantId: null,
        code: randomUUID(),
        name: 'Disposable hub',
        address: 'Synthetic',
        provinceCode: '01',
        wardCode: '00001',
        latitude: 0,
        longitude: 0,
        dailyCapacity: 100,
      },
    });
    admin = {
      userId: adminId,
      tenantId: null,
      actorScope: 'PLATFORM',
      roles: ['ORCA_ADMIN'],
      permissions: [],
      email: `${adminId}@example.test`,
      fullName: 'Admin',
      phone: null,
      avatarUrl: null,
      sessionId: randomUUID(),
    };
  });
  it('preserves assignment history, serializes replacement and creates one audit per effect', async () => {
    await repository.replace(admin, managerId, [warehouseId], now);
    await repository.replace(admin, managerId, [warehouseId], now);
    expect(
      await owner.outboxEvent.count({ where: { aggregateId: managerId } }),
    ).toBe(1);
    expect(
      await owner.platformUserWarehouse.count({
        where: { platformUserId: managerId, revokedAt: null },
      }),
    ).toBe(1);
    await repository.replace(admin, managerId, [], now);
    expect(
      await owner.platformUserWarehouse.count({
        where: { platformUserId: managerId, revokedAt: now },
      }),
    ).toBe(1);
    await Promise.all([
      repository.replace(admin, managerId, [warehouseId], now),
      repository.replace(admin, managerId, [warehouseId], now),
    ]);
    expect(
      await owner.platformUserWarehouse.count({
        where: { platformUserId: managerId, revokedAt: null },
      }),
    ).toBe(1);
    expect(
      await owner.platformUserWarehouse.count({
        where: { platformUserId: managerId },
      }),
    ).toBe(2);
    expect(
      await owner.outboxEvent.count({
        where: {
          aggregateId: managerId,
          ownerScope: 'PLATFORM',
          tenantId: null,
        },
      }),
    ).toBe(3);
  });
  it('reloads assignments using the same active session after revoke', async () => {
    const auth = new PrismaAuthRepository(db);
    const sessionId = randomUUID();
    const session = {
      id: sessionId,
      tokenHash: `synthetic-session-${sessionId}`,
      expiresAt: new Date('2030-01-01'),
      rememberSession: false,
    };
    await auth.createSession(
      { userId: managerId, tenantId: null },
      session,
      now,
    );
    await repository.replace(admin, managerId, [warehouseId], now);
    expect(
      (
        await auth.findSession(
          { userId: managerId, tenantId: null },
          session.id,
          now,
        )
      ).user.warehouseIds,
    ).toEqual([warehouseId]);
    await repository.replace(admin, managerId, [], now);
    expect(
      (
        await auth.findSession(
          { userId: managerId, tenantId: null },
          session.id,
          now,
        )
      ).user.warehouseIds,
    ).toEqual([]);
  });
  it('returns canonical UUIDs and creates one grant and audit when casing changes on retry', async () => {
    const first = await repository.replace(
      admin,
      managerId,
      [warehouseId.toUpperCase()],
      now,
    );
    const repeated = await repository.replace(
      admin,
      managerId,
      [warehouseId],
      now,
    );
    const uppercaseRetry = await repository.replace(
      admin,
      managerId,
      [warehouseId.toUpperCase()],
      now,
    );

    expect(first.warehouseIds).toEqual([warehouseId]);
    expect(repeated).toEqual(first);
    expect(uppercaseRetry).toEqual(first);
    expect(
      await owner.platformUserWarehouse.count({
        where: { platformUserId: managerId },
      }),
    ).toBe(1);
    expect(
      await owner.outboxEvent.count({ where: { aggregateId: managerId } }),
    ).toBe(1);
  });
  it('rolls back invalid warehouse selection without changing assignments or outbox', async () => {
    await repository.replace(admin, managerId, [warehouseId], now);
    await expect(
      repository.replace(admin, managerId, [randomUUID()], now),
    ).rejects.toMatchObject({ code: 'IAM.INVALID_WAREHOUSE_ASSIGNMENT' });
    expect(
      await owner.platformUserWarehouse.count({
        where: { platformUserId: managerId, warehouseId, revokedAt: null },
      }),
    ).toBe(1);
    expect(
      await owner.outboxEvent.count({ where: { aggregateId: managerId } }),
    ).toBe(1);
    await expect(
      repository.replace(admin, randomUUID(), [], now),
    ).rejects.toMatchObject({ code: 'IAM.PLATFORM_STAFF_NOT_FOUND' });
  });
  it('returns only safe staff fields and only active platform warehouse options', async () => {
    const staff = (
      await repository.list(admin, {
        limit: 100,
        cursor: undefined,
        search: managerId,
      })
    ).items;
    expect(staff).toHaveLength(1);
    expect(Object.keys(staff[0] ?? {}).sort()).toEqual([
      'email',
      'fullName',
      'userId',
      'warehouseIds',
    ]);
    const warehouse = await owner.warehouse.findUniqueOrThrow({
      where: { id: warehouseId },
    });
    expect(
      (
        await repository.warehouseOptions(admin, {
          limit: 100,
          cursor: undefined,
          search: warehouse.code,
        })
      ).items,
    ).toEqual([
      { id: warehouseId, code: warehouse.code, name: warehouse.name },
    ]);
    await owner.warehouse.update({
      where: { id: warehouseId },
      data: { status: 'INACTIVE' },
    });
    expect(
      (
        await repository.warehouseOptions(admin, {
          limit: 100,
          cursor: undefined,
          search: warehouse.code,
        })
      ).items,
    ).toEqual([]);
  });
  it('keeps the existing seven-role demo seed usable after two executions', async () => {
    const platform = [
      'admin@orca.test',
      'ops@orca.test',
      'manager@orca.test',
      'whstaff@orca.test',
      'accountant@orca.test',
    ];
    const users = await owner.platformUser.findMany({
      where: { email: { in: platform } },
      include: {
        roleGrants: { where: { revokedAt: null }, include: { role: true } },
      },
    });
    expect(users).toHaveLength(5);
    expect(
      users
        .flatMap((user) => user.roleGrants.map((grant) => grant.role.code))
        .sort(),
    ).toEqual(
      [
        'ORCA_ACCOUNTANT',
        'ORCA_ADMIN',
        'OPS_DISPATCHER',
        'WAREHOUSE_MANAGER',
        'WAREHOUSE_STAFF',
      ].sort(),
    );
    const sellers = await owner.user.findMany({
      where: { email: { in: ['owner1@orca.test', 'staff1@orca.test'] } },
      include: { roles: { include: { role: true } } },
    });
    expect(sellers).toHaveLength(2);
    expect(
      sellers
        .flatMap((user) => user.roles.map((grant) => grant.role.code))
        .sort(),
    ).toEqual(['SELLER_OWNER', 'SELLER_STAFF']);
    for (const user of [...users, ...sellers])
      expect(await argon2.verify(user.passwordHash, 'Demo@123456')).toBe(true);
  });
});
