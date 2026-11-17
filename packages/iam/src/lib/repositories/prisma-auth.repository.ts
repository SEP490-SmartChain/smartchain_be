import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

import { PrismaService } from '@orca/db';

import {
  accountSuspended,
  forbidden,
  unauthenticated,
} from '../domain/auth.errors';
import {
  actorScopeOf,
  type AuthOwner,
  type AuthProfile,
  type AuthRole,
  type AuthSession,
  type LoginAccount,
} from '../domain/auth.types';
import { isPlatformRole, isTenantRole } from '../domain/authz';
import { AuthRepository } from './auth.repository';

@Injectable()
export class PrismaAuthRepository extends AuthRepository {
  constructor(private readonly db: PrismaService) {
    super();
  }

  override async findAccounts(
    email: string,
    workspaceSlug?: string,
  ): Promise<readonly LoginAccount[]> {
    return this.db.$transaction(async (tx) => {
      // Exact email discovery is the only pre-authentication tenant read allowed by RLS.
      await tx.$queryRaw`SELECT set_config('app.login_email', ${email}, true)`;
      const users = await tx.user.findMany({
        where: {
          email: { equals: email, mode: 'insensitive' },
          deletedAt: null,
          ...(workspaceSlug ? { tenant: { slug: workspaceSlug } } : {}),
        },
        select: { id: true, tenantId: true, passwordHash: true },
        take: 10,
      });
      const admins = workspaceSlug
        ? []
        : await tx.platformUser.findMany({
            where: {
              email: { equals: email, mode: 'insensitive' },
              deletedAt: null,
            },
            select: { id: true, passwordHash: true },
            take: 2,
          });
      return [
        ...users.map((user) => ({
          userId: user.id,
          tenantId: user.tenantId,
          passwordHash: user.passwordHash,
        })),
        ...admins.map((user) => ({
          userId: user.id,
          tenantId: null,
          passwordHash: user.passwordHash,
        })),
      ];
    });
  }

  override async createSession(
    owner: AuthOwner,
    session: AuthSession,
    now: Date,
  ): Promise<AuthProfile> {
    return this.withOwner(owner, async (tx) => {
      const profile = await this.profile(tx, owner);
      await tx.refreshToken.create({
        data: {
          id: session.id,
          ...this.ownerWhere(owner),
          tokenHash: session.tokenHash,
          expiresAt: session.expiresAt,
          rememberSession: session.rememberSession,
        },
      });
      if (owner.tenantId !== null)
        await tx.user.updateMany({
          where: {
            id: owner.userId,
            tenantId: owner.tenantId,
            deletedAt: null,
          },
          data: { lastLoginAt: now },
        });
      return profile;
    });
  }

  override async rotateSession(
    owner: AuthOwner,
    sessionId: string,
    oldHash: string,
    newHash: string,
    now: Date,
  ): Promise<{ user: AuthProfile; session: AuthSession }> {
    return this.withOwner(owner, async (tx) => {
      const user = await this.profile(tx, owner);
      const changed = await tx.refreshToken.updateMany({
        where: {
          id: sessionId,
          ...this.ownerWhere(owner),
          tokenHash: oldHash,
          revokedAt: null,
          expiresAt: { gt: now },
        },
        data: { tokenHash: newHash },
      });
      if (changed.count !== 1) throw unauthenticated();
      const session = await tx.refreshToken.findFirst({
        where: { id: sessionId, ...this.ownerWhere(owner) },
      });
      if (!session) throw unauthenticated();
      return { user, session };
    });
  }

  override async findSession(
    owner: AuthOwner,
    sessionId: string,
    now: Date,
  ): Promise<{ user: AuthProfile; session: AuthSession }> {
    return this.withOwner(owner, async (tx) => {
      const session = await tx.refreshToken.findFirst({
        where: {
          id: sessionId,
          ...this.ownerWhere(owner),
          revokedAt: null,
          expiresAt: { gt: now },
        },
      });
      if (!session) throw unauthenticated();
      return { session, user: await this.profile(tx, owner) };
    });
  }

  override async revokeSession(
    owner: AuthOwner,
    sessionId: string,
    now: Date,
  ): Promise<void> {
    await this.withOwner(owner, async (tx) => {
      await tx.refreshToken.updateMany({
        where: { id: sessionId, ...this.ownerWhere(owner), revokedAt: null },
        data: { revokedAt: now },
      });
    });
  }

