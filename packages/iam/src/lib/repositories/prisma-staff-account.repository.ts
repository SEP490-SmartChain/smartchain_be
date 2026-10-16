import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';

import { ApplicationError } from '@orca/shared';
import { PrismaService } from '@orca/db';

import type { AuthRole } from '../domain/auth.types';
import { isPlatformRole, isTenantRole } from '../domain/authz';
import {
  USER_PROFILE_UPDATED_EVENT_VERSION,
  type UserProfileUpdatedEventV1,
} from '../domain/staff-account-events';
import type {
  ChangeStaffAccountStatusCommand,
  CreateStaffAccountCommand,
  StaffAccount,
  StaffAccountListFilter,
  StaffAccountPage,
  UpdateStaffProfileCommand,
} from '../domain/staff-account.types';
import { StaffAccountRepository } from './staff-account.repository';

type StaffAccountRecord = Prisma.UserGetPayload<{
  include: { roles: { include: { role: true } } };
}>;

@Injectable()
export class PrismaStaffAccountRepository extends StaffAccountRepository {
  constructor(private readonly db: PrismaService) {
    super();
  }

  override async count(tenantId: string): Promise<number> {
    return this.db.withTenant(tenantId, async (tx) => {
      return tx.user.count({
        where: { tenantId, deletedAt: null },
      });
    });
  }

  override async list(
    tenantId: string,
    filter: StaffAccountListFilter,
  ): Promise<StaffAccountPage> {
    return this.db.withTenant(tenantId, async (tx) => {
      const records = await tx.user.findMany({
        where: {
          tenantId,
          deletedAt: null,
          ...(filter.status === undefined ? {} : { status: filter.status }),
          ...(filter.search === undefined || filter.search.length === 0
            ? {}
            : {
                OR: [
                  { email: { contains: filter.search, mode: 'insensitive' } },
                  {
                    fullName: { contains: filter.search, mode: 'insensitive' },
                  },
                ],
              }),
          ...(filter.role === undefined
            ? {}
            : { roles: { some: { role: { code: filter.role } } } }),
        },
        include: { roles: { include: { role: true } } },
        orderBy: { id: 'asc' },
        ...(filter.cursor === undefined
          ? {}
          : { cursor: { id: filter.cursor }, skip: 1 }),
        take: filter.limit + 1,
      });
      const hasNext = records.length > filter.limit;
      const page = records.slice(0, filter.limit);

      return {
        items: page.map((record) => this.toStaffAccount(record)),
        pagination: {
          limit: filter.limit,
          hasNext,
          nextCursor: hasNext ? (page.at(-1)?.id ?? null) : null,
        },
      };
    });
  }

  override async changeStatus(
    command: ChangeStaffAccountStatusCommand,
  ): Promise<StaffAccount | null> {
    return this.db.withOrcaContext(
      {
        actorScope: 'TENANT',
        sellerUserId: command.actorUserId,
        tenantId: command.tenantId,
        action: 'staff.update',
      },
      async (tx) => {
        const current = await tx.user.findFirst({
          where: {
            id: command.targetUserId,
            tenantId: command.tenantId,
            deletedAt: null,
          },
          include: { roles: { include: { role: true } } },
        });
        if (!current) return null;
        if (current.status === command.status)
          return this.toStaffAccount(current);

        const changed = await tx.user.update({
          where: { id: current.id },
          data: { status: command.status },
          include: { roles: { include: { role: true } } },
        });
        if (command.status === 'LOCKED') {
          await tx.refreshToken.updateMany({
            where: {
              tenantId: command.tenantId,
              userId: command.targetUserId,
              revokedAt: null,
            },
            data: { revokedAt: command.changedAt },
          });
        }
        // createMany = INSERT without RETURNING: tenant producers may write outbox but RLS denies reading it back.
        await tx.outboxEvent.createMany({
          data: [
            {
              tenantId: command.tenantId,
              aggregateType: 'user',
              aggregateId: command.targetUserId,
              type:
                command.status === 'LOCKED'
                  ? 'user.account_locked'
                  : 'user.account_unlocked',
              payload: {
                actorUserId: command.actorUserId,
                beforeStatus: current.status,
                afterStatus: command.status,
                changedAt: command.changedAt.toISOString(),
              },
            },
          ],
        });
        return this.toStaffAccount(changed);
      },
    );
  }

