import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';

import { ApplicationError } from '@smartchain/shared';
import { PrismaService } from '@smartchain/db';

import { AUTH_ROLES, type AuthRole } from '../domain/auth.types';
import type {
  ChangeStaffAccountStatusCommand,
  CreateStaffAccountCommand,
  StaffAccount,
  StaffAccountListFilter,
  StaffAccountPage,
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
    return this.db.withTenant(command.tenantId, async (tx) => {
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
      await tx.outboxEvent.create({
        data: {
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
      });
      return this.toStaffAccount(changed);
    });
  }

  override async create(
    command: CreateStaffAccountCommand,
  ): Promise<{ user: StaffAccount; rawToken: string }> {
    return this.db.withTenant(command.tenantId, async (tx) => {
      // Check duplicate email
      const existing = await tx.user.findFirst({
        where: {
          tenantId: command.tenantId,
          email: { equals: command.email, mode: 'insensitive' },
          deletedAt: null,
        },
      });
      if (existing) {
        throw new ApplicationError({
          category: 'CONFLICT',
          code: 'IAM.STAFF_EMAIL_ALREADY_EXISTS',
          message: 'This email already exists in this workspace.',
          messageKey: 'iam.staffEmailAlreadyExists',
        });
      }

      // Find role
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

      // Fix P1 #2: User PENDING — không ACTIVE trước khi chấp nhận lời mời.
      // Argon2 sẽ ném TypeError khi hash chuỗi rỗng dưới ACTIVE flow cũ.
      const user = await tx.user.create({
        data: {
          tenantId: command.tenantId,
          email: command.email,
          fullName: command.fullName,
          passwordHash: '',
          status: 'PENDING',
          roles: {
            create: [{ roleId: role.id, tenantId: command.tenantId }],
          },
        },
        include: { roles: { include: { role: true } } },
      });

      // Generate token
      const rawToken = randomUUID();
      const tokenHash = createHash('sha256').update(rawToken).digest('hex');

      const expiresAt = new Date();
      expiresAt.setHours(expiresAt.getHours() + 48); // 48 hours

      await tx.userToken.create({
        data: {
          userId: user.id,
          tenantId: command.tenantId,
          type: 'INVITATION',
          tokenHash,
          expiresAt,
        },
      });

      await tx.outboxEvent.create({
        data: {
          tenantId: command.tenantId,
          aggregateType: 'user',
          aggregateId: user.id,
          type: 'user.staff_invited',
          payload: {
            actorUserId: command.invitedBy,
            email: command.email,
            roleCode: command.roleCode,
            createdAt: command.createdAt.toISOString(),
          },
        },
      });

      return {
        user: this.toStaffAccount(user as StaffAccountRecord),
        rawToken,
      };
    });
  }

  /**
   * Fix P1 #2: Consume INVITATION token atomically.
   * - Hash rawToken → find matching UserToken
   * - Validate: not expired, usedAt IS NULL
   * - Set passwordHash, status = ACTIVE, token.usedAt = now (one-time use)
   * - All operations in a single transaction for consistency
   * Report 3 p.88-89.
   */
  override async acceptInvitation(
    command: import('./staff-account.repository').ConsumeInvitationCommand,
  ): Promise<StaffAccount | null> {
    const tokenHash = createHash('sha256')
      .update(command.rawToken)
      .digest('hex');

    // We don't have tenantId in the raw token, so we skip withTenant here
    // and use the owner connection to look up the token first.
    const token = await this.db.$transaction(async (tx) => {
      const found = await tx.userToken.findUnique({
        where: { tokenHash },
        include: {
          user: {
            include: { roles: { include: { role: true } } },
          },
        },
      });

      if (!found) return null;
      if (found.type !== 'INVITATION') return null;
      if (found.usedAt !== null) return null;
      if (found.expiresAt < command.acceptedAt) return null;

      // Set the tenant context for RLS
      await tx.$executeRaw`SELECT set_config('app.current_tenant', ${found.user.tenantId}, true)`;

      // Activate user and consume token atomically
      const updatedUser = await tx.user.update({
        where: { id: found.userId },
        data: {
          passwordHash: command.passwordHash,
          status: 'ACTIVE',
          emailVerifiedAt: command.acceptedAt,
        },
        include: { roles: { include: { role: true } } },
      });

      await tx.userToken.update({
        where: { id: found.id },
        data: { usedAt: command.acceptedAt },
      });

      return updatedUser;
    });

    if (!token) return null;
    return this.toStaffAccount(token as StaffAccountRecord);
  }

  private toStaffAccount(record: StaffAccountRecord): StaffAccount {
    const roles = record.roles
      .map((assignment) => assignment.role.code)
      .filter((role): role is AuthRole =>
        AUTH_ROLES.some((knownRole) => knownRole === role),
      );
    return {
      userId: record.id,
      fullName: record.fullName,
      email: record.email,
      roles,
      lastSessionAt: record.lastLoginAt,
      status: record.status,
    };
  }
}
