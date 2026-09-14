import { randomUUID, createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { createHash, randomUUID } from 'node:crypto';

import { ApplicationError } from '@smartchain/shared';
import { PrismaService } from '@smartchain/db';
import { ApplicationError } from '@smartchain/shared';

import { AUTH_ROLES, type AuthRole } from '../domain/auth.types';
import type {
  ChangeStaffAccountStatusCommand,
  CreateStaffAccountCommand,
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

      // Create user
      const user = await tx.user.create({
        data: {
          tenantId: command.tenantId,
          email: command.email,
          fullName: command.fullName,
          passwordHash: '',
          status: 'ACTIVE',
          roles: {
            create: [{ roleId: role.id }],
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
        user: this.toStaffAccount(user),
        rawToken,
      };
    });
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