  override async updateProfile(
    command: UpdateStaffProfileCommand,
  ): Promise<StaffAccount | null> {
    if (command.tenantId === null) return this.updatePlatformProfile(command);
    const tenantId = command.tenantId;
    // UC-16: editing one's own profile is open to every Seller role and must not need staff
    // administration. RLS pins `profile.update` audit events to the actor's own user row; editing
    // someone else still runs as `staff.update` (Seller Owner / Admin only).
    const isOwnProfile = command.actorUserId === command.targetUserId;
    return this.db.withOrcaContext(
      {
        actorScope: 'TENANT',
        sellerUserId: command.actorUserId,
        tenantId,
        action: isOwnProfile ? 'profile.update' : 'staff.update',
      },
      async (tx) => {
        const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id
        FROM users
        WHERE id = ${command.targetUserId}::uuid
          AND tenant_id = ${tenantId}::uuid
          AND deleted_at IS NULL
        FOR UPDATE
      `;
        if (locked.length === 0) return null;

        const current = await tx.user.findFirst({
          where: {
            id: command.targetUserId,
            tenantId,
            deletedAt: null,
          },
          include: { roles: { include: { role: true } } },
        });
        if (!current) return null;

        const dataToUpdate: Prisma.UserUpdateInput = {};
        if (
          command.fullName !== undefined &&
          command.fullName !== current.fullName
        ) {
          dataToUpdate.fullName = command.fullName;
        }
        if (command.phone !== undefined && command.phone !== current.phone) {
          dataToUpdate.phone = command.phone;
        }
        if (
          command.avatarUrl !== undefined &&
          command.avatarUrl !== current.avatarUrl
        ) {
          dataToUpdate.avatarUrl = command.avatarUrl;
        }

        if (Object.keys(dataToUpdate).length === 0) {
          return this.toStaffAccount(current);
        }

        const changed = await tx.user.update({
          where: { id: current.id },
          data: dataToUpdate,
          include: { roles: { include: { role: true } } },
        });

        const payload: UserProfileUpdatedEventV1 = {
          version: USER_PROFILE_UPDATED_EVENT_VERSION,
          actorUserId: command.actorUserId,
          targetUserId: command.targetUserId,
          before: {
            fullName: current.fullName,
            phone: current.phone,
            avatarUrl: current.avatarUrl,
          },
          after: {
            fullName: changed.fullName,
            phone: changed.phone,
            avatarUrl: changed.avatarUrl,
          },
          updatedAt: command.updatedAt.toISOString(),
        };

        // createMany = INSERT without RETURNING: tenant producers may write outbox but RLS denies reading it back.
        await tx.outboxEvent.createMany({
          data: [
            {
              tenantId,
              aggregateType: 'user',
              aggregateId: command.targetUserId,
              type: 'user.profile_updated',
              payload: payload as unknown as Prisma.InputJsonValue,
            },
          ],
        });

        return this.toStaffAccount(changed);
      },
    );
  }

  private async updatePlatformProfile(
    command: UpdateStaffProfileCommand,
  ): Promise<StaffAccount | null> {
    if (command.actorUserId !== command.targetUserId) {
      throw new ApplicationError({
        category: 'AUTHORIZATION',
        code: 'AUTH.FORBIDDEN',
        message: 'Only your own platform profile can be updated here.',
        messageKey: 'common.forbidden',
      });
    }

    return this.db.withOrcaContext(
      {
        actorScope: 'PLATFORM',
        platformUserId: command.actorUserId,
        action: 'profile.update',
      },
      async (tx) => {
        const locked = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM platform_users
          WHERE id = ${command.actorUserId}::uuid
            AND deleted_at IS NULL AND status = 'ACTIVE'
          FOR UPDATE
        `;
        if (locked.length === 0) return null;

        const include = {
          roleGrants: {
            where: { revokedAt: null, role: { deletedAt: null } },
            include: { role: true },
          },
        };
        const current = await tx.platformUser.findFirst({
          where: { id: command.actorUserId, deletedAt: null, status: 'ACTIVE' },
          include,
        });
        if (!current) return null;

        const data = {
          fullName: command.fullName ?? current.fullName,
          phone: command.phone === undefined ? current.phone : command.phone,
          avatarUrl:
            command.avatarUrl === undefined
              ? current.avatarUrl
              : command.avatarUrl,
        };
        const hasChanges =
          data.fullName !== current.fullName ||
          data.phone !== current.phone ||
          data.avatarUrl !== current.avatarUrl;
        const changed = hasChanges
          ? await tx.platformUser.update({
              where: { id: current.id },
              data,
              include,
            })
          : current;

        if (hasChanges) {
          const payload: UserProfileUpdatedEventV1 = {
            version: USER_PROFILE_UPDATED_EVENT_VERSION,
            actorUserId: command.actorUserId,
            targetUserId: command.targetUserId,
            before: {
              fullName: current.fullName,
              phone: current.phone,
              avatarUrl: current.avatarUrl,
            },
            after: data,
            updatedAt: command.updatedAt.toISOString(),
          };
          await tx.outboxEvent.createMany({
            data: [
              {
                ownerScope: 'PLATFORM',
                tenantId: null,
                aggregateType: 'platform_user',
                aggregateId: current.id,
                type: 'platform_user.profile_updated',
                payload: payload as unknown as Prisma.InputJsonValue,
              },
            ],
          });
        }

        return {
          userId: changed.id,
          fullName: changed.fullName,
          email: changed.email,
          phone: changed.phone,
          avatarUrl: changed.avatarUrl,
          status: changed.status,
          roles: changed.roleGrants
            .map((grant) => grant.role.code)
            .filter(isPlatformRole),
          lastSessionAt: null,
        };
      },
    );
  }

