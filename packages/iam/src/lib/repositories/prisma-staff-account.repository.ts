import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';

import { PrismaService } from '@smartchain/db';

import { AUTH_ROLES, type AuthRole } from '../domain/auth.types';
import type {
  ChangeStaffAccountStatusCommand,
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
      phone: record.phone,
      avatarUrl: record.avatarUrl,
      roles,
      lastSessionAt: record.lastLoginAt,
      status: record.status,
    };
  }
}
