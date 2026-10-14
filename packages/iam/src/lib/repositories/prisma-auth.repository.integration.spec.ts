import 'reflect-metadata';
import { randomUUID } from 'node:crypto';

import { ConfigService } from '@nestjs/config';
import { PrismaClient } from '@prisma/client';

import { PrismaService } from '@smartchain/db';

import { AuthClock } from '../adapters/auth-clock';
import { AuthTokens } from '../adapters/auth-tokens';
import { PasswordHasher } from '../adapters/password-hasher';
import { IamService } from '../services/iam.service';
import { PrismaAuthRepository } from './prisma-auth.repository';
import { PrismaStaffAccountRepository } from './prisma-staff-account.repository';

function requiredTestUrl(name: string): string {
  const value = process.env[name];
  if (!value || !new URL(value).pathname.endsWith('_test'))
    throw new Error(`${name} must point to a dedicated *_test database`);
  return value;
}

describe('PrismaAuthRepository with real PostgreSQL RLS', () => {
  const ownerDb = new PrismaClient({
    datasources: { db: { url: requiredTestUrl('AUTH_TEST_OWNER_URL') } },
  });
  const db = new PrismaService({
    datasources: { db: { url: requiredTestUrl('AUTH_TEST_APP_URL') } },
  });
  const passwords = new PasswordHasher();
  const clock = new AuthClock();
  const tokens = new AuthTokens(
    new ConfigService({
      JWT_ACCESS_SECRET: 'integration-test-only-access-secret-32',
      JWT_REFRESH_SECRET: 'integration-test-only-refresh-secret-32',
    }),
    clock,
  );
  const repo = new PrismaAuthRepository(db);
  const staffRepo = new PrismaStaffAccountRepository(db);
  const blacklist = {
    add: jest.fn().mockResolvedValue(undefined),
    has: jest.fn().mockResolvedValue(false),
    isTenantBlacklisted: jest.fn().mockResolvedValue(false),
  };
  const service = new IamService(repo, passwords, tokens, clock, blacklist);
  const ids = {
    tenant: randomUUID(),
    otherTenant: randomUUID(),
    user: randomUUID(),
    otherUser: randomUUID(),
    platform: randomUUID(),
    platformNoGrant: randomUUID(),
    platformRevoked: randomUUID(),
    admin: randomUUID(),
  };
  const email = `auth-${ids.user}@example.test`;
  const password = 'TestOnly!42';
  let roleId: string;
  let orcaRoleId: string;
  beforeAll(async () => {
    const role = await ownerDb.role.upsert({
      where: { code: 'DISPATCHER' },
      create: { code: 'DISPATCHER', name: 'Dispatcher' },
      update: {},
    });
    roleId = role.id;
    const orcaRole = await ownerDb.role.upsert({
      where: { code: 'ORCA_ADMIN' },
      create: { code: 'ORCA_ADMIN', name: 'ORCA Admin' },
      update: {},
    });
    orcaRoleId = orcaRole.id;
    await ownerDb.tenant.createMany({
      data: [
        { id: ids.tenant, name: 'Auth Test', slug: `auth-${ids.tenant}` },
        {
          id: ids.otherTenant,
          name: 'Other Auth Test',
          slug: `auth-${ids.otherTenant}`,
        },
      ],
    });
    const passwordHash = await passwords.hash(password);
    await ownerDb.user.createMany({
      data: [
        {
          id: ids.user,
          tenantId: ids.tenant,
          email,
          passwordHash,
          fullName: 'Test Staff',
        },
        {
          id: ids.otherUser,
          tenantId: ids.otherTenant,
          email: `other-${email}`,
          passwordHash,
          fullName: 'Other Staff',
        },
        {
          id: ids.admin,
          tenantId: ids.tenant,
          email: `owner-${email}`,
          passwordHash,
          fullName: 'Synthetic Seller Owner',
        },
      ],
    });
    await ownerDb.userRole.createMany({
      data: [
        { userId: ids.user, tenantId: ids.tenant, roleId },
        { userId: ids.otherUser, tenantId: ids.otherTenant, roleId },
      ],
    });
    const sellerOwnerRole = await ownerDb.role.upsert({
      where: { code: 'SELLER_OWNER' },
      create: { code: 'SELLER_OWNER', name: 'Seller Owner' },
      update: {},
    });
    await ownerDb.userRole.create({
      data: {
        userId: ids.admin,
        tenantId: ids.tenant,
        roleId: sellerOwnerRole.id,
      },
    });
    await ownerDb.platformUser.createMany({
      data: [
        {
          id: ids.platform,
          email: `platform-${email}`,
          passwordHash,
          fullName: 'Platform Test',
        },
        {
          id: ids.platformNoGrant,
          email: `platform-nogrant-${email}`,
          passwordHash,
          fullName: 'Platform No Grant',
        },
        {
          id: ids.platformRevoked,
          email: `platform-revoked-${email}`,
          passwordHash,
          fullName: 'Platform Revoked',
        },
      ],
    });
    await ownerDb.platformUserRole.createMany({
      data: [
        { platformUserId: ids.platform, roleId: orcaRoleId },
        {
          platformUserId: ids.platformRevoked,
          roleId: orcaRoleId,
          revokedAt: clock.now(),
        },
      ],
    });
  });
  afterAll(async () => {
    await ownerDb.outboxEvent.deleteMany({
      where: { tenantId: { in: [ids.tenant, ids.otherTenant] } },
    });
    await ownerDb.refreshToken.deleteMany({
      where: {
        OR: [
          { tenantId: { in: [ids.tenant, ids.otherTenant] } },
          {
            platformUserId: {
              in: [ids.platform, ids.platformNoGrant, ids.platformRevoked],
            },
          },
        ],
      },
    });
    await ownerDb.userRole.deleteMany({
      where: { tenantId: { in: [ids.tenant, ids.otherTenant] } },
    });
    await ownerDb.user.deleteMany({
      where: { id: { in: [ids.user, ids.otherUser, ids.admin] } },
    });
    await ownerDb.platformUserRole.deleteMany({
      where: {
        platformUserId: {
          in: [ids.platform, ids.platformNoGrant, ids.platformRevoked],
        },
      },
    });
    await ownerDb.platformUser.deleteMany({
      where: {
        id: { in: [ids.platform, ids.platformNoGrant, ids.platformRevoked] },
      },
    });
    await ownerDb.tenant.deleteMany({
      where: { id: { in: [ids.tenant, ids.otherTenant] } },
    });
    await db.$disconnect();
    await ownerDb.$disconnect();
  });
  beforeEach(async () => {
    await ownerDb.outboxEvent.deleteMany({
      where: { tenantId: { in: [ids.tenant, ids.otherTenant] } },
    });
    await ownerDb.user.update({
      where: { id: ids.user },
      data: { status: 'ACTIVE', deletedAt: null },
    });
    await ownerDb.tenant.update({
      where: { id: ids.tenant },
      data: { status: 'ACTIVE' },
    });
    await ownerDb.userRole.upsert({
      where: { userId_roleId: { userId: ids.user, roleId } },
      create: { userId: ids.user, roleId, tenantId: ids.tenant },
      update: {},
    });
    await ownerDb.platformUserRole.deleteMany({
      where: {
        platformUserId: {
          in: [ids.platform, ids.platformNoGrant, ids.platformRevoked],
        },
      },
    });
    await ownerDb.platformUserRole.createMany({
      data: [
        { platformUserId: ids.platform, roleId: orcaRoleId },
        {
          platformUserId: ids.platformRevoked,
          roleId: orcaRoleId,
          revokedAt: clock.now(),
        },
      ],
    });
    await ownerDb.platformUser.updateMany({
      where: {
        id: { in: [ids.platform, ids.platformNoGrant, ids.platformRevoked] },
      },
      data: { status: 'ACTIVE', deletedAt: null },
    });
  });
  const login = () => service.login({ email, password, rememberSession: true });

  it('enforces RLS with a non-owner, non-bypass application role and no context', async () => {
    const roles = await db.$queryRaw<
      { rolname: string; rolsuper: boolean; rolbypassrls: boolean }[]
    >`SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`;

    expect(roles[0]).toMatchObject({
      rolname: 'app_user',
      rolsuper: false,
      rolbypassrls: false,
    });
    expect(await db.user.findMany()).toEqual([]);
    expect(await db.refreshToken.findMany()).toEqual([]);
    const visible = await db.withTenant(ids.tenant, (tx) => tx.user.findMany());
    expect(visible.map((user) => user.id).sort()).toEqual(
      [ids.user, ids.admin].sort(),
    );
    expect(await db.user.findMany()).toEqual([]);
  });
  it('authenticates a tenant user and rejects forged ownership on its session', async () => {
    const result = await login();
    const claims = tokens.verify(result.accessToken, 'access');

    expect((await service.authenticate(result.accessToken)).tenantId).toBe(
      ids.tenant,
    );
    await expect(
      repo.findSession(
        { userId: ids.user, tenantId: ids.otherTenant },
        claims.sessionId,
        clock.now(),
      ),
    ).rejects.toMatchObject({ code: 'AUTH.UNAUTHENTICATED' });
  });
  it('allows exactly one concurrent refresh and rejects replay of the old refresh token', async () => {
    const result = await login();

    const attempts = await Promise.allSettled([
      service.refresh(result.refreshToken),
      service.refresh(result.refreshToken),
    ]);

    expect(
      attempts.filter((attempt) => attempt.status === 'fulfilled'),
    ).toHaveLength(1);
    expect(
      attempts.filter((attempt) => attempt.status === 'rejected'),
    ).toHaveLength(1);
    await expect(service.refresh(result.refreshToken)).rejects.toMatchObject({
      code: 'AUTH.UNAUTHENTICATED',
    });
  });
  it('revokes access immediately on logout and rejects all further refreshes', async () => {
    const result = await login();

    await service.logout(result.refreshToken);

    await expect(
      service.authenticate(result.accessToken),
    ).rejects.toMatchObject({ code: 'AUTH.UNAUTHENTICATED' });
    await expect(service.refresh(result.refreshToken)).rejects.toMatchObject({
      code: 'AUTH.UNAUTHENTICATED',
    });
  });
  it('locks a tenant user with RLS, revokes every session and commits an audit event', async () => {
    const result = await login();

    await expect(
      staffRepo.changeStatus({
        tenantId: ids.tenant,
        actorUserId: ids.admin,
        targetUserId: ids.user,
        status: 'LOCKED',
        changedAt: clock.now(),
      }),
    ).resolves.toMatchObject({ userId: ids.user, status: 'LOCKED' });

    expect(
      await ownerDb.refreshToken.count({
        where: { userId: ids.user, revokedAt: null },
      }),
    ).toBe(0);
    await expect(
      service.authenticate(result.accessToken),
    ).rejects.toMatchObject({ code: 'AUTH.UNAUTHENTICATED' });
    expect(
      await ownerDb.outboxEvent.findFirst({
        where: {
          tenantId: ids.tenant,
          aggregateId: ids.user,
          type: 'user.account_locked',
        },
      }),
    ).toMatchObject({ status: 'PENDING' });
  });
  it('does not change a user from another tenant', async () => {
    await expect(
      staffRepo.changeStatus({
        tenantId: ids.tenant,
        actorUserId: ids.admin,
        targetUserId: ids.otherUser,
        status: 'LOCKED',
        changedAt: clock.now(),
      }),
    ).resolves.toBeNull();

    expect(
      await ownerDb.user.findUnique({ where: { id: ids.otherUser } }),
    ).toMatchObject({ status: 'ACTIVE' });
    expect(
      await ownerDb.outboxEvent.count({
        where: { tenantId: { in: [ids.tenant, ids.otherTenant] } },
      }),
    ).toBe(0);
  });
  it('rejects locked accounts, suspended workspaces and deleted accounts before session creation', async () => {
    const before = await ownerDb.refreshToken.count({
      where: { userId: ids.user },
    });
    await ownerDb.user.update({
      where: { id: ids.user },
      data: { status: 'LOCKED' },
    });
    await expect(login()).rejects.toMatchObject({
      code: 'AUTH.ACCOUNT_SUSPENDED',
    });
    await ownerDb.user.update({
      where: { id: ids.user },
      data: { status: 'ACTIVE' },
    });
    await ownerDb.tenant.update({
      where: { id: ids.tenant },
      data: { status: 'SUSPENDED' },
    });
    await expect(login()).rejects.toMatchObject({
      code: 'AUTH.ACCOUNT_SUSPENDED',
    });
    await ownerDb.user.update({
      where: { id: ids.user },
      data: { deletedAt: clock.now() },
    });
    await expect(login()).rejects.toMatchObject({
      code: 'AUTH.INVALID_CREDENTIALS',
    });

    expect(
      await ownerDb.refreshToken.count({ where: { userId: ids.user } }),
    ).toBe(before);
  });
  it('applies suspension and revoked roles to already issued access tokens', async () => {
    const result = await login();
    await ownerDb.tenant.update({
      where: { id: ids.tenant },
      data: { status: 'SUSPENDED' },
    });
    await expect(
      service.authenticate(result.accessToken),
    ).rejects.toMatchObject({ code: 'AUTH.ACCOUNT_SUSPENDED' });
    await ownerDb.tenant.update({
      where: { id: ids.tenant },
      data: { status: 'ACTIVE' },
    });
    await ownerDb.userRole.delete({
      where: { userId_roleId: { userId: ids.user, roleId } },
    });

    await expect(
      service.authenticate(result.accessToken),
    ).rejects.toMatchObject({ code: 'AUTH.FORBIDDEN' });
  });
  it('grants a platform session exactly the active ORCA grants and no tenant context', async () => {
    const result = await service.login({
      email: `platform-${email}`,
      password,
      rememberSession: false,
    });

    expect(result.user).toMatchObject({
      tenantId: null,
      roles: ['ORCA_ADMIN'],
    });
    expect(result.user.roles).not.toContain('SUPER_ADMIN');
    expect(
      (await service.refresh(result.refreshToken)).user.tenantId,
    ).toBeNull();
    expect(
      await db.withTenant(ids.tenant, (tx) =>
        tx.refreshToken.findMany({ where: { platformUserId: ids.platform } }),
      ),
    ).toEqual([]);
  });
  it('denies a platform login with zero grants and persists no refresh token', async () => {
    await expect(
      service.login({
        email: `platform-nogrant-${email}`,
        password,
        rememberSession: false,
      }),
    ).rejects.toMatchObject({ code: 'AUTH.FORBIDDEN' });

    expect(
      await ownerDb.refreshToken.count({
        where: { platformUserId: ids.platformNoGrant },
      }),
    ).toBe(0);
  });
  it('denies a platform login whose only grant is revoked', async () => {
    await expect(
      service.login({
        email: `platform-revoked-${email}`,
        password,
        rememberSession: false,
      }),
    ).rejects.toMatchObject({ code: 'AUTH.FORBIDDEN' });

    expect(
      await ownerDb.refreshToken.count({
        where: { platformUserId: ids.platformRevoked },
      }),
    ).toBe(0);
  });
  it('denies an issued platform token once its grant is revoked', async () => {
    const result = await service.login({
      email: `platform-${email}`,
      password,
      rememberSession: false,
    });
    await ownerDb.platformUserRole.updateMany({
      where: { platformUserId: ids.platform, revokedAt: null },
      data: { revokedAt: clock.now() },
    });

    await expect(
      service.authenticate(result.accessToken),
    ).rejects.toMatchObject({ code: 'AUTH.FORBIDDEN' });
    await expect(service.refresh(result.refreshToken)).rejects.toMatchObject({
      code: 'AUTH.FORBIDDEN',
    });
  });
  it('rolls back an owner constraint violation without creating a session', async () => {
    const id = randomUUID();

    await expect(
      ownerDb.refreshToken.create({
        data: {
          id,
          tokenHash: id,
          expiresAt: clock.now(),
          userId: ids.user,
          tenantId: ids.tenant,
          platformUserId: ids.platform,
        },
      }),
    ).rejects.toThrow();

    expect(await ownerDb.refreshToken.findUnique({ where: { id } })).toBeNull();
  });
});