  override async create(
    command: CreateStaffAccountCommand,
    maxQuota: number,
  ): Promise<StaffAccount> {
    return this.db.withOrcaContext(
      {
        actorScope: 'TENANT',
        sellerUserId: command.invitedBy,
        tenantId: command.tenantId,
        action: 'staff.create',
      },
      async (tx) => {
        // 1. Quota Enforcement with Lock to prevent race condition
        const lockKey =
          parseInt(command.tenantId.replace(/-/g, '').slice(0, 15), 16) %
          2147483647;
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${lockKey})`;

        const count = await tx.user.count({
          where: { tenantId: command.tenantId, deletedAt: null },
        });

        if (count >= maxQuota) {
          throw new ApplicationError({
            category: 'BUSINESS_RULE',
            code: 'IAM.STAFF_QUOTA_EXCEEDED',
            message:
              'Maximum number of staff accounts reached for this workspace.',
            messageKey: 'iam.staffQuotaExceeded',
          });
        }

        // 2. Resolve the fixed role; its capabilities come from the role, not per-user grants.
        const role = await tx.role.findUnique({
          where: { code: command.roleCode },
        });
        if (!role) {
          throw new ApplicationError({
            category: 'VALIDATION',
            code: 'IAM.ROLE_NOT_FOUND',
            message: 'Role not found.',
          });
        }

        let user;
        try {
          user = await tx.user.create({
            data: {
              tenantId: command.tenantId,
              email: command.email, // Already lowercased by service
              fullName: command.fullName,
              passwordHash: '',
              status: 'PENDING',
              // tenant_id comes from the composite (tenantId, userId) user relation.
              roles: { create: [{ roleId: role.id }] },
            },
            include: { roles: { include: { role: true } } },
          });
        } catch (err: unknown) {
          if ((err as { code?: string }).code === 'P2002') {
            throw new ApplicationError({
              category: 'CONFLICT',
              code: 'IAM.STAFF_EMAIL_ALREADY_EXISTS',
              message: 'This email already exists in this workspace.',
              messageKey: 'iam.staffEmailAlreadyExists',
            });
          }
          throw err;
        }

        // 3. Generate idempotent invitation token.
        // rawToken is stored in the user_tokens column — never in outbox or job queue.
        // The processor reads rawToken from DB, builds the invite URL, then clears the column.
        const rawToken = `${command.tenantId}.${randomUUID()}`;
        const tokenHash = createHash('sha256').update(rawToken).digest('hex');
        const expiresAt = new Date(Date.now() + 48 * 60 * 60 * 1000);

        await tx.userToken.create({
          data: {
            userId: user.id,
            tenantId: command.tenantId,
            type: 'INVITATION',
            tokenHash,
            expiresAt,
            rawToken, // Stored in DB only — cleared after email delivery
          },
        });

        // 4. Outbox Event — contains only IDs, no secrets.
        // createMany = INSERT without RETURNING: tenant producers may write outbox but RLS denies reading it back.
        await tx.outboxEvent.createMany({
          data: [
            {
              tenantId: command.tenantId,
              aggregateType: 'user',
              aggregateId: user.id,
              type: 'user.staff_invited',
              payload: {
                actorUserId: command.invitedBy,
                userId: user.id,
                createdAt: command.createdAt.toISOString(),
                // rawToken intentionally NOT included — convention: job payload must not contain secrets
              },
            },
          ],
        });

        return this.toStaffAccount(user as StaffAccountRecord);
      },
    );
  }

  override async acceptInvitation(
    command: import('./staff-account.repository').ConsumeInvitationCommand,
  ): Promise<StaffAccount | null> {
    const parts = command.rawToken.split('.');
    if (parts.length !== 2) return null;
    const tenantId = parts[0];
    if (!tenantId) return null;

    // Use withTenant to ensure RLS policies are applied automatically
    return this.db.withTenant(tenantId, async (tx) => {
      const tokenHash = createHash('sha256')
        .update(command.rawToken)
        .digest('hex');

      // Atomic consume and returning userId
      const tokens = await tx.$queryRaw<{ user_id: string }[]>`
        UPDATE user_tokens
        SET used_at = ${command.acceptedAt}
        WHERE token_hash = ${tokenHash}
          AND type = 'INVITATION'::"UserTokenType"
          AND used_at IS NULL
          AND expires_at >= ${command.acceptedAt}
        RETURNING user_id
      `;

      const userId = tokens[0]?.user_id;
      if (!userId) return null;

      // Activate user, only from PENDING state
      const updatedUser = await tx.user.update({
        where: { id: userId, status: 'PENDING' },
        data: {
          passwordHash: command.passwordHash,
          status: 'ACTIVE',
          emailVerifiedAt: command.acceptedAt,
        },
        include: { roles: { include: { role: true } } },
      });

      return this.toStaffAccount(updatedUser as StaffAccountRecord);
    });
  }

  private toStaffAccount(record: StaffAccountRecord): StaffAccount {
    const roles = record.roles
      .map((assignment) => assignment.role.code)
      // Tenant staff path only: a row pointing at an ORCA/PLATFORM role is
      // dropped instead of leaking a platform code into a tenant response.
      .filter((role): role is AuthRole => isTenantRole(role));
    return {
      userId: record.id,
      fullName: record.fullName,
      email: record.email,
      phone: record.phone,
      avatarUrl: record.avatarUrl,
      roles,
      lastSessionAt: record.lastLoginAt,
      status: record.status,
    };
  }
}