  private ownerWhere(owner: AuthOwner): {
    userId: string | null;
    tenantId: string | null;
    platformUserId: string | null;
  } {
    return owner.tenantId === null
      ? { userId: null, tenantId: null, platformUserId: owner.userId }
      : {
          userId: owner.userId,
          tenantId: owner.tenantId,
          platformUserId: null,
        };
  }

  private async withOwner<T>(
    owner: AuthOwner,
    operation: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    if (owner.tenantId !== null)
      return this.db.withTenant(owner.tenantId, operation);
    // Platform reads run with the transaction-local `app.platform_user` GUC so
    // the RLS owner policy on `platform_user_roles` returns this user's grants.
    return this.db.withPlatformUser(owner.userId, operation);
  }

  private async profile(
    tx: Prisma.TransactionClient,
    owner: AuthOwner,
  ): Promise<AuthProfile> {
    if (owner.tenantId === null) {
      const user = await tx.platformUser.findFirst({
        where: { id: owner.userId, deletedAt: null },
        include: {
          roleGrants: {
            where: { revokedAt: null, role: { deletedAt: null } },
            include: {
              role: {
                include: {
                  permissions: {
                    where: { permission: { deletedAt: null } },
                    include: { permission: true },
                  },
                },
              },
            },
          },
          warehouseAssignments: {
            where: { revokedAt: null },
            select: { warehouseId: true },
          },
        },
      });
      if (!user) throw unauthenticated();
      if (user.status !== 'ACTIVE') throw accountSuspended();
      const roleCodes = user.roleGrants.map((grant) => grant.role.code);
      // A mixed/unknown grant invalidates the whole principal; silently
      // dropping it would turn a malformed multi-scope account into a valid one.
      if (roleCodes.length === 0 || !roleCodes.every(isPlatformRole))
        throw forbidden();
      const roles: AuthRole[] = Array.from(
        new Set(roleCodes.filter(isPlatformRole)),
      );
      const permissions: string[] = Array.from(
        new Set(
          user.roleGrants
            .filter((grant) => roles.some((role) => role === grant.role.code))
            .flatMap((grant) =>
              grant.role.permissions.map((item) => item.permission.code),
            ),
        ),
      );
      // Never spread `owner`: during login it is a LoginAccount carrying passwordHash.
      return {
        userId: owner.userId,
        tenantId: owner.tenantId,
        actorScope: actorScopeOf(owner.tenantId),
        serviceStatus: null,
        email: user.email,
        fullName: user.fullName,
        phone: user.phone,
        avatarUrl: user.avatarUrl,
        roles,
        permissions,
        warehouseIds: [
          ...new Set(
            user.warehouseAssignments.map(
              (assignment) => assignment.warehouseId,
            ),
          ),
        ],
      };
    }
    const user = await tx.user.findFirst({
      where: { id: owner.userId, tenantId: owner.tenantId, deletedAt: null },
      include: {
        tenant: true,
        roles: {
          where: { tenantId: owner.tenantId, role: { deletedAt: null } },
          include: {
            role: {
              include: {
                permissions: {
                  where: { permission: { deletedAt: null } },
                  include: { permission: true },
                },
              },
            },
          },
        },
      },
    });
    if (!user) throw unauthenticated();
    if (
      user.status !== 'ACTIVE' ||
      user.tenant.status !== 'ACTIVE' ||
      user.tenant.deletedAt !== null
    )
      throw accountSuspended();
    const roleCodes = user.roles.map((item) => item.role.code);
    if (roleCodes.length === 0 || !roleCodes.every(isTenantRole))
      throw forbidden();
    const roles = [...new Set(roleCodes.filter(isTenantRole))];
    const permissions = [
      ...new Set(
        user.roles
          .filter((item) => roles.some((role) => role === item.role.code))
          .flatMap((item) =>
            item.role.permissions.map((grant) => grant.permission.code),
          ),
      ),
    ];
    return {
      userId: owner.userId,
      tenantId: owner.tenantId,
      actorScope: actorScopeOf(owner.tenantId),
      serviceStatus: user.tenant.serviceStatus,
      email: user.email,
      fullName: user.fullName,
      phone: user.phone,
      avatarUrl: user.avatarUrl,
      roles,
      permissions,
      googleSubLinked: Boolean(user.googleSub),
      ...(typeof user.version === 'number' ? { version: user.version } : {}),
    };
  }
}
